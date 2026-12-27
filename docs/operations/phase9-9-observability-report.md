# Phase 9.9 observability report

Status: **implemented and locally tested; not validated against a real staging or production environment.** Phase 9 is not closed. Nothing here is a measured service level.

Scope: what the servers log, count and expose; how a request is followed across the roles; what an operator is told when something is wrong; and what is still missing. It reuses the existing Phase 4–9.7 instrumentation. No new monitoring product, tracing stack or paid service was added (₹0 constraint).

## 1. What changed in 9.9

| Change | Where | Why |
|---|---|---|
| `jingle_outbox_dead` (gauge): events currently in state `dead` | `OutboxDispatcher.refreshGauges` | The existing `jingle_outbox_dead_total` only counts transitions in one process; an operator needs the current number. |
| `jingle_outbox_blocked_events` (gauge): pending events held behind a `dead` event of the same aggregate | same | Carry-forward finding F-5: a dead event blocks its aggregate and nothing unblocks it. This makes the consequence visible. |
| `jingle_outbox_blocked_aggregates` (gauge): number of aggregates affected | same | How many entities are stuck (count only, never an id). |
| `jingle_store_resets_detected_total{role}` (counter) | Gateway `housekeep()` and Workers epoch check | Carry-forward finding F-2: the notification recovery window opens at reset **detection**, not at the reset. The counter shows when a role detected a Valkey reset. |
| Metric-cardinality, log-shape, correlation and sensitive-log tests | `apps/server/src/observability/observability.test.ts` | Keeps the above true as code changes. |
| Real-PostgreSQL test of the outbox gauges | `apps/server/test/integration/phase9-observability.test.ts` | Proves the SQL, and that no aggregate id reaches the metrics text. |

The gauge queries are read-only (`SELECT`). No row is changed, no event is skipped, and the dispatch order is untouched. No migration was created (next number remains 0017).

## 2. Logging

Logger: `pino`, one JSON object per line on stdout (`apps/server/src/observability/logger.ts`).

| Property | State |
|---|---|
| UTC timestamp | Yes: `time` is ISO 8601 with `Z` (tested). |
| Severity | Yes: pino `level` (tested: info = 30). |
| Role and instance | Yes: base fields `role`, `instance`. |
| Environment | **Gap.** No `environment` field in the base. Each deployment is one environment, so the log shipper can add it; recorded, not changed. |
| Event name | `msg` (a short stable sentence). |
| Correlation id | Yes: attached automatically from the async context when one exists (tested). |
| Duration, outcome, error category | Present on the lifecycle jobs, outbox, dependency and recovery logs as `durationMs`, `outcome`, `error` (an error class name, not a message). Other logs carry what is useful to them; there is no single required schema beyond the base fields. |
| Redaction | A redaction layer (`redact.ts`) replaces the value of any sensitive key (passwords, tokens, cookies, authorisation, secrets, emails, session ids, SDP and ICE candidates, message text) with `[REDACTED]`, to a depth limit, with cycle protection (existing `redact.test.ts`). |
| Source scan | A unit test scans every non-test server source file and fails if a logging call puts a field named like a secret, an address, a user id, an ARIL id, message text or a signalling payload into its first argument (45 call sites at the time of writing, 0 offenders). It is a static guard: it does not see a value passed in a variable. |

Not logged anywhere by design: chat content, call content, SDP/ICE, media, passwords, tokens. ARIL ids and user-specific ids are not log fields in the audited call sites.

## 3. Correlation across the chain

| Hop | Behaviour |
|---|---|
| Client → Caddy → EdgeFlow → Fastify | Fastify takes `X-Request-Id` if it matches `^[A-Za-z0-9._:-]{8,128}$`, otherwise generates a UUID (`acceptOrCreateCorrelationId`). The value is echoed in the `X-Request-Id` response header and is the correlation id of every log line in that request. Malformed values (short, too long, spaces, newlines, markup, non-strings, arrays) are replaced, never trusted (unit-tested). The staging verification (`npm run staging:verify-edgeflow`) sends a well-formed id through the real Caddy and EdgeFlow and checks it appears in the API log. |
| Fastify → outbox event | **Gap.** The originating request id is not stored with the event. A handler's logs carry the **event id** as their correlation id instead. Linking the two would need a column or payload field (a migration or a contract change); not done in 9.9. The event id is stable and appears in the dead-event record, which is what an operator needs to trace a failed event. |
| Gateway | A WebSocket connection gets its own id at accept time; logs inside a message handler carry it. It is not derived from a client header. |
| Workers | Every job run and every event dispatch is logged with its own id. |
| Valkey | Not logged per command. Dependency state is a metric. |

No distributed-tracing system was added. The ids above are enough to follow one request or one event in the logs of one role; following a user action from HTTP into the later asynchronous handling is the gap named above.

## 4. Metrics

