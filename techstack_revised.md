# Jingle Mingle — Technology Stack

> **Status: REVISED PROPOSAL — pending owner approval (G2).**
> This revision prioritizes simple operations, open-source software, and the lowest practical initial cost.
> It does not approve the stack, close OD-31, start Phase 1, or authorize implementation.

## 1. Goals and operating principles

1. Prefer free and open-source software where practical.
2. Keep the initial system operable by a small team.
3. Avoid paid managed infrastructure until usage or reliability requirements justify it.
4. Preserve the approved modular-monolith architecture and its API, realtime, and worker boundaries.
5. Keep security, privacy, atomic matchmaking, and data integrity requirements; cost reduction must not weaken them.
6. Use one main programming language and minimize the number of infrastructure systems.
7. Start locally, deploy simply, and scale only in response to measured needs.
8. No external AI APIs. Camera enhancement remains on-device.

## 2. Recommended stack at a glance

| Layer | Initial choice | Notes |
|---|---|---|
| Language | TypeScript | Shared across browser and server |
| Web application | React + Vite | Static single-page application |
| Styling | Tailwind CSS | Responsive design system |
| UI primitives | Radix UI; selectively use shadcn/ui components | Avoid adding components that are not needed |
| Client routing | React Router | |
| Client state | Zustand or React state | Start with the simplest state model that works |
| Call lifecycle | Small explicit state machine in TypeScript | Add XState only if complexity justifies it |
| HTTP API | Node.js LTS + Fastify | One backend codebase |
| Realtime transport | Native browser WebSocket + `ws` on server | Authenticated, validated event envelopes |
| Validation | Zod | Runtime validation at every trust boundary |
| Primary database | PostgreSQL | Durable source of truth |
| SQL access | Kysely or parameterized SQL | Choose one; prefer explicit SQL for locking/transactions |
| Ephemeral state | Valkey, if needed for multi-process coordination | Can be omitted from the earliest local milestone if PostgreSQL is sufficient |
| Jobs | PostgreSQL-backed job runner only when durable jobs are needed | Avoid adding a broker |
| Video/audio | Native browser WebRTC | Peer-to-peer first |
| TURN/STUN | coturn | Self-hosted; relay bandwidth and operations still cost money |
| Camera enhancement | WebGL2 and browser APIs | Local processing only |
| Local environment | Docker Compose | PostgreSQL, optional Valkey, and app dependencies |
| Reverse proxy | Caddy or Nginx | HTTPS and WebSocket forwarding |
| Tests | Vitest, React Testing Library, Playwright | |
| Code quality | ESLint, Prettier, TypeScript checks | |
| CI | GitHub Actions | Use free allowance within current limits |
| Logs | Structured application logs with secret/content redaction | Start with host logs |
| Monitoring | Health endpoints and basic host/service metrics | Add a full observability stack only when needed |
| Email | **No email delivery provider initially** | No verification email, password-reset email, or email notification in the initial release |
| Hosting | Local development first; one modest VPS for initial public deployment | Provider and region remain undecided |

## 3. Initial architecture and deployment

### 3.1 Local development

Use Docker Compose for local dependencies and run the application in development mode.

- React + Vite frontend.
- Node.js/Fastify API.
- Realtime WebSocket gateway.
- Background worker process when required.
- PostgreSQL.
- Valkey only where a requirement needs its TTL, Pub/Sub, Streams, or atomic scripting capabilities.
- coturn for realistic WebRTC relay testing.

Local development should not require an AWS account or paid SaaS services.

### 3.2 Initial public deployment

Start with the smallest deployment that can be operated safely:

- Static frontend hosting, using a free tier only if its limits, terms, and reliability are suitable.
- One Linux VPS running Docker Compose.
- API, realtime gateway, and worker as separate processes/containers from the same codebase; they may share one VPS initially.
- PostgreSQL on the VPS initially, with automated backups copied off-host.
- Valkey on the same VPS only if required.
- Caddy or Nginx for HTTPS and WebSocket proxying.
- coturn on the same VPS only for an early controlled test if capacity and network configuration permit. For public traffic, prefer a separately sized TURN host so media relay load does not interfere with the application and database.

