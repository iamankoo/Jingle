#!/usr/bin/env node
/**
 * Load and recovery exercise against the real application processes (closure step 8). Development environment only
 * (Codespaces/CI, after `npm run dev:deps` and `npm run dev:reset`); it starts the HTTP API, two Realtime Gateways and
 * the Background Workers itself, so it must not run beside `npm run dev`.
 *
 *   LOAD_USERS=300 node tools/load-and-recovery.mjs
 *
 * It drives registration, sockets, matching, cross-instance chat and notifications, then restarts Valkey, drains a
 * gateway and kills the workers while users are connected. It prints measurements and fails (exit 1) when a
 * correctness check fails. The numbers describe this host only; they are NOT a capacity claim.
 *
 * JINGLE_VALKEY_CONTAINER / JINGLE_POSTGRES_CONTAINER name the Compose containers.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';
import { loadLocalEnv, repoRoot } from './lib/env.mjs';

const USERS = Number(process.env.LOAD_USERS ?? 200);
const MESSAGES = 8; // per sender; the chat limit is 10 per 10 s
const ORIGIN = 'http://127.0.0.1:4173';
const API = 'http://127.0.0.1:3000';
const VALKEY = process.env.JINGLE_VALKEY_CONTAINER ?? 'jingle-local-valkey-1';
const POSTGRES = process.env.JINGLE_POSTGRES_CONTAINER ?? 'jingle-local-postgres-1';
const PASSWORD = `canary-password-${randomUUID()}`;
const CANARY = { chat: 'canary-chat-text', sdp: 'canary-sdp-body', ice: 'canary-ice-candidate' };

const { env } = loadLocalEnv();
Object.assign(env, {
  APP_ENV: 'development',
  PUBLIC_ORIGINS: ORIGIN,
  LOG_LEVEL: 'debug',
  LIMIT_AGE_PER_SOURCE_10MIN: '10000',
  LIMIT_GUEST_PER_SOURCE_HOUR: '10000',
  LIMIT_REGISTER_PER_SOURCE_HOUR: '10000',
});

const logs = [];
const failures = [];
const report = { host: {}, users: USERS };
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeoutMs, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() > deadline) return false;
    await sleep(stepMs);
  }
}
const stats = (xs) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const at = (q) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))]);
  return { n: s.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: Math.round(s.at(-1)) };
};
async function pool(items, size, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}
const sql = (query) =>
  execFileSync(
    'docker',
    ['exec', POSTGRES, 'psql', '-U', 'postgres', '-d', env.DATABASE_NAME ?? 'jingle', '-tAc', query],
    { encoding: 'utf8' },
  ).trim();

// ---------------------------------------------------------------- processes
const processes = {};
function start(name, role, over = {}) {
  const child = spawn(process.execPath, ['--import', 'tsx', `apps/server/src/roles/${role}/main.ts`], {
    cwd: repoRoot,
    env: { ...env, INSTANCE_ID: name, ...over },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  processes[name] = child;
  return child;
}
const ready = (port) =>
  until(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${port}/readyz`)).ok;
    } catch {
      return false;
    }
  }, 60_000);

/** Resident memory (MiB) and CPU seconds of one process, from /proc (Linux). */
function usage(name) {
  const pid = processes[name]?.pid;
  try {
    const rss = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024;
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    return { rssMiB: Math.round(rss), cpuS: (Number(fields[11]) + Number(fields[12])) / 100 };
  } catch {
    return null;
  }
}
const sample = () => Object.fromEntries(Object.keys(processes).map((n) => [n, usage(n)]));

// ---------------------------------------------------------------- a user
class User {
  jar = new Map();
  events = [];
  closeCodes = [];
  page = randomUUID();
  port = 3001;
  ws = null;
  beat = null;
  heartbeats = 0;
  acks = 0;