One registry per process, default label `role`. All names start with `jingle_` and have a help text; both are tested. Labels are checked against a reviewed allow-list and against forbidden names (`user`, `aril`, `email`, `session`, `request_id`, `correlation`, `ip`, `address`, `token`, `username`); the test reads the declared label names of every metric. The `route` label is the Fastify route template (for example `/v1/users/:id`), never the raw URL; unmatched requests are `unmatched`.

| Area | Metrics (all `jingle_…`) |
|---|---|
| HTTP API | `http_requests_total`, `http_request_duration_seconds` (route, method, status), `auth_operations_total` |
| Gateway | `ws_connections`, `ws_opened_total`, `ws_rejected_total`, `ws_events_total`, `ws_delivery_latency_seconds`, `bus_deliveries_total`, `signals_total` |
| Matching and presence | `match_queue_seekers`, `match_wait_seconds`, `match_joined_total`, `match_relaxed_total`, `match_reservations_total`, `presence_live_identities`, `connection_request_outcomes_total` |
| Calls | `call_connect_seconds`, `call_rtt_seconds`, `call_loss_ratio`, `call_paths_total`, `calls_ended_total`, `chat_messages_total`, `enhancement_tier_total` |
| Notifications | `notifications_delivered_total`, `notifications_skipped_total` |
| ARIL | `aril_allocations_total`, `aril_ceiling_headroom`, `aril_remaining_capacity` |
| Outbox | `outbox_dispatched_total`, `outbox_handler_failures_total`, `outbox_dead_total`, **`outbox_dead`**, **`outbox_blocked_events`**, **`outbox_blocked_aggregates`**, `outbox_pending`, `outbox_oldest_pending_seconds` |
| Workers / lifecycle | `lifecycle_job_runs_total`, `lifecycle_job_items_total`, `lifecycle_job_duration_seconds`, `lifecycle_job_backlog`, `lifecycle_job_last_success_timestamp_seconds` |
| Dependencies and recovery | `dependency_up`, `dependency_recoveries_total`, `dependency_outage_seconds`, **`store_resets_detected_total`** |

Bold = added in 9.9. Not present, and why:

| Missing | Reason |
|---|---|
| PostgreSQL and Valkey server metrics (connections, replication lag, memory) | Those are the databases' own exporters; none was added (no new component). `dependency_up` and the probe timeout cover reachability. |
| Backup age, last successful backup, restore result | Backups are operator-run tools (`tools/backup/*`) with no running service to hold a gauge. Decided with OD-42 (backup method and location). |
| Per-hop EdgeFlow metrics | EdgeFlow has its own `/metrics` that Caddy blocks publicly (verified). It is not scraped by anything yet; no collector is deployed. |

## 5. Health, liveness, readiness

Every role serves `/livez`, `/readyz` and `/metrics` on a private ops port (9100 API, 9101 Gateway, 9102 Workers), bound to the ops host only. Caddy returns 404 for all three on the public address (checked by `staging:verify-stack` and `staging:verify-edgeflow`).

| Endpoint | Behaviour |
|---|---|
| `/livez` | 200 `{"status":"alive"}` whenever the process can answer. No dependency is touched. |
| `/readyz` | 200 only when PostgreSQL and Valkey both answer; 503 otherwise, with the per-dependency result. Each probe has a **2 s** timeout (`READINESS_CHECK_TIMEOUT_MS`, unchanged) so a black-holed connection cannot hang the probe. Readiness also sets `jingle_dependency_up`. |
| Non-GET | 405. Unknown path 404. |

Verified earlier (9.6): readiness drops while Valkey is down and returns by itself; in 9.9 the staging verification also checks all three roles report ready again after the EdgeFlow, API and Gateway outage drills.

## 6. Alert catalogue

**None of these alerts is deployed.** There is no collector or pager. Approved = backed by a number in the owner's OD-27 decision (`docs/phase-9-od27-decision.md`). Proposed = a starting value that needs the owner. Availability, time-to-match and call-setup-success targets were **not** approved and are not invented here.

