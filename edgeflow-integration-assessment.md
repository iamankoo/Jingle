# Jingle Mingle × EdgeFlow — Integration Assessment

> **Status:** technical assessment, followed by an **owner decision** (2026-12-11, see [Owner decision](#owner-decision-2026-12-11)). The owner has approved the *direction*: adopt EdgeFlow from the initial launch. Nothing is implemented. The technology stack as a whole is still pending G2.
> **Date:** 2026-12-11 (assessment and owner decision).
> **Scope:** whether [EdgeFlow](https://github.com/iamankoo/EdgeFlow) can serve as Jingle Mingle's self-hosted API gateway and load balancer.
>
> Sections 1–11 are the assessment as written before the decision. They are kept unchanged except for notes marked *(2026-12-11, owner decision)*. The decision was applied to [architecture.md](architecture.md) (AD-26), [techstack.md](techstack.md) (§5A), [Phases.md](Phases.md) and [system-design/](system-design/README.md) on the same day. No gate is approved: G0, G1, G2 and G3 all remain unmet.

---

## Owner decision (2026-12-11)

### Naming note: "Option B" versus Option C

The owner named this decision **"Option B"**. The topology the owner described is this document's **Option C** (section 7.1), not its Option B:
- in this document, Option B means *several* EdgeFlow instances;
- Option C means one EdgeFlow instance for HTTP API traffic only, with WebSocket bypassing it.

The decision is recorded by **its content**, and the label is not used as the source of truth. **Confirmed by the owner (2026-12-11):** "Option B" means the single-instance topology below, which is this document's Option C. The owner also approved the documentation changes that apply this decision. This confirmation does not approve any gate.

### Owner-approved direction

1. EdgeFlow is adopted **from the initial launch**. This supersedes the timing suggestion in section 8.1, item 4.
2. **One** EdgeFlow instance initially.
3. HTTP API traffic goes through EdgeFlow **even while there is only one HTTP API instance**.
4. WebSocket traffic **bypasses** EdgeFlow and goes from the entry proxy to the Realtime Gateway.
5. STUN, TURN and peer-to-peer media bypass EdgeFlow.
6. Background Workers are **not** registered with EdgeFlow.
7. The logical Edge Gateway is kept. EdgeFlow is its concrete HTTP API gateway, behind an entry proxy that terminates TLS (AD-26).
8. Mandatory settings:
   - round robin;
   - connection counting disabled;
   - response cache disabled;
   - per-IP rate limiting disabled;
   - registry admin token mandatory;
   - metrics internal only;
   - `/services`, `/metrics`, `/health` and `/echo` blocked from public access;
   - no Redis introduced for EdgeFlow, with its Redis-backed cache and rate limiting disabled initially.

### Not decided by this direction (still open)

| Item | Where it is tracked |
|---|---|
| Caddy or Nginx as the entry proxy | OD-35 (was candidate EF-2) |
| Single-VPS availability and recovery targets | OD-27, OD-30 (unchanged; one EdgeFlow instance is an additional single point of failure for HTTP API traffic) |
| Trusted-proxy client identification in EdgeFlow | OD-36 (was EF-4) |
| WebSocket proxy support in EdgeFlow | OD-37 (was EF-5) |
| EdgeFlow maintenance and security-update responsibility | OD-38 (was EF-3) |
| Whether the admin surface goes through EdgeFlow or a separate restricted route | Section 10, Q-1 |
| Technical settings to be fixed at G2: upstream timeout, snapshot TTL, health-check thresholds, readiness path | Section 10, Q-2; [techstack.md](techstack.md) §5A |
| The technology stack as a whole | G2 / OD-31, still pending |

### Limitations that remain true

This decision does not change what EdgeFlow can do. It has:
- **no** WebSocket proxying;
- **no** TLS termination;
- **no** trusted-proxy client identification;
- **no** shared circuit-breaker state across instances.

It also always sends `X-Forwarded-Proto: http` and rewrites `Host` (sections 1, 5).

---

## Contents

0. [Owner decision (2026-12-11)](#owner-decision-2026-12-11)
1. [Summary](#1-summary)
2. [Sources and how facts are labelled](#2-sources-and-how-facts-are-labelled)
3. [The two projects in brief](#3-the-two-projects-in-brief)
4. [EdgeFlow capabilities against Jingle Mingle needs](#4-edgeflow-capabilities-against-jingle-mingle-needs)
5. [Critical integration issues](#5-critical-integration-issues)
6. [Performance and reliability assessment](#6-performance-and-reliability-assessment)
7. [Deployment alternatives](#7-deployment-alternatives)
8. [Recommendation](#8-recommendation)
9. [Effect on open decisions and existing documents](#9-effect-on-open-decisions-and-existing-documents)
10. [Assumptions and unresolved questions](#10-assumptions-and-unresolved-questions)
11. [Validation record](#11-validation-record)

---

## 1. Summary

1. **EdgeFlow cannot carry Jingle Mingle's WebSocket traffic today.** This was verified in the source.
   - The proxy removes the `Upgrade` header in both directions.
   - It treats an upstream `101 Switching Protocols` reply as a malformed response.
   - It buffers whole request and response bodies instead of streaming them.
   - All signaling, chat, presence and match events travel over WebSocket ([realtime-communication.md](system-design/realtime-communication.md)), so they must bypass EdgeFlow unless EdgeFlow gains real WebSocket support.
2. **EdgeFlow has no TLS.** A TLS-terminating reverse proxy (Caddy or Nginx) is required in front of it in every option. [techstack.md](techstack.md) already proposes one.
3. **Behind that proxy, two EdgeFlow features key on the wrong client.** Both rate limiting and consistent hashing use the TCP peer address, and EdgeFlow does not trust `X-Forwarded-For` (verified). Behind Caddy or Nginx, every user looks like the same client:
   - the per-IP rate limit becomes one shared bucket for all users;
   - consistent hashing sends all traffic to one backend.
   
   Both must stay off for Jingle unless EdgeFlow gains a trusted-proxy setting.
4. **EdgeFlow always tells backends `X-Forwarded-Proto: http`** (verified). Jingle's HTTP API must therefore never decide whether a request is secure from that header.
5. **What EdgeFlow does add on the HTTP API path is real but modest**:
   - health-checked routing across several API instances;
   - retries for requests that never reached a backend;
   - per-backend circuit breakers;
   - a draining state for deployments;
   - Prometheus metrics.
   
   On a single VPS with one API instance, most of this adds little.
6. **Recommendation (section 8): Option C.**
   - The entry proxy terminates TLS.
   - It sends HTTP API traffic through **one** EdgeFlow instance, and sends WebSocket traffic straight to the Realtime Gateway.
   - STUN, TURN and media bypass both.
   - Background Workers are not registered with EdgeFlow.
   - EdgeFlow runs with a minimal, reviewed configuration and is not modified for the first release.
   
   Option C is the only option that works without modifying EdgeFlow. It also keeps an EdgeFlow restart from dropping live calls' signaling. Use it only after the minimum work in section 8.3, and only if the owner approves the stack change at G2.

   *(2026-12-11, owner decision)*: the owner adopted this topology from launch. See [Owner decision](#owner-decision-2026-12-11). G2 is still pending.
7. **Neither a single VPS nor several EdgeFlow processes provide high availability.** Several EdgeFlow processes on one host protect only against an EdgeFlow process failing. The single-VPS gap recorded under OD-27 and OD-30 is unchanged by EdgeFlow.

---

## 2. Sources and how facts are labelled

| Label | Meaning |
|---|---|
| **[R]** | Stated in EdgeFlow's final `README.md` or `docs/SECURITY.md`. A documented claim that was **not** re-measured here. |
| **[V]** | **Verified in EdgeFlow's source code** in the local working copy, file named. |
| **[J]** | Taken from Jingle Mingle's own documents (linked). |
| **[A]** | Analysis or recommendation made by this assessment. It is not a fact about either codebase. |
| **[U]** | An assumption that has not been verified. See section 10. |

**EdgeFlow source inspected:**
- Local working copy `C:\Users\iaman\Desktop\Anni-Personal\x-Zone\Project\EdgeFlow`.
- Branch `main`, commit `169b4c885787514b56558f54f8cdfb35b87f1933` ("docs: mark EdgeFlow finished with final results", 2026-10-27).
- The working tree was clean, and git reported it in sync with `origin/main` as of its last fetch. No new fetch was done, so the copy may be older than GitHub if anything was pushed later.
- The repository was only read. No build, test run or file change was made.

**Limits of verification:**
- The 828 tests, the benchmarks and the failure-injection runs were **not** re-run. Their results are [R].
- Source verification covered only the behaviours that decide Jingle integration questions (section 11 lists them). Other capabilities are taken from the README.

---

## 3. The two projects in brief

### 3.1 Jingle Mingle (planning stage; nothing implemented) [J]

- **Modular monolith, three runtime roles** (AD-01; [backend-architecture.md](system-design/backend-architecture.md)):
  - **HTTP API** (stateless);
  - **Realtime Gateway** (holds live WebSocket connections);
  - **Background Workers** (stateless; claim work through leases).
  
  The roles share one codebase. They communicate through the durable store, the transactional outbox (AD-16) and the Event Bus, not by HTTP calls to each other.
- **Edge Gateway** is a *logical* component: TLS, static assets, coarse rate limiting and routing ([architecture.md](architecture.md) §3; [deployment-and-scalability.md](system-design/deployment-and-scalability.md) §3.1). Neither EdgeFlow nor any product is selected for it.
- **Real-time:**
  - one WebSocket per page session carries presence, the online counter, matchmaking, signaling, chat and enforcement events;
  - deliveries are addressed to an identity through the Event Bus, so **no sticky routing is needed after the handshake**;
  - reconnection within a grace period, keyed by the page-session ID;
  - gateway deploys drain connections ([realtime-communication.md](system-design/realtime-communication.md); [deployment-and-scalability.md](system-design/deployment-and-scalability.md) §7 and §10).
- **Media:**
  - native WebRTC, peer-to-peer first, STUN, TURN fallback;
  - signaling goes over the WebSocket and never carries media;
  - the application servers never touch media (AD-12; [webrtc-and-media.md](system-design/webrtc-and-media.md)).
- **Admin surface:** separate from the user surface and network-restricted (AD-20; [admin-dashboard.md](system-design/admin-dashboard.md)).
- **Proposed stack** (revised proposal, **not approved**; [techstack.md](techstack.md)): TypeScript/Node.js, Fastify, `ws`, PostgreSQL, Valkey optional, self-hosted coturn, **Caddy or Nginx** as the reverse proxy, Docker Compose, and one VPS at first. EdgeFlow is not part of it.

### 3.2 EdgeFlow (finished project) [R]

- A C++20 API gateway, built on Boost.Asio and Beast, of about 13K lines of code plus about 17K lines of tests.
- It provides:
  - a PostgreSQL-backed service registry;
  - active TCP and HTTP health checks;
  - four load-balancing strategies;
  - a reverse proxy with upstream connection pooling;
  - retries with backoff and jitter, circuit breakers and failover;
  - a Redis response cache and Redis token-bucket rate limiting;
  - Prometheus metrics;
  - graceful shutdown;
  - Docker and Compose packaging.
- Project status is "FINISHED". Further work would be new scope.

---

## 4. EdgeFlow capabilities against Jingle Mingle needs

| Capability | Status in EdgeFlow | Relevance to Jingle Mingle | Classification [A] |
|---|---|---|---|
| C++20 API gateway / HTTP/1.1 reverse proxy | Completed [R]. Only routes under `/proxy/{service}/...` and strips that prefix [V: `src/proxy/ProxyHeaders.cpp` `mapProxyTarget`] | HTTP API traffic only. The entry proxy must rewrite public paths (for example `/api/...`) to `/proxy/{service}/...` | **Requires configuration** (entry-proxy rewrite) |
| PostgreSQL-backed service registry | Completed [R]. Needs its own database and schema, migrated at startup | Can live on Jingle's PostgreSQL server as a **separate database and user**. It adds a startup dependency | **Requires configuration** |
| Dynamic service discovery | Completed [R]. Instances must be registered through the registry API | Jingle API instances, or the deploy tooling, must register and deregister instances. This does not exist yet | **Requires Jingle Mingle modification** (deploy tooling or a startup hook) |
| Active TCP / HTTP health checks | Completed [R]. **One global** probe path and type for every service [V: `src/config/ConfigManager.cpp`, `health_check.http_path`] | Usable if every routed service answers the same path, for example `/health` | **Requires configuration** plus **Jingle Mingle modification** (health endpoint, already planned in Phase 1 task 1.3) |
| Round Robin | Completed [R]. Strategy is **global** for all services [V: `routing.strategy` is a single key] | Suitable: the HTTP API is stateless | **Requires configuration** |
| Least Connections | Completed [R]. Measured 1,808 requests/s; writes to PostgreSQL twice per request | Adds write load to the database Jingle also uses. Throughput target was missed | **Not recommended** |
| Weighted routing | Completed [R] | Only useful with unequal instances. Unnecessary on one host | **Reusable as-is** (not needed initially) |
| Consistent hashing | Completed [R]. Keyed by the **TCP peer address** [V: `ProxyHandler.cpp` builds `RoutingContext{client_address_}`; `HttpConnection.cpp` takes it from `socket_.remote_endpoint`] | Behind Caddy or Nginx, every request has the proxy's address, so all traffic hashes to one backend. Jingle needs no stickiness for HTTP | **Not recommended** |
| Upstream connection pooling | Completed [R] | Lowers latency to API instances | **Reusable as-is** |
| Retries with backoff and jitter | Completed [R]. After a request may have reached a backend, only `GET`/`HEAD`/`OPTIONS` are retried; requests that never reached one are retried for any method [R] | Safe with Jingle's idempotency rules ([backend-architecture.md](system-design/backend-architecture.md) §7). Do not add `POST` to the retryable methods | **Requires configuration** (keep defaults; tune the time budget) |
| Circuit breaker and failover | Completed [R]. Breaker state is **in memory, per process** [R] | Useful once there are two or more API instances | **Reusable as-is** |
| Redis response cache | Completed [R]. Requests carrying `Cookie` or `Authorization` bypass it [R] | Every Jingle API call carries a session cookie (AD-19), so the cache would almost never apply, and caching user-specific data is a privacy risk | **Not recommended** (keep `cache.enabled: false`) |
| Redis distributed token-bucket rate limiting | Completed [R]. Per IP (peer address), per API key or per service; `X-Forwarded-For` is not trusted [R][V: `PolicyHandler.cpp` uses `client_address`] | Per-IP limiting is wrong behind a proxy (one shared bucket). Per-API-key does not apply (Jingle uses session cookies). Only a per-service global ceiling is usable | Per-IP: **requires EdgeFlow modification** (trusted-proxy identity). Per-service: **requires configuration**. Per-source edge limiting: **requires an additional component** (the entry proxy) |
| Prometheus metrics | Completed [R]. **Unauthenticated**, on the same listener as proxied traffic [R] | Useful gateway metrics. Must never be publicly reachable | **Requires configuration** (entry proxy blocks the path; internal scrape only) |
| Graceful shutdown and request draining | Completed [R]. Measured: an in-flight request finished, exit 0 [R] | Applies to HTTP requests. Instances can also be marked `draining` in the registry | **Reusable as-is**. A Jingle deploy procedure is needed for draining |
| Docker and Docker Compose | Completed [R]. Hardened image: non-root, read-only filesystem, capabilities dropped, 127 MB | Fits Jingle's Docker Compose plan ([techstack.md](techstack.md) §3) | **Requires configuration** (Compose service, network, secrets) |
| 828 automated tests (with PostgreSQL and Redis) | Reported [R], not re-run here | Evidence of EdgeFlow's own correctness, not of the Jingle integration | Integration tests **require Jingle Mingle work** |
| Performance profiling and benchmarks | Reported [R] | Not Jingle's workload. See section 6 | New load tests **required** |
| TLS | **Not provided** [R][V: no TLS code in `src/`] | Required for all public traffic | **Requires an additional component** (Caddy or Nginx) |
| WebSocket proxying | **Not provided** [R][V: `Upgrade` stripped in `ProxyHeaders.cpp`; `101` rejected in `UpstreamClient.cpp`] | Required for the Realtime Gateway | **Requires an additional component** (entry proxy routes it), or **EdgeFlow modification** (section 5.2) |
| UDP, STUN, TURN | Not provided (HTTP only) [R] | Media and TURN must never pass through an HTTP gateway | **Not recommended** (bypass) |

---

## 5. Critical integration issues

### 5.1 A. HTTP API traffic

**Route**
- The entry proxy (Caddy or Nginx) rewrites the public API prefix to EdgeFlow's form, for example `https://app.example/api/x` → `http://edgeflow:8080/proxy/jm-api/x` [A].
- EdgeFlow strips `/proxy/jm-api` and forwards `/x` [V].
- The Jingle API therefore sees paths without the public prefix. Its routes, and any absolute URLs it builds, must allow for this [A].

**Registration and deregistration** [A]
- EdgeFlow learns about backends only through its registry API (`POST`/`PATCH`/`DELETE /services/...`) [R].
- On a Docker Compose VPS, the simplest approach is a **deploy-time registration step**: a script registers each API container by its Compose service name and port, with the admin bearer token.
- A deploy then follows this order:
  1. register the new instance;
  2. wait until it is routable;
  3. `PATCH` the old instance to `status: draining`, which takes it out of routing while its health is still checked [R];
  4. wait for in-flight requests to finish;
  5. stop the old instance;
  6. `DELETE` its registration.
- Self-registration at application startup is possible, but every API instance would then need the admin token. That widens the reach of the secret, so it is not preferred.
- An instance that crashes without deregistering is taken out of routing by the health checker [R]. Its stale registration must be cleaned up by tooling [A].

**Health checks**
- Use `type: http` with the global `http_path` [V], answered by each API instance's health endpoint (Phase 1 task 1.3 in [Phases.md](Phases.md)) [A].
- The path should report *readiness* (process up, configuration valid). It should **not** depend on PostgreSQL being reachable: when PostgreSQL is down, EdgeFlow's own routing also fails (see Failure handling), so a database-dependent health check adds nothing and causes flapping [A].
- Removal takes `failure_threshold × interval_ms`. The benchmark observed about 8–9 seconds with its settings [R].

**Load-balancing strategy** [A]
- `round_robin`. The API is stateless [J], so no stickiness is needed.
- Set `proxy.connection_counting: never` (or `auto`), so that no per-request PostgreSQL writes land on Jingle's database server [R].
- Consider `routing.snapshot_ttl_ms` of 250–1000 ms to cut registry reads per request. The trade-off: registry changes reach routing up to that much later [R].

**Request and response headers**
- EdgeFlow does the following [V: `ProxyHeaders.cpp` `makeUpstreamRequest`]:
  - removes hop-by-hop headers;
  - rewrites `Host` to the instance address;
  - sets `X-Forwarded-Proto: http` unconditionally;
  - **appends the peer address** (the entry proxy) to any incoming `X-Forwarded-For`;
  - forwards other headers unchanged, including `Cookie`, `Origin` and any `X-Forwarded-Host` that the entry proxy sets.
- Consequences for Jingle [A]:
  - The API must not use `Host` or `X-Forwarded-Proto` for security decisions (secure cookies, CSRF and Origin checks, redirects). It should use configured public origins and treat production as HTTPS only.
  - The entry proxy must **overwrite** `X-Forwarded-For` with the real client address. A client-supplied chain must not be appended, because EdgeFlow keeps and extends whatever chain it receives.
  - The API takes the client IP from a **fixed position** in `X-Forwarded-For`: the entry proxy's entry, which EdgeFlow's appended entry follows.
  - This is safe only if API instances are unreachable except through EdgeFlow, and EdgeFlow is unreachable except from the entry proxy (section 5.3).
  - `X-Request-Id` is preserved or generated end to end [R]. Jingle should log it to correlate requests (fits rule X-3 in [Phases.md](Phases.md)).

**Authentication and authorization** [A]
- EdgeFlow performs **no** user authentication or authorization. All of it stays in the Jingle API: session cookie validation, the age-gate flag (AD-19), RBAC (AD-20), and module-level checks ([backend-architecture.md](system-design/backend-architecture.md) §8).
- EdgeFlow must not be trusted as a security boundary for Jingle users.

**Timeouts and retry safety**
- Defaults: `proxy.upstream_timeout_ms` 30 s and `reliability.timeout.total_timeout_ms` 30 s [R].
- The failure tests showed that a *hung* backend holds client connections for the whole upstream timeout (p95 6.3 s at 10 s; 10 ms at 1 s) [R].
- Set the upstream timeout just above Jingle's slowest legitimate API response, once measured [A].
- Keep `retryable_methods` at `GET`, `HEAD` and `OPTIONS` [R].
- Jingle's state-changing operations are designed to be idempotent where clients may retry [J]. They remain the client's responsibility, not EdgeFlow's [A].

**Rate limiting** [A]
- Do **not** enable `rate_limit.ip` behind the entry proxy: all users would share one bucket [R][V].
- A `rate_limit.service` bucket can act as a global safety ceiling for the API, if wanted.
- Per-source edge limiting ([security.md](system-design/security.md) §3.3, "Edge: per source") belongs in the entry proxy, which sees the real client address. Nginx has this built in (`limit_req`, `limit_conn`). Caddy's standard build has no rate-limit directive, so a third-party module would be needed [U].
- The per-session and per-operation limits in the Jingle API stay mandatory regardless [J].

**Failure handling** [R]
- When a backend's status says it failed, EdgeFlow retries elsewhere or answers `502`/`504`. When nothing is routable, it answers `503` quickly. A backend's own 4xx/5xx is forwarded.
- **PostgreSQL outage:** proxied requests get `503`. An expired routing snapshot is never served while the database is down. On a single VPS, Jingle's API depends on the same PostgreSQL server anyway, so this adds little new risk. It does add one more component that breaks with the database [A].
- **EdgeFlow process restart:** while EdgeFlow is down, every HTTP API call fails. With one EdgeFlow instance, it is a new single point of failure on the HTTP path [A].

**Scaling and discovery** [A]
- Adding API containers means registering them. EdgeFlow picks them up within `refresh_interval_ms` [R].
- This is EdgeFlow's main advantage over a static upstream list in the entry proxy, and it only matters once there are two or more API instances.

### 5.2 B. WebSocket signaling (critical)

**Current state** [V]
- `isHopByHop()` in `src/proxy/ProxyHeaders.cpp` treats `Upgrade` as hop-by-hop and strips it from requests and responses.
- `UpstreamClient.cpp` rejects an upstream `101` as a malformed response ("101 switches protocols, which EdgeFlow never asks for").
- The proxy buffers whole messages [R].
- **A WebSocket handshake through EdgeFlow fails today.** No Jingle real-time feature would work through it: presence, matchmaking, signaling, chat, notifications or enforcement.

**What Jingle needs from whatever carries the WebSocket** [J]
- TLS (`wss://`).
- Long-lived connections lasting minutes to hours, with application-level heartbeats.
- The `Origin` header and session cookie forwarded intact, so the gateway can perform its origin check and session validation.
- Real client IP for per-source limits.
- **No stickiness after the handshake.** Deliveries go through the Event Bus to whichever instance holds the connection ([realtime-communication.md](system-design/realtime-communication.md) §3.1).
- Clean behaviour when a gateway instance drains: the client reconnects with the same page-session ID within the grace period.

**Option B1 — add WebSocket proxying to EdgeFlow**

Work required [A]:
- Detect upgrade requests.
- Forward `Upgrade` and `Connection: upgrade` **for that request only**.
- Accept `101` from the upstream.
- Then hand both sockets to a bidirectional tunnel that is either byte-level or frame-aware.
- Inside the tunnel:
  - no buffering of whole messages;
  - exempt from `request_timeout_ms` and `keep_alive_timeout_ms`;
  - its own idle timeout aligned with Jingle's heartbeat interval;
  - never retried or failed over after the `101`;
  - excluded from the circuit breaker's success and failure accounting, except at handshake time;
  - not returned to the connection pool;
  - counted under `max_connections`. Each tunnel holds two sockets, and the default limit is 1024.
- Graceful shutdown must stop accepting upgrades and then close or hand off live tunnels within a bound, so clients reconnect elsewhere.
- New metrics: open tunnels, tunnel lifetime, bytes, abnormal closes.
- New tests: the handshake, protocol errors, half-close, slow consumers and back-pressure, very many idle tunnels, shutdown with open tunnels, and the interaction with the rate limiter and the cache. The handshake must bypass the cache.

Consequences [A]:
- This is a **substantial change to a project declared finished**. It changes EdgeFlow's connection model from request-response to long-lived streams.
- It would need its own design, implementation and test phase, plus sanitizer runs and new benchmarks. It is easy to get subtly wrong: leaks, stalled half-open sockets, or drain behaviour that drops every call's signaling at once.
- Operationally, every WebSocket would then depend on EdgeFlow's uptime, so an EdgeFlow restart would disconnect every client.

Verdict: **not recommended for the first release** [A]. It may be reconsidered later as a separate EdgeFlow project if there is a measured reason.

**Option B2 — the entry proxy routes WebSocket traffic directly to the Realtime Gateway**

How it works [A]:
- Caddy and Nginx both proxy WebSocket upgrades.
- Caddy does this by default in `reverse_proxy`.
- Nginx needs `proxy_http_version 1.1` and explicit `Upgrade`/`Connection` headers, plus a raised `proxy_read_timeout` so heartbeating connections are not cut [U].
- Both can spread connections across several gateway instances: Caddy has active health checks; open-source Nginx has passive failure detection only [U].
- No stickiness is required [J].

Consequences [A]:
- EdgeFlow is not involved, so an EdgeFlow restart does not touch signaling.
- Long-lived connections depend on the entry proxy instead. A reload or restart of the entry proxy may close or keep existing upgraded connections, depending on the product and settings. Nginx keeps old workers until connections finish or `worker_shutdown_timeout` expires; Caddy has stream-closing options on config reload. **This must be tested before launch** [U].
- **Draining a Realtime Gateway instance** has to be done by Jingle itself, because the entry proxy will not drain upgraded connections for it:
  1. take the instance out of the entry proxy's upstream list (or let it fail its health check);
  2. send the reconnect hint or `session.resync`;
  3. close its sockets ([deployment-and-scalability.md](system-design/deployment-and-scalability.md) §7).
- **Horizontal scaling:** add gateway instances to the entry proxy's upstream list. Gateway membership is then managed in the entry proxy's configuration, not in EdgeFlow's registry. That gives two membership sources, and both must be kept in step by deploy tooling.

Verdict: **recommended** [A].

**Option B3 — other architectures considered** [A]

| Alternative | Assessment |
|---|---|
| Expose the Realtime Gateway directly with its own TLS | Duplicates certificate handling inside the Node.js process, gives up the shared edge for rate limiting and Origin checks, and needs a second public port or hostname. Not recommended. |
| Replace WebSocket with HTTP long-polling through EdgeFlow | Would contradict the finalized real-time design ([realtime-communication.md](system-design/realtime-communication.md)). EdgeFlow's buffered request model and timeouts also suit long-held requests poorly. Not recommended. |
| A layer-4 TCP passthrough for WebSocket | Hides the client address and headers from the edge unless the PROXY protocol is used, and needs TLS termination elsewhere. More moving parts than B2 for no gain on one host. Not recommended. |

### 5.3 C. TLS and HTTPS

EdgeFlow terminates plain HTTP/1.1 only [R][V]. The entry proxy must provide the following [A]:

- **HTTPS termination:** Caddy or Nginx on 443, with HTTP on 80 used only for redirects and the certificate challenge. Clients use HTTP/2 or HTTP/1.1 to the entry proxy; the entry proxy uses HTTP/1.1 to EdgeFlow.
- **Certificate renewal:** Caddy obtains and renews certificates automatically. Nginx needs an external ACME client (for example certbot) and a reload hook. Renewal failure must raise an alert ([techstack.md](techstack.md) §11).
- **Secure forwarding to EdgeFlow:**
  - EdgeFlow has no TLS, so the hop from the entry proxy to EdgeFlow, and from EdgeFlow to the API, is **plain HTTP**.
  - On a single VPS this hop stays on a private Docker network inside the host, which is acceptable.
  - If the components are ever split across hosts, this hop crosses the network unencrypted, and an encrypted private network or tunnel becomes mandatory.
- **Trusted proxy headers:**
  - The entry proxy sets `X-Forwarded-For` to the real client address, overwriting any client-supplied value.
  - It sets `X-Forwarded-Host` and its own scheme header.
  - Because EdgeFlow always overwrites `X-Forwarded-Proto` with `http`, Jingle should not rely on it; see section 5.1. Do not use Nginx's `$proxy_add_x_forwarded_for` pattern from untrusted clients, because it appends to the client-supplied value [U].
- **Client IP preservation:**
  - The real IP survives only through `X-Forwarded-For`: EdgeFlow appends the entry proxy's address [V].
  - Jingle's API reads it at a fixed position.
  - The WebSocket path (B2) gets it directly from the entry proxy.
  - EdgeFlow's own rate limiter cannot use it (section 5.1).
- **Network isolation:**
  - Only the entry proxy publishes ports 80 and 443. TURN publishes its own ports (section 5.6).
  - EdgeFlow, the API, the Realtime Gateway, Workers, PostgreSQL and Valkey/Redis publish nothing to the internet.
  - EdgeFlow's Compose file already binds to loopback by default and publishes no database or Redis port [R].
  - A host firewall enforces the same.
  - `/services` and `/metrics` share EdgeFlow's listener with proxied traffic [R], so the entry proxy must forward **only** the `/proxy/...` routes it builds and never pass `/services`, `/metrics`, `/health` or `/echo` from the internet [A].

### 5.4 D. Multiple EdgeFlow instances

| Aspect | Behaviour | Source |
|---|---|---|
| Registry consistency | All instances read one PostgreSQL registry, so membership is consistent within each instance's snapshot TTL and refresh interval | [R] |
| Shared rate limiting and cache | Shared through Redis with atomic Lua scripts. For Jingle both are recommended **off** or limited (sections 4 and 5.1), so this sharing brings little | [R] |
| Circuit breakers | **Per process, in memory, lost on restart.** Each instance learns about a failing backend separately, so a sick backend receives up to `failure_threshold` failures *per gateway instance* | [R] |
| Health checkers | Each instance runs its own checker and persists transitions to the shared registry. Two checkers that disagree, for example during a partial network fault, could overwrite each other's `health_status` and make an instance flap. This was **not verified** in the source or by test | [R], [U] |
| Dynamic membership | Each instance picks up registry changes on its own refresh schedule | [R] |
| Failure and restart | A restarted instance starts with closed circuits and an empty connection pool. While it is down, the upstream entry point must stop sending to it: Caddy with health checks, or Nginx with passive failure detection | [R], [A] |
| Configuration consistency | Each instance reads its own YAML file. Identical files must be ensured by deployment (one file mounted into every container). Unknown keys are rejected at startup, which helps catch drift | [R], [A] |
| Required shared state | Only the PostgreSQL registry (plus Redis if the cache or rate limiter is on). There is no gossip between instances | [R] |

**Conclusion** [A]: several EdgeFlow instances on **one VPS** protect only against a crash or restart of a single EdgeFlow process. They do not protect against the host, the entry proxy or PostgreSQL failing, so **this is not high availability**. Running several instances doubles health-check traffic and introduces the unverified health-writer conflict above. For the initial single-VPS deployment, **one EdgeFlow instance** with a container restart policy is sufficient. Revisit this when the API runs on more than one host.

### 5.5 E. Workers and background jobs

- **Do not register Background Workers with EdgeFlow** [A]. They serve no inbound HTTP traffic [J]: they claim work by leases, dispatch the outbox, and run matchmaking loops and scheduled jobs ([backend-architecture.md](system-design/backend-architecture.md) §3.1).
- A worker's health endpoint is for the container runtime's restart policy and monitoring, not for request routing.
- **Communication between the roles stays as the architecture defines it** [J]:
  - the durable store and the transactional outbox (AD-16) for consistent side effects;
  - the Event Bus for cross-instance deliveries and domain events;
  - the Ephemeral State Store for queues, leases and presence.
- How the Event Bus and Ephemeral State Store are realized is still open: Valkey, or a PostgreSQL-only start. It is decided in `database.md` under OD-28 ([open-decisions.md](system-design/open-decisions.md)).
- **EdgeFlow is not a message bus and should not be used for traffic between roles** [A]. Routing internal calls through it would add a hop, a single point of failure and HTTP semantics to what are asynchronous flows.

### 5.6 F. WebRTC media

| Traffic | Protocol | Path | Through EdgeFlow? |
|---|---|---|---|
| Signaling (SDP offers and answers, ICE candidates) | WebSocket over TLS | Browser → entry proxy → Realtime Gateway (Option B2) | **No.** EdgeFlow cannot carry WebSocket [V] |
| TURN credential issuance | Delivered inside `match.found` over the same WebSocket [J] | As above | **No** |
| STUN (address discovery) | UDP (also TCP) to the STUN/TURN server | Browser → coturn directly | **No.** EdgeFlow is HTTP-only [R] |
| TURN relay (fallback media) | UDP/TCP, and TLS on its own port, plus a relay port range | Browser → coturn → peer | **No.** coturn needs its own published ports |
| Peer-to-peer media | SRTP over UDP between browsers | Browser ↔ browser | **No.** It never touches Jingle servers (AD-12) |

[A] Media must never be routed through EdgeFlow or any HTTP gateway: it is not HTTP, it is latency-sensitive, and it would break the end-to-end encrypted, server-free media design (AD-12).

TURN keeps its own capacity, cost and privacy concerns:
- TURN bandwidth cost [J: [techstack.md](techstack.md) §8].
- Peer IP exposure (OD-08).
- coturn on the same VPS is suitable only for an early controlled test [J: [techstack.md](techstack.md) §3.2].

EdgeFlow does not change any of these.

### 5.7 G. Security

| Area | Finding | Required action [A] |
|---|---|---|
| Registry API authentication | Off unless `admin.token_env` is set. When set, `/services/**` requires a bearer token compared in constant time; an empty named variable stops startup [R][V: `src/network/AdminAuthHandler.cpp`]. Whoever controls the registry can point the proxy at any reachable `host:port`, which is SSRF-like [R] | **Always set `admin.token_env`.** Never expose `/services` through the entry proxy. Only deploy tooling holds the token |
| Admin token handling | The token is read from an environment variable named in the configuration. There is one shared token for all registry operations, with no scopes and no rotation mechanism beyond restarting with a new value [R] | Store it with Jingle's other secrets ([security.md](system-design/security.md) §3.4), keep it out of git and logs, and rotate it by restarting with an overlap plan |
| Metrics endpoint | Unauthenticated; exposes counts, latencies and Redis state [R] | Block it at the entry proxy. Scrape it only from the internal network |
| Client IP trust and spoofing | EdgeFlow does not trust `X-Forwarded-For` for its own decisions, but it **forwards and extends** any chain it receives [V] | The entry proxy overwrites `X-Forwarded-For`. Jingle reads a fixed position. Only isolation stops a client from reaching EdgeFlow or the API directly and supplying a forged chain |
| Rate-limiting identity | Peer address only. Behind a proxy, everyone shares one bucket [R][V] | Per-IP limiting off in EdgeFlow. Per-source limits at the entry proxy. Per-session limits in Jingle |
| Internal service authentication | EdgeFlow does not authenticate itself to backends, and backends do not authenticate EdgeFlow [R] | Rely on network isolation on one host. Add mutual authentication if components are split across hosts |
| Network segmentation | EdgeFlow's Compose already uses loopback binding and unpublished data ports [R] | Separate Docker networks: edge (entry proxy and EdgeFlow), application (EdgeFlow, API, gateway, workers), data (PostgreSQL, Valkey). Plus a host firewall |
| TLS boundaries | TLS ends at the entry proxy. Everything behind it is plaintext [R] | Acceptable only inside one host or an encrypted private network |
| Secrets management | Database and Redis passwords and the admin token come from environment variables named in the configuration. Literal passwords in the configuration are rejected [R] | Use the same secrets mechanism as Jingle. Never use EdgeFlow's development default password (`edgeflow_dev_password`) [R] |
| Denial of service | EdgeFlow has connection, header, body and time limits, and passed 29/29 abuse checks [R] | The entry proxy remains the first line: connection caps, per-source limits, request-size limits. Tune EdgeFlow's `max_connections` and body limits to Jingle's needs. Jingle needs no uploads; the default 1 MB body limit is sufficient [J: no file sharing in chat] |
| Unverified areas | No fuzzing campaign; base images pinned by tag, not digest; no vulnerability scan [R]. CI never confirmed by a remote run [R] | Pin the image by digest, scan it, and run EdgeFlow's test suite in Jingle's pipeline before adoption |

---

## 6. Performance and reliability assessment

### 6.1 What was measured [R]

All figures come from one shared 4-vCPU machine (AMD EPYC 7763, 15 GiB). The load generator (wrk, 2 threads, 64 connections), the gateway, the backends, PostgreSQL and Redis all ran on the same box.

| Measurement | Result |
|---|---|
| Optimized uncached proxied path (rate limiter, PostgreSQL routing, proxy, backend) | **11,637 requests/s**, p50 5.36 ms, p99 9.44 ms (from 1,935 requests/s in Phase 9) |
| Ten backends, round robin | 10,167 requests/s, p95 8.9 ms, 0 failed |
| Ten backends, weighted | 10,417 requests/s, p95 8.7 ms, 0 failed |
| Ten backends, consistent hashing | 10,722 requests/s, p95 20.6 ms, 0 failed |
| Ten backends, **least connections** | **1,808 requests/s**, p95 45.8 ms: two PostgreSQL writes per request, below its own targets |
| Failure injection (backends killed, hung, erroring, added and removed; 546,773 and 634,001 requests) | 0 failed requests; 3 circuit-breaker trips; dead or hung backends removed about 8–9 s after failure. A hung backend cost p95 6.3 s with a 10 s upstream timeout, and 10.2 ms with 1 s |
| Gateway footprint under load | 1.6–1.8 CPU cores, **about 16 MB resident memory**, 17 threads |

### 6.2 What these numbers do and do not mean for Jingle [A]

- They are **not production capacity guarantees**. The generator and the gateway competed for the same 4 vCPUs, there was no TLS anywhere, the backends were trivial, and the network was loopback.
- Jingle's HTTP API traffic consists of short authenticated JSON calls; real-time traffic is on the WebSocket path. At launch it is very likely to be far below EdgeFlow's measured ceiling [U]. Throughput is unlikely to be the constraint.
- **CPU share on a small VPS is the real cost.** At its measured peak, EdgeFlow used 1.6–1.8 cores. On a modest VPS shared with Node.js, PostgreSQL, the entry proxy and possibly coturn, its CPU use must be measured at Jingle's real load.
- EdgeFlow adds one hop. Its added latency was not measured as a gateway-versus-direct comparison under Jingle conditions.

### 6.3 Tests required before relying on EdgeFlow [A]

**Load tests** on the target VPS size, with TLS at the entry proxy:
1. HTTP API mix with session cookies: register, login, profile, saved users, reports. Compare the latency added by EdgeFlow against Caddy or Nginx → API directly.
2. Concurrent WebSocket connections and heartbeats through the entry proxy (path B2), up to the expected peak plus margin. Check memory, file descriptors and the entry proxy's limits.
3. Match bursts: many `match.join` events and signaling exchanges at once, to confirm the WebSocket path, not EdgeFlow, carries them.
4. Combined: the HTTP and WebSocket load together with PostgreSQL, workers and (if co-located) coturn, to measure CPU contention.

**Failure tests:**
1. Kill an API instance during load: no client-visible failure for `GET`s, and the expected behaviour for `POST`s.
2. Hang an API instance: confirm the chosen upstream timeout bounds the impact.
3. Restart EdgeFlow: measure the HTTP outage window, and confirm WebSocket sessions are unaffected (Option C).
4. Restart and reload the entry proxy: measure the effect on open WebSockets and the client reconnection within the grace period.
5. PostgreSQL outage: confirm EdgeFlow returns `503` quickly, and that the API and gateway fail closed as specified ([observability-and-recovery.md](system-design/observability-and-recovery.md)).
6. A rolling API deploy using `draining`: zero failed requests.
7. Realtime Gateway drain: clients reconnect and resume within the grace period.
8. If Redis or Valkey features are enabled: outage behaviour and compatibility (section 10, U-2).

---

## 7. Deployment alternatives

### 7.1 Options compared

- **Option A:** Caddy or Nginx → **one** EdgeFlow → all Jingle services.
- **Option B:** Caddy or Nginx → **several** EdgeFlow instances → all Jingle services.
- **Option C:** Caddy or Nginx → EdgeFlow for HTTP API traffic only; WebSocket goes directly to the Realtime Gateway.
- **Reference D:** Caddy or Nginx only, with no EdgeFlow. This is the baseline already in [techstack.md](techstack.md).

In every option, STUN, TURN and media bypass the HTTP layer (section 5.6), static assets are served by the static host or the entry proxy, and Background Workers are not behind a gateway.

```mermaid
flowchart LR
    U["Browser"]
    EP["Entry proxy: Caddy or Nginx, TLS"]
    EF["EdgeFlow, HTTP only"]
    API["HTTP API instances"]
    RTG["Realtime Gateway instances"]
    BW["Background Workers"]
    PG[("PostgreSQL")]
    TURN["coturn STUN and TURN"]
    U -->|"HTTPS /api"| EP
    U -->|"WSS /ws"| EP
    EP -->|"HTTP /proxy/jm-api"| EF
    EF --> API
    EP -->|"WebSocket, bypasses EdgeFlow"| RTG
    EF -.->|"registry"| PG
    API --> PG
    RTG --> PG
    BW --> PG
    U <-->|"UDP or TCP, bypasses both proxies"| TURN
    U <-->|"peer-to-peer media"| U
```

*Diagram: Option C (recommended). "Event Bus" and "Ephemeral State Store" are omitted; their form is decided under OD-28.*

| Criterion | Option A | Option B | Option C | Reference D |
|---|---|---|---|---|
| **Works today without modifying EdgeFlow** | **No.** WebSocket fails | **No.** WebSocket fails | **Yes** | Yes |
| Infrastructure cost (single VPS) | One extra container (about 16 MB RSS; CPU under load). Registry database on the existing PostgreSQL | Several extra containers, and health checks multiplied | One extra container | None extra |
| Complexity | Medium, plus WebSocket development in EdgeFlow | Highest: as A, plus multi-instance behaviour (section 5.4) | Medium. Two routing paths and two membership sources (EdgeFlow registry; entry-proxy upstreams for the gateway) | Lowest. One configuration file |
| Availability | EdgeFlow becomes a single point of failure for **all** traffic, including live signaling | Survives an EdgeFlow process crash, not a host failure | EdgeFlow is a single point of failure for HTTP only. Signaling does not depend on it | Entry proxy is the only proxy single point of failure |
| Performance | One extra hop for everything | As A, plus more CPU | One extra hop on HTTP only | No extra hop |
| Security | Larger plaintext surface. `/services` and `/metrics` must be blocked | As A, with more instances to secure | As A, but for the HTTP path only | Smallest surface |
| Maintenance | EdgeFlow WebSocket code to own (C++) | As A, plus fleet configuration | EdgeFlow configuration, registration tooling, C++ project to keep updated | Entry-proxy configuration only |
| Scaling of API instances | Dynamic through the registry | Dynamic through the registry | Dynamic through the registry | Static upstream list. Caddy dynamic upstreams possible [U] |
| Retries, circuit breaker, metrics on the API path | Yes | Yes | Yes | Basic retries and health checks in Caddy or Nginx; no circuit breaker in open-source Nginx [U] |

### 7.2 What a single VPS can and cannot guarantee [A]

**It can:**
- serve the full application from one host at low cost;
- restart crashed containers automatically;
- roll API instances without dropping HTTP requests (using EdgeFlow `draining`, or the entry proxy);
- take regular backups copied off-host;
- be restored to a new host within a recovery time that must be documented and drilled ([techstack.md](techstack.md) §3.2; [deployment-and-scalability.md](system-design/deployment-and-scalability.md) §10).

**It cannot:**
- survive host, disk, provider or network failure;
- give zero-downtime maintenance of the host itself, the database or the entry proxy;
- give point-in-time recovery unless separately configured;
- isolate noisy neighbours: TURN relay traffic, database load and gateway CPU compete;
- meet the architecture's launch shape: two instances per role across failure domains, a database replica, and a highly available ephemeral store.

EdgeFlow, in one or several instances, changes none of the points in the second list.

---

## 8. Recommendation

### 8.1 Decision proposed to the owner [A]

1. **Adopt Option C as the target topology, if EdgeFlow is adopted at all:**
   - the entry proxy (Caddy or Nginx) terminates TLS and serves or forwards static assets;
   - the entry proxy sends `/api/**` to **one** EdgeFlow instance;
   - EdgeFlow load-balances across the registered HTTP API instances;
   - the entry proxy sends the WebSocket path straight to the Realtime Gateway instances;
   - the admin surface is routed separately and network-restricted (AD-20);
   - coturn is reached directly;
   - Workers are not registered.
2. **Do not modify EdgeFlow for the first release.** WebSocket support in EdgeFlow (Option B1) is new scope, to be considered later only with a measured need.
3. **Use a minimal EdgeFlow configuration:**
   - `routing.strategy: round_robin`;
   - `proxy.connection_counting: never`;
   - a modest `routing.snapshot_ttl_ms`;
   - reliability on, with default retryable methods and a measured upstream timeout;
   - circuit breaker on;
   - **cache off**;
   - **per-IP rate limiting off** (per-source limits in the entry proxy);
   - metrics on but internal only;
   - `admin.token_env` set.
   
   This configuration does not need Redis.
4. **Timing.** With a single API instance, EdgeFlow adds a hop and a component, plus registration tooling, for little benefit.
   - A reasonable path: build Phases 1–9 against the entry proxy (Reference D), then introduce EdgeFlow as Option C when a second API instance is needed, or at Phase 10 if the owner wants it from launch.
   - Either way, the decision belongs to gate G2. It must not be made silently in implementation.
   - *(2026-12-11, owner decision)*: **superseded.** The owner chose EdgeFlow from the initial launch, even with one API instance. The extra hop and component are accepted. EdgeFlow work now starts in Phase 1 ([Phases.md](Phases.md) task 1.11).
5. **Choosing the entry proxy** (Caddy or Nginx) remains an owner decision (now OD-35). Caddy gives automatic certificates and active health checks. Nginx gives built-in per-source rate limiting. Both handle WebSocket [U].

### 8.2 Capability classification

| Capability | Classification |
|---|---|
| HTTP/1.1 reverse proxying of the HTTP API | Requires configuration (entry-proxy rewrite to `/proxy/{service}`) |
| PostgreSQL registry | Requires configuration (separate database and user on Jingle's server) |
| Service registration and deregistration, `draining` deploys | Requires Jingle Mingle modification (deploy tooling) |
| HTTP health checking | Requires configuration and Jingle Mingle modification (uniform `/health` readiness endpoint) |
| Round Robin | Requires configuration |
| Weighted routing | Reusable as-is (not needed initially) |
| Least Connections | Not recommended |
| Consistent hashing | Not recommended |
| Upstream connection pooling | Reusable as-is |
| Retries with backoff and jitter | Requires configuration (time budget and upstream timeout) |
| Circuit breaker and failover | Reusable as-is |
| Graceful shutdown and draining | Reusable as-is |
| Response cache | Not recommended |
| Rate limiting per IP | Requires EdgeFlow modification (trusted-proxy client identity). Until then, Not recommended |
| Rate limiting per service | Requires configuration (optional global ceiling) |
| Rate limiting per API key | Not recommended (Jingle uses session cookies) |
| Per-source edge rate limiting | Requires an additional component (the entry proxy) |
| Prometheus metrics | Requires configuration (internal-only exposure) |
| Admin token | Requires configuration (a secret in Jingle's secrets mechanism) |
| Docker and Compose image | Requires configuration (networks, secrets, digest pin) |
| TLS termination | Requires an additional component (Caddy or Nginx) |
| WebSocket proxying | Requires an additional component (entry proxy, Option B2). Requires EdgeFlow modification if ever routed through EdgeFlow (B1) |
| Trusting forwarded scheme and client IP in Jingle | Requires Jingle Mingle modification (configured public origin; fixed-position `X-Forwarded-For`) |
| STUN, TURN, media through EdgeFlow | Not recommended |
| Background Workers behind EdgeFlow | Not recommended |
| Multiple EdgeFlow instances on one VPS | Not recommended initially (no host-level availability gain) |

### 8.3 Minimum work before production use [A]

1. **Owner approval at G2** of EdgeFlow as a stack component. *(2026-12-11: the direction is owner-approved and recorded in [techstack.md](techstack.md) §5A. G2 as a whole is still pending.)*
2. Entry-proxy configuration:
   - TLS and renewal;
   - `/api` rewrite to `/proxy/jm-api`;
   - WebSocket route to the gateway;
   - overwrite of `X-Forwarded-For`;
   - **deny** `/services`, `/metrics`, `/health` and `/echo` from outside;
   - per-source rate and connection limits.
3. The EdgeFlow configuration in section 8.1, item 3, reviewed and kept in version control without secrets.
4. A separate EdgeFlow database and least-privilege user on the PostgreSQL server. The admin token, and that user's password, are set through the secrets mechanism.
5. Deploy tooling for registration, `draining`, deregistration and cleaning up stale entries.
6. Jingle API changes:
   - a readiness endpoint;
   - client IP read from a fixed `X-Forwarded-For` position;
   - no reliance on `Host` or `X-Forwarded-Proto`;
   - `X-Request-Id` logged.
7. Network isolation: Docker networks plus a host firewall; nothing but the entry proxy and coturn published.
8. The EdgeFlow image pinned by digest and scanned; EdgeFlow's test suite run in Jingle's pipeline; the remote CI confirmed.
9. The load and failure tests in section 6.3, passed on the target VPS.
10. Runbooks for EdgeFlow restart, token rotation and registry repair. Alerts on EdgeFlow health, 5xx rate and circuit trips.

---

## 9. Effect on open decisions and existing documents

None of the following is changed by this assessment. Each item is for the owner to decide.

*(2026-12-11, owner decision)*: after the owner's decision, the affected documents were updated:
- [architecture.md](architecture.md) gained AD-26, a two-layer Edge Gateway;
- [techstack.md](techstack.md) gained §5A;
- [Phases.md](Phases.md) gained tasks 1.11, 5.9 and 9.11, and EdgeFlow work in Phase 10. Because EdgeFlow is used from launch, Phase 1 now does the local integration, not only reserves it;
- [security.md](system-design/security.md), [deployment-and-scalability.md](system-design/deployment-and-scalability.md), [backend-architecture.md](system-design/backend-architecture.md) and [open-decisions.md](system-design/open-decisions.md) were updated.

The table below is the pre-decision analysis.

| Item | Effect of adopting EdgeFlow [A] |
|---|---|
| **G0** (architecture approval) | No architecture change is needed. EdgeFlow and the entry proxy together *implement* the logical Edge Gateway, and its responsibilities ([architecture.md](architecture.md) §3) are kept. The [deployment-and-scalability.md](system-design/deployment-and-scalability.md) §3.1 diagram would later show the concrete edge components. |
| **G2 / OD-31** (technology stack) | EdgeFlow is **not** in the revised [techstack.md](techstack.md). Adding it is a stack change. It adds a C++ component to operate and patch, which the owner should weigh against principle 6 of that document ("minimize the number of infrastructure systems"). If adopted, techstack §2, §3.2 and §9 would need updates. |
| **OD-27** (targets) and **OD-30** (topology) | Unchanged by EdgeFlow. A single VPS remains a single point of failure. Several EdgeFlow processes on one host do not provide high availability (section 5.4). The owner's decision on accepting single-VPS availability is still required. |
| **OD-28** (ephemeral state and reservation) | EdgeFlow does not take part in matchmaking reservation, the Event Bus or role communication (section 5.5). If Valkey is adopted and EdgeFlow's Redis features are ever enabled, do not share one Valkey instance with conflicting eviction policies: EdgeFlow's Compose uses `volatile-ttl` with no persistence [R]. |
| **OD-08** (IP exposure) | Unaffected. Media bypasses EdgeFlow. |
| Real-time design ([realtime-communication.md](system-design/realtime-communication.md)) | Compatible with Option C: no stickiness needed. The drain procedure must be implemented by Jingle together with the entry proxy. |
| Security ([security.md](system-design/security.md) §3.3, §3.4) | Edge per-source rate limiting must sit in the entry proxy, not EdgeFlow. Secrets gain the EdgeFlow admin token and registry database password. |
| [Phases.md](Phases.md) | If adopted, EdgeFlow work would belong mainly to Phase 10 (production edge), with test work in Phase 9. Phase 1 would only reserve the readiness endpoint and forwarded-header handling. The roadmap stays at 10 phases. |

**Candidate open decisions** (proposed in the assessment; their status after the owner decision on 2026-12-11 is shown):

| Candidate | Question | Status (2026-12-11) |
|---|---|---|
| EF-1 | Adopt EdgeFlow at all? If so, from launch or only when a second API instance exists? | **Decided by the owner:** adopted from launch, one instance (AD-26) |
| EF-2 | Caddy or Nginx as the entry proxy, given the needs for WebSocket draining, rate limiting and certificates? | Open, registered as **OD-35** |
| EF-3 | Who maintains EdgeFlow, a finished C++ project, for security fixes and dependency updates? | Open, registered as **OD-38** |
| EF-4 | Add a trusted-proxy client-identity setting to EdgeFlow, as a future EdgeFlow change, so that its per-IP rate limiting works behind a proxy? | Open, registered as **OD-36** |
| EF-5 | Ever add WebSocket proxying to EdgeFlow (Option B1)? | Open, registered as **OD-37** |

---

## 10. Assumptions and unresolved questions

| ID | Assumption or question | Why it matters |
|---|---|---|
| U-1 | Caddy and Nginx behaviour described here was **not** verified in this session: WebSocket handling on reload, Caddy's lack of a built-in rate limiter, open-source Nginx's lack of active health checks, `$proxy_add_x_forwarded_for` semantics. | It affects the choice in EF-2 (now OD-35) and the drain design. Verify against current official documentation before G2. |
| U-2 | Valkey compatibility with EdgeFlow's own Redis client and Lua scripts is assumed but untested. | It only matters if EdgeFlow's cache or rate limiter is enabled; the recommendation keeps both off. |
| U-3 | Two EdgeFlow health checkers writing the same registry rows could flap an instance's health. Not verified in the source. | It only matters for Option B. |
| U-4 | Jingle's launch traffic is assumed to be far below EdgeFlow's measured throughput. | No Jingle traffic model exists yet. Section 6.3 tests would establish it. |
| U-5 | The local EdgeFlow working copy matches GitHub `main` (no new fetch). | If later commits exist, re-check sections 4 and 5. |
| Q-1 | Should the admin console and admin API go through EdgeFlow, or through a separate, more restricted entry-proxy route? | AD-20 requires a separate, network-restricted surface. |
| Q-2 | What upstream timeout fits Jingle's slowest legitimate API operation? | It bounds the hung-backend cost (section 6.1). |
| Q-3 | How should the two membership sources (EdgeFlow registry for the API; entry-proxy upstreams for the gateway) be kept consistent? | It is an operational risk of Option C. |

---

## 11. Validation record

| Check | Result |
|---|---|
| Jingle documents inspected | [architecture.md](architecture.md), [techstack.md](techstack.md), [Phases.md](Phases.md), [overview.md](system-design/overview.md), [backend-architecture.md](system-design/backend-architecture.md), [realtime-communication.md](system-design/realtime-communication.md) (the realtime document's actual name), [webrtc-and-media.md](system-design/webrtc-and-media.md) (the media document's actual name), [deployment-and-scalability.md](system-design/deployment-and-scalability.md), [security.md](system-design/security.md), [open-decisions.md](system-design/open-decisions.md) |
| EdgeFlow sources inspected | `README.md`, `docs/SECURITY.md`; source files `src/proxy/ProxyHeaders.cpp`, `src/proxy/UpstreamClient.cpp`, `src/proxy/ProxyHandler.cpp`, `src/gateway/PolicyHandler.cpp`, `src/network/HttpConnection.cpp`, `src/network/AdminAuthHandler.cpp`, `src/config/ConfigManager.cpp`, `include/edgeflow/routing/LoadBalancer.hpp`, `include/edgeflow/network/RequestHandler.hpp` |
| Facts verified in source **[V]** | `Upgrade` stripped; `101` rejected; no TLS code; routing only under `/proxy/{service}` with the prefix stripped; `X-Forwarded-Proto` forced to `http`; `X-Forwarded-For` chain kept and extended with the TCP peer; client identity for rate limiting and consistent hashing is the TCP peer; registry bearer-token check limited to `/services`; global routing strategy and global health-check path |
| Not re-run | EdgeFlow's 828 tests, benchmarks and failure-injection runs (README figures only) |
| Decision IDs referenced | AD-01, AD-03, AD-04, AD-09, AD-12, AD-16, AD-19, AD-20; OD-08, OD-27, OD-28, OD-30, OD-31; gates G0–G3. All exist in [architecture.md](architecture.md), [open-decisions.md](system-design/open-decisions.md) and [Phases.md](Phases.md). EF-1 … EF-5 are candidates only. |
| Documents changed | **None** except this new file. EdgeFlow repository untouched. |
| Gates | G0, G1, G2 and G3 all remain unmet. |
| **Owner decision update (2026-12-11)** | Added the owner-decision section and dated notes. EF-1 is decided. EF-2 … EF-5 are registered as OD-35, OD-38, OD-36 and OD-37. New references: AD-26 and OD-35 … OD-38, all defined in [architecture.md](architecture.md) and [open-decisions.md](system-design/open-decisions.md). The analysis in sections 1–8 is unchanged. EdgeFlow repository untouched. G0, G1, G2 and G3 all remain unmet. |
