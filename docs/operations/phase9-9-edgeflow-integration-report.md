# Phase 9.9 EdgeFlow integration report

Status: **verified on one Docker host in CI (Linux), with a self-issued certificate. Not verified on real staging.** EdgeFlow source and its pinned commit (`169b4c885787514b56558f54f8cdfb35b87f1933`) were not touched. Phase 9 is not closed.

Evidence kinds used below: **L** = local-topology run in CI (real Caddy, the derived EdgeFlow image, the real API, Gateway, Workers, PostgreSQL and Valkey on one Docker host); **U** = unit or config test; **I** = integration test (EdgeFlow container beside the dev stack). None of this is real staging: no public DNS or TLS, no orchestrator, no real TURN relay, no real WebRTC media path.

## 1. Topology (as configured and as run)

| Path | Route | Verified |
|---|---|---|
| Browser → `https://<host>/` | Caddy → static web app | L |
| Browser → `/v1/*` | Caddy → rewrite to `/proxy/api/v1/*` → **EdgeFlow** → Fastify (HTTP API) | L (200 with the session JSON) |
| Browser → `/ws` | Caddy → **Realtime Gateway directly**; EdgeFlow is not in that handler | L (plain GET answered 426 by the Gateway) and the WebSocket-through-proxy check in `staging:verify-edge` |
| STUN, TURN, WebRTC media | **Not routed by Caddy or EdgeFlow.** Browsers reach the relay at its own address; the TURN service is in an opt-in Compose profile and is no upstream of Caddy | L (Caddyfile has no media route; profile check) |
| PostgreSQL, Valkey, Workers, ops ports, staff API, EdgeFlow itself | Private network; only the entry proxy publishes a port | L (`only the entry proxy publishes a port`; backend network internal) |