| Alert | Trigger (metric) | Severity | Basis | Consequence | First response |
|---|---|---|---|---|---|
| Role not ready | `jingle_dependency_up == 0` for any dependency longer than 30 s | page | Proposed (OD-27 approves 30–60 s process recovery) | Traffic is refused or degraded | `/readyz` shows which dependency; follow the 9.6 runbook for that dependency |
| Process recovery too slow | role down > 60 s | page | Approved (30–60 s) | Calls and requests fail | Orchestrator restart policy; logs of the role |
| API p95 over target | histogram quantile 0.95 of `http_request_duration_seconds` > 0.25 s over 5 min | ticket | Approved (p95 ≤ 250 ms) | Slow UI | Compare with the Phase 9.5 baseline; check PostgreSQL |
| API p99 over target | p99 > 0.5 s over 5 min | ticket | Approved | Same | Same |
| Realtime delivery slow | p95 of `ws_delivery_latency_seconds` > 0.2 s over 5 min | ticket | Approved | Late chat, presence | Gateway CPU, Valkey latency |
| Outbox backlog not draining | `outbox_oldest_pending_seconds` > 300 for 5 min | page | Approved (drain ≤ 5 min after recovery) | Delayed notifications, deletions, side effects | Workers up? handler failures? |
| Dead outbox event | `outbox_dead > 0` | page | Proposed | **The aggregate's later events are blocked** (see section 7) | Section 7 |
| Aggregates blocked | `outbox_blocked_aggregates > 0` | page | Proposed | Same, with the number of entities affected | Section 7 |
| Handler failures rising | `rate(outbox_handler_failures_total[5m]) > 0` for 15 min | ticket | Proposed | Events will become dead | Logs of the handler (event id) |
| Valkey reset detected | increase of `store_resets_detected_total` | ticket | Proposed | Ephemeral state lost; notification quiet window running | Section 8 |
| Lifecycle job stale | `time() - lifecycle_job_last_success_timestamp_seconds` > 2× the job's period | ticket | Proposed | Deletion, purge or retention late | Workers logs |
| ARIL headroom low | `aril_ceiling_headroom` below a threshold the owner chooses | ticket | **Owner decision** (no threshold approved) | New users cannot be allocated an ARIL id | Capacity decision |
| Backup too old | not measurable today | – | **Blocked by OD-42** | RPO ≤ 15 min unverifiable | – |
| Availability, time to match, call setup success | – | – | **Owner decision** (not approved) | – | – |

## 7. Dead outbox events (carry-forward F-5)

Behaviour (unchanged, by design): the dispatcher processes an aggregate's events in order; an event that fails its retries becomes `dead`; later events of the same aggregate stay `pending` and are not dispatched. Nothing unblocks them automatically, so that ordering is never violated.

What is new: `outbox_dead`, `outbox_blocked_events` and `outbox_blocked_aggregates` show it the moment it happens, without anyone querying the table.

Safe operator response (documentation only; no tool changes events):

1. Find the dead events: `SELECT event_id, event_uuid, aggregate_type, event_type, attempts, dead_at, last_error FROM platform.outbox_events WHERE status = 'dead' ORDER BY event_id;` (read-only; do not copy payloads into tickets).
2. Read the role's logs for the event id (`event_uuid`, the correlation id of the failed dispatches) and fix the **cause** (a handler bug, a missing row, an outage).
3. Only after the cause is fixed, a human with database access may move the one event back to `pending`. Record who, when, which event id, and the reason in the incident record. Never delete an event and never mark a later event processed to get around it: that would reorder or skip.
4. Watch `outbox_blocked_events` fall to 0.

Required but not yet built: an audited operator command that performs step 3 and writes an audit row. Until it exists, step 3 is a manual SQL action with a written record. This remains open.

## 8. Notification quiet window (carry-forward F-2)

After a Valkey reset the notification recovery window opens when a role **detects** the reset: the Gateway checks every 5 s and the Workers every 10 s, so the window can start up to about 5 s (Gateway) or 10 s (Workers) late. `store_resets_detected_total{role}` now records each detection. The delay is a property of the polling interval; it was not shortened, because that is a design change outside this batch. The number to size any decision on is the detection interval above.

## 9. Dashboard

A free dashboard was evaluated and **not built**. Reason: no collector or storage exists in the stack (no Prometheus, no Grafana), the staging topology is not deployed (OD-41), and adding one for a dashboard nobody can see yet would add a component to run and patch. The metrics endpoint is already Prometheus text; whoever deploys staging can scrape it with any free collector. A dashboard must show only the aggregate series in section 4 (they hold no personal data by construction and by test). Status: **blocked on the staging decision**, not on code.

## 10. Tests added

| Test | What it proves | Where it runs |
|---|---|---|
| `observability.test.ts` (13) | Metric names, help, uniqueness, label allow-list and forbidden labels; new outbox gauges and reset counter; log shape; correlation id acceptance rules; sensitive-log source scan | unit (CI and local) |
| `phase9-observability.test.ts` (1) | Dead, blocked-event and blocked-aggregate numbers against real PostgreSQL, rows unchanged, no aggregate id in the metrics text | integration (CI and local) |
| `staging:verify-edgeflow` | Correlation id through Caddy and EdgeFlow; readiness after outages | CI staging-stack job |

Not covered by an automated test: backup-failure visibility (no runtime backup metrics exist), recovery metrics under a real Valkey reset on staging, alert delivery (no alerting exists).

## 11. Performance

The change to request and event paths is two read-only queries in the outbox gauge refresh and one counter increment on a detected reset. The Phase 9.5 load baseline was not re-run for this; the `performance` workflow runs on the pull request and its result is in the pull request report.
