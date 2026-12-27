# Phase 9.5 performance report (OD-27 provisional objectives)

Verification level: **synthetic load, Linux CI (GitHub-hosted `ubuntu-24.04`, 4 vCPU, 16 GB, Node 24, Docker 28)**, single host, loopback. Not real cloud staging; not Internet or WebRTC. Method and limits: `phase9-5-load-test-methodology.md`. Evidence: artifact `performance-reports` of the `performance` workflow on PR #12 (`api.json`, `realtime.json`, `recovery.json`, `host.txt`); figures below are from the run after the latency-accounting fix.

Targets are the provisional OD-27 values. None was changed to turn a FAIL into a PASS.

## Summary

| Objective | Target | Result | Status |
|---|---|---|---|
| API p50 / p95 / p99 | ≤100 / ≤250 / ≤500 ms | 4.5 / 7.9 / 35.2 ms at sustained 100 req/s | **PASS** |
| Sustained throughput | 100 req/s | 100.0 req/s achieved, 0 errors over 60 s | **PASS** |
| Realtime delivery p95 (server boundary) | ≤200 ms | ≤5 ms (lowest histogram bucket) at 250, 500 and 833 deliveries/s | **PASS** |
| Presence propagation | ≤2 s | p50 349 ms, p95 591 ms, p99 611 ms (100/100 watchers told once) | **PASS** |
| Concurrent users | 1,000 | 1,000 of 1,000 real WebSocket connections established (connect p95 102 ms) and still open after the load | **PASS** |
| Process recovery | 30–60 s | API 0.8 s, Gateway 0.5 s, Workers 0.5 s to ready; useful work after 0.8 / 0.5 / 0.6 s | **PASS** (see limits) |
| Outbox drain after recovery | ≤5 min | 1,458 pending events drained in 15 s (≈97 events/s); 0 dead, 0 duplicate consumptions | **PASS** |
| RPO ≤15 min / RTO ≤4 h | — | no backup infrastructure | **BLOCKED / not tested** |
| Availability, time-to-match, call-setup targets | unspecified | recorded only (matching of 1,000 users completed; times not thresholded) | **OWNER DECISION REQUIRED** |

## Per-metric tables

### API latency and throughput

Workload: open-loop mix (section "Workloads" of the methodology), 30 synthetic users, pool of 10 database connections. Method: latency from the due time of each request.

| Phase | Offered req/s | Achieved | Errors | p50 | p95 | p99 |
|---|---|---|---|---|---|---|
| baseline | 10 | 9.9 | 0 | 5.8 ms | 31.3 ms | 35.8 ms |
| ramp 10→100 | 10→100 | 54.9 (avg) | 0 | 6.8 ms | 11.9 ms | 36.4 ms |
| **sustained** | **100** | **100.0** | **0** | **4.5 ms** | **7.9 ms** | **35.2 ms** |
| burst | 200 | 199.9 | 0 | 4.8 ms | 8.4 ms | 37.5 ms |
| recovery (after burst) | 10 | 9.9 | 0 | 5.3 ms | 8.7 ms | 34.2 ms |

Per endpoint at sustained load (p50 / p95 / p99): session read 3.9 / 6.3 / 7.1 ms, profile read 4.8 / 7.3 / 8.1, saved list 4.6 / 6.8 / 7.8, blocked list 4.0 / 6.4 / 7.2, visibility write 5.7 / 8.3 / 9.3, **login (argon2id) 34.1 / 38.5 / 41.0 ms** (the one deliberately expensive operation, 3% of the mix, 191 calls). Limitations: loopback; no proxy or TLS; 30 users; the ~35 ms p99 in every phase is the load generator's own timer and GC jitter (its event-loop lag p99 was 14–30 ms), not server time. Status: **PASS** (all three percentiles, in every phase, not only the sustained one).

### Concurrent connections, presence, delivery

| Check | Result | Limitations |
|---|---|---|
| 1,000 concurrent authenticated WebSockets (two Gateways) | 1,000/1,000; connect p50 38 ms, p95 102 ms, p99 133 ms | Loopback, no TLS, no proxy. |
| Online counter | equals the number of identities that are visible (900 of 1,000 are online, the rest Invisible) | The Workers broadcast every 5 s. |
| Presence propagation, connect/visibility change | p95 591 ms from the committed change | Only the "saved user became visible" notification path is thresholded. |
| Presence on connection loss (100 clients dropped) | counter fell within 14.9 s (the graceful design allows 10 s grace + the 5 s broadcast); recovered to 1,000 after reconnect | Not a 2 s metric by design: a lost connection is intentionally held for the grace period. |
| Matching of all 1,000 users | every queued user matched | No time threshold exists. |
| Delivery, server boundary | p95 ≤5 ms over 4,768 / 8,074 / 11,054 deliveries at the three levels | Bucket resolution (5 ms) is the floor of what the metric can show. |
| Every message delivered | yes at all levels (stragglers drained in 0.3 s / 8.9 s / 15.1 s) | See "client-side lag" below. |
| 10 paused slow consumers | all 10 sockets were still open after the level; the Gateways' event-loop lag stayed ≈10–11 ms | Backpressure behaviour beyond "no loss, no crash" not characterised. |
| Sockets after the whole run | 1,000/1,000 open | |

