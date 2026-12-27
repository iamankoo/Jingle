# Phase 9.6 failure-mode inventory

**Status:** written from the code as it is on this branch and from the scenarios in `tools/reliability/scenarios.mjs`. Every "expected behaviour" below is either read from code (file named) or observed in a scenario (id named). Where the code does not define a behaviour, the entry says **not defined** and nothing is invented.

Architecture constants (do not change): PostgreSQL is the durable source of truth; Valkey is ephemeral (persistence off, `noeviction`); one modular monolith started as three roles (HTTP API, Realtime Gateway, Background Workers); Caddy sends `/v1/*` through EdgeFlow to the API and `/ws` straight to the Gateway; no Redis Streams, no LISTEN/NOTIFY; nothing of chat, calls, signaling or media is stored.

## 1. Components

### 1.1 PostgreSQL (durable store)
| Item | Content |
|---|---|
| Responsibility | Accounts, ARIL ledger rows, profiles, social graph, reports and moderation, staff audit, call reservations and live match rows (`matching.*`), outbox and consumed-event tables, migration history. |
| Durable state | Everything above. Live `matching.*` rows are durable but are not backed up (DBD-57) and are swept by deadlines. |
| Dependencies | none (it is the root). |
| Failure symptoms | Pool queries fail or time out (`connectionTimeoutMillis` 5 s, `statement_timeout`); `/readyz` returns 503 naming `postgresql`; write requests return 503. |
| Expected behaviour | The process does **not** exit (`runRole` exits only when `start()` throws). `/livez` stays 200. `/readyz` is 503 within 2 s of a failed or hung probe (probe timeout added in this batch, `READINESS_CHECK_TIMEOUT_MS`). The pool reconnects by itself; the same process becomes ready when PostgreSQL accepts connections (PG-1, PG-2, PG-3, PG-4). |
| Recovery mechanism | Automatic pool reconnection; no restart needed. Orchestrator restart is only needed if a process was started while it was down and never came up (not the case in the code: start-up with PostgreSQL down stays alive and not ready, PG-1). |
| Data-loss risk | Committed transactions: none. A transaction in flight at the moment of the outage fails as a whole (PostgreSQL atomicity); the client receives 503 and may retry. Loss on a disaster is bounded by the backup (see the 9.7 document). |
| Retry / idempotency | Writes that matter are idempotent by key or constraint (registration, profile update); PG-3 retries the same write and finds one row. |
| Health signals | `/readyz` check `postgresql`; `jingle_dependency_up{dependency="postgresql"}`, `jingle_dependency_recoveries_total`, `jingle_dependency_outage_seconds` (new, labels: role and dependency only). |

### 1.2 Valkey (ephemeral store, event bus)
| Item | Content |
|---|---|
| Responsibility | Session cache, presence, matching queues and indexes, chat counters and relay state, rate limits, `bus:wake:*` wake-ups and pub/sub between roles. |
| Durable state | **None.** Everything is rebuildable or expires. |
| Failure symptoms | Command timeout (1 s), connect timeout (2 s), `enableOfflineQueue: false` so commands fail at once instead of queueing; `/readyz` 503 naming `valkey`. |
| Expected behaviour | Processes stay up; readiness recovers by itself; ioredis `retryStrategy` reconnects every 200 ms up to 2 s; subscribers resubscribe (VK-2: after an empty-Valkey restart the saved-user notification still arrives exactly once). A revoked or logged-out session is still refused because the session is revalidated from PostgreSQL. |
| Recovery mechanism | Reconnect; empty restart; a 30 s presence rebuild guard (`rebuild-guard.ts`) and a 30 s notification quiet window after a store reset (nothing is announced while presence is rebuilt). |
| Data-loss risk | Live presence, queues and in-flight chat relay state are lost by design; clients resync (`session.resync`). No durable fact is lost. |
| Retry / idempotency | Outbox wake-ups are only hints: the dispatcher also polls PostgreSQL, so a lost wake-up delays, never loses. |
| Health signals | `/readyz` `valkey`; the dependency metrics above. |

