# Backend Application Architecture

> **Implementation status: this is a design document; what is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

This document defines the server-side architecture: runtime roles, logical modules, their dependency layers, how they communicate, and the HTTP API operation catalogue. The design is a **modular monolith** (AD-01). Modules are strictly separated and deployed together at first as three independently scalable runtime roles. Each module can later be extracted into its own service without redesign.

## 2. Responsibilities

- Host every business module behind clear interfaces with single data ownership.
- Expose request/response operations through the HTTP API role.
- Expose real-time operations through the Realtime Gateway role (see [realtime-communication.md](realtime-communication.md)).
- Run asynchronous and scheduled work in the Background Workers role.
- Guarantee consistency between the durable and ephemeral stores through the transactional outbox (AD-16).

## 3. Main Components

### 3.1 Runtime roles

| Role | Responsibility | State |
|---|---|---|
| HTTP API | Request/response operations: auth, profile, saved users, blocks, reports, requests, admin | Stateless |
| Realtime Gateway | WebSocket connections, connection authentication, heartbeats, routing of real-time events to modules, delivery of module output | Holds live connections only |
| Background Workers | Matchmaking workers, outbox dispatcher, scheduled jobs (request expiry, deletion purge, retention, ARIL tombstoning, reconciliation) | Stateless, lease-based work claiming |

The three roles share one codebase and the same module implementations. Each role runs only the module entry points it needs.

### 3.2 Module dependency layers (AD-02)

```mermaid
flowchart BT
    subgraph L0["Layer 0: Infrastructure adapters"]
        DSA["Durable Store adapter"]
        ESA["Ephemeral Store adapter"]
        BUSA["Event Bus adapter"]
        MAILA["Email adapter: not in the initial release, AD-25"]
    end
    subgraph L1["Layer 1"]
        IA["Identity and Access, incl. ARIL Allocator"]
    end
    subgraph L2["Layer 2"]
        PP["Profile and Preferences"]
        SG["Social Graph"]
        SP["Safety Policy"]
        AL["Account Lifecycle"]
    end
    subgraph L3["Layer 3"]
        PR["Presence"]
        CO["Call Orchestrator"]
    end
    subgraph L4["Layer 4"]
        MM["Matchmaking"]
        CR["Connection Requests"]
        CH["Chat"]
        NT["Notifications"]
        MOD["Moderation"]
    end
    subgraph L5["Layer 5"]
        ADM["Admin"]
    end
    L1 --> L0
    L2 --> L1
    L3 --> L2
    L4 --> L3
    L5 --> L4
```

Arrows mean "may depend on". A module may call any module in a **lower** layer, and must never call a module in the same or a higher layer. Same-layer and upward needs go through domain events on the Event Bus. The gateways (HTTP API handlers and Realtime Gateway handlers) are adapters above all layers. They call modules, and modules never call them.

### 3.3 Module catalogue

| Module | Owns (single owner) | Depends on | Publishes events |
|---|---|---|---|
| Identity & Access | Sessions, guest identities, credentials, the age-gate flag, reset tokens (none while AD-25 disables reset), the ARIL counter and tombstones | Infrastructure | `identity.created`, `identity.promoted`, `session.revoked` |
| Profile & Preferences | Username, visibility mode, notification and enhancement preferences, saved matchmaking preferences, self-declared attributes (OD-04, OD-05) | Identity & Access | `visibility.changed`, `profile.updated` |
| Social Graph | Saved relationships (with per-entry notification opt-in), blocks | Identity & Access | `block.created`, `block.removed`, `saved.created`, `saved.removed` |
| Safety Policy | Active sanctions and restrictions | Identity & Access | `sanction.applied`, `sanction.lifted` |
| Account Lifecycle | Account state machine | Identity & Access | `account.deletion_requested`, `account.restored`, `account.purged` |
| Presence | Presence leases, online counter aggregate | Profile & Preferences, Social Graph, Account Lifecycle | `presence.online`, `presence.offline` (individual events are emitted only for Online-visibility users) |
| Call Orchestrator | Participant state, reservations, call records, TURN credential issuance, signaling authorization | Social Graph, Safety Policy, Account Lifecycle | `call.started`, `call.ended` |
| Matchmaking | Queue entries, gender distribution windows, matchmaking workers | Call Orchestrator, Profile & Preferences, Social Graph, Safety Policy | `match.relaxed` |
| Connection Requests | Request records | Call Orchestrator, Presence, Social Graph, Account Lifecycle | `request.created`, `request.resolved` |
| Chat | Call-scoped buffers, chat rate limits | Call Orchestrator | none (direct delivery only) |
| Notifications | Notification records and de-duplication keys | Presence, Social Graph, Profile & Preferences | none (direct delivery only) |
| Moderation | Reports, review queues, decisions | Safety Policy, Call Orchestrator (for call-to-participant resolution), Social Graph | `report.created`, `moderation.decided` |
| Admin | RBAC, configuration, audit log, staff-facing aggregates | Read-only interfaces of all lower modules, plus write commands they expose | `config.changed` |