A single VPS is a cost-saving starting point, not a high-availability design. It creates a single point of failure. Before public launch, document recovery steps, backup restoration, firewall rules, updates, monitoring, and resource limits. Do not promise production availability from a single VPS.

### 3.3 Scale-up path

Move components separately only when measured demand or reliability needs justify it:

1. Move PostgreSQL to a managed service or a dedicated database host when backups, availability, or resource contention require it.
2. Move Valkey to a managed or dedicated deployment when coordination load requires it.
3. Run API, realtime, and worker processes on separate hosts when their resource profiles diverge.
4. Add TURN hosts in relevant regions based on measured relay traffic and user geography.
5. Add load balancing, replicas, multi-zone deployment, and advanced observability when traffic and service objectives justify their cost.

Do not begin with Kubernetes, a microservice fleet, Kafka, or a multi-region database.

## 4. Frontend decisions

### React + Vite + TypeScript
Use a client-rendered application. The age gate and app experience are interactive, and the initial release does not need a dedicated server-rendering tier. Public SEO can be revisited if it becomes a business requirement.

### Tailwind CSS and component primitives
Use Tailwind for styling. Use accessible Radix primitives and selectively copy shadcn/ui components into the repository. Keep the component set small and maintainable.

### State and data fetching
Start with React state and a small Zustand store for genuinely shared in-memory state. Do not persist Recent Users, chat transcripts, call state, or other session-sensitive state to local storage. Add TanStack Query if server-state caching and invalidation become sufficiently useful; it is not a prerequisite.

Represent the call lifecycle as an explicit, tested state machine. Begin with a small TypeScript implementation. Adopt XState only if the lifecycle becomes too complex to maintain safely.

Use native WebSocket in the browser with a tested reconnect/resynchronization wrapper.

## 5. Backend and realtime decisions

### Node.js LTS + TypeScript + Fastify
Use one TypeScript backend codebase with clear module boundaries. Keep the logical API, Realtime Gateway, and Background Worker roles separate in code and process entry points, while allowing them to run on the same host initially.

### WebSocket
Use `ws` with:
- authenticated handshakes and strict Origin checks;
- Zod-validated message envelopes;
- authorization for every call-scoped event;
- heartbeat, back-pressure, reconnect, acknowledgement, and resynchronization behavior;
- rate limits and payload-size limits.

Do not add Socket.IO unless a demonstrated requirement outweighs its additional protocol and operational behavior.

### Validation and API contracts
Use Zod at HTTP, WebSocket, configuration, and environment-variable boundaries. Document HTTP contracts with OpenAPI. Keep the event catalogue documented alongside the code; add AsyncAPI tooling only if it provides practical value.

## 6. Database and coordination

### PostgreSQL
PostgreSQL is the durable source of truth for accounts, profiles, saved users, blocks, reports, moderation actions, audit records, durable requests, and other persistent data. Use transactions, unique constraints, foreign keys, and indexes deliberately.

### SQL access
Prefer Kysely or explicit parameterized SQL. The implementation must support reviewed migrations, explicit transactions, row locks, and concurrency tests. Avoid choosing an ORM solely to reduce the amount of SQL if it obscures critical transaction behavior.

### Valkey
Valkey is an optional second data system for short-lived presence, queues, leases, rate limits, call coordination, and realtime fan-out. It is open-source and can be self-hosted. Do not make a managed Valkey service mandatory at launch.

Do not store durable account or moderation facts only in Valkey. Define recovery and reconciliation behavior for every ephemeral record.

