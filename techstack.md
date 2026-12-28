# Jingle Mingle — Technology Stack

> **Status: APPROVED by the owner at gate G2 on 2026-12-11.** The approved decisions are listed in the [owner G2 approval record](#owner-g2-approval-record-2026-12-11) directly below. Where the body of this document (written as the revised proposal) differs from that record, **the record prevails**.
> **Last reconciled:** 2026-12-11 against [architecture.md](architecture.md) (AD-01 … AD-26), [system-design/](system-design/README.md) (OD-01 … OD-42), [Phases.md](Phases.md) and [edgeflow-integration-assessment.md](edgeflow-integration-assessment.md).
>
> This document does not:
> - approve the architecture. G0 was approved separately by the owner on 2026-12-11 ([architecture.md](architecture.md)). The database design (G3) was approved separately by the owner on 2026-12-11 and is recorded in [database-decisions.md](database-decisions.md);
> - start Phase 1 or authorize implementation or deployment;
> - close any open decision other than OD-31 (stack) and OD-35 (entry proxy), which the G2 approval decided.
>
> **Fact labels:**
> - **[verify]**: a statement about third-party software or pricing that was not re-checked against current official sources in this revision. It must be checked before G2 approval or before pinning versions in Phase 1.
> - **[estimate]**: a sizing figure that is a planning assumption, not a measurement.


**[verify] re-check, 2026-12-28 (Phase 9 final pass; web search of official or primary sources, not a substitute for re-checking before pinning or buying anything).**

| Statement | Result |
|---|---|
| Redis licensing changed in 2024 to 2025 | **Confirmed.** March 2024: Redis 7.4 onward under RSALv2 and SSPLv1 (not OSI-approved); Valkey forked on 2024-03-28 from the BSD-3 Redis 7.2.4 under the Linux Foundation; May 2025: Redis 8 adds AGPLv3 as a third option. Valkey stays the choice here |
| Argon2id through `argon2` or `@node-rs/argon2` | **Resolved by the build:** `argon2` (`^0.45.3`) is used in `apps/server` |
| `NOTIFY` serializes commits at high rates | **Confirmed** in PostgreSQL mailing-list reports and write-ups (a global lock is held through the commit's WAL flush; one report measured about 1,000 ordered notifying commits a second). Whether a newer PostgreSQL release removes it is reported inconsistently; the design does not depend on `NOTIFY` |
| Nginx open source has no active health checks | **Confirmed:** active `health_check` is NGINX Plus only; open source has passive checks |
| Caddy rate limiting needs a third-party module | **Confirmed:** `caddy-ratelimit` is not in the standard build and needs a custom build |
| pgBackRest or WAL-G for base backups plus WAL archiving | **Both actively maintained** (pgBackRest 2.59.0, 2026-07; WAL-G 3.0.10, 2026-11). Not used: OD-42 is open |
| graphile-worker or pg-boss as a durable job runner | **Not re-checked** (no result found). Not used by the build: the outbox and workers are the project's own |
| GitHub Actions "within the free allowance" and the overage price | **Not settled.** Official docs show minute allowances by plan (2,000 on Free, 3,000 on Pro and Team) and free standard runners on public repositories; third-party posts claim a dollar-based change that could not be confirmed. Check the repository's visibility and the billing page before relying on "free" |

## Owner G2 approval record (2026-12-11)

The owner approved G2 with the following decisions. They are the approved technology direction for G3 and later phases. G2 approval does **not** authorize implementation or deployment.

1. **Application:** TypeScript; React + Vite; Tailwind CSS, Radix UI and selected shadcn/ui components; HTTP API on Node.js + Fastify; Realtime Gateway on Node.js + `ws`; Background Workers in the same codebase as a separate runtime role; EdgeFlow as the API gateway and HTTP load balancer, within its documented limitations.
2. **Data:** **PostgreSQL** is the permanent, authoritative system of record. **Valkey is used** for temporary, performance-oriented state (presence, matchmaking queues, temporary connection state, rate limits, session-scoped data) and must never become the permanent source of truth.
3. **Authentication:** in-house, with vetted primitives: Argon2id; cryptographically secure random session tokens, stored only as hashes; Secure, HttpOnly, appropriately configured SameSite cookies; revocation and rotation; registered sessions persisted in PostgreSQL with temporary caching; guest sessions in PostgreSQL with expiry, cached in Valkey (G3, DBD-63). Email policy unchanged (AD-25): no verification or delivery, unique syntactically valid addresses stored as unverified, no email-based reset, no invented alternative recovery.
4. **Hosting:** **zero-cost-first.** Initial hosting budget target ₹0. Initial capacity target **1,000 total unique users** (registered, guest, active and video-call users together), **not** 1,000 concurrent users. Prefer free tiers and usage-based services; Cloudflare preferred for frontend, DNS and edge services; Render or another compatible free provider may be evaluated for backend services; no mandatory paid VPS; do not assume every component runs on Cloudflare Workers; keep portability. The domain will be bought from Hostinger at deployment time and may use Cloudflare DNS.
5. **EdgeFlow:** retained. HTTP API gateway only; no WebSocket proxying; no native TLS. Caddy handles TLS and entry routing. HTTP API requests pass through EdgeFlow; WebSocket traffic goes from Caddy straight to the Realtime Gateway; STUN, TURN and media bypass EdgeFlow. Per-IP rate limiting and consistent hashing stay off behind the proxy until trusted-proxy behaviour exists and is verified. EdgeFlow is neither the message bus nor a security boundary.
6. **WebRTC:** native browser WebRTC; direct peer-to-peer first; STUN; TURN fallback; short-lived, call-scoped TURN credentials; no recording by default; users are clearly told that direct P2P may expose their IP address to the peer; TURN and media stay separate from EdgeFlow.
7. **Entry proxy, secrets, monitoring:** **Caddy** (automatic HTTPS, static files, HTTP API routed through EdgeFlow, WebSocket routed directly to the Realtime Gateway); secrets in protected host files, never in source code or Git; Prometheus and Alertmanager where practical; structured logs; tracing introduced gradually.
8. **Cost principle:** no fixed monthly subscriptions initially; do not buy a VPS because an earlier proposal named one; evaluate PostgreSQL persistence, Valkey availability, WebSocket limits, Docker and C++ support, TURN bandwidth, backups and provider limits before choosing services; never claim the ₹0 target is guaranteed until provider compatibility and limits are verified (OD-41).
9. **G2 and G3:** G2 sets the direction; G3 defines schemas, tables, constraints, indexes, transactions, Valkey structures and recovery. Approved G2 decisions are not reopened unless a technical incompatibility is found, documented and put to the owner.

**Body sections superseded or narrowed by this record** (kept unchanged below as the proposal text; not rewritten in this session):

| Section | Proposal text | Approved position |
|---|---|---|
| §2, §6.3, §6.4, A.8 | Valkey optional; PostgreSQL-only start possible | Valkey is used; PostgreSQL authoritative. The G3 reservation design is in [database-design.md §8](database-design.md#8-matchmaking-reservation-design). |
| §3.2, §3.4, §3.5, A.12 | One application VPS plus a TURN host, Docker Compose in production | Zero-cost-first hosting on free tiers; providers to verify and choose (OD-41). Docker Compose remains usable for local development. |
| §7.1 | Compare an authentication library with a custom module | In-house authentication with vetted primitives |
| §11.3, A.13 | PITR through WAL archiving on the server | Backup method open (OD-42) |
| §12 | VPS cost model | ₹0 target; usage-based costs; verification first |
| A.10, OD-35 | Caddy or Nginx | Caddy |
| §15.1 | Ten items to review before G2 | Historical: G2 is approved |

## Contents

1. [Goals and operating principles](#1-goals-and-operating-principles)
2. [Recommended stack at a glance](#2-recommended-stack-at-a-glance)
3. [Initial architecture and deployment](#3-initial-architecture-and-deployment)
4. [Frontend decisions](#4-frontend-decisions)
5. [Backend and realtime decisions](#5-backend-and-realtime-decisions)
5A. [HTTP API gateway: EdgeFlow](#5a-http-api-gateway-edgeflow)
6. [Database, ephemeral state and event bus](#6-database-ephemeral-state-and-event-bus)
7. [Authentication and account email policy](#7-authentication-and-account-email-policy)
8. [WebRTC, TURN and camera processing](#8-webrtc-turn-and-camera-processing)
9. [Security, privacy and safety](#9-security-privacy-and-safety)
10. [Testing and quality](#10-testing-and-quality)
11. [Logging, monitoring and recovery](#11-logging-monitoring-and-recovery)
12. [Hosting, cost and operations policy](#12-hosting-cost-and-operations-policy)
13. [Deliberately deferred or rejected technologies](#13-deliberately-deferred-or-rejected-technologies)
14. [Version and maintenance policy](#14-version-and-maintenance-policy)
15. [Open decisions and G2 review items](#15-open-decisions-and-g2-review-items)
16. [Approval status](#16-approval-status)
- [Appendix A. Component evaluations](#appendix-a-component-evaluations)
- [Appendix B. Cross-reference to decisions and phases](#appendix-b-cross-reference-to-decisions-and-phases)
- [Appendix C. Reconciliation record (2026-12-11)](#appendix-c-reconciliation-record-2026-12-11)

## 1. Goals and operating principles

1. Prefer free and open-source software where practical.
2. Keep the initial system operable by a small team.
3. Avoid paid managed infrastructure until usage or reliability requirements justify it. A managed service is proposed only where its cost is justified against self-hosting (Appendix A).
4. Preserve the documented modular-monolith architecture (AD-01, pending G0 approval) and its HTTP API, Realtime Gateway and Background Worker boundaries.
5. Keep the security, privacy, atomic-matchmaking and data-integrity requirements. Cost reduction must not weaken them.
6. Use one main programming language (TypeScript) and minimize the number of infrastructure systems. The owner has accepted EdgeFlow, a separate C++20 system, as a deliberate exception (section 5A).
7. Start locally, deploy simply, and scale only in response to measured needs.
8. No external AI APIs. Camera enhancement stays on the device (AD-13).
9. No unapproved third-party services. Each external service in this document is named as a proposal, or as an open choice, for the owner to approve.

## 2. Recommended stack at a glance

| Layer | Initial choice | Status | Notes |
|---|---|---|---|
| Language | TypeScript (strict) | Proposed | Shared across browser, server and the shared-contracts package |
| Web application | React + Vite | Proposed | Static single-page application; no server-rendering tier |
| Styling | Tailwind CSS | Proposed | Responsive design system |
| UI primitives | Radix UI primitives; selected shadcn/ui components copied into the repository | Proposed | Accessible primitives. Add only the components that are needed |
| Client routing | React Router | Proposed | |
| Client state | React state, plus a small Zustand store for shared in-memory state | Proposed | No persistent storage of sensitive state |
| Call lifecycle | A small explicit TypeScript state machine | Proposed | XState only if complexity justifies it |
| HTTP API | Node.js LTS + Fastify | Proposed | One backend codebase, with three runtime roles (AD-01) |
| Realtime Gateway | Node.js LTS + `ws`; native browser WebSocket | Proposed | Reached directly from the entry proxy, not through EdgeFlow (AD-26) |
| Background Workers | Node.js processes from the same codebase | Proposed | Not registered with EdgeFlow. A PostgreSQL-backed job runner only when durable jobs need one |
| Validation and contracts | Zod; OpenAPI for HTTP; a documented event catalogue | Proposed | Runtime validation at every trust boundary |
| Durable Store | PostgreSQL | Proposed | System of record; one server initially |
| SQL access | Kysely, or explicit parameterized SQL (one chosen in Phase 1) | Proposed | Explicit transactions and row locks must stay visible |
| Ephemeral State Store | **Open (OD-28, decided at G3):** PostgreSQL-only, or Valkey | Open | Section 6.3 sets out the consequences of each approach |
| Event Bus | **Follows OD-28:** PostgreSQL outbox with `LISTEN/NOTIFY` wake-ups, or Valkey Pub/Sub or Streams | Open | Transactional outbox in PostgreSQL in both cases (AD-16) |
| Video and audio | Native browser WebRTC, peer-to-peer first | Proposed | No media server or SFU (AD-12) |
| STUN/TURN | coturn, self-hosted | Proposed | Time-limited shared-secret credentials (AD-11); private ranges denied |
| Camera enhancement | WebGL2 and browser APIs | Proposed | Local only (AD-13) |
| Entry proxy | **Caddy or Nginx (OD-35, open)** | Open | TLS, certificates, static assets, per-source limits, WebSocket routing, blocking of internal gateway paths |
| HTTP API gateway | **EdgeFlow**, one instance | **Owner-approved direction** (2026-12-11) | HTTP API traffic only. Section 5A |
| Containers | Docker + Docker Compose | Proposed | Local development and the single-VPS deployment |
| Secrets | Docker Compose file-based secrets on the host; secret **names** only in the example environment file | Proposed | A reduced form of the secrets-management requirement; the owner must accept it at G2 (section 9.2) |
| Backups | PostgreSQL base backups plus continuous WAL archiving to encrypted off-host storage (tool: pgBackRest or WAL-G) | Proposed | Provides point-in-time recovery. Storage provider open (section 12) |
| Logs | Structured JSON logs (Fastify's built-in logger) with redaction | Proposed | Host log rotation; retention per OD-20 |
| Metrics and alerts | Prometheus-format metrics from every component; a small self-hosted Prometheus and Alertmanager | Proposed | The alert delivery channel is open (section 11) |
| Traces | Correlation IDs from Phase 1; OpenTelemetry tracing added incrementally | Proposed | |
| Tests | Vitest, React Testing Library, Playwright, k6 | Proposed | Real PostgreSQL (and Valkey, if adopted) in integration tests |
| Code quality | ESLint, Prettier, TypeScript checks | Proposed | |
| CI | GitHub Actions | Proposed | Within the free allowance [verify] |
| Email | **No email delivery of any kind** | **Owner decision (AD-25)** | No verification, reset or notification email |
| Hosting | Local first; one modest VPS for the initial public deployment, plus a separately sized TURN host | Proposed, subject to OD-27 and OD-30 | Provider and region open (section 12) |

## 3. Initial architecture and deployment

### 3.1 Local development

Docker Compose runs the dependencies, and the application runs in development mode:
- React + Vite development server;
- the Node.js HTTP API (Fastify), Realtime Gateway (`ws`) and Background Worker processes;
- PostgreSQL, with Jingle's database and EdgeFlow's separate registry database;
- Valkey, only if OD-28 adopts it;
- coturn, for realistic relay testing;
- one EdgeFlow container in front of the HTTP API (section 5A). Locally it is reached on loopback until the entry proxy is chosen (OD-35).

Local development needs no cloud account and no paid service.

### 3.2 Initial public deployment

The smallest deployment that can be operated safely:
- **Application VPS** (one Linux host, Docker Compose):
  - the entry proxy (OD-35), serving the static Web Client and Admin Console bundles;
  - one EdgeFlow instance;
  - HTTP API, Realtime Gateway and Background Worker containers from the same image;
  - PostgreSQL;
  - Valkey only if OD-28 adopts it;
  - the monitoring stack (section 11).
- **TURN host:** coturn on a separately sized host with a public IP. Relay load must not compete with the database and application. coturn may share the application VPS only for an early, controlled test.
- **Off-host backup storage:** encrypted base backups and WAL archives (section 11.3).

Static assets are served by the entry proxy, so no CDN or static-hosting service is needed initially. A CDN is a later, owner-approved option (section 13). The Admin Console and admin API use a separate origin (AD-20), restricted at the entry proxy. Whether the admin API goes through EdgeFlow is open ([edgeflow-integration-assessment.md](edgeflow-integration-assessment.md) §10, Q-1).

**Availability.** A single VPS is a cost-saving starting point, not a high-availability design.
- The VPS is a single point of failure, and so is the one EdgeFlow instance for HTTP API traffic.
- It does not meet the launch shape in [deployment-and-scalability.md](system-design/deployment-and-scalability.md) §10 and §11.1: two instances per role across failure domains, a durable-store replica, and a highly available ephemeral store.
- Before launch, the owner either provisions that shape or explicitly accepts reduced availability (OD-27, OD-30). This document does not decide that.
- Either way, the deployment needs:
  - off-host backups and a tested restore;
  - documented recovery steps;
  - host firewall rules;
  - an update procedure;
  - monitoring and alerts;
  - container resource limits.

### 3.3 Traffic paths

```mermaid
flowchart LR
    B["Browser"]
    subgraph VPS["Application VPS: Docker Compose"]
        EP["Entry proxy: Caddy or Nginx, OD-35"]
        EF["EdgeFlow: one instance"]
        API["HTTP API instances"]
        RTG["Realtime Gateway instances"]
        BW["Background Workers"]
        PG[("PostgreSQL: Jingle DB and EdgeFlow registry DB")]
        VK[("Valkey: only if OD-28 adopts it")]
        MON["Prometheus and Alertmanager"]
    end
    TURN["coturn on the TURN host"]
    BK[("Off-host encrypted backups")]
    B -->|"HTTPS: static assets"| EP
    B -->|"HTTPS: HTTP API"| EP
    B -->|"WSS: signaling, chat, presence"| EP
    EP -->|"HTTP API only"| EF
    EF --> API
    EF -.->|"registry"| PG
    EP -->|"WebSocket, bypasses EdgeFlow"| RTG
    API --> PG
    RTG --> PG
    BW --> PG
    API -.-> VK
    RTG -.-> VK
    BW -.-> VK
    PG -.->|"base backups and WAL"| BK
    MON -.->|"internal scrape"| EF
    P["Other participant's browser"]
    B <-->|"STUN, TURN: bypasses both proxies"| TURN
    TURN <-->|"relayed media, fallback"| P
    B <-->|"peer-to-peer media"| P
```

- Background Workers are not registered with EdgeFlow and serve no inbound HTTP.
- The runtime roles communicate only through PostgreSQL, the outbox and the Event Bus (AD-16), never through EdgeFlow.
- Only the entry proxy (ports 80 and 443) and coturn publish public ports. EdgeFlow, the roles, PostgreSQL, Valkey and the monitoring stack are on private Docker networks only.

### 3.4 Initial resource budget [estimate]

These figures size the first VPS for comparing providers. Phase 9 load tests replace them with measurements (task 9.5 and task 9.11).

| Component | Planning allowance | Basis |
|---|---|---|
| PostgreSQL | 1.5–2 GB RAM | Shared buffers plus connections for three roles and EdgeFlow |
| HTTP API (×1–2), Realtime Gateway (×1–2), Workers (×1) | 200–400 MB RAM each | Typical Node.js process footprint [estimate] |
| EdgeFlow | 50–100 MB RAM; CPU to be measured | README: about 16 MB RSS at benchmark peak on a shared 4-vCPU machine |
| Entry proxy | 50–100 MB RAM | |
| Valkey (if adopted) | 256 MB, capped by `maxmemory` | Ephemeral keys only, with TTLs |
| Prometheus and Alertmanager | 300–600 MB RAM, a few GB of disk | Short retention |
| OS and headroom | 1 GB or more | |
| **Application VPS** | **about 4 vCPU, 8 GB RAM, SSD** | The total above with headroom [estimate] |
| **TURN host** | 2 vCPU, 2–4 GB RAM; **bandwidth is the deciding factor** | Section 12.2 |

### 3.5 Scale-up path

Move components only when measured demand or reliability needs justify it:
1. Run two instances of the HTTP API and the Realtime Gateway on the same VPS. This is cheap, gives process-level redundancy and exercises the cross-instance paths.
2. Move PostgreSQL to a dedicated host or a managed service, with a replica, when backups, availability or resource contention require it.
3. Adopt or move Valkey when coordination load or OD-28 requires it.
4. Split the runtime roles across hosts when their resource profiles diverge. This needs an encrypted private network first, because the hops behind the entry proxy are plain HTTP.
5. Add TURN hosts in further regions, based on measured relay traffic and user geography (OD-30).
6. Add a second entry point, more EdgeFlow instances, replicas and multi-zone deployment when the OD-27 targets require them.

Kubernetes, a microservice fleet, Kafka and a multi-region database are **not** part of the initial plan (section 13).

## 4. Frontend decisions

### React + Vite + TypeScript
- A client-rendered application. The age gate and the app experience are interactive, and the initial release needs no server-rendering tier.
- Public SEO can be revisited if it becomes a business requirement.
- The build produces two static bundles: the Web Client and the Admin Console, on separate origins (AD-20).

### Tailwind CSS and component primitives
- Tailwind for styling.
- Accessible Radix primitives, with selected shadcn/ui components copied into the repository.
- Keep the component set small and maintainable.

### State and data fetching
- React state, plus a small Zustand store for genuinely shared in-memory state.
- Never persist Recent Users, chat, call IDs, opaque references or other session-sensitive state to browser storage (AD-15; [frontend-architecture.md](system-design/frontend-architecture.md)).
- TanStack Query only if server-state caching and invalidation become useful. It is not a prerequisite.
- The call lifecycle is an explicit, tested state machine, starting as a small TypeScript implementation. XState only if the lifecycle becomes too complex to maintain safely.
- Native WebSocket in the browser, wrapped with tested reconnect and resynchronization behavior (`session.resync`).

### Auth screens
The "Forgot password" link leads to a notice that password recovery is not available in the initial release. There is no reset form (AD-25).

## 5. Backend and realtime decisions

### Node.js LTS + TypeScript + Fastify
- One TypeScript backend codebase with enforced module boundaries (AD-01, AD-02).
- The HTTP API, Realtime Gateway and Background Worker roles have separate process entry points and containers built from one image. They may share one host initially.
- Fastify's schema-based validation and serialization, with Zod-derived types, keeps contracts in one place.

### WebSocket
`ws`, with:
- authenticated handshakes and strict `Origin` checks;
- Zod-validated message envelopes;
- authorization for every call-scoped event (AD-09);
- heartbeat, back-pressure, reconnect, acknowledgement and resynchronization behavior;
- rate limits and payload-size limits.

Socket.IO is not used unless a demonstrated requirement outweighs its additional protocol and operational behavior.

### Realtime Gateway placement
- The entry proxy routes WebSocket traffic directly to the Realtime Gateway. It does not pass EdgeFlow, which cannot proxy WebSocket (section 5A; AD-26).
- Gateway instance membership lives in the entry proxy's upstream configuration.
- Deploys drain the gateway in this order:
  1. remove the instance from the entry proxy's upstreams;
  2. send `session.resync` or a reconnect hint;
  3. close.

### Background Workers
- Run matchmaking passes, outbox dispatch, reconciliation, the purge job (AD-21) and retention jobs.
- Not behind any gateway.
- Matchmaking correctness comes from the atomic reservation, not from worker exclusivity (AD-23).

### Validation and API contracts
- Zod at the HTTP, WebSocket, configuration and environment-variable boundaries.
- OpenAPI documents the HTTP contracts.
- The event catalogue is kept with the code. AsyncAPI tooling only if it adds practical value.

### Requirements on the HTTP API from EdgeFlow (AD-26)
- A uniform readiness path for health checks.
- Routes served without EdgeFlow's routing prefix.
- No security decision based on `Host` or `X-Forwarded-Proto`. Configured public origins are used instead.
- The client address is read from a fixed `X-Forwarded-For` position, after the entry proxy overwrites it.
- `X-Request-Id` is logged and propagated.

## 5A. HTTP API gateway: EdgeFlow

**Status:** owner-approved direction (2026-12-11), adopted from the initial launch. It is part of this revised proposal and is still subject to G2 approval of the stack as a whole. The technical assessment is [edgeflow-integration-assessment.md](edgeflow-integration-assessment.md). Facts below come from EdgeFlow's final README, plus source checks recorded in that assessment (EdgeFlow commit `169b4c8`).

### What it is
EdgeFlow ([github.com/iamankoo/EdgeFlow](https://github.com/iamankoo/EdgeFlow)) is the owner's finished C++20 API gateway, service-discovery system and HTTP/1.1 load balancer, built with Boost.Asio and Beast. In Jingle Mingle it is the concrete **HTTP API gateway** inside the logical Edge Gateway ([architecture.md](architecture.md), AD-26).

### Role and traffic paths
- **Path:** Browser → entry proxy (Caddy or Nginx, OD-35) → EdgeFlow → HTTP API.
- **Through EdgeFlow:** HTTP API traffic only.
  - The entry proxy terminates TLS and rewrites the public API path (for example `/api/...`) to EdgeFlow's `/proxy/{service}/...` form.
  - EdgeFlow strips that prefix and forwards to a healthy HTTP API instance.
- **Bypassing EdgeFlow:**
  - WebSocket traffic: the entry proxy routes it directly to the Realtime Gateway.
  - STUN, TURN and peer-to-peer media.
  - Static assets.
  - Background Workers, which are **not** registered with EdgeFlow.
  - All communication between runtime roles, which stays on the durable store, outbox and Event Bus.
- **Instances:** one EdgeFlow instance initially, even while there is only one HTTP API instance. One instance is a single point of failure for HTTP API traffic. Live WebSocket sessions do not depend on it.

### Service registry (PostgreSQL)
- EdgeFlow keeps its registry in PostgreSQL and applies its own schema migrations at startup.
- It uses a **separate database and a least-privilege user** on Jingle's PostgreSQL server. It never shares Jingle's application database or credentials.
- The password comes from the environment variable named by `database.password_env`.
- If PostgreSQL is unavailable, EdgeFlow answers proxied requests with `503`. On a single VPS the HTTP API depends on the same server anyway.

### Health checking, routing and reliability
- **Health checks:** `type: http` against a single global path (for example `/health`) that every HTTP API instance answers with a readiness result. Only `active` and `healthy` instances are routable.
- **Routing:**
  - `routing.strategy: round_robin`;
  - `proxy.connection_counting: never`, so there are no per-request PostgreSQL writes;
  - a modest `routing.snapshot_ttl_ms`, set by measurement;
  - Least Connections and Consistent Hashing are not used.
- **Reliability:** on.
  - Retries with exponential backoff and jitter.
  - The retryable methods stay `GET`, `HEAD` and `OPTIONS`. Requests that never reached a backend are retried whatever their method.
  - A per-backend circuit breaker with failover to another instance.
  - `proxy.upstream_timeout_ms` and the total time budget are set just above the slowest legitimate API response, once measured.
- **Circuit-breaker state is per process and in memory.** It is not shared and is lost on restart.

### Registration, deregistration and draining
- API instances are registered by **deploy tooling** through EdgeFlow's registry API, using the admin bearer token. Instances do not self-register.
- A deploy follows this order:
  1. register the new instance;
  2. wait until it is routable;
  3. set the old instance to `draining`;
  4. wait for in-flight requests to finish;
  5. stop the old instance;
  6. deregister it.
- Stale registrations of crashed instances are removed by tooling. The health checker already excludes them from routing.

### Docker deployment and configuration
- The EdgeFlow container image (non-root, read-only root filesystem, all capabilities dropped) runs as a Docker Compose service on the private application network. It publishes **no** public port.
- The configuration file is kept in version control **without** secrets. Secrets are passed by environment variable name.
- The image is pinned by digest and scanned before use.

### Mandatory settings and restrictions
- **One instance** initially.
- **Round Robin** routing, with **connection counting disabled**.
- **Registry admin token mandatory:** `admin.token_env` must be set. Only deploy tooling holds the token.
- **Response cache disabled** (`cache.enabled: false`).
- **Per-IP rate limiting disabled.** Behind the entry proxy, every client has the proxy's address. Per-source limits belong to the entry proxy; per-session and per-operation limits belong to the HTTP API.
- **Redis is not introduced for EdgeFlow.** Its Redis cache and rate-limiting features stay disabled initially, so EdgeFlow needs no Redis or Valkey. If Valkey is adopted under OD-28, it is for Jingle's own needs, and EdgeFlow's Redis features stay off unless separately approved.
- **Metrics internal only:** `/metrics` is scraped from the private network.
- The entry proxy **blocks** `/services`, `/metrics`, `/health` and `/echo` from public access, and forwards only the API routes it builds.

### Limitations (EdgeFlow does not provide these)
- **WebSocket proxying.** It strips `Upgrade` and rejects `101` responses. Whether to add it is OD-37.
- **TLS termination.** That is done by the entry proxy. The hops behind the entry proxy are plain HTTP and must stay on a private network.
- **Trusted-proxy client identification.** It keys rate limiting and hashing on the TCP peer address and does not trust `X-Forwarded-For`. Whether to add it is OD-36.
- **Shared circuit-breaker state** across instances.
- **Forwarded headers.** It always sends `X-Forwarded-Proto: http`, rewrites `Host`, and appends its peer address to `X-Forwarded-For`. The HTTP API therefore uses configured public origins (never `Host` or `X-Forwarded-Proto`) for security decisions. It reads the client address from a fixed `X-Forwarded-For` position, which the entry proxy overwrites with the real client address.

### Operations
- **Maintenance:** EdgeFlow is a separate C++ project. Who applies its security and dependency updates, and how, is OD-38.
- **Monitoring:** alert on EdgeFlow health, the 5xx rate, circuit-breaker trips, an empty routable set and registry unavailability (section 11).
- **Recovery:** the container restart policy restarts it. While it is down, HTTP API calls fail and WebSocket sessions continue.
- **Runbooks:** EdgeFlow restart, admin-token rotation, registry repair (stale or missing instances) and image rollback.
- **Testing:**
  - EdgeFlow's own test suite runs in Jingle's pipeline for the pinned version.
  - Integration tests come in Phase 1 (task 1.11).
  - Integration, load and failure tests on the target host come in Phase 9 (task 9.11; assessment section 6.3).

## 6. Database, ephemeral state and event bus

### 6.1 PostgreSQL (Durable Store)
- PostgreSQL is the system of record (AD-03). It holds:
  - accounts (email stored as unverified, AD-25), profiles and preferences;
  - the ARIL allocator (AD-05);
  - saved users, blocks and connection requests;
  - reports, sanctions and moderation actions;
  - the append-only audit log;
  - the transactional outbox (AD-16);
  - the account-lifecycle state machine (AD-21).
- Transactions, unique constraints, foreign keys and indexes are used deliberately.
- EdgeFlow's registry is a **separate database** on the same server (section 5A).
- Schema design is **not** part of this document. It is gate G3 ([database-design.md](database-design.md) and its companion documents).

### 6.2 SQL access
Kysely or explicit parameterized SQL, chosen in Phase 1. Either way, the implementation must support reviewed migrations, explicit transactions, row locks and concurrency tests. An ORM that hides transaction and locking behavior is not used.

### 6.3 Ephemeral State Store: two supported approaches (OD-28)

The architecture's Ephemeral State Store (AD-03) is a **logical tier**, not a product. It holds TTL-bound, rebuildable data:
- anonymous and guest session records ([authentication.md](system-design/authentication.md));
- presence leases (AD-14) and the connection registry;
- participant states and queue entries (AD-06);
- call-scoped chat buffers (AD-10);
- rate-limit counters ([security.md](system-design/security.md) §3.3);
- recent-entry references (AD-15).

Valkey is **not assumed**. The approach is decided at G3, after the reservation comparison and its tests (OD-28):

| | Approach P: PostgreSQL only | Approach V: PostgreSQL + Valkey |
|---|---|---|
| Ephemeral data | Tables with expiry columns plus sweeper jobs. Unlogged tables are possible for truly rebuildable data | Valkey keys with native TTLs |
| Atomic dual reservation (AD-07) | One transaction with conditional updates and row locks over both participants, with block and sanction re-checks in the same transaction (AD-08) | A server-side script on keys that must share one slot, plus a durable record. The earlier "single-shard Valkey Function" proposal is **withdrawn** until compared and tested |
| Event Bus | The outbox table plus `LISTEN/NOTIFY` wake-ups. Deliveries are addressed to the gateway instance holding the connection | Valkey Pub/Sub for live deliveries, or Streams where ordering and replay matter. The outbox stays in PostgreSQL |
| Rate-limit counters across instances | PostgreSQL rows (write load) or per-instance limits (exact only with one instance) | Native atomic counters with TTLs |
| Systems to operate | One | Two |
| Crash and failover | Committed state is durable. Unlogged tables are emptied after a crash, which the design already tolerates (`session.resync`) | Asynchronous replication or restart can lose recent writes. Reservation recovery and reconciliation must be proven (OD-28) |
| Main risk | Heartbeat and queue write load on the one database. `NOTIFY` is known to serialize commits at high notification rates [verify] | A second stateful system, and split-brain reasoning between Valkey and PostgreSQL |
| Trigger to change | Measured write or notification load, or several application hosts | — |

**Proposal for G2:** approve both approaches as permitted, and approve Valkey as a candidate component, not as a requirement. Phase 1 builds the Ephemeral State Store and Event Bus adapters behind ports (task 1.4), so G3 can choose without changing modules.

**Scale indicator [estimate]:** presence heartbeats cost about (concurrent connections ÷ heartbeat interval) writes per second. For example, 2,000 connections with a 20-second interval is about 100 writes per second. A single PostgreSQL server handles that comfortably, and Phase 9 measures it.

### 6.4 Matchmaking correctness: G3 prerequisite
Before the reservation design is approved (OD-28), the G3 design must compare the two approaches in section 6.3 and document the points below. (After G2, both stores are used with PostgreSQL authoritative; the answers are in [database-design.md §8](database-design.md#8-matchmaking-reservation-design).)
- how both participants are reserved exactly once;
- how concurrent searches and multiple tabs (OD-17) are handled;
- how blocks, sanctions and account status are re-checked at reservation time (AD-08, AD-17);
- what happens after a process crash, a store restart or a failover;
- how orphaned calls and reservations are reconciled;
- how the system prevents two active calls for one person (AD-06).

Do not assume asynchronous replication can never lose a recent reservation. Keep this decision open until reviewed and tested.

### 6.5 Background jobs
- Matchmaking passes and outbox dispatch are long-running worker loops, not job-queue jobs. Latency-sensitive work stays out of scheduled-job queues.
- When durable jobs need retries, scheduling or transactional enqueue, use a PostgreSQL-backed runner (candidates: graphile-worker, pg-boss [verify]). Examples are the 30-day purge (AD-21) and retention jobs (OD-20).
- No separate broker.

## 7. Authentication and account email policy

### 7.1 Authentication implementation review (G2 item)

**Decided by the owner (2026-12-13, DBD-72): a custom Session Manager built on Fastify cookie handling (`@fastify/cookie`). Better Auth is not used.** Dependencies are verified (maintenance, licence, install scripts, `npm audit`) before they are installed. The comparison text below is kept as the record of the G2 requirement.
Before implementation, compare a maintained authentication library with a small custom session module built on Fastify's cookie handling. Candidates to evaluate include Better Auth, and Fastify session plugins with a custom credential module [verify; Lucia is no longer maintained as a library and is excluded]. The selected option must support:
- anonymous age-gate sessions (AD-19);
- guest sessions with a temporary ARIL ID (OD-02);
- registered accounts;
- session rotation on privilege change, and revocation, including WebSocket revocation (`session.revoked`);
- Secure, HttpOnly, appropriately scoped SameSite cookies;
- server-side session records that never expose the ARIL ID (AD-04);
- staff sessions with MFA on the separate admin surface (AD-20, OD-18);
- **no** dependency on email verification, magic links or email reset (AD-25).

Do not build custom authentication merely because it appears smaller. Use established cryptographic primitives and obtain a security review.

### 7.2 Passwords and sessions
- Argon2id password hashing through a maintained Node binding (candidates `argon2`, `@node-rs/argon2` [verify]). Parameters are reviewed periodically. Password policy (DBD-70): 10 to 128 Unicode code points, no composition rules, a locally bundled common-password list, progressive backoff without hard lockout. Package choice for Phase 3 (verified 2026-12-13): `argon2` (node-argon2, prebuilt binaries) and `@fastify/cookie`; `@node-rs/argon2` is the fallback.
- Cryptographically random session tokens, with only token hashes stored.
- CSRF protection and strict `Origin` validation.
- Login throttling at the HTTP API (per session and per operation) and per source at the entry proxy.

### 7.3 Email policy (owner decision, AD-25)
- Registration validates **email syntax** and enforces **uniqueness**. The normalization rule (DBD-35) was approved at G3.
- The address is stored as **unverified**. The system never claims that the user owns or controls it.
- **No email of any kind is sent:** no verification, reset or notification email. There is no email provider, email adapter or paid email API.
- **Password recovery by email is unavailable.** Reset operations are not exposed, and no reset tokens are stored.
- **An unverified email is never proof of ownership.** It never authorizes a password reset, account recovery, account restoration or a staff action on an account.
- **Account restoration during the 30-day deletion period** works only by logging in with the current password (AD-21; [data-lifecycle.md](system-design/data-lifecycle.md)). A user who has forgotten the password cannot restore the account.
- No alternative recovery method is approved. OD-34 is **open**, and no method is proposed here.

If email verification or reset email is introduced later, it needs an owner-approved provider, a privacy review, deliverability setup, a change to AD-25 and an update to this document.

## 8. WebRTC, TURN and camera processing

- Native browser WebRTC for one-to-one calls, peer-to-peer first. Signaling travels through the authenticated Realtime Gateway. Media never passes through application servers, and there is no media server, SFU or recording (AD-12).
- **coturn** for STUN and TURN:
  - short-lived, call-scoped credentials using its shared-secret mechanism (AD-11);
  - relaying to private and internal ranges denied;
  - quotas and allocation limits enforced;
  - allocations and bandwidth monitored;
  - the shared secret protected and rotated with overlap.
- Peer-to-peer calls expose network addresses to the stranger. The owner must decide the relay-only and privacy policy before public launch (OD-08). A relay-only policy raises TURN bandwidth sharply (section 12.2).
- TURN bandwidth is the dominant variable cost. Self-hosting removes licence and service fees, not bandwidth cost.
- Camera enhancement stays local to the browser (AD-13). WebGL2 is the baseline only after cross-browser and low-end-device testing (OD-23). Face-aware processing is optional and subject to fairness, performance and privacy evaluation. Camera frames are never uploaded.

## 9. Security, privacy and safety

### 9.1 Required controls
Required regardless of hosting choice:
- TLS for all public traffic, terminated at the entry proxy.
- Secure cookies, CSRF protection, strict WebSocket `Origin` checks.
- Argon2id password hashing.
- Server-side authorization for every protected action and realtime event (AD-09, AD-19).
- Rate limits and payload-size limits at every layer ([security.md](system-design/security.md) §3.3).
- Redaction of passwords, tokens, cookies, chat content, SDP, ICE candidates and other sensitive data.
- Least-privilege database users per runtime role, a separate EdgeFlow user, and tested backups.
- Admin MFA before privileged production access (OD-18).
- An append-only audit log for sensitive administrative actions (AD-20).
- No recording; no media or chat content in telemetry.
- Block and sanction checks at the authoritative reservation and action boundaries (AD-08, AD-17).
- EdgeFlow controls:
  - mandatory registry admin token;
  - no public route to `/services`, `/metrics`, `/health` or `/echo`;
  - no public port;
  - the entry proxy overwrites `X-Forwarded-For`;
  - the HTTP API trusts no forwarded scheme or host header (section 5A).
- Host hardening: a firewall allowing only 80/443 and SSH (key-only) on the application VPS, plus the TURN ports on the TURN host; automatic OS security updates; containers run as non-root with resource limits.

### 9.2 Secrets
- **Secrets:**
  - the TURN shared secret;
  - database passwords (one per role, plus EdgeFlow's);
  - the EdgeFlow admin token;
  - session signing material (if used);
  - the backup encryption key;
  - the audit-chain key (if used).
- **No email-provider credentials exist** (AD-25).
- **Initial form:** file-based Docker Compose secrets on the host, readable only by the services that need them. They are never in git, in committed environment files, in logs or in client bundles. The example environment file lists secret **names** only.
- **Rotation:** with overlap, by runbook. The backup encryption key is also stored offline by the owner.
- **Gap:** this is a reduced form of the secrets-management facility in [deployment-and-scalability.md](system-design/deployment-and-scalability.md) §11.3 (item 7). The owner must accept it at G2. A dedicated secrets manager is deferred (section 13).

### 9.3 Supply chain
- Free tools where their current plans permit: CodeQL, Dependabot, gitleaks and OSV-Scanner [verify plan limits].
- Images pinned by digest and scanned.
- Lockfiles committed.
- Dependency licences and advisories reviewed.

## 10. Testing and quality

- Vitest for unit tests; React Testing Library for component tests.
- Playwright for browser journeys and responsive behavior, including fake media devices.
- Docker Compose or Testcontainers for integration tests against real PostgreSQL, and Valkey if adopted.
- Concurrency tests for the reservation primitive and duplicate prevention (AD-06, AD-07, AD-23).
- WebRTC tests: ICE failure and restart, and a forced TURN relay.
- Manual tests on real iOS Safari and Android Chrome devices.
- Accessibility checks with axe-core.
- k6 load tests once realistic traffic profiles exist, including WebSocket load (Phase 9).
- EdgeFlow:
  - its own test suite for the pinned version;
  - Jingle's integration tests through EdgeFlow (Phase 1);
  - load and failure tests on the target host (Phase 9).
- Security testing before public launch (Phase 9).

CI minutes, device testing, hosting and bandwidth may still have costs.

## 11. Logging, monitoring and recovery

### 11.1 Logs
- Structured JSON logs from Fastify's built-in logger, with redaction rules.
- `X-Request-Id` and correlation IDs flow from the entry proxy through EdgeFlow to the API and workers.
- Never logged: chat, video, audio, SDP, ICE candidates, passwords, tokens or session cookies.
- Docker log rotation on the host. Retention per OD-20.

### 11.2 Metrics and alerts
- **Sources:**
  - every role exposes Prometheus-format metrics on the private network ([observability-and-recovery.md](system-design/observability-and-recovery.md) §3.1);
  - EdgeFlow's internal `/metrics`;
  - host, PostgreSQL and coturn exporters [verify the coturn exporter option].
- **Collection:** a small self-hosted Prometheus with short retention, and Alertmanager.
- **Alerts:**
  - service down;
  - EdgeFlow health, 5xx ratio, circuit-breaker trips, empty routable set, registry unavailable;
  - backup or WAL-archive failure;
  - disk pressure;
  - outbox lag;
  - TURN allocation and bandwidth anomalies;
  - repeated authorization failures.
- **Alert delivery channel: open.** It must not be an email *to users*. Any third-party notification service needs owner approval (section 15).
- **Dashboards:** Grafana is optional. Prometheus's own UI is enough initially.
- **Traces:** OpenTelemetry instrumentation added incrementally, without a tracing backend at first.

The admin dashboard's operational views (OD-29) use aggregate metrics only. No per-identity metrics.

### 11.3 Backups and recovery
- PostgreSQL base backups plus continuous WAL archiving, using pgBackRest or WAL-G [verify], to encrypted off-host storage. This gives point-in-time recovery for the Durable Store.
- No replica initially (OD-30).
- The Ephemeral State Store is not backed up. It is rebuilt by design.
- Configuration is in git. Secrets are backed up separately and encrypted.
- A restore drill is run before launch (Phase 9, task 9.7) and periodically afterwards, against the RPO and RTO targets set in OD-27.

## 12. Hosting, cost and operations policy

### 12.1 Provider policy
No provider is approved by this document. Before selecting the VPS, TURN host or backup storage, compare:
- current prices;
- included bandwidth and egress pricing;
- storage and snapshots;
- region and data residency (OD-26);
- firewall and IPv4/IPv6 options;
- support;
- acceptable-use terms for a video-chat service.

### 12.2 Cost model

| Item | Quantity in this proposal | Cost driver | Price |
|---|---|---|---|
| Application VPS | 1 host, about 4 vCPU and 8 GB RAM (section 3.4) | Fixed monthly | Quote from shortlisted providers before G2 |
| TURN host | 1 host, about 2 vCPU, with a public IP | Fixed monthly plus **egress** | Quote; egress pricing decides the provider |
| Off-host backup storage | Encrypted base backups and WAL; tens of GB initially [estimate] | Storage plus restore egress | Quote |
| Domain and DNS | 1 domain | Yearly | Quote |
| TLS certificates | Automatic (ACME) | None | No fee [verify for the chosen entry proxy] |
| CI | GitHub Actions | Minutes beyond the free allowance | [verify] |
| EdgeFlow | Runs inside the application VPS | CPU share on the VPS; maintenance effort (OD-38) | No licence fee |
| Email | None (AD-25) | — | None |
| Monitoring | Self-hosted on the VPS | RAM and disk | Included in the VPS |
| Real-device testing | Owner's devices, or a device cloud if approved | — | Open |

**TURN bandwidth example [estimate]**, assuming about 1.5 Mbit/s per participant per direction:
- A relayed call-hour moves about 1.35 GB through the relay in each direction when one participant relays, and up to twice that when both do.
- At 1,000 call-hours a month with a 20% relay share, that is about 270–540 GB of TURN egress a month.
- A relay-only policy (OD-08) makes the relay share 100%, about 1.35–2.7 TB a month for the same usage.
- Phase 9 replaces these assumptions with measured bitrates and relay share.

Local development needs no paid service. Public deployment is not free: VPS, TURN egress, backups and the domain are recurring costs. Do not promise zero cost, or select a provider, without checking current prices.

## 13. Deliberately deferred or rejected technologies

These are not initial requirements. Each may be reconsidered later with a documented need, a cost comparison and owner approval.

| Technology | Reason |
|---|---|
| AWS ECS/Fargate, RDS, ElastiCache, ALB, CloudFront, WAF, Secrets Manager, AWS Backup | Removed in the revised proposal. Their cost and lock-in are not justified at launch scale. Equivalent needs are met by the VPS, PostgreSQL WAL archiving, the entry proxy and file-based secrets |
| Amazon SES or any email provider | Excluded by AD-25 |
| Kubernetes, Nomad | Operational weight beyond one host |
| Kafka or another event-broker cluster | The outbox plus PostgreSQL or Valkey covers the event needs (section 6.3) |
| Microservice fleet | AD-01 |
| Multi-region deployment | OD-30 |
| A CDN or third-party static hosting | The entry proxy serves the bundles. Reconsider when traffic or geography justify it |
| A media server or SFU | AD-12. Not approved |
| External AI or filter APIs | AD-13 and the owner's rule |
| Profile-picture storage, object storage for user content | Not a requirement (OD-22) |
| Managed TURN services | Third party, not approved. Self-hosted coturn first |
| Grafana Mimir, Loki or Tempo; paid Sentry; self-hosted error tracking | Deferred until operational need |
| A dedicated secrets manager (for example Vault) | Deferred; reduced form in section 9.2 |
| Web Push | OD-15 |
| Face-aware camera enhancement | OD-23 |
| Infrastructure-as-code tooling | Deferred until deployment complexity warrants it |
| More than one EdgeFlow instance; EdgeFlow's Redis cache and rate limiting | Section 5A |
| Redis (instead of Valkey) | Valkey is the open-source (BSD) choice if a key-value store is adopted. Redis licensing changed in 2024–2025 [verify] |

## 14. Version and maintenance policy

- Use supported stable releases. Prefer the current Node.js LTS line at implementation time.
- Pin exact dependency versions in the lockfile when Phase 1 begins. Pin container images by digest, including EdgeFlow's.
- No beta or release-candidate packages in production.
- Apply security updates promptly, and review major upgrades deliberately.
- Before pinning, check compatibility between PostgreSQL, Valkey (if adopted), coturn, Node.js, the entry proxy, EdgeFlow, browsers and the deployment images.
- Record the date and source of every version decision.

## 15. Open decisions and G2 review items

This revision does not silently close architecture or product decisions.

### 15.1 Before G2 approval, the owner reviews
1. **Matchmaking reservation and recovery:** approving both approaches in section 6.3 as permitted, with the choice made at G3 (OD-28).
2. **Authentication:** the library-versus-custom comparison (section 7.1), and the account-recovery consequences of unverified email (AD-25, OD-34).
3. **Availability:** the single-VPS deployment and its backup and recovery risks (OD-27, OD-30).
4. **Valkey:** approving it as an optional candidate, not a requirement (section 6.3).
5. **TURN:** the privacy choice and the expected bandwidth cost (OD-08; section 12.2).
6. **Entry proxy:** Caddy or Nginx (OD-35), after checking the facts marked [verify] in the assessment (U-1).
7. **Reduced operations baseline:** accepting file-based secrets and self-hosted Prometheus and Alertmanager as the initial form of the [deployment-and-scalability.md](system-design/deployment-and-scalability.md) §11.3 criteria (item 7).
8. **Third-party services:** approving or replacing each proposed external service:
   - the VPS provider, TURN host provider and backup storage provider;
   - GitHub Actions and, if used, a container registry;
   - the alert delivery channel;
   - any device-testing service.
9. **Cost:** provider quotes for the items in section 12.2.
10. **Facts marked [verify]** in this document.

### 15.2 Owner decisions already applied
- **AD-25:** no email delivery, verification or email recovery; email unverified; restoration by current password only.
- **AD-26 and section 5A:** EdgeFlow from launch:
  - one instance, HTTP API only;
  - WebSocket, STUN, TURN and media bypass it, and Workers are not registered;
  - round robin; connection counting, cache and per-IP rate limiting off;
  - admin token mandatory; metrics internal only; internal paths blocked publicly;
  - no Redis for EdgeFlow.

### 15.3 Still unresolved (not decided by this document)
- OD-28: Valkey or PostgreSQL-only (decided at G3).
- OD-35: Caddy or Nginx.
- OD-27 and OD-30: single-VPS availability, recovery targets and TURN placement.
- OD-36: trusted-proxy support in EdgeFlow.
- OD-37: WebSocket proxy support in EdgeFlow.
- OD-38: EdgeFlow maintenance and security-update responsibility.
- OD-34: account recovery.
- OD-08: IP exposure.
- OD-18: admin identity and MFA.
- OD-26: jurisdiction and data residency, which affects the provider and region.
- Whether the admin API goes through EdgeFlow ([edgeflow-integration-assessment.md](edgeflow-integration-assessment.md) §10, Q-1).

The owner approved the technology direction on 2026-12-11. G3 was then produced as five documents, starting with [database-design.md](database-design.md). Do not start Phase 1 until the required gates and the database design are approved.

## 16. Approval status

- Architecture G0: **approved by the owner on 2026-12-11** ([architecture.md](architecture.md)).
- Product requirements G1: **approved by the owner on 2026-12-11** (requirements baseline in [architecture.md](architecture.md); no separate `PRD.md`).
- Technology stack G2 / OD-31: **approved by the owner on 2026-12-11** (see the [owner G2 approval record](#owner-g2-approval-record-2026-12-11)).
- Database G3: **approved by the owner on 2026-12-11**, subject to mandatory review corrections that are incorporated ([database-design.md](database-design.md) and four companion documents).
- Implementation: not started.
- This document authorizes no package installation, code changes, schema, migration or deployment configuration.

## Appendix A. Component evaluations

Each entry covers:
- **R:** responsibility;
- **Fit:** why it fits Jingle Mingle;
- **Alt:** alternatives considered;
- **Ops:** operational complexity;
- **Sec:** security and privacy risks;
- **Compat:** compatibility with the other components;
- **Cost:** cost drivers;
- **Change when:** when scaling or replacement becomes necessary.

### A.1 TypeScript
- **R:** the one language for the client, server and shared contracts.
- **Fit:** shared event and API types between the Realtime Gateway and the client reduce contract drift.
- **Alt:**
  - Go or Rust for the backend: faster, but a second language and duplicated contracts;
  - plain JavaScript: weaker safety.
- **Ops:** low.
- **Sec:** type safety is not runtime validation, so Zod is still used at the boundaries.
- **Compat:** native to React, Vite, Fastify and `ws`.
- **Cost:** none.
- **Change when:** not expected.

### A.2 React + Vite
- **R:** the Web Client and Admin Console single-page applications.
- **Fit:** interactive, call-centric UI; static output that the entry proxy can serve.
- **Alt:**
  - Next.js: adds a server-rendering tier that is not needed;
  - Svelte, Vue: viable, with a smaller ecosystem for the chosen primitives.
- **Ops:** low; static files only.
- **Sec:** strict Content Security Policy; no sensitive state in storage.
- **Compat:** Tailwind, Radix and shadcn/ui.
- **Cost:** none.
- **Change when:** an SEO requirement appears.

### A.3 Tailwind CSS + Radix UI + selected shadcn/ui
- **R:** styling and accessible primitives.
- **Fit:** accessible dialogs, menus and toggles, needed for the call controls and settings.
- **Alt:** MUI or Chakra, which are heavier and harder to restyle.
- **Ops:** components are copied into the repository and maintained there.
- **Sec:** none specific.
- **Compat:** React.
- **Cost:** none.
- **Change when:** not expected.

### A.4 Node.js LTS + Fastify (HTTP API)
- **R:** the request and response operations of all modules.
- **Fit:**
  - one language;
  - schema-driven validation;
  - a low-overhead logger with redaction;
  - an ecosystem for cookies, CSRF and rate limiting.
- **Alt:**
  - Express: older, weaker schema integration;
  - NestJS: heavier framework conventions on top of the module rules;
  - Hono: viable, smaller ecosystem.
- **Ops:** low.
- **Sec:** plugin supply chain, so plugins are minimized and pinned.
- **Compat:** sits behind EdgeFlow. Must use configured origins, not forwarded headers (section 5).
- **Cost:** CPU on the VPS.
- **Change when:** request rate needs more instances. The API is stateless and scales horizontally.

### A.5 Node.js + `ws` (Realtime Gateway)
- **R:** WebSocket connections, the event router, heartbeats and delivery.
- **Fit:** a minimal, standards-based server. Jingle defines its own envelope, acknowledgement and resync protocol.
- **Alt:**
  - Socket.IO: adds its own protocol and fallbacks that are not needed;
  - uWebSockets.js: faster, but a native dependency with a different maintenance model.
- **Ops:** connection draining on deploy, coordinated with the entry proxy.
- **Sec:** `Origin` checks, authentication at the handshake, payload limits.
- **Compat:** bypasses EdgeFlow (AD-26).
- **Cost:** memory per connection.
- **Change when:** concurrent connections exceed what one process holds. Then add instances; cross-instance delivery goes through the Event Bus.

### A.6 Background Workers
- **R:** matchmaking passes, outbox dispatch, reconciliation, purge and retention jobs.
- **Fit:** the same codebase and modules.
- **Alt:** separate job services, which conflict with AD-01 at this stage.
- **Ops:** leases on claimed work.
- **Sec:** least-privilege database user.
- **Compat:** not behind EdgeFlow.
- **Cost:** CPU.
- **Change when:** queue depth or outbox lag grows; add instances (AD-23).

### A.7 PostgreSQL
- **R:** the Durable Store, the outbox, EdgeFlow's registry, and possibly the ephemeral tier (section 6.3).
- **Fit:** transactions, constraints, row locks and atomic counters, which AD-05 and AD-07 need. EdgeFlow already requires it.
- **Alt:**
  - MySQL: viable, but EdgeFlow needs PostgreSQL;
  - a managed PostgreSQL service: adds replicas and backups for a recurring fee; deferred until availability needs justify the cost.
- **Ops:** backups, WAL archiving, upgrades, vacuum.
- **Sec:** a user per role; no public port; encrypted backups.
- **Compat:** Kysely or SQL; EdgeFlow.
- **Cost:** RAM and disk on the VPS; backup storage.
- **Change when:** contention on the shared host, availability targets (OD-27), or a replica requirement.

### A.8 Valkey (optional, OD-28)
- **R:** TTL-bound ephemeral state, Pub/Sub or Streams, and atomic counters, if adopted.
- **Fit:** native TTLs and fast atomic operations for presence, rate limits and delivery.
- **Alt:**
  - PostgreSQL only (approach P);
  - Redis: licensing [verify];
  - KeyDB or Dragonfly: smaller communities.
- **Ops:** a second stateful system, with memory caps and an eviction policy that must not evict leases unexpectedly.
- **Sec:** no public port; password or ACL; private network. Production ACL must include `~social:*` and `+@scripting` (see valkey-design.md).
- **Compat:** any Redis-protocol client. Not shared with EdgeFlow's Redis features, which stay off.
- **Cost:** RAM.
- **Change when:** adopt it if PostgreSQL write or notification load is measured to be too high, or when application hosts multiply.

### A.9 coturn
- **R:** STUN and TURN relay.
- **Fit:** supports the shared-secret time-limited credentials (AD-11) and denial of private ranges.
- **Alt:**
  - eturnal or Pion TURN: viable, smaller operational track record;
  - managed TURN services: third party, not approved.
- **Ops:** UDP port ranges, public IP, monitoring, capacity planning.
- **Sec:**
  - an open relay if misconfigured, so credentials are always required;
  - private ranges denied;
  - quotas enforced.
- **Compat:** WebRTC in all target browsers.
- **Cost:** **egress bandwidth** (section 12.2).
- **Change when:** relay bandwidth saturates the host, or users are far from it. Then add hosts and regions (OD-30).

### A.10 Entry proxy: Caddy or Nginx (OD-35)
- **R:**
  - TLS and certificates;
  - static assets;
  - per-source limits;
  - WebSocket routing to the Realtime Gateway;
  - the API rewrite to EdgeFlow;
  - blocking EdgeFlow's internal paths;
  - overwriting `X-Forwarded-For`.
- **Fit:** EdgeFlow has no TLS, so an entry proxy is required in every option.
- **Alt:**
  - Caddy: automatic certificates; rate limiting needs a third-party module [verify];
  - Nginx: built-in rate and connection limits; certificates through an ACME client; active health checks absent in open-source Nginx [verify];
  - HAProxy: strong load balancing, weaker as a static-file server.
- **Ops:** configuration reloads must not drop open WebSockets unexpectedly.
- **Sec:** the public boundary.
- **Compat:** EdgeFlow and `ws`.
- **Cost:** none.
- **Change when:** a second entry point is needed for availability (OD-30).

### A.11 EdgeFlow
Section 5A. Owner-approved direction, one instance, HTTP API only.
- **Change when:** HTTP API instances span hosts and a redundant entry point exists. Then add instances; circuit-breaker state stays per instance.
- **Replace when:** maintenance under OD-38 cannot be sustained.

### A.12 Docker + Docker Compose
- **R:** packaging and running every service locally and on the VPS.
- **Fit:** one host; reproducible environments.
- **Alt:**
  - systemd units on the host: less isolation;
  - Kubernetes: unnecessary weight.
- **Ops:** low. Restart policies and resource limits.
- **Sec:** non-root containers, read-only root filesystems where possible, digest pins, image scans.
- **Compat:** every component; EdgeFlow ships an image.
- **Cost:** none.
- **Change when:** several hosts need orchestration.

### A.13 Secrets, backups and monitoring
- **Secrets:** section 9.2.
- **Backups:** section 11.3.
- **Monitoring:** section 11.2.

All three are self-hosted to avoid recurring fees. Managed alternatives are deferred (section 13).

## Appendix B. Cross-reference to decisions and phases

### B.1 Architectural decisions (AD-01 … AD-26)

| AD | How this stack satisfies it |
|---|---|
| AD-01 | One TypeScript codebase; three role entry points and containers |
| AD-02 | Module boundaries enforced by a dependency-rule check (Phase 1, task 1.2) |
| AD-03 | PostgreSQL Durable Store; Ephemeral State Store per section 6.3; client memory |
| AD-04 | Opaque references only; the session record holds the ARIL ID server-side |
| AD-05 | An atomic counter in PostgreSQL |
| AD-06, AD-07, AD-23 | A reservation primitive in PostgreSQL or Valkey (section 6.3), decided at G3 |
| AD-08, AD-17 | Re-checks inside the reservation and action transactions |
| AD-09, AD-10 | `ws` gateway with call-scoped authorization; chat in ephemeral buffers |
| AD-11, AD-12 | coturn with time-limited credentials; no media server |
| AD-13 | WebGL2 on the client; no external APIs |
| AD-14, AD-22 | Presence leases with TTLs or expiry columns; server-computed counter |
| AD-15 | Client memory only; short-lived server references |
| AD-16 | The outbox in PostgreSQL; dispatch by workers |
| AD-18 | Uniqueness constraints and idempotency keys in PostgreSQL |
| AD-19 | Server-enforced age flag in the session |
| AD-20 | A separate admin origin and surface; MFA; an append-only audit table |
| AD-21 | An account-state machine with a scheduled purge job; restoration by current password only |
| AD-24 | Mutual scoring in the matchmaking module (no technology dependency) |
| AD-25 | No email provider, adapter or reset; unverified email |
| AD-26 | Entry proxy plus EdgeFlow; WebSocket bypass |

### B.2 Open decisions affecting the stack

| OD | Effect on this document |
|---|---|
| OD-02, OD-03, OD-21 | Session and identity design in section 7; the email normalization rule recorded at G3 |
| OD-08 | Relay-only policy, TURN cost (sections 8, 12.2) |
| OD-17 | Multiple tabs: reservation design (section 6.4) |
| OD-18 | Admin identity and MFA (section 7.1) |
| OD-20 | Log, telemetry and backup retention |
| OD-23 | Camera enhancement baseline |
| OD-26 | Provider region and data residency |
| OD-27, OD-30 | Single-VPS availability; scale-up path (section 3.5) |
| OD-28 | PostgreSQL-only or Valkey (section 6.3) |
| OD-29 | Aggregate metrics only |
| OD-31 | This document (G2) |
| OD-34 | Recovery: none proposed |
| OD-35 … OD-38 | Entry proxy and EdgeFlow (sections 5A, A.10) |

All other OD items are product, policy or design questions with no direct technology dependency.

### B.3 Where each component is first built ([Phases.md](Phases.md))

| Component | Phase and task |
|---|---|
| Repository, TypeScript, CI, ESLint and Prettier | Phase 1, tasks 1.1, 1.2 and 1.8 |
| Fastify, `ws` and worker role skeletons | Phase 1, task 1.3 |
| PostgreSQL and the Ephemeral State Store and Event Bus adapters | Phase 1, task 1.4 (form per G3) |
| Outbox | Phase 1, task 1.5 |
| Secrets and configuration | Phase 1, task 1.6; production Phase 10, task 10.2 |
| Logs and metrics baseline | Phase 1, task 1.7; production Phase 10, task 10.4 |
| Docker Compose | Phase 1, task 1.10 |
| EdgeFlow | Phase 1, task 1.11; tests Phase 9, task 9.11; production Phase 10, tasks 10.1–10.4 |
| React, Vite, Tailwind and Radix | Phase 2, task 2.1 |
| Sessions, Argon2id, no email reset | Phase 3, tasks 3.2, 3.6 and 3.7 |
| WebSocket edge path bypassing EdgeFlow | Phase 5, task 5.9 |
| Reservation primitive | Phase 6, task 6.1 |
| coturn and TURN credentials; WebGL2 | Phase 7, tasks 7.2 and 7.8 |
| Admin surface and MFA | Phase 8, task 8.5 |
| Entry proxy on staging; load, failure and DR tests | Phase 9, tasks 9.1 and 9.5–9.7 |
| Production deployment | Phase 10 |

## Appendix C. Reconciliation record (2026-12-11)

- **Starting point:** the revised proposal (2026-12-11), which had already removed the AWS-based design of 2026-12-10, plus the EdgeFlow section 5A. The owner's original text is kept unchanged in [techstack_revised.md](techstack_revised.md) as the source record. This file supersedes it.
- **Added:**
  - a topology diagram;
  - a resource budget;
  - the two ephemeral-state approaches, with Event Bus consequences (section 6.3);
  - secrets, backups and point-in-time recovery, and the monitoring choices;
  - a cost model with a TURN bandwidth example;
  - component evaluations (Appendix A);
  - an AD, OD and phase cross-reference (Appendix B).
- **Corrected:**
  - "approved modular-monolith architecture" became "documented, pending G0";
  - third-party static hosting was replaced by serving from the entry proxy;
  - "Valkey only where needed" was clarified as an open G3 decision with both approaches documented;
  - the restoration rule (current password only) was made explicit;
  - the G2 review list now covers the entry proxy, the reduced operations baseline, third-party services and cost quotes.
- **Unchanged:** all owner decisions (AD-25, AD-26), the 10-phase roadmap and all gate statuses.