Event subscriptions are allowed in any direction, because a subscriber never calls the publisher and so no call dependency is created. This is how a module reacts to changes owned elsewhere. Examples:

- Matchmaking subscribes to `block.created`, `sanction.applied` and `account.deletion_requested` to purge queue entries.
- Call Orchestrator subscribes to the same events to end active calls.
- Notifications subscribes to `presence.online`.
- Presence subscribes to `visibility.changed`.

### 3.4 Transactional outbox (AD-16)

```mermaid
sequenceDiagram
    participant H as HTTP API handler
    participant M as Owning module
    participant DS as Durable Store
    participant OD as Outbox dispatcher
    participant BUS as Event Bus
    participant C as Consumers
    H->>M: Command, for example CreateBlock
    M->>DS: Begin transaction
    M->>DS: Write domain change
    M->>DS: Write outbox event with event ID
    M->>DS: Commit
    M-->>H: Success
    OD->>DS: Claim unpublished outbox events
    OD->>BUS: Publish event
    OD->>DS: Mark published
    BUS->>C: Deliver event
    C->>C: Apply idempotently using event ID
```

- Delivery is **at least once**. Every consumer is **idempotent**: it records processed event IDs, or performs naturally idempotent operations.
- Event order is preserved per aggregate (per identity) by partitioning the dispatch on the aggregate key.
- For a latency-critical enforcement such as a block issued during a call, the owning module may also apply the ephemeral-side effect synchronously after the commit. The outbox event then guarantees it eventually, even if that synchronous step fails.

## 4. Inputs and Outputs

- **Inputs:** HTTP requests, real-time events forwarded by the Realtime Gateway, domain events, scheduled triggers.
- **Outputs:** HTTP responses, real-time deliveries (published to the Event Bus for the gateway), domain events, audit records. No emails are sent in the initial release (AD-25).

## 5. Interactions with Other Components

- **Edge Gateway → HTTP API / Realtime Gateway:** routing by path and protocol, in two layers (AD-26).
  - HTTP API requests pass the entry proxy, then the HTTP API gateway (EdgeFlow, [../techstack.md](../techstack.md) §5A), which load-balances across registered, healthy HTTP API instances.
  - WebSocket connections go from the entry proxy straight to the Realtime Gateway.
  - Background Workers are not behind any gateway.
  - The three runtime roles never call each other through the gateway. They communicate through the durable store, the outbox (AD-16) and the Event Bus.
- **HTTP API requirements imposed by the API gateway** (AD-26):
  - every HTTP API instance answers a uniform readiness path used for health checks;
  - instances are registered, set to `draining` and deregistered by deploy tooling;
  - the gateway strips its routing prefix, so API routes are served without the public prefix;
  - the gateway rewrites `Host` and always sends `X-Forwarded-Proto: http`, so the API never uses those headers for security decisions (secure cookies, CSRF and Origin checks, redirects) and uses configured public origins instead;
  - the client address is read from a fixed position in `X-Forwarded-For`, after the entry proxy has overwritten it;
  - `X-Request-Id` is propagated and logged.
- **Realtime Gateway → modules:** calls module commands such as `Matchmaking.join`, `CallOrchestrator.relaySignal` and `Chat.send`.
- **Modules → clients:** modules publish deliveries addressed to an identity or a connection on the Event Bus. The gateway instance holding that connection delivers them ([realtime-communication.md](realtime-communication.md)).
- **Background Workers → modules:** run matchmaking passes and scheduled jobs through module interfaces.

## 6. Data Flow

Commands flow downward through the layers. Domain events flow through the outbox and the bus to subscribers. Deliveries to clients flow through the bus to the Realtime Gateway. Media never enters the backend (AD-12).

## 7. API / Event Boundaries

### 7.1 HTTP operation catalogue

These are logical operation names. Paths, methods and formats are decided during implementation. "Session" means any session with the age-gate flag set; "Registered" means a registered-account session; "Staff" means an admin-surface session with the stated permission.

