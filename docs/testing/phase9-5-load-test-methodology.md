# Phase 9.5 load-test methodology

Everything is **synthetic and local to one machine**: PostgreSQL and Valkey run in Docker, the Jingle processes run on the host next to the load generator. There is no cloud, no Internet path, no TURN relay and no real WebRTC media. Results say what this code does on this host; they are not a claim about a real staging or production environment.

## Tooling (free, in the repository, nothing to install beyond the project)

- `tools/performance/perf.mjs`: one Node script with three modes, `api`, `realtime` and `recovery`. It starts the real roles itself (`node --import tsx apps/server/src/roles/<role>/main.ts`): the HTTP API, two Realtime Gateways and the Background Workers, against PostgreSQL and Valkey from `infra/local/docker-compose.yml`. No mocks.
- `.github/workflows/performance.yml`: runs the three modes on `ubuntu-24.04` (4 vCPU, 16 GB, Docker 28, Node 24.x; recorded in `host.txt` inside the artifact). Triggers: manual, weekly, and a pull request that touches `tools/performance/**`. It is separate from the normal CI so that expensive runs do not slow ordinary pull requests.
- Dependencies are the repository's own pinned lockfile; the data-store images are the pinned ones from the local Compose file.
- Local run: `docker compose -f infra/local/docker-compose.yml up -d --wait postgres valkey`, apply migrations, then `node tools/performance/perf.mjs api|realtime|recovery`. Environment knobs: `PERF_USERS`, `PERF_RATE`, `PERF_HOLD_S`, `PERF_BACKLOG`, `DATABASE_POOL_MAX`, `JINGLE_POSTGRES_CONTAINER`, `JINGLE_VALKEY_CONTAINER`. Reports are written to `test-reports/performance/<mode>.json` (git-ignored, uploaded as the artifact `performance-reports`). The script exits non-zero when a target is missed or a correctness check fails.

Data: synthetic users `perf*` with `@example.com` addresses, created for the run in a development database; no real personal data.

## Workloads

**api.** Open-loop (requests are issued on schedule whatever the server does; latency is measured from the moment a request is due, so a slow server cannot hide its queue). Mix: session read 40%, profile read 25%, saved list 10%, blocked list 10%, visibility write 12%, login (argon2id) 3%. Phases: warm-up, baseline 10 req/s for 15 s, ramp 10→100 req/s over 20 s, **sustained 100 req/s for 60 s**, burst 200 req/s for 10 s, recovery 10 req/s for 15 s. Checks on the sustained phase: achieved rate ≥98% of 100, zero errors, p50/p95/p99 against the targets.

**realtime.** 1,000 real WebSocket connections spread over two Gateways, authenticated with real sessions. Then: online counter; presence propagation (100 watcher/target pairs; a watcher is told when a saved user becomes visible, measured from the committed change to the notification frame); a connection loss of 100 clients (counter must fall) and their reconnect; matching of all 1,000 users; chat delivery at three load levels (250, 500 and 833 deliveries per second, the middle level with 10 deliberately paused slow consumers); a wait for stragglers.

**recovery.** Each of the API, one Gateway and the Workers is killed (SIGKILL) and restarted at once; time to ready (`/readyz`) and to useful work are recorded separately. Then the outbox: the Workers are stopped, 3,000 visibility changes are written, the Workers restart, and the time to drain, dead events and duplicate consumptions are measured.

## What is measured where

- **Server-boundary delivery latency** is the metric `jingle_ws_delivery_latency_seconds`: the event bus stamps each message to a user at publish time and the Gateway observes the time until the socket write. It is read as histogram deltas from each Gateway's `/metrics`; the figure is the bucket upper bound, so "≤ 5 ms" means the 5 ms bucket (resolution limit, not an exact value). Before this batch the metric existed but nothing stamped messages, so it was never observed; that was fixed.
- **Client-observed one-way latency** is also recorded but is informational: it includes the load generator's own event loop (up to tens of seconds at 833 deliveries/s on 1,000 sockets in one Node process) and says nothing about the server. The per-level event-loop lag of the load generator and of the Gateways, and CPU seconds per process, are in the report to tell the two apart.
- **Process recovery** is to actual readiness and to useful work (a request served / a task done), not to process start.

## Limits of the method (read before quoting any number)

1. One host: the load generator, the servers and the data stores compete for 4 vCPUs. Server figures are therefore pessimistic for CPU and optimistic for network (loopback, no TLS, no proxy, no Internet latency).
2. The entry proxy, EdgeFlow and TLS are not in the path; the API is hit directly.
3. No WebRTC media; "call setup" and "time to match" are **not measured** and have no target (owner decision required).
4. Resource figures come from `/proc` on Linux; on Windows they are unavailable (local Windows/Docker Desktop runs were used only to develop the harness, and their latencies are inflated by Docker's port forwarding, so they are not evidence).
5. A latency-accounting bug was found and fixed during the batch: latency was first measured from one interval before the request was due, overstating every figure by 1/rate (100 ms at 10 req/s, 10 ms at 100 req/s). The reported numbers are from after the fix.
6. Run-to-run variation was not characterised beyond the repeated CI runs listed in the report (three runs, two with the earlier accounting).