  async http(method, path, body) {
    const headers = { origin: ORIGIN, 'x-page-session': this.page };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf) headers['x-csrf-token'] = this.csrf;
    const res = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      this.jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    const data = await res.json().catch(() => ({}));
    if (data.csrfToken) this.csrf = data.csrfToken;
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}`);
    return data;
  }

  async register(i) {
    await this.http('POST', '/v1/session/age', { adult: true });
    this.username = `load${i}x${Date.now() % 100000}`;
    await this.http('POST', '/v1/account/register', {
      username: this.username,
      email: `load-${i}-${randomUUID()}@example.com`,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
    await this.http('PUT', '/v1/profile/visibility', { mode: 'online' });
  }

  connect(port = this.port) {
    this.port = port;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ps=${this.page}`, {
        origin: ORIGIN,
        headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      });
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.event === 'heartbeat.ack') this.acks += 1;
        else this.events.push({ ...m, at: performance.now() });
        if (m.event === 'chat.message') {
          this.send('chat.delivered', { callId: this.callId, clientMsgId: m.data.clientMsgId });
        }
        if (m.event === 'match.found') {
          // As the real client does: confirm at once, or the connect timeout ends the call.
          this.callId = m.data.callId;
          this.send('call.connected', { callId: this.callId, key: randomUUID() });
        }
        if (m.event === 'session.ready') resolve();
      });
      ws.on('close', (code) => {
        this.closeCodes.push(code);
        clearInterval(this.beat);
      });
      ws.on('error', reject);
      this.ws = ws;
      this.beat = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          this.heartbeats += 1;
          this.send('heartbeat');
        }
      }, 15_000);
    });
  }
  send(event, data) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data ? { event, data } : { event }));
  }
  of(event) {
    return this.events.filter((e) => e.event === event);
  }
  last(event) {
    return this.of(event).at(-1);
  }
  async close() {
    clearInterval(this.beat);
    if (this.ws && this.ws.readyState !== WebSocket.CLOSED) {
      const closed = new Promise((r) => this.ws.once('close', r));
      this.ws.close();
      await closed;
    }
  }
}

/** Queues these users and returns the pairs they were matched into, checking that nobody is matched twice. */
async function matchAll(users, label) {
  const before = new Map(users.map((u) => [u, u.of('match.found').length]));
  const joined = new Map();
  for (const u of users) {
    joined.set(u, performance.now());
    u.send('match.join', {});
  }
  const all = await until(() => users.every((u) => u.of('match.found').length > before.get(u)), 90_000);
  check(`${label}: every queued user is matched`, all || users.length % 2 === 1);
  const byCall = new Map();
  const waits = [];
  for (const u of users) {
    const found = u.of('match.found').slice(before.get(u));
    if (found.length === 0) continue;
    waits.push(found[0].at - joined.get(u));
    const { callId } = found[0].data;
    byCall.set(callId, [...(byCall.get(callId) ?? []), u]);
    if (found.length > 1) failures.push(`${label}: a user was matched twice`);
  }
  const pairs = [...byCall.values()];
  check(
    `${label}: every call has exactly two participants`,
    pairs.every((p) => p.length === 2),
    `${pairs.length} calls`,
  );
  return { pairs, waits };
}

async function activate(pairs) {
  return until(() => pairs.every((p) => p.every((u) => u.of('call.active').length > 0)), 60_000);
}

/** Each first participant sends `count` messages; returns delivery latencies and the number lost. */
async function chat(pairs, count, label) {
  const sent = new Map();
  const latencies = [];
  const t0 = performance.now();
  for (let i = 0; i < count; i += 1) {
    for (const [a] of pairs) {
      const id = randomUUID();
      sent.set(id, { a, at: performance.now() });
      a.send('chat.send', { callId: a.callId, clientMsgId: id, text: `${CANARY.chat} ${label} ${i}` });
    }
    await sleep(400);
  }
  const got = () =>
    pairs.reduce((n, [a]) => n + a.of('chat.delivered').filter((e) => sent.has(e.data.clientMsgId)).length, 0);
  await until(() => got() >= sent.size, 20_000);
  for (const [a] of pairs) {
    for (const e of a.of('chat.delivered')) {
      const s = sent.get(e.data.clientMsgId);
      if (s) latencies.push(e.at - s.at);
    }
  }
  const seconds = (performance.now() - t0) / 1000;
  return {
    sent: sent.size,
    delivered: latencies.length,
    perSecond: Math.round(sent.size / seconds),
    latencyMs: stats(latencies),
  };
}