## 2. The 17 routing and security checks

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Route selection (`/v1/*` to EdgeFlow, `/ws` to Gateway, rest to web) | PASS | L `staging:verify-edgeflow`, `staging:verify-edge` |
| 2 | Invalid routes fail safely | PASS | L: unknown `/v1/...` gives 404 with no internal name or address in the body |
| 3 | Authentication header handling | PASS (partial, see note) | I `edgeflow.test.ts`: registry calls without or with a wrong admin token get 401. Session cookies pass through to the API unchanged and are checked by the API, not by EdgeFlow (design). |
| 4 | Forwarded-header spoofing | PASS | L `staging:verify-edge`: a client `X-Forwarded-For`, `Forwarded`, `X-Real-IP` are discarded; one address is set toward EdgeFlow. I `edgeflow.test.ts`: forged Host and X-Forwarded-Proto ignored for security decisions |
| 5 | Trusted proxy | PASS | L `staging:verify-edge`: an untrusted peer cannot choose its address with `CF-Connecting-IP`; behind a configured trusted proxy its value is used |
| 6 | Rate limits | PASS | L `staging:verify-edge`: API beyond 200 per 10 s per source gets 429 with `Retry-After`; `/ws` beyond 30 per minute gets 429; another source is unaffected. Limits are provisional (D8) |
| 7 | Size and timeout limits | PASS for size; timeout by configuration only | Size: L `staging:verify-edgeflow` sends a 200 KiB and a 2 MiB body and requires a client-error refusal (the API limit is 64 KiB, EdgeFlow's is 1 MiB). Timeout: `request_timeout_ms: 5000` and `max_request_body_bytes` are asserted by `staging-config.test.ts` (U); no live slow-upstream test was added |
| 8 | Internal paths | PASS | L: `/metrics /livez /readyz /services /health /echo /proxy/api/... /api/...` all 404 publicly; `staging:verify-edge` also covers case variants and dot-segment climbing |
| 9 | Staff API not exposed | PASS | L: `/admin/v1/session` returns the web app's fallback page, never staff JSON. The staff API listens only on the private network |
| 10 | WebSocket bypass and upgrade | PASS | L `staging:verify-edge`: upgrade reaches the Gateway and never touches EdgeFlow; an open WebSocket survives a proxy reload |
| 11 | TURN and media bypass | PASS (configuration) | L: no media route in the Caddyfile; TURN is an opt-in profile. Real relay and real media: **not verified** (needs OD-41 and a real TURN host) |
| 12 | EdgeFlow upstream failure | PASS | L: EdgeFlow stopped → `/v1/*` answers 502 in 19 ms (bounded, no hang), body without internal names |
| 13 | API (Fastify) upstream failure | PASS | L: API stopped → EdgeFlow answers 502 in 278 ms with `{"error":"Bad Gateway","detail":"the backend could not be reached"}`, no internal names |
| 14 | Gateway upstream failure | PASS | L: Gateway stopped → `/ws` answers 502 in 20 ms; the HTTP API path is unaffected |
| 15 | Recovery without manual steps | PASS | L: after each service restarts, routing returns by itself: EdgeFlow 1.5 s, API 4.5 s, Gateway 1.5 s from `docker start` to the first good request (CI runner, one host; not a recovery objective measurement) |
| 16 | No state corruption through outages | PASS | L: user count and migration history unchanged; no outbox event consumed twice; all three roles report ready again |
| 17 | No security-bypassing fallback | PASS | L: while EdgeFlow is down the API is **not** reachable another way (a 5xx, never a direct 200), and public ops and EdgeFlow paths stay 404. The only API route on the public side is Caddy's `/v1/*` handler and it has no fallback upstream |

Notes: item 3 is partial because EdgeFlow itself does not authenticate users; the API does. Item 7's live timeout case and a 429-under-outage case were not added.

## 3. Controlled outage test

`npm run staging:verify-edgeflow` (`tools/verify-edgeflow-integration.mjs`), run in the CI `staging stack` job after `staging:verify-stack`. It stops one container at a time of the `jingle-staging` Compose project, probes the public entry point, starts it again, waits until the public path works, and finally restores everything. It never touches another project's containers. It writes `test-reports/staging/edgeflow-integration.json` on the runner.

Local evidence only: one host, no network latency or packet loss, no orchestrator restart policy involved (the test restarts the container itself). It shows the routing and failure behaviour of Caddy and EdgeFlow; it does not show how a real orchestrator, real DNS or a real load balancer behave.

## 4. Derived EdgeFlow image on current main

| Item | Value |
|---|---|
| Pinned source | `https://github.com/iamankoo/EdgeFlow.git` at `169b4c885787514b56558f54f8cdfb35b87f1933` (not changed) |
| Derived image built in CI | `jingle-staging/edgeflow:169b4c8-hardened`, digest `sha256:049eb00a1ed5572fd1aa8968f6159ec898b6d6b88b81531262c002a6699ec55f` (read from the CI log of this branch's `staging stack` job, 2026-12-27) |
| Scanner | Trivy 0.77.0, database 0.2 days old, gate `tools/check-image-scan.mjs` (unchanged) |
| CRITICAL / HIGH | 0 / 0 |
| MEDIUM / LOW (unfixed) | 35 / 5 |
| Exception in force | `go-jose/go-jose/v3` (CVE-2026-116587) in the Caddy entry-proxy binary; approved by the project owner, **expires 2027-01-25**, not widened. Review again at or before that date |

The previous digest was not assumed; the value above is from this run.

## 4b. Added in 9.11 (PR #15, CI run 52166437998, 49 checks passed)

| Check | Result |
|---|---|
| An open WebSocket (Caddy to Gateway) during an EdgeFlow outage and during an API outage | stayed open, answered a ping afterwards |
| Latency EdgeFlow adds (300 sequential requests, direct versus through EdgeFlow, one host, no load) | direct p50 0.64 ms / p95 1.26 ms; through EdgeFlow 1.15 / 1.89 ms; adds 0.51 / 0.62 ms |
| Hung API (`docker pause`) | **504 after 10.1 s**, body `the backend did not respond in time`. Explained by configuration (2026-12-28): `proxy.upstream_timeout_ms` is 10000 and `reliability.timeout.total_timeout_ms` is 12000; `server.request_timeout_ms` (5000) is the inbound read timeout and does not apply. The longest a person waits on a hung API is about 10 s; shortening it is a change to our own config, not to EdgeFlow |
| PostgreSQL stopped | `/v1/session` 503 in 2 ms; recovery without restarting EdgeFlow or the API |
| Oversized bodies | 200 KiB answered 403 (refused before the body limit is reached), 2 MiB answered 413 |

## 5. Remaining gaps

- Real staging (OD-41): DNS, TLS from a real certificate authority, an orchestrator's restart behaviour, real client addresses behind Cloudflare.
- A real TURN relay and a real two-party WebRTC call (media never passes EdgeFlow by design, but this is not exercised on real networks).
- No slow-upstream (timeout) live test; request timeout is configuration-asserted.
- EdgeFlow's own `/metrics` is blocked publicly and nothing scrapes it; per-route EdgeFlow metrics are not collected.
- The registry and the registration job are exercised once at start-up, not under churn.