Client-side lag (an honest caveat): the client-observed one-way latency at the highest level was many seconds, because a single Node process had to parse 833 messages per second on 1,000 sockets (load-generator event-loop lag p99 14 → 30 ms and growing, CPU-bound). The server-side figures above are from the Gateways' own metric and are not affected. A distributed load generator would be needed to measure end-to-end delivery at this rate.

### Resource and bottleneck analysis (Linux CI, from `/proc` and `docker stats`)

| Point | API | Gateway A / B | Workers | DB connections | PostgreSQL | Valkey |
|---|---|---|---|---|---|---|
| Idle (before the 1,000 sockets) | RSS 250 MiB | 109 / 109 MiB | 126 MiB | 23 | — | — |
| After 1,000 connections | 250 MiB | 123 / 122 MiB | 126 MiB | 41 | — | — |
| After all delivery levels | 186 MiB | 244 / 232 MiB | 161 MiB | 24 | 99 MiB; one `docker stats` sample at the end read 295% CPU (about three cores) | 11 MiB; sample 9% CPU |
| CPU seconds per delivery level, gw-a / gw-b | — | 3.4 / 3.1 → 5.3 / 4.6 → 7.2 / 7.3 s | 0.1–0.2 s | — | — | — |

Findings: (1) the Gateways are not the bottleneck: about 7 CPU-s for 11,000 deliveries and event-loop lag ≈10 ms. (2) The Workers consumed about 14 CPU-s (2.5 → 17.2 s) and PostgreSQL was sampled at about three cores during the matching and chat phases: matching 1,000 users and writing their state is the most expensive part of the realtime run, and the likely first bottleneck at larger scale. It was not optimised in this batch because every objective with a target passed and the numbers do not justify a risky change. (3) The Valkey footprint is under 12 MiB. (4) Connection count reached 41 database connections with `DATABASE_POOL_MAX=10` per process across four processes (below PostgreSQL's default limit of 100); pool-wait time was **not** measured separately.

### Process recovery and outbox

| Process | Ready after SIGKILL + immediate restart | Useful work again | Limitation |
|---|---|---|---|
| API | 0.8 s | 0.8 s | What is measured: the harness sends SIGKILL to the real Node process (not a container restart), confirms the health endpoint stops answering, starts a new process from the same command line, and polls `/readyz` until it answers 200, then performs a real request or task. The time therefore covers process start, configuration, connecting to PostgreSQL and Valkey and readiness. What is **not** measured: failure detection (the harness restarts at once, detection time is zero) and orchestrator scheduling or container start-up. The 30–60 s objective is met by the process, not demonstrated for a deployed system. |
| Realtime Gateway | 0.5 s | 0.5 s | A killed Gateway drops its sockets; client reconnection time is not part of this figure. |
| Workers | 0.5 s | 0.6 s | |

Outbox: 3,000 visibility writes while the Workers were down produced 1,458 pending events (idempotent toggles write no event); after the restart they drained in 15 s (≈97 events/s, 0 dead, 0 duplicate consumptions, 0 extra attempts). The drain rate was not stress-tested beyond this backlog.

## Findings made during the batch

1. **Server-boundary delivery latency had never been observed** (no publisher stamped messages). Fixed: the event bus stamps deliveries; histogram buckets were refined around 200 ms. Unit tests unchanged and passing.
2. **Load-generator latency accounting overstated results by one request interval** (found by a 100 ms median at 10 req/s). Fixed in the harness before the figures above were taken.
3. **Local Windows + Docker Desktop is not a valid performance environment**: the same presence test showed p95 3.3 s locally and 0.59 s on Linux. The local figures were discarded; only Linux CI figures are reported.
4. No application code change was made to improve performance: every target passed on the measured workload.

## What is not claimed

No real-cloud, Internet, TLS-proxy, TURN or WebRTC-media performance; no multi-host or multi-instance scaling beyond two Gateways on one host; no endurance (soak) test longer than the 60-second sustained phase; no database failover, backup or restore timing (RPO/RTO); no availability figure.
