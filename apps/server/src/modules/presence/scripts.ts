/**
 * Server-side scripts of the Presence module (valkey-design.md §4.1, §4.3, §5). Each runs atomically,
 * so several gateway instances can heartbeat, connect and disconnect the same identity at once.
 * Every key they create receives a TTL; `presence:live` and `presence:anon` follow the documented
 * exception (valkey-design.md §4.11): the key has a TTL and members are pruned by score.
 */

/**
 * KEYS: 1 connection, 2 connection:by-user, 3 presence:lease, 4 presence:epoch, 5 live set, 6 grace, 7 flap marker.
 * ARGV: 1 connection JSON, 2 connection TTL ms, 3 lease TTL ms, 4 visibility, 5 now ms, 6 subject, 7 epoch TTL ms,
 *       8 connection id, 9 anonymous flag ("1" for an anonymous subject), 10 guest flag ("1" for a guest session).
 * Returns {created, epoch, flap, resumed, visibility}. `created`: a new lease (a new online epoch).
 */
export const CONNECT_SCRIPT = `
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
redis.call('SADD', KEYS[2], ARGV[8])
redis.call('PEXPIRE', KEYS[2], ARGV[2])
local resumed = redis.call('DEL', KEYS[6])
local lease = redis.call('GET', KEYS[3])
local created = 0
local flap = 0
local epoch = 0
local visibility = ARGV[4]
if not lease then
  created = 1
  if ARGV[9] == '1' then
    epoch = 0
  else
    epoch = redis.call('INCR', KEYS[4])
    redis.call('PEXPIRE', KEYS[4], ARGV[7])
    if redis.call('EXISTS', KEYS[7]) == 1 then flap = 1 end
  end
  redis.call('SET', KEYS[3], cjson.encode({epoch = epoch, visibility = ARGV[4], since = tonumber(ARGV[5]), guest = ARGV[10] == '1'}), 'PX', ARGV[3])
else
  local decoded = cjson.decode(lease)
  epoch = decoded.epoch
  visibility = decoded.visibility
  redis.call('PEXPIRE', KEYS[3], ARGV[3])
end
redis.call('ZADD', KEYS[5], tonumber(ARGV[5]) + tonumber(ARGV[3]), ARGV[6])
redis.call('PEXPIRE', KEYS[5], tonumber(ARGV[3]) * 2)
return {created, epoch, flap, resumed, visibility}
`;

/**
 * KEYS: 1 connection, 2 connection:by-user, 3 presence:lease, 4 live set, 5 grace.
 * ARGV: 1 connection id, 2 grace ms, 3 subject, 4 now ms.
 * Removes the connection; when it was the identity's last live connection, starts the grace period:
 * the lease is shortened to the grace so it ends on its own when nobody reconnects. Stale members of
 * the by-user set (connections of a crashed gateway whose key expired) are removed here.
 * Returns 1 when the identity has no connection left.
 */
/** KEYS: 1 the user's connection set. ARGV: 1 page-session id. 1 when a live connection record has that page. */
export const PAGE_LIVE_SCRIPT = `
for _, id in ipairs(redis.call('SMEMBERS', KEYS[1])) do
  local raw = redis.call('GET', 'connection:' .. id)
  if raw then
    local ok, rec = pcall(cjson.decode, raw)
    if ok and rec.page == ARGV[1] then return 1 end
  end
end
return 0
`;

export const DISCONNECT_SCRIPT = `
redis.call('DEL', KEYS[1])
redis.call('SREM', KEYS[2], ARGV[1])
local alive = 0
for _, member in ipairs(redis.call('SMEMBERS', KEYS[2])) do
  if redis.call('EXISTS', 'connection:' .. member) == 1 then alive = alive + 1 else redis.call('SREM', KEYS[2], member) end
end
if alive > 0 then return 0 end
redis.call('SET', KEYS[5], '1', 'PX', ARGV[2])
if redis.call('EXISTS', KEYS[3]) == 1 then
  local ttl = redis.call('PTTL', KEYS[3])
  if ttl < 0 or ttl > tonumber(ARGV[2]) then redis.call('PEXPIRE', KEYS[3], ARGV[2]) end
  local remaining = redis.call('PTTL', KEYS[3])
  redis.call('ZADD', KEYS[4], tonumber(ARGV[4]) + remaining, ARGV[3])
end
return 1
`;

/**
 * KEYS: 1 presence:lease, 2 presence:epoch. ARGV: 1 new visibility, 2 epoch TTL ms.
 * Changes the visibility stored in a live lease, keeping its TTL. Idempotent: the same value changes nothing.
 * Invisible to Online starts a NEW epoch (the caller may notify); Online to Invisible keeps the epoch.
 * Returns {exists, changed, epoch}.
 */
export const SET_VISIBILITY_SCRIPT = `
local lease = redis.call('GET', KEYS[1])
if not lease then return {0, 0, 0} end
local decoded = cjson.decode(lease)
if decoded.visibility == ARGV[1] then return {1, 0, decoded.epoch} end
if ARGV[1] == 'online' then
  decoded.epoch = redis.call('INCR', KEYS[2])
  redis.call('PEXPIRE', KEYS[2], ARGV[2])
end
decoded.visibility = ARGV[1]
redis.call('SET', KEYS[1], cjson.encode(decoded), 'KEEPTTL')
return {1, 1, decoded.epoch}
`;

/**
 * KEYS: 1 live set, 2 anonymous set, 3 presence:count. ARGV: 1 now ms, 2 count TTL ms.
 * Prunes expired members and caches the distinct count (AD-22). Returns the count.
 */
export const COUNT_SCRIPT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', ARGV[1])
local n = redis.call('ZCARD', KEYS[1]) + redis.call('ZCARD', KEYS[2])
-- OD-13 (owner, 2026-12-17): an Invisible REGISTERED user is not counted. Anonymous sessions, guests and visible users are.
local hidden = 0
for _, subject in ipairs(redis.call('ZRANGEBYSCORE', KEYS[1], '(' .. ARGV[1], '+inf')) do
  local lease = redis.call('GET', 'presence:lease:' .. subject)
  if lease then
    local decoded = cjson.decode(lease)
    if decoded.visibility == 'invisible' and not decoded.guest then hidden = hidden + 1 end
  end
end
n = n - hidden
redis.call('SET', KEYS[3], n, 'PX', ARGV[2])
return n
`;

/**
 * KEYS: 1 live set. ARGV: 1 now ms, 2 batch, 3 flap TTL ms.
 * The cleanup job: removes members whose lease no longer exists and marks them as recently offline
 * (the debounce window). Returns the removed subjects.
 */
export const SWEEP_SCRIPT = `
local removed = {}
local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
for _, subject in ipairs(due) do
  if redis.call('EXISTS', 'presence:lease:' .. subject) == 0 then
    redis.call('ZREM', KEYS[1], subject)
    redis.call('SET', 'presence:flap:' .. subject, '1', 'PX', ARGV[3])
    table.insert(removed, subject)
  else
    redis.call('ZADD', KEYS[1], tonumber(ARGV[1]) + redis.call('PTTL', 'presence:lease:' .. subject), subject)
  end
end
return removed
`;

/** KEYS: 1 presence:lease, 2 live set. ARGV: 1 subject. Removes the lease with no event (account withdrawal). */
export const WITHDRAW_SCRIPT = `
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
return 1
`;