| Operation | Module | Caller | Purpose |
|---|---|---|---|
| `ConfirmAge` | Identity & Access | Anonymous | Record the 18+ self-declaration and create a session with the age-gate flag |
| `GetSession` | Identity & Access | Session | Return the current session kind, username presence and settings. Never returns an ARIL ID. |
| `CreateGuestIdentity` | Identity & Access | Session | Set the guest username and allocate a guest identity |
| `Register` | Identity & Access | Session | Create an account (username, email, password, confirmation). The email is syntax-checked, unique and stored as unverified (AD-25). Optionally carries the guest identity over (OD-02). |
| `Login` / `Logout` | Identity & Access | Session | Authenticate with email and password; end the session |
| `RequestPasswordReset` / `ResetPassword` | Identity & Access | — | **Not exposed in the initial release (AD-25, OD-34).** Reserved design: a time-limited, single-use reset flow ([authentication.md](authentication.md) §6.2) |
| `GetProfile` / `UpdateProfile` | Profile & Preferences | Session | Username, saved preferences, enhancement preferences |
| `SetVisibility` | Profile & Preferences | Registered | Switch between Online and Invisible |
| `UpdateNotificationPreferences` | Profile & Preferences | Registered | Global online-notification opt-in (OD-15) |
| `ListSavedUsers` / `SaveUser` / `RemoveSavedUser` / `SetSavedUserNotify` | Social Graph | Registered | Manage saved users through opaque references |
| `ListBlockedUsers` / `BlockUser` / `UnblockUser` | Social Graph | Registered | Manage blocks |
| `SendConnectionRequest` / `RespondToConnectionRequest` / `CancelConnectionRequest` / `ListConnectionRequests` | Connection Requests | Registered | Request lifecycle (OD-16) |
| `SubmitReport` | Moderation | Session | Report a participant of a current or recent call |
| `RequestAccountDeletion` / `RestoreAccount` | Account Lifecycle | Registered (re-authenticated) | Deletion with 30-day recovery |
| `GetOnlineCount` | Presence | Session | Fallback poll for the online counter |
| Admin operations | Admin | Staff | See [admin-dashboard.md](admin-dashboard.md) |

Rules that apply to every operation:

- Responses never contain ARIL IDs, only opaque references (AD-04).
- State-changing operations are idempotent where a client might retry (for example `SaveUser` with an idempotency key).
- Every operation is rate-limited per session, plus per-operation limits for sensitive operations (login, registration, reports, requests).

### 7.2 Real-time event catalogue

See [realtime-communication.md](realtime-communication.md).

## 8. Authentication and Authorization

- The HTTP API reads the session from a secure cookie and resolves it to the identity and session kind ([authentication.md](authentication.md)).
- Authorization is enforced **inside the owning module**, not only in handlers, so it cannot be skipped by a new entry point.
- Admin operations are served on a separate surface with staff sessions and RBAC (AD-20).

## 9. Security and Privacy Considerations

- Logs carry internal identifiers only on the server side. Logs never contain chat content, passwords, tokens or reset links.
- Input validation happens at the gateway adapters (shape) and again in the modules (business rules).
- Module data ownership limits the blast radius: no module reads another module's tables or keys directly.
- The HTTP API gateway is **not** a security boundary for users. All authentication and authorization stay in the HTTP API and its modules (AD-19, AD-20, AD-26). HTTP API instances accept traffic only from the private network that the gateway uses.

## 10. Failure Handling

- **Instance crash:** stateless roles restart. Workers' leases expire and other workers take over.
- **Outbox dispatcher outage:** events accumulate durably and are published on recovery.
- **Ephemeral store outage:** real-time features degrade. HTTP operations that touch only the durable store keep working. See [observability-and-recovery.md](observability-and-recovery.md).
- **Email adapter outage:** not applicable in the initial release, because no Email adapter is deployed (AD-25).
- **HTTP API gateway outage or restart:**
  - HTTP API calls fail until it is back. Real-time features continue over existing WebSocket connections.
  - Failed or hung API instances are removed from routing by the gateway's health checks.
  - Requests that never reached an instance are retried. State-changing requests are not retried after they may have been processed.

## 11. Scalability Considerations

- Each role scales horizontally on its own metric: request rate for HTTP API, connection count for Realtime Gateway, and queue depth and outbox lag for Background Workers.
- Natural extraction candidates, in order: Realtime Gateway, then Matchmaking, then Notifications and Presence. Module boundaries already prevent shared-table coupling.

## 12. Architectural Decisions

AD-01, AD-02, AD-03, AD-16, AD-20, AD-26.

## 13. Open Questions

OD-31 (technology stack), OD-28 (ephemeral store partitioning).

## 14. Implementation Status

**Superseded 2026-12-28 (Phase 9.10 audit): the 13 modules now contain their business logic (Phases 3 to 8) and the three roles run; Phase 9 adds staging, lifecycle, security, performance, recovery, device and observability work (see the Phase 9 reports under docs/). The Phase 1 paragraph below is historical.**

**Phase 1 completed and verified (2026-12-11).** The three runtime-role skeletons, the 13 module shells with the automated layer check, the Layer-0 adapters and the transactional outbox exist in `apps/server`. No module business logic exists yet.