### 1.3 HTTP API
| Responsibility | `/v1/*` requests, sessions, registration, profile, social, reports, account lifecycle. |
|---|---|
| Durable / ephemeral state | None of its own (stateless). |
| Dependencies | PostgreSQL, Valkey; behind EdgeFlow and Caddy. |
| Failure symptoms | Process killed: connection refused until restart. |
| Expected behaviour | `SIGTERM`: readiness turns `draining`, in-flight requests finish within `SHUTDOWN_GRACE_MS`, exit 0, hard stop at grace + 5 s. `SIGKILL`: in-flight requests fail with a connection error; nothing durable is half-done because each request is one transaction. |
| Recovery mechanism | Orchestrator restart (outside this repo for staging). Measured locally: restart to ready 2.3–2.7 s, kill to first real request 2.3–2.7 s (API-1; the harness restarts immediately, so detection time is the harness's, not an orchestrator's). |
| Data-loss risk | None committed. A request answered with a lost response may be retried by the client; mutating endpoints are idempotent where they matter. |
| Health signals | `/livez`, `/readyz`, request metrics. |

### 1.4 Realtime Gateway
| Responsibility | WebSocket sessions, match and call state events, chat relay, presence heartbeat. |
|---|---|
| State | Sockets (in memory); everything else in Valkey and PostgreSQL. |
| Expected behaviour | `SIGTERM`: `drain()` closes sockets with the service-restart close code so clients reconnect at once; `SIGKILL`: sockets drop; clients reconnect and `match.state` returns the call's real state (GW-1: call still `in_call`, partner still receives `call.ended` and the Recent Users entry after reconnect; kill to both clients reconnected 1.7 s locally). |
| Data-loss risk | Un-delivered chat is dropped by design (not stored). Call state is not lost. |
| Recovery mechanism | Restart plus client reconnect. This is the **J13 carry-forward**: the scenario is event-driven (no arbitrary sleeps); the 30× J13 repeat remains a separate workflow (`j13-stability.yml`). |
| Health signals | `/readyz`, WebSocket connection gauge. |

### 1.5 Background Workers
| Responsibility | Outbox dispatcher, purge sweep (60 s interval, batch 50), moderation and audit retention functions, deadline sweeps, ARIL ceiling extension, notifications. |
|---|---|
| State | None in memory that matters (claims are leases in PostgreSQL). |
| Expected behaviour | `SIGTERM` finishes the current batch, then exits 0 (SD-2, Linux). `SIGKILL`: claimed events keep their lease until it expires, then another instance (or the restarted one) claims them (WK-1: 380 produced = 380 dispatched, 0 dead, 0 double effects). Two instances at once are safe (WK-2): `FOR UPDATE SKIP LOCKED` plus one-event-per-aggregate. |
| Recovery mechanism | Restart; lease expiry. |
| Data-loss risk | None: an event is marked done only in the same transaction as its effect (`consumed_events` row inserted first). |
| Poison events | After `maxAttempts` an event becomes `dead` and **keeps blocking its aggregate** (only the earliest open event of an aggregate is claimable). Alerting on `dead` events and an operator procedure exist as requirements; an automatic unblock is **not defined** and was not invented. |
| Health signals | `/readyz` on the Workers ops port, outbox lag and pending/dead counts. |

### 1.6 Outbox (inside PostgreSQL, run by Workers)
At-least-once delivery; effects are exactly-once through `consumed_events`; exponential backoff with jitter; events are never deleted while pending (retention deletes only after 7 days and only finished events). Valkey outage while draining (OB-1): events are retried, none lost, none dead, backlog drains 20.6 s after Valkey returns (local).

### 1.7 TURN (coturn) and ICE
The server only issues time-limited TURN credentials when `TURN_SHARED_SECRET` is configured; without it clients get STUN-only ICE. TURN is a **media-path dependency of the clients**, not of the server request path: a TURN outage affects only calls that need relay. No server-side behaviour on TURN loss is defined or tested here; a real TURN outage test needs a provisioned relay (open, owner-side infra). Not tested in 9.6.

### 1.8 EdgeFlow and Caddy
EdgeFlow is third-party and is not modified. If the API upstream is unavailable, EdgeFlow answers with its own upstream error and Caddy passes it on; this was **not** reproduced in 9.6 (needs the staging stack with real EdgeFlow; covered by the staging topology checks for routing only). Marked untested in the results document rather than assumed.

### 1.9 DNS, TLS, orchestrator, cloud network
Not present in this repository's test environment: **not tested, not claimed.** They depend on OD-41.

## 2. Cross-cutting rules
- Readiness truthfulness: a role is `ready` only when PostgreSQL and Valkey answer within 2 s; `draining` while shutting down; failure details are not echoed (no connection strings or error text).
- Logs and metrics for recovery carry only `role` and `dependency` labels; no user identifier, token or address.
- Deleted-account safety, session revocation and tombstone permanence do not depend on Valkey; they are re-derived from PostgreSQL after any ephemeral loss (VK-2, DR-1).