### Matchmaking correctness — approval prerequisite
The earlier proposal used a single-shard Valkey Function for atomic two-person reservation. Before approving that implementation, compare it with a PostgreSQL transaction/locking design and document:
- how both participants are reserved exactly once;
- how concurrent searches and multiple tabs are handled;
- how blocks, sanctions, and account status are rechecked at reservation time;
- what happens after process crash, Valkey restart, or failover;
- how orphaned calls and reservations are reconciled;
- how the system prevents two active calls for one person.

Do not assume asynchronous Valkey replication can never lose a recent reservation. The final design must demonstrate safe recovery and must not permit duplicate active participation. Keep this decision open until reviewed and tested.

### Background jobs
Do not introduce a job framework before there are durable jobs that need retries, scheduling, or transactional enqueue. When required, prefer a PostgreSQL-backed job runner so a separate broker is unnecessary. Keep latency-sensitive matchmaking and presence out of a slow scheduled-job queue.

## 7. Authentication and account email policy

### Authentication library review
Before implementation, compare a maintained authentication library with a small custom session module. The selected option must support:
- anonymous age-gate sessions;
- guest sessions;
- registered accounts;
- session rotation and revocation;
- secure cookies;
- WebSocket session revocation;
- guest-to-account promotion, if approved.

Do not build custom authentication merely because it appears smaller. Use established cryptographic primitives and obtain a security review.

### Passwords and sessions
Use Argon2id for password hashing if the selected authentication implementation supports it safely. Use cryptographically random session tokens, store only token hashes where applicable, and use Secure, HttpOnly, appropriately scoped SameSite cookies. Apply CSRF protection and strict Origin validation.

### Email: no verification and no paid email service initially
The owner has decided that the initial release will **not purchase email verification or an email-delivery service**.

Initial behavior:
- Registration accepts the email address entered by the user.
- Validate only basic email syntax and enforce the chosen uniqueness rule.
- Store the submitted address as **unverified**.
- Do not claim that the user owns or controls that address.
- Do not send verification emails.
- Do not send email notifications.
- Do not require an email-verification provider or paid email API.

**Important account-recovery consequence:** An unverified email address is not proof of account ownership. Do not use it to authorize password resets or account recovery. For the initial release, either disable email-based password reset and clearly explain the limitation, or approve a separate secure recovery method. Do not send a reset link to an arbitrary, unverified address and treat possession of the database value as proof of identity.

If email verification or password-reset email is introduced later, it requires an owner-approved provider, privacy review, deliverability setup, and an update to this document.

## 8. WebRTC, TURN, and camera processing

Use native browser WebRTC for one-to-one calls. Signaling travels through the authenticated Realtime Gateway; media does not pass through the application server.

Use coturn for STUN/TURN. Issue short-lived, call-scoped TURN credentials using the supported shared-secret mechanism. Restrict relay destinations, enforce quotas, monitor allocations, and protect the shared secret.

P2P calls can expose network metadata such as peer IP addresses. The owner must resolve the relay-only/privacy decision before public launch. TURN bandwidth is a potentially significant recurring cost; self-hosting the server does not make bandwidth free.

Camera enhancement remains local to the browser. Use WebGL2 as the baseline only after cross-browser and low-end-device testing. Treat face-aware processing as optional and subject to fairness, performance, and privacy evaluation. Never upload camera frames to a filter API.

## 9. Security, privacy, and safety

Required regardless of hosting choice:
- TLS for public traffic.
- Secure cookies, CSRF protection, strict WebSocket Origin checks.
- Password hashing with Argon2id.
- Server-side authorization for every protected action and realtime event.
- Rate limits and payload-size limits.
- Secrets excluded from Git and logs.
- Redaction of passwords, tokens, cookies, chat content, SDP, ICE candidates, and other sensitive data.
- Database least-privilege access and tested backups.
- Admin MFA before privileged production access.
- Audit logging for sensitive administrative actions.
- No recording by default.
- No media or chat content in routine telemetry.
- Block and sanction checks at the authoritative reservation/action boundary.

Use free tools such as CodeQL, Dependabot, gitleaks, and OSV-Scanner where their current plans and limits permit. Review dependency licences and security advisories.

