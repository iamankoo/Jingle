# Jingle Mingle — Valkey Design (G3)

> **Status: G3 APPROVED by the owner (2026-12-11), with the mandatory review corrections incorporated** ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)). Part of the G3 document set described in [database-design.md](database-design.md).
>
> Valkey holds **temporary, performance-oriented state only**. It is never the permanent source of truth (owner decision, G2 and G3). Every key in this document is either a cache of PostgreSQL or real-time state whose loss is recoverable (section 9).
>
> Labels: **[provisional]** depends on an open decision or owner approval; **[proposal]** was approved with G3 ([database-decisions.md §5](database-decisions.md#5-approved-proposals)); **[correction]** comes from the mandatory G3 review corrections; **[verify]** must be checked against current Valkey or provider documentation; **[estimate]** is a planning figure. All TTL values are **[provisional]** starting points to be tuned in Phases 5–7 and approved as configuration.

## Contents

1. [Role and principles](#1-role-and-principles)
2. [Deployment and configuration](#2-deployment-and-configuration)
3. [Key namespace conventions](#3-key-namespace-conventions)
4. [Key catalogue by group](#4-key-catalogue-by-group)
5. [Atomic operations](#5-atomic-operations)
6. [Match queue and reservation coordination](#6-match-queue-and-reservation-coordination)
7. [Presence and connection lifecycle](#7-presence-and-connection-lifecycle)
8. [Chat and call cleanup](#8-chat-and-call-cleanup)
9. [Restart and recovery](#9-restart-and-recovery)
10. [Security and privacy](#10-security-and-privacy)
11. [Capacity](#11-capacity)

---

## 1. Role and principles

1. **Never authoritative for correctness.** Reservations, eligibility (blocks, sanctions, account state), sessions of registered users and all permanent records are decided in PostgreSQL ([database-design.md §2](database-design.md#2-store-responsibilities)). Valkey may answer "probably" questions quickly; PostgreSQL answers "definitely".
2. **Every key has an explicit TTL**, with the exceptions documented in section 4.11: the store-epoch marker has none, and set members cannot expire individually, so periodic cleanup removes them.
3. **Every write that must be atomic is one command, one `MULTI`/`EXEC` block, or one server-side script** (section 5).
4. **Every key has one owning module.** Only that module writes it.
5. **Loss of any key is survivable.** Section 9 lists the recovery for each group.
6. **Session-scoped chat and call keys are deleted when the call ends**, with the TTL as a backstop.

## 2. Deployment and configuration

| Setting | Proposal | Why |
|---|---|---|
| Topology | One Valkey instance (no cluster) at the initial target [estimate] | Small dataset; multi-key scripts stay simple |
| Persistence (RDB/AOF) | **Off** [proposal, DBD-43] | Nothing in Valkey needs to survive a restart, and chat text then never reaches disk. If the chosen provider forces persistence [verify, OD-41], the chat retention guarantee depends on its snapshot retention, and the owner must accept that. |
| Eviction policy | `noeviction` [proposal, DBD-43] | Silent eviction of rate-limit, lease or reservation-hint keys would cause wrong behaviour. Memory alarms fire well before the limit. |
| Access control | A dedicated application ACL user, restricted to the key patterns in this document and denied administrative commands (`FLUSHALL`, `FLUSHDB`, `KEYS`, `CONFIG`, `DEBUG`) [verify ACL syntax] | Least privilege |
| Transport | TLS if the provider offers it, or a private network [verify, OD-41] | Session-token hashes and user identifiers travel to Valkey |
| Pub/Sub | Used for transient fan-out to gateway instances (section 4.10) | Not a durable bus; durability comes from the PostgreSQL outbox |
| EdgeFlow | Uses no Valkey or Redis ([techstack.md](techstack.md) §5A) | Unchanged |

**Future clustering:** if Valkey is ever clustered, keys that a script touches together must share a hash slot. Key formats keep the identifier that groups them (match ID, user ID) in one place so that a hash tag can be added then. Placeholders below use `<angle brackets>`, because curly braces are reserved for hash tags.

## 3. Key namespace conventions

- Format: `<group>:<subgroup>:<identifier>[:<qualifier>]`, lowercase, colon-separated.
- `<userId>` is the internal `identity.users.user_id`. ARIL IDs are never used in key names, and no key or value is ever sent to a client (AD-04).
- `<tokenHash>` is the lowercase hexadecimal SHA-256 of a session token. Raw tokens are never stored.
- `<matchId>` and `<searchId>` are the PostgreSQL UUIDs.
- `<subjectHash>` is a keyed hash (HMAC-SHA-256 with a rotating secret, truncated) of a value that must not appear in clear, such as an IP address or a free-text keyword [proposal, DBD-54].
- Values are compact JSON strings or hash fields. Timestamps are Unix epoch milliseconds.

## 4. Key catalogue by group

For each key: data structure, contents, TTL, owning module, and what happens if it is lost. The nine key groups are the owner-approved groups; section 4.10 adds Pub/Sub channel names, which are not keys.

### 4.1 `presence:*`

Owner: Presence. Writer: the Realtime Gateway on Presence's behalf.

| Key | Type | Contents | TTL | If lost |
|---|---|---|---|---|
| `presence:lease:<userId>` | String (JSON) | `{epoch, visibility, since}` | Lease TTL [provisional: 45 s], refreshed by heartbeats with `SET … XX PX` | Treated as offline until the next heartbeat recreates it |
| `presence:epoch:<userId>` | String (integer) | The online epoch counter for notification de-duplication | 24 h, refreshed when incremented | Epoch restarts; the notification suppression window covers the burst |
| `presence:live` | Sorted set | Member `<userId>`, score = lease expiry time | Key: 2 × the lease TTL, refreshed by every `lease_acquire`. **Members have no individual TTL** (exception, section 4.11): expired members are removed by `ZREMRANGEBYSCORE` before every count and by the presence cleanup job. | Recounted from heartbeats |
| `presence:anon` | Sorted set | Member = anonymous session hash, score = expiry. Exists only if OD-13 counts anonymous sessions. [provisional] | As above | As above |
| `presence:count` | String (integer) | Cached online counter (AD-22) | 2 × the broadcast interval | Recomputed |

- The online counter is `ZCARD` after removing expired members, so it counts **distinct** identities (AD-22). Invisible users hold a lease and are counted (OD-13 interim), but no individual presence event is ever emitted for them (AD-14).
- The development placeholder value (100) is never written here; it exists only in non-production configuration (AD-22).

### 4.2 `session:*`

Owner: Identity & Access.

| Key | Type | Contents | TTL | If lost |
|---|---|---|---|---|
| `session:anon:<tokenHash>` | Hash | `age_confirmed_at`, `created_at` | Anonymous session idle TTL [provisional] | **The only copy.** The user repeats the age gate (accepted in [authentication.md](system-design/authentication.md) §10). |
| `session:guest:<tokenHash>` | Hash | `guest_session_id`, `user_id`, `username`, `expires_at`, guest preferences (enhancement, last-used matchmaking preferences) | Until the guest session's `expires_at` | Rebuilt from `identity.guest_sessions` on the next request; guest preferences are lost (temporary by design) |
| `session:reg:<tokenHash>` | Hash | `session_id`, `user_id`, `age_confirmed_at`, `idle_expires_at`, `absolute_expires_at`, `row_version` | Short cache TTL [provisional: 5 min], never beyond the session expiry | Cache miss reads `identity.sessions` |
| `session:admin:<tokenHash>` | Hash | `admin_id`, `role`, `created_at`, `reauth_at` | Short staff-session TTL [provisional, OD-18] | **The only copy** [proposal, DBD-38]. Staff log in again. |
| `session:page:<pageSessionId>` | Hash | `user_id`, `created_at` | Page-session TTL [provisional], refreshed while the WebSocket is connected | Recent-entry references stop resolving (the list itself is in client memory) |
| `session:page:<pageSessionId>:recent` | Hash | Field = recent-entry reference (random), value = peer `user_id` | Same as its page session | As above |
| `session:pages:<userId>` | Set | The user's live page-session IDs | Longest page-session TTL | Logout cannot find stale page sessions; they expire by TTL |

- **Phase 3 implementation notes:** session values are stored as JSON strings (not Valkey hashes); keys use `<tokenHash>` = lowercase hex SHA-256 and the kinds `anon`, `guest`, `reg`. Viewer-bound opaque references use `session:ref:<scope>:<sha256hex>`. Abuse limits use `rate_limit:*` keys named by HMAC-keyed hashes (DBD-54), never by raw addresses or e-mails. The page-session keys above are not implemented yet (Phase 5).
- **Revocation:** a revoked or rotated session's cache key is deleted after the PostgreSQL commit and `session.revoked` is published. If the delete fails, the cache TTL bounds the window, and the outbox event retries it. Sensitive operations (deletion, staff actions) always re-read PostgreSQL.
- **Recent-entry references (AD-15):** issued only for calls that reached `active`, bound to `(viewer, page session)`. Logout or account switch deletes every `session:page:*` key listed in `session:pages:<userId>`.
- Guests' preferences live only here, never in PostgreSQL ([postgresql-schema.md §2.5](postgresql-schema.md#25-identityguest_sessions)).

### 4.3 `connection:*`

Owner: Realtime Gateway.

| Key | Type | Contents | TTL | If lost |
|---|---|---|---|---|
| `connection:<connectionId>` | Hash | `user_id` (if any), `session_kind`, `gateway_instance`, `page_session_id`, `opened_at` | Connection TTL [provisional: 60 s], refreshed by heartbeats | The gateway re-registers it on the next heartbeat |
| `connection:by-user:<userId>` | Set | The user's connection IDs | Connection TTL, refreshed with each heartbeat. Members whose `connection:<id>` key is gone are removed on read and by the presence cleanup job (section 4.11). | Rebuilt by heartbeats |
| `connection:gateway:<instanceId>` | String | Gateway instance heartbeat | [provisional: 30 s] | The instance is treated as gone; its connections expire |
| `connection:grace:<userId>` | String | Set when the user's last connection drops | Disconnect grace period [provisional] | Grace ends early; the liveness sweep acts later |
| `connection:store-epoch` | String | A random value written once when the store is empty | **None** | Its absence or change **is** the reset signal (section 9) |

### 4.4 `match:queue:*`

Owner: Matchmaking. **The authoritative queue is `matching.match_searches` in PostgreSQL.** These keys are its candidate indexes.

| Key | Type | Contents | TTL | If lost |
|---|---|---|---|---|
| `match:queue:entry:<searchId>` | Hash | `user_id`, `row_version`, `stage`, `enqueued_at`, normalized keywords (hashed), languages, geography, gender preference, own attributes if any | Search liveness TTL [provisional: 2 min], refreshed with the PostgreSQL liveness deadline | Rebuilt from `match_searches.preferences` |
| `match:queue:by-wait` | Sorted set | Member `<searchId>`, score `enqueued_at` | Key: search liveness TTL, refreshed by every `queue_add`. Members are removed with the entry and by the queue reconciliation (section 4.11). | Rebuilt |
| `match:queue:idx:kw:<subjectHash>` | Set | Search IDs with that keyword | Refreshed on add; expires when unused [provisional: 10 min] | Rebuilt |
| `match:queue:idx:lang:<code>` | Set | Search IDs speaking or wanting that language | As above | Rebuilt |
| `match:queue:idx:country:<code>` | Set | Search IDs in that country | As above | Rebuilt |
| `match:queue:idx:continent:<code>` | Set | Search IDs in that continent | As above | Rebuilt |
| `match:queue:gender-window:<userId>` | List | Last N partners' genders (`f`, `m`, `u`), trimmed with `LTRIM` | [provisional: 24 h]. **Never stored in PostgreSQL**, so it is not match history. N and the window are OD-06; the gender source is OD-04. | Window starts empty; ranking follows the targets |
| `match:queue:cooldown:<pairKey>` | String | Present while two users must not be rematched | The rematch cooldown (OD-06) | A recent pair may rematch once (DBD-33) |
| `match:queue:worker-lease:<shard>` | String | Worker instance ID | [provisional: 10 s], renewed | Another worker takes the shard; only efficiency is affected (AD-23) |
| `match:queue:rebuilt-at` | String | Time of the last rebuild from PostgreSQL | 24 h | A rebuild is triggered |

- `<pairKey>` is `<lowUserId>:<highUserId>`.
- Index sets cannot expire members individually. Members are removed when an entry ends, and a periodic reconciliation removes members whose `match:queue:entry:*` key no longer exists.

### 4.5 `match:reservation:*`

Owner: Call Orchestrator. **Hints only. PostgreSQL's `match_reservations` decides.**

| Key | Type | Contents | TTL | If lost |
|---|---|---|---|---|
| `match:reservation:user:<userId>` | String | The `match_id` the user is reserved or in a call for | Until the connect deadline, then refreshed while the call is active [provisional] | Availability checks fall through to PostgreSQL |
| `match:reservation:attempt:<pairKey>` | String (`SET NX PX`) | Worker ID attempting this pair | [provisional: 2 s] | Two workers may attempt the same pair; one PostgreSQL transaction fails harmlessly |

### 4.6 `call:active:*`

Owner: Call Orchestrator.

| Key | Type | Contents | TTL | If lost |
|---|---|---|---|---|
| `call:active:<matchId>` | Hash | `state`, the two `user_id`s, each participant's `participant_ref`, `connect_deadline_at`, `row_version` | Connect deadline while `connecting`; then refreshed while active [provisional: 2 min] | Rebuilt from `matching.matches` and `match_reservations` on the next signaling or chat message (cache miss) |
| `call:ended:<matchId>:<userId>` | String (JSON) | `reason`, the page session that owned that side, and the Recent Users reference and username if one was issued | 10 minutes | A missed `call.ended` is not recovered after a reconnect |

- Used to authorize every signaling and chat message without a PostgreSQL round trip (AD-09). A miss reads PostgreSQL. If PostgreSQL has no match, the message is rejected and the stale key is deleted. **Fail closed.**
- **Signaling is never stored**: SDP and ICE messages are relayed through Pub/Sub only (section 4.10).
- TURN credentials are derived per call (AD-11) and are not stored in Valkey [verify the TURN credential mechanism in Phase 7].

### 4.7 `chat:session:*`

Owner: Chat. **No chat history and no evidence buffer** (owner decision; the earlier evidence buffer of OD-09 is not built).

| Key | Type | Contents | TTL | If lost |
|---|---|---|---|---|
| `chat:session:<matchId>:seq` | String (integer) | Per-call message sequence for one shared order | Refreshed on each message [provisional: 10 min]; deleted at call end | Sequence restarts; ordering inside that call may reset |
| `chat:session:<matchId>:dedup` | Set | `<senderSlot>:<clientMsgId>` of recent messages, bounded | As above | A retried message may be delivered twice |
| `chat:session:<matchId>:pending:<userId>` | List | Messages accepted for `<userId>` but not yet delivered because that user is in their disconnect grace. **The only place chat text touches Valkey.** Bounded with `LTRIM`. | The disconnect grace period | The sender's messages are marked failed |

- Typing indicators are never stored.
- **All three keys are deleted at call end** (section 8).

**As built (closure step 6, 2026-12-18):** there is no pending list, so no message text reaches Valkey. The keys are `chat:seq:<callId>` and, per message, `chat:dedup:`, `chat:slot:` and `chat:delivered:<callId>:<sender>:<clientMsgId>` (ID markers that expire by TTL: relay count, one relay per 2 s, confirmed by the recipient). The sender's client retransmits until it is confirmed.

### 4.8 `rate_limit:*`

Owner: the module that owns each limited operation.

| Key | Type | Contents | TTL |
|---|---|---|---|
| `rate_limit:<policy>:<subjectKind>:<subject>` | Hash (token bucket: `tokens`, `updated_at`) or String (fixed-window counter) | The limiter state | The policy window [provisional] |

| Policy (examples) | Subject kinds | Purpose |
|---|---|---|
| `login`, `register`, `guest_create` | account, source | Brute force and enumeration (OD-21) |
| `match_join` | user, connection | Join/cancel cycling |
| `chat_send` | user per call | Chat limits (OD-09) |
| `signal` | connection | Signaling flood |
| `request_send`, `request_pair`, `request_decline_cooldown` | user, pair | Connection-request limits (OD-16) |
| `report_submit` | user | Report flooding |

- `<subject>` is a user ID, a connection ID, a pair key, or a `<subjectHash>` for source IP addresses. **Raw IP addresses are never stored** [proposal, DBD-54].
- **If Valkey is unavailable [correction, DBD-67; replaces DBD-44]:** a per-instance limiter is **not** a global protection, because each instance counts only its own traffic, so N instances allow N times the limit. It never replaces the shared limit. Behaviour per class:

| Class | Operations | Behaviour while Valkey is unavailable |
|---|---|---|
| Abuse-sensitive, with no durable record to count | `login`, `register`, `guest_create`, staff login, any source-based policy on unauthenticated endpoints | **Fail closed:** refused with a retryable error (HTTP 503 with `Retry-After`). No attempt is processed without a global limit. |
| Writes that leave durable rows | `report_submit`, `request_send`, `request_pair` | Limited **globally from PostgreSQL**: the user's own rows in the window are counted with the existing indexes (reports by reporter, connection requests by requester), inside the write transaction under the user's participation lock |
| Real-time operations | `match_join`, `chat_send`, `signal` | Refused: they depend on Valkey queues, routing and shared limits |
| Safety and exit actions | Logout, end call, block, deletion request | Always allowed for an authenticated user: they reduce risk, are idempotent and act only on the user's own data |
| Other authenticated operations | Reads; profile and preference edits; saved users | Reads continue. Writes fail closed with a retryable error. |

- A per-instance limiter always runs **in addition** to the shared limit, as a local flood guard. It is never presented or monitored as a global limit.
- Fail-closed responses are counted and alerted (Alertmanager), so an outage that blocks logins is visible.

### 4.9 `notification:*`

Owner: Notifications.

| Key | Type | Contents | TTL | If lost |
|---|---|---|---|---|
| `notification:dedup:<watcherId>:<targetId>:<epoch>` | String (`SET NX`) | Marks one online notification as sent | [provisional: 1 h] | Covered by the suppression window |
| `notification:cooldown:<watcherId>:<targetId>` | String | Per-pair cooldown against flapping | [provisional: 10 min] | One extra notification is possible |
| `notification:suppress-until` | String | End of the post-reset suppression window | Window length [provisional: 5 min] | Recreated when a reset is detected |

- Eligibility (Online visibility, no block, both accounts active, opted in) is re-checked **at dispatch** against caches, with a PostgreSQL fallback ([presence-and-notifications.md](system-design/presence-and-notifications.md) §8).
- No notification content is stored.

### 4.10 Pub/Sub channels (not keys)

| Channel | Published by | Subscribed by | Carries |
|---|---|---|---|
| `bus:deliver:user:<userId>` | Modules (after commit) | The gateway instances holding that user's connections | Client deliveries: `match.found`, `call.ended`, `request.received`, `notification.saved_user_online`, `session.revoked` |
| `bus:deliver:conn:<connectionId>` | Modules | The gateway holding that connection | Connection-addressed deliveries, including relayed signaling and chat |
| `bus:wake:outbox` | Modules (after commit) | Outbox dispatchers | A wake-up hint; dispatchers also poll |
| `bus:broadcast:count` | Presence | All gateways | The online counter |

Pub/Sub is **fire-and-forget**: a message published while no subscriber listens is lost. That is acceptable only because every delivery is either repeated by a durable mechanism (outbox, sweeps) or recoverable by the client (`session.resync`, connect timeout) [proposal, DBD-41].

### 4.11 TTL exceptions and periodic cleanup [correction, DBD-61]

Every key not listed here has an explicit TTL. These are the only exceptions:

| Key | Exception | Bound and cleanup |
|---|---|---|
| `connection:store-epoch` | No TTL on the key | It must survive to detect a reset (section 9). One small random value; it contains no user data. |
| `presence:live`, `presence:anon` | Members cannot expire individually | The key has a TTL of 2 × the lease TTL, refreshed by every lease write, so an idle set disappears. `ZREMRANGEBYSCORE <key> -inf <now>` removes expired members before every count. The **presence cleanup job** runs the same command every [provisional: 15 s] even when nobody counts, so a stale member lasts at most one job interval after its lease expired. |
| `connection:by-user:<userId>` | Members cannot expire individually | The key TTL is refreshed with heartbeats. Members whose `connection:<id>` key is missing are removed on every read and by the presence cleanup job. |
| `match:queue:by-wait`, `match:queue:idx:*` | Members cannot expire individually | `queue_remove` removes members with their entry. The queue reconciliation job [provisional: every 60 s] removes members whose `match:queue:entry:*` key is missing. |
| `session:pages:<userId>` | Members cannot expire individually | Members whose `session:page:*` key is missing are removed on read and at logout. The key itself expires with the longest page session. |

- The cleanup jobs run as Background Workers, are idempotent, and use only commands that the application ACL allows (never `KEYS`).
- Each job reports how many stale members it removed. A steady non-zero rate means a normal removal path is failing, and it is alerted.

## 5. Atomic operations

Server-side scripts run atomically in Valkey [verify script and function support in the chosen Valkey version and provider]. The proposed scripts:

| Script | Keys | Effect, all-or-nothing |
|---|---|---|
| `lease_acquire` | `presence:lease:<u>`, `presence:epoch:<u>`, `presence:live` | Create or refresh the lease; on creation increment the epoch and report "new epoch"; update the live set |
| `queue_add` | `match:queue:entry:<s>`, `match:queue:by-wait`, the index sets | Write the entry and add it to every index |
| `queue_remove` | The same keys | Remove the entry from every index and delete it |
| `token_bucket` | `rate_limit:*` | Refill, test and consume in one step |
| `chat_accept` | `chat:session:<m>:seq`, `…:dedup` | Reject a duplicate `clientMsgId`; otherwise assign the next sequence number |
| `notify_once` | `notification:dedup:*`, `notification:cooldown:*` | Succeed only if neither key exists, then set both |
| `call_end_cleanup` | `call:active:<m>`, `chat:session:<m>:*`, `match:reservation:user:<a>`, `match:reservation:user:<b>` | Delete every transient key of the call |

Single commands cover the rest: `SET NX PX` for leases and attempt markers, `INCR` for counters, `DEL` for revocation.

**Not atomic across stores:** no operation spans PostgreSQL and Valkey atomically. The order is always **PostgreSQL commit first, then Valkey**, with repair by sweeps, outbox consumers and cache misses ([database-design.md §4](database-design.md#4-data-ownership-and-consistency-rules)).

## 6. Match queue and reservation coordination

```mermaid
sequenceDiagram
    participant C as Client
    participant G as Realtime Gateway
    participant PG as PostgreSQL
    participant V as Valkey
    participant W as Matchmaking Worker
    C->>G: match.join with preferences
    G->>PG: Admission transaction, insert match_searches
    G->>V: queue_add script
    G-->>C: match.queued
    loop Each worker pass
        W->>V: Take a shard lease, read oldest entries and candidate sets
        W->>V: Skip pairs with a cooldown key, score candidates
        W->>V: SET NX the pair attempt marker
        W->>PG: Reservation transaction, the source of truth
        alt Committed
            W->>V: queue_remove both, set call:active, set reservation hints
            W->>V: Publish match.found to both users
        else Conflict or ineligible
            W->>V: queue_remove any entry whose search no longer exists
        end
    end
```

- **Correctness does not depend on Valkey.** The reservation transaction re-reads everything in PostgreSQL under the participation locks ([database-design.md §8.2](database-design.md#82-the-reservation-transaction)). Valkey only chooses which pair to try.
- **Stale entries are harmless.** If a search was cancelled in PostgreSQL but its Valkey entry remains, the reservation transaction finds no search and rolls back, and the worker removes the entry.
- **Relaxation:** a worker moves a search to `relaxed` after 45 seconds in PostgreSQL (`row_version` compare-and-set), then updates the entry's `stage` field and publishes `match.relaxed`.
- **Rebuild:** after a reset (section 9), or when reconciliation finds drift, a worker reads `matching.match_searches` ordered by `enqueued_at` and replays `queue_add` for every row.

## 7. Presence and connection lifecycle

```mermaid
stateDiagram-v2
    [*] --> Connected: handshake, connection key and lease_acquire
    Connected --> Connected: heartbeat refreshes connection, lease and search liveness
    Connected --> Grace: last connection of the user drops
    Grace --> Connected: reconnect with the same page session within grace
    Grace --> Gone: grace expires
    Gone --> [*]: lease expires, search deleted, match ended, pending chat dropped
```

- **Heartbeat** (every [provisional: 15 s]): refreshes `connection:<id>`, `connection:by-user:<u>` and `presence:lease:<u>`. Every [provisional: 30 s] it also extends `matching.match_searches.liveness_deadline_at` for a queued user, so PostgreSQL writes stay infrequent.
- **Disconnect:** when the last connection drops, `connection:grace:<u>` is set. The queue entry, reservation and call are kept during the grace period ([realtime-communication.md](system-design/realtime-communication.md)).
- **Grace expiry:** a sweep finds users whose grace key is gone and who have no connection. It deletes their search in PostgreSQL, ends their match in PostgreSQL (the peer receives `call.ended` with `peer_disconnected`), and runs `call_end_cleanup`.
- **Gateway crash:** its `connection:gateway:<id>` key expires. Its connection keys stop being refreshed and expire. Clients reconnect to another instance within the grace period, so nothing is lost. Otherwise the grace-expiry path applies.
- **Invisible users:** they hold a lease and connections like everyone else. Only the emission of individual presence events differs (AD-14).

## 8. Chat and call cleanup

At call end, for **every** end reason (`end`, `next`, `peer_disconnected`, `connect_timeout`, `blocked`, `sanction`, `account_state`, `server`):

1. **PostgreSQL:** delete the `matching.matches` row. `match_reservations` and `match_events` cascade. Both users are `IDLE`.
2. **After commit:** run `call_end_cleanup`, which deletes `call:active:<matchId>`, `chat:session:<matchId>:seq`, `chat:session:<matchId>:dedup`, every `chat:session:<matchId>:pending:<userId>`, and both `match:reservation:user:*` hints.
3. **Deliver** `call.ended` to both users through Pub/Sub. Each client clears its in-memory chat transcript.
4. **Backstops [correction, DBD-58]:** if step 2 fails, every key still expires by its TTL, because only a live call refreshes them: `call:active:*` within the active-call refresh TTL [provisional: 2 min]; `chat:session:*:seq` and `:dedup` within the chat TTL [provisional: 10 min]; pending messages within the disconnect grace; reservation hints with the call. In addition, the **call-key reconciliation sweep** (Background Worker, every [provisional: 60 s]) iterates `call:active:*` and `chat:session:*` with `SCAN` [verify that the ACL can allow `SCAN` while denying `KEYS`] and deletes every key whose match ID has no `matching.matches` row. It also runs right after any PostgreSQL or Valkey restart.

**As built (2026-12-18):** there is no periodic `SCAN` sweep of `call:active:*` or `chat:session:*`. Authorization never reads these keys (it reads PostgreSQL), so a left-over hint grants nothing; a failed removal is retried, hints of users who dropped out are repaired by the presence sweep, and every hint expires by TTL.

After cleanup no chat text, signaling data or call state for that call remains in PostgreSQL or Valkey. The only remaining trace is aggregate metrics. **Guarantee:** a stale call or chat key never outlives the earlier of its TTL and the next reconciliation sweep after its match row is gone.

## 9. Restart and recovery

**Detecting a reset:** each gateway and worker reads `connection:store-epoch` periodically and on reconnect. If it is missing, the first process to notice writes a new random value with `SET NX`, and every process treats the change as a reset.

| Key group | After a Valkey restart or data loss |
|---|---|
| `presence:*` | Leases are rebuilt by heartbeats within one heartbeat interval. `notification:suppress-until` is set so the rebuild does not trigger a burst of online notifications. |
| `session:*` | Registered and guest sessions are re-cached from PostgreSQL on the next request. Anonymous sessions are lost: users repeat the age gate. Staff sessions are lost: staff log in again. Recent-entry references are lost: actions from the Recent Users list fail until the next call. |
| `connection:*` | Gateways send `session.resync` to every client; clients re-register. |
| `match:queue:*` | A worker rebuilds the indexes from `matching.match_searches`. Gender windows and cooldowns are lost (OD-06, DBD-33). |
| `match:reservation:*` | Hints are lost; availability checks read PostgreSQL. **No reservation is lost.** |
| `call:active:*` | Rebuilt from PostgreSQL on the next message. Calls continue if both clients reconnect within the grace period [DBD-53]; otherwise the grace-expiry sweep ends them. |
| `chat:session:*` | Sequence and de-duplication restart. Undelivered messages are lost and shown as failed to their senders. |
| `rate_limit:*` | Counters restart (a fresh window for every subject). While Valkey is unreachable, the behaviour in section 4.8 applies. |
| `notification:*` | De-duplication restarts inside the suppression window. |

**While Valkey is unreachable** (not reset, just down): operations that need a global rate limit and have no durable record to count from (login, registration, guest creation, staff login) **fail closed** with a retryable error, and other operations follow section 4.8, reading PostgreSQL directly. Real-time features degrade: no cross-instance delivery, no presence, no new matches (workers cannot read the candidate indexes), and signaling for calls on different gateway instances fails. Eligibility checks never fall back to "allow".

**After a PostgreSQL restore** ([data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration)): Valkey is flushed, because its caches and hints may refer to rows that no longer exist in the restored database.

## 10. Security and privacy

- No password, raw session token, email address, chat history, signaling payload or media is ever stored. The pending-chat list holds undelivered text only for the disconnect grace period.
- No ARIL ID appears in any key or value. Internal `user_id` values appear and never leave the server (AD-04).
- Source IP addresses and free-text keywords appear only as keyed hashes (DBD-54).
- Keys are not exposed to clients. Debugging commands that list keys are denied to the application user.
- Staff never see Valkey contents through the Admin Console; monitoring uses aggregates only ([admin-dashboard.md](system-design/admin-dashboard.md) §2).

## 11. Capacity

At the initial target of 1,000 total unique users (not 1,000 concurrent users), with at most a few hundred connected at once [estimate]:

| Item | Size per item [estimate] | Total [estimate] |
|---|---|---|
| Lease, connection, session cache, page session | About 1–2 KB per connected user | Under 1 MB |
| Queue entry and index memberships | About 1 KB per queued user | Well under 1 MB |
| Active call and chat keys | About 1 KB per call, plus pending messages during grace only | Under 1 MB |
| Rate-limit and notification keys | Tens of bytes each, short TTLs | Under 1 MB |

The whole dataset is expected to stay in the low megabytes. The binding limits of a free tier are more likely to be the **connection count, command rate, Pub/Sub support and availability** than memory [verify, OD-41].


## Phase 4 addition: `social:blocks:<userId>`

The application ACL user gets the new key group `~social:*` (tools/dev-secrets.mjs); production ACLs must add it too.

Value `{v, out[], in[]}` (version, users this user blocks, users who block this user), TTL 10 minutes. PostgreSQL stays authoritative. Writers replace the value only with a higher version; readers install a rebuilt value only when the key is absent. An outbox handler (`social-graph.block_cache_repair`) rebuilds it after `block.created` and `block.removed`; the purge handler deletes it. When both Valkey and PostgreSQL fail, the lookup throws and callers treat the pair as blocked (fail closed, X-5).


## Phase 6 additions

Keys used (all under the existing ACL groups `~match:*`, `~call:*`): `match:queue:entry:<searchId>` (JSON, TTL), `match:queue:by-wait` (sorted set by enqueue time), `match:queue:idx:kw:<hash>` and `match:queue:idx:lang:<code>` (sets of search ids), `match:queue:gender-window:<userId>` (rolling list of the last N matched partners' genders, TTL, never in PostgreSQL), `match:queue:cooldown:<pairKey>` (rematch cooldown), `match:reservation:user:<userId>` (a hint only), `call:active:<matchId>` (JSON hint, TTL). Everything is rebuilt from PostgreSQL (`Matchmaking.reconcile`) or repaired (`reconcileHints`); a lost key never changes who is reserved. Candidate generation is a single Lua script bounded by `oldestSample`, `perSetSample` and `candidateCap`. Connection-request limits are counted from PostgreSQL under the participation lock (the "writes that leave durable rows" class of section 4.8), so no `rate_limit` key is used for them. While Valkey is unavailable `match.join` is refused (`unavailable`) and no search is left behind; ending a call and cancelling a search still work.

## Phase 5 additions and production ACL requirements

Keys used: `presence:lease:<id>`, `presence:epoch:<id>`, `presence:flap:<id>`, `presence:live` and `presence:anon` (sorted sets of lease expiries), `presence:count`; `connection:<id>`, `connection:by-user:<id>`, `connection:grace:<id>`, `connection:gateway:<instance>`, `connection:store-epoch`; `rate_limit:ws:*`; `notification:sent:*` (de-duplication), `notification:cool:*` (pair cooldown), `notification:ack:*`, `notification:suppress-until`. Channels: `bus:deliver:user:<id>`, `bus:deliver:conn:<id>`, `bus:broadcast:count`, `bus:wake:outbox`.

**Production Valkey ACL (documentation only; no production infrastructure or credential was changed).** The application user must have:

- key groups `~presence:* ~session:* ~connection:* ~match:* ~call:* ~chat:* ~rate_limit:* ~notification:* ~social:*` (**`~social:*` is required** since Phase 4 for the block cache);
- channel pattern `&bus:*`;
- categories including `+@scripting` (Phase 5 runs Lua scripts), `+@pubsub`, `+@keyspace` (for `SCAN`);
- `KEYS`, `CONFIG`, `FLUSHALL`, `FLUSHDB` and `DEBUG` remain denied (verified: `KEYS` is refused for the application user in the Codespace). No code path uses `KEYS`.