// ---------------------------------------------------------------- the exercise
async function main() {
  report.host = {
    cpus: Number(execFileSync('nproc', { encoding: 'utf8' })),
    memoryGiB: Math.round(Number(/MemTotal:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))[1]) / 1048576),
    databasePoolMax: env.DATABASE_POOL_MAX ?? 'default (5)',
  };
  const startedAt = performance.now();
  start('api', 'http-api');
  start('gw-a', 'realtime-gateway');
  start('gw-b', 'realtime-gateway', { REALTIME_GATEWAY_PORT: '3011', REALTIME_GATEWAY_OPS_PORT: '9111' });
  start('workers', 'workers');
  check(
    'all roles become ready',
    (await ready(9100)) && (await ready(9101)) && (await ready(9111)) && (await ready(9102)),
  );
  report.idle = sample();

  const users = Array.from({ length: USERS }, () => new User());
  let t = performance.now();
  await pool(users, 8, (u, i) => u.register(i));
  report.registrationsPerSecond = Math.round(USERS / ((performance.now() - t) / 1000));

  t = performance.now();
  const connectTimes = [];
  await pool(users, 25, async (u, i) => {
    const s = performance.now();
    await u.connect(i % 2 === 0 ? 3001 : 3011);
    connectTimes.push(performance.now() - s);
  });
  report.connect = { seconds: Math.round((performance.now() - t) / 100) / 10, latencyMs: stats(connectTimes) };
  report.connected = sample();
  const counted = () => users[0].last('presence.count')?.data?.count;
  check(
    'the online count reaches every identity on both gateways',
    await until(() => counted() === USERS, 30_000),
    `${counted()}`,
  );

  // --- matching
  const lone = users.at(-1);
  const rest = users.slice(0, USERS - 2 - ((USERS - 2) % 2));
  const spare = users.at(-2);
  const first = await matchAll(rest, 'matching');
  report.joinToMatchMs = stats(first.waits);
  check('calls become active', await activate(first.pairs));
  const cross = first.pairs.filter(([a, b]) => a.port !== b.port).length;

  // --- signaling with canary bodies, and chat across the two instances
  for (const [a, b] of first.pairs) {
    const [offerer, answerer] = a.last('match.found').data.role === 'offerer' ? [a, b] : [b, a];
    offerer.send('signal.offer', { callId: a.callId, sdp: `v=0 ${CANARY.sdp}` });
    answerer.send('signal.ice_candidate', {
      callId: a.callId,
      candidate: { candidate: `candidate:${CANARY.ice}`, sdpMid: '0', sdpMLineIndex: 0 },
    });
  }
  report.chat = { ...(await chat(first.pairs, MESSAGES, 'load')), callsAcrossInstances: cross };
  check(
    'chat: every message is confirmed delivered',
    report.chat.delivered === report.chat.sent,
    `${report.chat.delivered}/${report.chat.sent}`,
  );
  report.afterChat = sample();

  // --- saved-user notification fan-out: end some calls, save the partner, the partner returns
  const watchersCount = Math.min(50, first.pairs.length);
  const watched = first.pairs.slice(0, watchersCount);
  for (const [a] of watched) a.send('call.end');
  await until(() => watched.every((p) => p.every((u) => u.of('call.ended').length > 0)), 30_000);
  await pool(watched, 8, async ([a]) => {
    const ref = a.last('call.ended').data.recent?.ref;
    const saved = await a.http('POST', '/v1/saved', { ref });
    await a.http('PUT', '/v1/profile/notifications', { savedUserOnline: true });
    const list = await a.http('GET', '/v1/saved');
    const entry = saved.ref ?? list.items?.[0]?.ref ?? list.saved?.[0]?.ref;
    await a.http('PUT', `/v1/saved/${entry}/notify`, { on: true });
  });
  // A fresh store means a fresh deployment: notifications stay quiet for 30 s, so wait that out first.
  await sleep(Math.max(0, 40_000 - (performance.now() - startedAt)));
  const targets = watched.map(([, b]) => b);
  await Promise.all(targets.map((b) => b.close()));
  await sleep(17_000); // past the reconnect grace and debounce, so that returning is a new online epoch
  const returnedAt = new Map();
  await pool(targets, 25, async (b) => {
    returnedAt.set(b, performance.now());
    await b.connect();
  });
  await until(() => watched.every(([a]) => a.of('notification.saved_user_online').length > 0), 30_000);
  await sleep(3000);
  const delays = watched.flatMap(([a, b]) =>
    a.of('notification.saved_user_online').map((n) => n.at - returnedAt.get(b)),
  );
  report.notifications = { expected: watchersCount, received: delays.length, latencyMs: stats(delays) };
  check(
    'notifications: exactly one per watcher',
    watched.every(([a]) => a.of('notification.saved_user_online').length === 1),
    `${delays.length}/${watchersCount}`,
  );
  const leaked = watched
    .flatMap(([a]) => a.of('notification.saved_user_online'))
    .filter((n) => Object.keys(n.data).sort().join() !== 'id,ref,username');
  check('notifications carry only id, reference and username', leaked.length === 0);

  // --- idle heartbeats
  const beatsBefore = users.reduce((n, u) => n + u.heartbeats, 0);
  const acksBefore = users.reduce((n, u) => n + u.acks, 0);
  const s0 = sample();
  await sleep(60_000);
  await sleep(1000);
  const s1 = sample();
  report.heartbeatSoak = {
    seconds: 61,
    sent: users.reduce((n, u) => n + u.heartbeats, 0) - beatsBefore,
    acknowledged: users.reduce((n, u) => n + u.acks, 0) - acksBefore,
    cpuPercent: Object.fromEntries(
      Object.keys(s1).map((n) => [n, Math.round(((s1[n].cpuS - s0[n].cpuS) / 61) * 1000) / 10]),
    ),
  };
  check('heartbeats are acknowledged', report.heartbeatSoak.acknowledged >= report.heartbeatSoak.sent * 0.99);
  check(
    'no connection dropped during the soak',
    users.every((u) => u.ws.readyState === WebSocket.OPEN),
  );

  // --- connection churn, for memory growth
  const churn = [];
  const idle = targets;
  for (let round = 0; round < 5; round += 1) {
    await Promise.all(idle.map((u) => u.close()));
    await pool(idle, 25, (u) => u.connect());
    churn.push({ 'gw-a': usage('gw-a').rssMiB, 'gw-b': usage('gw-b').rssMiB });
  }
  report.churnRssMiB = churn;

  // --- a real Valkey restart with active calls and a waiting searcher
  const live = first.pairs.slice(watchersCount);
  lone.send('match.join', {});
  check('a lone searcher is queued before the restart', await until(() => lone.of('match.queued').length > 0, 15_000));
  const notificationsBefore = users.reduce((n, u) => n + u.of('notification.saved_user_online').length, 0);
  const resyncBefore = users.reduce((n, u) => n + u.of('session.resync').length, 0);
  const matchesBefore = sql('SELECT count(*) FROM matching.matches');
  // The worst case, made certain: every liveness deadline is due, and the gateways cannot rebuild presence for a while,
  // so the workers look at an empty store. Nothing may be ended or removed for that.
  sql(
    'UPDATE matching.matches SET liveness_deadline_at = now(); UPDATE matching.match_searches SET liveness_deadline_at = now()',
  );
  for (const name of ['gw-a', 'gw-b']) processes[name].kill('SIGSTOP');
  execFileSync('docker', ['restart', VALKEY], { stdio: 'ignore' });
  await sleep(12_000);
  for (const name of ['gw-a', 'gw-b']) processes[name].kill('SIGCONT');
  t = performance.now();
  const resynced = await until(
    () => users.reduce((n, u) => n + u.of('session.resync').length, 0) - resyncBefore >= USERS * 0.99,
    90_000,
  );
  report.valkeyRestart = { secondsToResync: Math.round((performance.now() - t) / 100) / 10 };
  check(
    'after the Valkey restart every client is told to resync',
    resynced,
    `${users.reduce((n, u) => n + u.of('session.resync').length, 0) - resyncBefore}/${USERS}`,
  );
  check(
    'roles are ready again',
    (await ready(9100)) && (await ready(9101)) && (await ready(9111)) && (await ready(9102)),
  );
  check(
    'sockets survived the restart',
    users.every((u) => u.ws.readyState === WebSocket.OPEN),
  );
  check(
    'calls in PostgreSQL are untouched',
    sql('SELECT count(*) FROM matching.matches') === matchesBefore,
    matchesBefore,
  );
  check('the online count is rebuilt', await until(() => counted() === USERS, 45_000), `${counted()}`);
  report.valkeyRestart.chat = await chat(live, 2, 'after-restart');
  check(
    'chat on calls that were active works again',
    report.valkeyRestart.chat.delivered === report.valkeyRestart.chat.sent,
    `${report.valkeyRestart.chat.delivered}/${report.valkeyRestart.chat.sent}`,
  );
  spare.send('match.join', {});
  check(
    'the queued searcher was rebuilt from PostgreSQL and matches a newcomer',
    await until(() => lone.of('match.found').length > 0 && spare.of('match.found').length > 0, 90_000),
  );
  check('they were matched with each other', lone.callId !== undefined && lone.callId === spare.callId);
  await sleep(3000);
  check(
    'no notification burst after the restart',
    users.reduce((n, u) => n + u.of('notification.saved_user_online').length, 0) === notificationsBefore,
  );
  check(
    'no search or call was lost or duplicated',
    sql(
      'SELECT count(*) FROM (SELECT user_id FROM matching.match_reservations GROUP BY user_id HAVING count(*) > 1) d',
    ) === '0',
  );

  // --- drain one gateway
  const onB = users.filter((u) => u.port === 3011);
  t = performance.now();
  processes['gw-b'].kill('SIGTERM');
  check(
    'a drained gateway closes its sockets with 1012',
    await until(() => onB.every((u) => u.closeCodes.at(-1) === 1012), 30_000),
    `${onB.filter((u) => u.closeCodes.at(-1) === 1012).length}/${onB.length}`,
  );
  await pool(onB, 25, (u) => u.connect(3001));
  report.drain = { connections: onB.length, secondsToReconnectAll: Math.round((performance.now() - t) / 100) / 10 };
  delete processes['gw-b'];
  report.drain.chat = await chat(live, 1, 'after-drain');
  check(
    'calls continue after the drain',
    report.drain.chat.delivered === report.drain.chat.sent,
    `${report.drain.chat.delivered}/${report.drain.chat.sent}`,
  );

  // --- kill the workers while events are being written
  processes.workers.kill('SIGKILL');
  const toggles = users.slice(0, 40);
  await pool(toggles, 8, (u) => u.http('PUT', '/v1/profile/visibility', { mode: 'invisible' }));
  const pending = Number(sql("SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'"));
  check('events wait in PostgreSQL while no worker runs', pending >= 40, `${pending} pending`);
  t = performance.now();
  start('workers', 'workers');
  const drained = await until(
    () => sql("SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'") === '0',
    90_000,
    500,
  );
  report.workerRestart = { pendingAtRestart: pending, secondsToDrain: Math.round((performance.now() - t) / 100) / 10 };
  check('a restarted worker processes every event', drained);
  check('no event is dead', sql("SELECT count(*) FROM platform.outbox_events WHERE status = 'dead'") === '0');
  check(
    'no consumer took effect twice',
    sql(
      'SELECT count(*) FROM (SELECT consumer_name, event_id FROM platform.consumed_events GROUP BY 1, 2 HAVING count(*) > 1) d',
    ) === '0',
  );
  report.end = sample();

  // --- what reached the logs
  const text = logs.join('');
  const secretsSeen = Object.entries({
    password: PASSWORD,
    'chat text': CANARY.chat,
    SDP: CANARY.sdp,
    'ICE candidate': CANARY.ice,
    'session cookie': users[0].jar.get('jm_sid'),
    'CSRF token': users[0].csrf,
    'ARIL ID': 'ARIL-',
    email: '@example.com',
  }).filter(([, value]) => value && text.includes(value));
  check(
    'logs contain no password, token, chat text, SDP, candidate, ARIL ID or email',
    secretsSeen.length === 0,
    secretsSeen.map(([k]) => k).join(', '),
  );
  report.logLines = text.split('\n').length;
  report.errorsLogged = text.split('\n').filter((l) => /"level":(50|60|"error"|"fatal")/.test(l)).length;

  await Promise.all(users.map((u) => u.close()));
}

try {
  await main();
} catch (error) {
  failures.push(`the exercise stopped: ${error.message}`);
  console.error(error);
  console.error(logs.join('').split('\n').slice(-30).join('\n'));
} finally {
  for (const child of Object.values(processes)) child.kill('SIGTERM');
  console.log(`REPORT ${JSON.stringify(report)}`);
  console.log(failures.length === 0 ? 'ALL CHECKS PASSED' : `FAILED: ${failures.join('; ')}`);
  setTimeout(() => process.exit(failures.length === 0 ? 0 : 1), 3000);
}