## 10. Testing and quality

- Vitest for unit tests.
- React Testing Library for component tests.
- Playwright for browser journeys and responsive behavior.
- Testcontainers or Docker Compose for real PostgreSQL and Valkey integration tests.
- Concurrency tests for matchmaking reservation and duplicate prevention.
- WebRTC tests with fake media devices, ICE failure/restart, and TURN relay.
- Manual tests on real iOS Safari and Android Chrome devices.
- Accessibility checks with axe-core.
- Load tests with k6 when realistic traffic profiles are available.
- Security testing before public launch.

Free/open-source tools are preferred, but CI minutes, device testing, hosting, and bandwidth may still have costs.

## 11. Logging and monitoring

Start with:
- structured JSON logs;
- health and readiness endpoints;
- process restart policies;
- disk, CPU, memory, database, and network monitoring;
- alerts for service downtime, backup failures, disk pressure, and repeated errors;
- a documented backup-restore drill.

Redact secrets and personal content. Do not log chat messages, video, audio, SDP, ICE candidates, passwords, reset tokens, or session cookies.

Defer a full Grafana Mimir/Loki/Tempo deployment and paid error-monitoring plans until operational needs justify them. OpenTelemetry can be introduced incrementally to preserve portability.

## 12. Hosting, cost, and operations policy

No provider is approved by this document. Before selecting a VPS or static host, compare current pricing, bandwidth/egress, included storage, backup options, region, firewall, support, and acceptable-use terms.

Cost categories to budget for:
- VPS compute and storage;
- off-host database backups;
- domain registration;
- TURN relay bandwidth and public IPs;
- static hosting limits;
- email delivery if introduced later;
- monitoring and log retention;
- payment/tax implications for the selected provider.

The initial development environment should be runnable locally without paid services. Public deployment is not guaranteed to be free. Do not promise zero cost or select a provider without checking current prices and limits.

## 13. Deliberately deferred technologies

Do not make these initial requirements:
- AWS ECS, Fargate, RDS, ElastiCache, ALB, WAF, Secrets Manager, or AWS Backup;
- Kubernetes;
- Kafka or a separate event-broker cluster;
- a microservice fleet;
- multi-region deployment;
- managed Grafana or a full self-hosted Mimir/Loki/Tempo stack;
- paid Sentry plans;
- paid email verification or email delivery;
- Web Push;
- face-aware camera enhancement;
- infrastructure-as-code tooling before deployment complexity warrants it.

They may be reconsidered later with a documented need, cost comparison, and owner approval.

## 14. Version and maintenance policy

- Use supported stable releases; prefer the current Node.js LTS line at implementation time.
- Pin exact dependency versions in the lockfile when Phase 1 begins.
- Do not use beta or release-candidate packages in production.
- Apply security updates promptly and review major upgrades deliberately.
- Check compatibility of PostgreSQL, Valkey, coturn, Node.js, browsers, and deployment images before pinning.
- Record the date and source for version decisions.

## 15. Open decisions and approval gates

This revision does not silently close architecture or product decisions.

Before G2 approval, the owner must review:
1. The matchmaking reservation and recovery design.
2. The authentication-library comparison and account recovery implications of unverified email.
3. The initial deployment's single-VPS availability and backup risks.
4. The initial Valkey requirement versus a PostgreSQL-only starting point.
5. The TURN privacy choice and expected bandwidth costs.

Email policy recorded for the initial release:
- no email verification;
- no paid email provider;
- submitted email is stored as unverified;
- no email-based password reset until ownership can be established securely.

After the owner approves the revised technology direction, proceed to G3 (`database.md`). Do not start Phase 1 until the required gates and database design are approved.

## 16. Approval status

- Architecture G0: requires separate owner approval.
- Technology stack G2 / OD-31: **pending owner approval**.
- Database G3: not started.
- Implementation: not started.
- No package installation, code changes, schema, migration, or deployment configuration is authorized by this document.
