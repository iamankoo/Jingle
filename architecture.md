# Jingle Mingle — Architecture

**Meet Strangers. Make Connections.**

> **Implementation status: Phase 1 (Project Foundation and Infrastructure) completed and verified in CI on 2026-12-11** ([Phases.md](Phases.md)); Phase 2 has not started. The codebase skeleton, Layer-0 adapters, outbox, configuration, observability baseline, CI definition and local EdgeFlow integration exist; no user-facing feature exists. The technology stack was **approved by the owner at gate G2 on 2026-12-11** ([techstack.md](techstack.md); OD-31 decided). The G3 database design ([database-design.md](database-design.md) and its companions) was **approved by the owner on 2026-12-11**, with mandatory review corrections incorporated. The architecture baseline was **approved by the owner at gate G0 on 2026-12-11**, and the requirements baseline below was approved as the official product requirements at gate G1 (see the approval record below).

## Owner approval record (G0 and G1, 2026-12-11)

**G0, architecture.** The owner approved the architecture baseline in this document and the associated documents in [system-design/](system-design/README.md) as the implementation baseline, **subject to the recorded open decisions and the requirement that no unresolved decision be silently implemented through assumptions.** The approval names: the modular monolith with HTTP API, Realtime Gateway and Background Workers; PostgreSQL as the permanent system of record; Valkey for temporary state and performance; WebRTC peer-to-peer media with STUN and TURN fallback; EdgeFlow for HTTP API traffic only; direct WebSocket routing to the Realtime Gateway; no permanent call or chat storage; and the approved identity, matchmaking, social, moderation and administration boundaries. Where a component document conflicts with the approved G3 database documents, the G3 documents prevail until the component document is corrected ([gate-approval-package.md](gate-approval-package.md)).

**G1, product requirements.** The owner approved the requirements baseline in this document (3.1–3.13) as the official product requirements baseline. A separate `PRD.md` is not required at this stage. Requirement 3.2 was updated at the owner's instruction to state the approved email policy. All other requirements remain subject to their recorded decisions and open-decision entries.

**Implementation authorization.** With G0, G1, G2 and G3 approved, the owner authorized Phase 1 ([Phases.md](Phases.md)). Phase 2 may not start until Phase 1 is completed, validated and reported. Git initialization, commits and pushes remain subject to separate explicit owner permission.

## 1. Overview and Purpose

Jingle Mingle is an 18+ random video-chat platform. It connects strangers worldwide through keyword-priority matchmaking, weighted preferences (gender distribution targets, language, geography), real-time WebRTC video and audio, and live text chat. It supports guest and registered users, saved and recent users, connection requests, online notifications, reporting, blocking, and a staff administration and moderation console.

This document is the root of the architecture. It contains:

- a summary of the architecture and a link to every detailed document;
- the **requirements baseline**, the finalized product requirements the architecture must preserve;
- the **architectural decision register** (AD-01 … AD-26);
- the **architecture review findings**, the contradictions and gaps found in the requirements and how they were resolved or escalated.

Detailed design lives in [`system-design/`](system-design/README.md). Unresolved items live in [`system-design/open-decisions.md`](system-design/open-decisions.md).

## 2. Responsibilities

The architecture as a whole must:

1. Gate all access behind an 18+ self-declaration that is never described as verified age assurance.
2. Support guest and registered identities, each with an internal ARIL ID that is never exposed.
3. Match strangers using mutual compatibility scoring, then relax soft preferences after 45 seconds, without ever relaxing safety constraints.
4. Carry video and audio peer-to-peer over WebRTC (STUN discovery, TURN fallback), with a separate signaling path that never carries media.
5. Relay call-scoped text chat only between the two participants of an active call, without permanent storage.
6. Enhance camera video locally on the device before transmission.
7. Maintain saved users (permanent, registered only), recent users (page-session only), connection requests, presence and opt-in notifications, without leaking presence for Invisible users.
8. Provide reporting, blocking, moderation and role-based administration with complete audit logging.
9. Support account deletion with a 30-day recovery period.
10. Start as a simple deployment whose modules can later be split into independent services.

## 3. Main Components

```mermaid
flowchart LR
    subgraph Clients
        WC["Web Client"]
        AC["Admin Console"]
        PEER["Peer Web Client"]
    end
    EG["Edge Gateway"]
    subgraph Runtime["Application runtime roles"]
        API["HTTP API"]
        RTG["Realtime Gateway"]
        BW["Background Workers"]
    end
    subgraph State["State and messaging"]
        DS[("Durable Store")]
        ES[("Ephemeral State Store")]
        BUS[["Event Bus"]]
    end
    TURN["STUN / TURN service"]
    MAIL["Email delivery service: not in the initial release, AD-25"]

    WC -->|HTTPS| EG
    WC -->|WebSocket| EG
    AC -->|HTTPS| EG
    EG --> API
    EG --> RTG
    API --> DS
    API --> ES
    RTG --> ES
    BW --> DS
    BW --> ES
    API --> BUS
    RTG <--> BUS
    BW <--> BUS
    BW -.-> MAIL
    PEER -->|"HTTPS and WebSocket"| EG
    WC <-->|"WebRTC media, peer-to-peer"| PEER
    WC <-->|"STUN / TURN relay"| TURN
    PEER <-->|"STUN / TURN relay"| TURN
```

| Component | Role | Detail |
|---|---|---|
| Web Client | User-facing app: age gate, homepage, Find People, call screen, chat, saved, recent and blocked users, settings | [frontend-architecture.md](system-design/frontend-architecture.md) |
| Admin Console | Staff app for moderation, monitoring, configuration and audit | [admin-dashboard.md](system-design/admin-dashboard.md) |
| Edge Gateway | TLS, static asset delivery, coarse rate limiting, routing. Logically one component; concretely two layers (AD-26): an **entry proxy** (TLS, static assets, per-source limits, WebSocket routing to the Realtime Gateway) and an **HTTP API gateway** for HTTP API traffic only. The implementations are Caddy (OD-35, decided at G2) and EdgeFlow (owner decision, 2026-12-11; [techstack.md](techstack.md) §5A), both approved at G2. | [deployment-and-scalability.md](system-design/deployment-and-scalability.md) |
| HTTP API | Request/response operations of all modules | [backend-architecture.md](system-design/backend-architecture.md) |
| Realtime Gateway | WebSocket connections, presence heartbeats, event routing, signaling and chat relay | [realtime-communication.md](system-design/realtime-communication.md) |
| Background Workers | Matchmaking workers, outbox dispatcher, scheduled jobs (expiry, purge, retention) | [backend-architecture.md](system-design/backend-architecture.md) |
| Durable Store | System of record | [data-lifecycle.md](system-design/data-lifecycle.md) |
| Ephemeral State Store | Queue, reservations, calls, presence, chat buffers, rate limits | [data-lifecycle.md](system-design/data-lifecycle.md) |
| Event Bus | Cross-instance fan-out and domain events | [realtime-communication.md](system-design/realtime-communication.md) |
| STUN / TURN service | Connectivity discovery and relay of encrypted media | [webrtc-and-media.md](system-design/webrtc-and-media.md) |
| Email delivery service | **Not used in the initial release (AD-25).** No verification, password-reset or notification email is sent. Reserved for a later, owner-approved provider. | [authentication.md](system-design/authentication.md) |

Logical modules (Identity & Access, Profile & Preferences, Social Graph, Safety Policy, Account Lifecycle, Presence, Call Orchestrator, Matchmaking, Connection Requests, Chat, Notifications, Moderation, Admin) are defined in [backend-architecture.md](system-design/backend-architecture.md).

## 4. Inputs and Outputs

- **Inputs:** user actions (age confirmation, registration, preferences, call controls, chat, reports), media from cameras and microphones, staff actions.
- **Outputs:** matches, peer-to-peer media sessions, chat delivery, notifications, moderation outcomes, audit records, operational telemetry.

## 5. Interactions with Other Components

See [overview.md](system-design/overview.md) for the component interaction model and [backend-architecture.md](system-design/backend-architecture.md) for the module dependency layers.

## 6. Data Flow

See [overview.md](system-design/overview.md) (system data flow and end-to-end journeys) and [data-lifecycle.md](system-design/data-lifecycle.md) (which data lives where, and for how long).

## 7. API / Event Boundaries

- HTTP operations: [backend-architecture.md](system-design/backend-architecture.md).
- Real-time events: [realtime-communication.md](system-design/realtime-communication.md).
- Media: WebRTC peer-to-peer or TURN relay only. Media never passes through application runtime roles (AD-12).

## 8. Authentication and Authorization

Session-based authentication for guests and registered users. Every request and real-time connection must carry a session with the age-gate flag set. The server decides who may send to whom: call-scoped routing (AD-09), RBAC for staff (AD-20). Email addresses are stored as unverified and are never treated as proof of ownership, so email-based password reset and account recovery are disabled (AD-25). See [authentication.md](system-design/authentication.md) and [security.md](system-design/security.md).

## 9. Security and Privacy Considerations

ARIL IDs are internal only (AD-04). Presence is hidden for Invisible users (AD-14). Chat is not stored permanently (AD-10). There is no recording (AD-12). TURN credentials are short-lived (AD-11). Blocks and sanctions are enforced everywhere (AD-17). Peer-to-peer IP exposure is an open privacy decision (OD-08). See [security.md](system-design/security.md).

## 10. Failure Handling

See [observability-and-recovery.md](system-design/observability-and-recovery.md).

## 11. Scalability Considerations

See [deployment-and-scalability.md](system-design/deployment-and-scalability.md).

## 12. Architectural Decisions

See the **Architectural Decision Register** below.

## 13. Open Questions

See [system-design/open-decisions.md](system-design/open-decisions.md). It registers OD-01 … OD-42. OD-31 (technology stack) and OD-35 (entry proxy) were decided by the owner's G2 approval on 2026-12-11; the others are open, including the ARIL sequence continuation, the source of a participant's own gender, `Next` semantics, peer-to-peer IP exposure, account recovery while email is unverified (OD-34), the open EdgeFlow questions (OD-36 … OD-38) and the G3 database questions added on 2026-12-11 (OD-39 … OD-42).

## 14. Implementation Status

**Not implemented.**

---

## Requirements Baseline (Finalized Product Requirements)

These requirements come from the product brief. The architecture preserves them unchanged. Where a requirement is ambiguous, the ambiguity is recorded as an OD item and not resolved silently.

| # | Area | Finalized requirements (condensed) |
|---|---|---|
| 3.1 | Homepage and age gate | 18+ age gate before access. Under-18 users are denied. Confirmation may persist through a secure session. Self-declaration is never described as verified age assurance. Age-assurance safeguards must be evaluated before public launch. White background with purple/pink branding. Headline "Connect with World...". Live online-user counter (development placeholder 100; production counts actual unique active users). Find People and About Jingle Mingle cards. |
| 3.2 | Authentication | Registration: username, email, password, confirm password. Login: email and password. No email verification initially. Email format validation. Securely hashed passwords. **Email policy (owner, G1 approval 2026-12-11, AD-25):** no email verification; no verification emails; no password-reset emails; no email-based password recovery while the email remains unverified. Recovery of an account in deletion-pending state is possible only by logging in with the current password, within the approved 30-day recovery period. Guest access supported; registration optional. Username required for everyone: guests give it on their first Find People, registered users at registration. Existing usernames are reused without re-prompting. A guest username can be carried into registration. |
| 3.3 | ARIL identity | Unique 12-character internal ID: `ARIL` + 8-character suffix. **Permanently reserved IDs (owner decision 2026-12-11):** `ARIL00000001` Founder: Aniket Raj; `ARIL00000002` Co-Founder: Lakshya Singh; `ARIL00000003` Co-Founder: Rishi Raj; `ARIL00000004` Platform identity: Jingle Mingle; `ARIL00000005` … `ARIL00000010` reserved for future owner-authorized use. Reserved IDs are never assigned to ordinary registrations, never reused, and never issued after a backup restore; reserving an ID creates no account and grants no role (OD-43). **Ordinary allocation begins at `ARIL00000011`.** The format and the remaining rules are unchanged: `ARIL00000001` … `ARIL99999999`, then `ARIL0A000001` … `ARIL0A999999`, then `ARIL0B000001` … and so on. Deterministic, atomic, concurrency-safe allocation. Never reused. Permanent for registered users. Guests have temporary session identities. Never visible to users, never searchable, never in public profiles, URLs or chat. Used internally for saved users, blocking, recent-user references and rematching. |
| 3.4 | Matchmaking | Multiple custom keywords, gender preference, multiple languages, geography (All, or 1–3 continents with per-country deselection). More shared keywords means higher priority. Compatibility-score ranking. Random fallback. Gender targets: Female 60/40, Male 60/40, Any 50/50, as targets and not filters, tracked on a rolling basis where appropriate. Selected languages prioritized, others after relaxation. Geography priority: selected countries, then other countries in the selected continents, then other continents after fallback. 45-second preferred window, then soft preferences relax. Safety restrictions and blocks are never relaxed. Must support queueing, cancellation, ranking, duplicate-match prevention, atomic reservation of both participants, active-call exclusion, timeouts, match creation and cleanup, and concurrent workers. |
| 3.5 | Video and audio | WebRTC. Peer-to-peer first, STUN, TURN fallback. Separate signaling that never carries media. Controls: camera on/off, mute, switch camera, fullscreen, Next, End Call, live chat, filters, network status. Next and termination semantics to be finalized in an interaction specification. No recording by default. No camera or microphone activation without permission. |
| 3.6 | Video layout | While matching: 50/50 cards (desktop: left camera, right finding-match; mobile: top camera, bottom finding-match). After a match: remote participant full-screen, local in a bottom-right picture-in-picture. Layouts: 50/50, picture-in-picture, expanded selected video. Switching layouts never interrupts WebRTC. Fully responsive. |
| 3.7 | Camera enhancements | Enabled by default: Smooth Skin, automatic lighting correction, under- and over-exposure correction, exposure and white balance, natural skin tones preserved. Optional beauty mode. Adjustable intensity, or disable entirely. Processed locally before transmission. Evaluate face-aware processing and WebGL/GPU acceleration. Adaptive fallback for weak devices. No skin-tone whitening, no identity-altering filters. |
| 3.8 | Live chat | Text, emojis, timestamps, sending/sent/failed status, typing indicator, copy message, auto-scroll, temporary messages, rate limiting, report and block controls. No image, video or file sharing. Messages only between participants of the same active call. No permanent storage of ordinary chat. Buffers cleared at call end, subject to separately documented retention requirements. |
| 3.9 | Saved, recent, requests | Saved users: registered only, permanent, add/remove, optional online notification respecting visibility and preferences. Recent users: session-only timeline, added after completed calls, preserved during navigation, cleared on refresh, exit, logout or account switch. Clearing recent users never touches saved users. Connection requests: require request and acceptance, expire, are rate-limited, need both users available, and never expose Invisible users' presence. |
| 3.10 | Online visibility | Two modes only: Online (status visible to eligible users, can receive eligible saved-user requests, notifications only when opted in) and Invisible (status hidden, no saved-user online notifications, random matchmaking still allowed, active calls continue). |
| 3.11 | Safety | Reporting for guests and registered users, with eight categories. Guests: reporting, temporary identity, no permanent blocking. Registered users: reporting, permanent blocking, blocked-user management. Blocking prevents future matching, saved-user requests and notifications. Reports are stored securely and reviewed in moderation tools. No recording by default. |
| 3.12 | Account deletion | Deletion-pending state, sessions revoked, no new matchmaking or notifications, 30-day recovery with appropriate authentication, permanent deletion afterwards, legally required records retained separately. |
| 3.13 | Administration | Super Admin: Aniket Raj (Founder). Admins: Lakshya Singh, Rishi Raj (Co-founders). Super Admin has full access; Admins have broad access below Super Admin. Modules: overview, user management, live monitoring, matchmaking monitoring, active-call monitoring, reports and moderation, safety controls, analytics, notifications, configuration, audit logs. The ARIL Workspace (support, business development, HR, social media, planning, engineering teams) is future scope and not designed in detail. |

**Owner decision on email and password recovery (2026-12-11, AD-25).** The owner decided that the initial release does not use an email-verification service or a paid email-delivery service. Registration accepts the email the user enters, checks its syntax, enforces uniqueness and stores it as **unverified**. No verification emails or email notifications are sent. Because an unverified address does not prove ownership, **email-based password reset and account recovery stay disabled while email ownership is unverified.** This means the 3.2 item "password recovery by a time-limited, single-use reset link" is **not delivered in the initial release**. The 3.2 row above keeps the original brief's wording as the record. No alternative recovery method is approved, and the question is open as OD-34.

## Architectural Decision Register

These decisions are finalized at the architecture level. None of them selects a technology.

| ID | Decision | Rationale | Detailed in |
|---|---|---|---|
| AD-01 | **Modular monolith first.** One codebase with strictly separated modules, deployed as three runtime roles (HTTP API, Realtime Gateway, Background Workers) that scale independently. | Avoids premature microservices while keeping split points. | [backend-architecture.md](system-design/backend-architecture.md) |
| AD-02 | **Layered module dependencies, no cycles.** A module may call only modules in lower layers. Upward communication happens through domain events only. | Prevents circular dependencies and makes later service extraction possible. | [backend-architecture.md](system-design/backend-architecture.md) |
| AD-03 | **Three-tier state model.** Durable Store (system of record), Ephemeral State Store (real-time, TTL-bound), and client-only memory. Each data item has exactly one owner tier. | Makes database/ephemeral consistency rules explicit. | [data-lifecycle.md](system-design/data-lifecycle.md) |
| AD-04 | **ARIL IDs are internal only.** Clients receive scoped opaque references (saved-entry, blocked-entry, call-participant, recent-entry references) and never an ARIL ID. | Satisfies 3.3 while still letting clients act on other users. | [identity-and-aril-id.md](system-design/identity-and-aril-id.md) |
| AD-05 | **Single monotonic ARIL allocator.** A durable, atomically incremented counter feeds a deterministic encoding function, backed by a uniqueness constraint. | Deterministic, collision-free, never reused. | [identity-and-aril-id.md](system-design/identity-and-aril-id.md) |
| AD-06 | **One active participation per identity.** The participant state machine (`IDLE`, `QUEUED`, `RESERVED`, `IN_CALL`) is keyed by ARIL ID, not by connection or tab. | Prevents duplicate reservations through multiple tabs or devices. | [video-call.md](system-design/video-call.md) |
| AD-07 | **Every call is created by one atomic dual-reservation primitive** owned by the Call Orchestrator, whether it comes from matchmaking or from an accepted connection request. | One place enforces availability, blocks and active-call exclusion. | [video-call.md](system-design/video-call.md), [matchmaking.md](system-design/matchmaking.md) |
| AD-08 | **Hard safety constraints are never relaxed** and are re-validated at reservation time, not only during candidate search. | Closes the race between a block or sanction and a pending match. | [matchmaking.md](system-design/matchmaking.md) |
| AD-09 | **Server-authoritative, call-scoped routing.** Signaling and chat are addressed to a call ID. The server checks that the sender is a current participant and delivers only to the other participant. Clients never name a recipient. | Prevents signaling hijack and unauthorized chat. | [realtime-communication.md](system-design/realtime-communication.md) |
| AD-10 | **Chat is relayed through the Realtime Gateway**, not over a peer-to-peer data channel. It lives only in ephemeral, call-scoped buffers. | Allows server-side authorization, rate limiting, blocking and report evidence (subject to OD-09) without permanent storage. | [live-chat.md](system-design/live-chat.md) |
| AD-11 | **TURN credentials are short-lived and per call.** They are issued only to participants of a reserved or active call and are never embedded statically in the client. | Prevents open-relay abuse. | [webrtc-and-media.md](system-design/webrtc-and-media.md) |
| AD-12 | **Application servers never receive, process or store media.** TURN relays encrypted media without decrypting it. There is no recording. Admin call monitoring is metadata only. | Matches the no-recording requirement and the peer-to-peer design. | [webrtc-and-media.md](system-design/webrtc-and-media.md), [admin-dashboard.md](system-design/admin-dashboard.md) |
| AD-13 | **Camera enhancement is fully client-local**, between capture and the WebRTC sender. **Layout is independent of the peer connection.** | Meets the processing-locality requirement and lets layouts switch without renegotiation. | [camera-enhancements.md](system-design/camera-enhancements.md), [video-call.md](system-design/video-call.md) |
| AD-14 | **Presence is built on heartbeat leases with a grace period.** An Invisible user emits no individual presence signal, and is indistinguishable from offline to everyone else, including through connection-request behaviour. | Prevents stale presence and presence leaks. | [presence-and-notifications.md](system-design/presence-and-notifications.md) |
| AD-15 | **Recent Users live in client memory, scoped to the page session.** The server keeps only short-lived recent-entry references, which are invalidated on logout or account switch. | Implements "clear on refresh / exit / logout" while still allowing actions from the list. | [saved-and-recent-users.md](system-design/saved-and-recent-users.md) |
| AD-16 | **Transactional outbox for side effects.** Changes in the durable store (block, sanction, deletion, visibility change) and their domain events are committed together, then dispatched to idempotent consumers. | Keeps the durable and ephemeral stores consistent. | [backend-architecture.md](system-design/backend-architecture.md) |
| AD-17 | **Blocks, sanctions and deletion are enforced at every edge:** queue admission, reservation, connection requests, notifications, presence visibility, and termination of any active call. | Prevents block bypasses. | [reporting-and-moderation.md](system-design/reporting-and-moderation.md) |
| AD-18 | **At most one pending connection request per unordered pair.** Notifications carry idempotency keys and are de-duplicated. | Fixes concurrent-request races and duplicate notifications. | [saved-and-recent-users.md](system-design/saved-and-recent-users.md), [presence-and-notifications.md](system-design/presence-and-notifications.md) |
| AD-19 | **The age gate is enforced on the server.** A session cannot reach any API or real-time feature until its age-confirmation flag is set. The flag is described everywhere as self-declaration. | The age gate cannot be bypassed from the client. | [authentication.md](system-design/authentication.md) |
| AD-20 | **Separate admin surface.** The Admin Console and admin API are separate from the user-facing surface, with server-side RBAC and an append-only audit log of every staff action. | Limits privilege abuse and supports accountability. | [admin-dashboard.md](system-design/admin-dashboard.md) |
| AD-21 | **Account deletion is a state machine** (`ACTIVE` → `DELETION_PENDING` → `PURGED`) with a scheduled purge job. The ARIL ID is tombstoned and never reissued. | A consistent, recoverable deletion process. | [data-lifecycle.md](system-design/data-lifecycle.md) |
| AD-22 | **The online counter is computed on the server** as the number of distinct identities holding live presence leases. The development placeholder (100) is only reachable through non-production configuration. | Production shows real numbers, and the placeholder cannot leak into production. | [presence-and-notifications.md](system-design/presence-and-notifications.md) |
| AD-23 | **Matchmaking correctness depends on atomic reservation, not on worker exclusivity.** Any number of workers may evaluate overlapping candidates. Only one reservation can succeed per participant. | Allows concurrent, horizontally scaled workers safely. | [matchmaking.md](system-design/matchmaking.md) |
| AD-24 | **Mutual compatibility.** A pair is scored and accepted using both participants' preferences and relaxation stages, never only the seeker's. | Fairness. Neither user's preferences are ignored. | [matchmaking.md](system-design/matchmaking.md) |
| AD-25 | **Email is unverified, and email-based recovery is disabled** (owner decision, 2026-12-11). Registration checks email syntax, enforces uniqueness and stores the address as unverified. No email of any kind is sent in the initial release: no verification, password-reset or notification email. An unverified email is never treated as proof of ownership, by the system or by staff. Password reset and account recovery by email stay disabled until email ownership can be established securely with an owner-approved provider. No alternative recovery method is approved (OD-34). | Avoids a paid email service at first, without letting an unproven address authorize account access. | [authentication.md](system-design/authentication.md) |
| AD-26 | **Two-layer Edge Gateway; only HTTP API traffic passes the API gateway** (owner decision, 2026-12-11). The logical Edge Gateway consists of an entry proxy, which terminates TLS and owns per-source limits, and an HTTP API gateway behind it, which load-balances HTTP API instances. **WebSocket traffic goes from the entry proxy directly to the Realtime Gateway.** STUN, TURN and peer-to-peer media never pass any HTTP gateway (AD-12). Background Workers and communication between runtime roles are never routed through it (AD-16). The API gateway is not a security boundary for users: authentication and authorization stay in the HTTP API (AD-19, AD-20). Its internal endpoints are never publicly reachable. The concrete products are recorded in [techstack.md](techstack.md) (EdgeFlow §5A; entry proxy OD-35), not here. | The chosen API gateway cannot proxy WebSocket, and live signaling must not depend on it. Media and asynchronous work have no reason to cross an HTTP gateway. | [deployment-and-scalability.md](system-design/deployment-and-scalability.md), [backend-architecture.md](system-design/backend-architecture.md) |

## Architecture Review Findings

The repository had no prior content (an empty local folder, and a GitHub repository with no commits). These findings therefore concern the product requirements and the architecture derived from them. Each finding is either **resolved** by an AD decision that does not change a product requirement, or **escalated** to an OD item.

| # | Finding | Type | Resolution |
|---|---|---|---|
| F-01 | Gender distribution targets need each candidate's own gender, but neither registration nor the guest flow collects it. | Missing input | Escalated: OD-04. Until it is decided, the matchmaking design treats a candidate whose gender is unknown as neutral for distribution tracking. |
| F-02 | Geographic and language priority need each candidate's own location and languages, and their source is undefined. | Missing input | Escalated: OD-05. |
| F-03 | The ARIL continuation order after `ARIL0B…` is not derivable. Boundary rules (whether `…000000` and `ARIL00000000` are skipped) are also implicit. | Ambiguous specification | Escalated: OD-01. The allocator is built around a replaceable encoding function (AD-05). |
| F-04 | "Every identity has an ARIL ID" and "never reuse" together mean guest sessions permanently consume IDs, and guest-to-registered promotion is undefined. | Ambiguity / capacity | Escalated: OD-02. |
| F-05 | ARIL IDs must never be exposed, yet clients must refer to saved, blocked and recent users. | Design gap | Resolved: AD-04 (opaque references). |
| F-06 | Recent users "clear on refresh", while guest identity is expected to survive navigation and username reuse. | Apparent conflict | Resolved: the recent-users scope is the page session, not the auth session (AD-15). |
| F-07 | "Temporary messages / no permanent storage" conflicts with the need for report evidence. | Tension | Resolved structurally by call-scoped ephemeral buffers (AD-10). The retention policy is escalated as OD-09. |
| F-08 | Invisible users could reveal presence if connection-request delivery behaves differently for them. | Privacy leak | Resolved: Invisible users are indistinguishable from offline for requests, notifications and presence (AD-14). |
| F-09 | Peer-to-peer-first media exposes each participant's IP address to a stranger. | Privacy risk | Escalated: OD-08. P2P-first is a finalized requirement and has been kept. |
| F-10 | "Live monitoring" and "active-call monitoring" could be read as viewing calls, which would contradict no-recording and P2P media. | Apparent conflict | Resolved: monitoring is metadata only (AD-12). |
| F-11 | Registration has no email verification, yet recovery goes by email. Anyone can register with someone else's address. | Security risk | Partly resolved by the owner decision AD-25 (2026-12-11): no reset or other email is sent and email-based recovery is disabled, so a squatted address cannot be used to reach an account. Still open: a squatted address blocks its real owner from registering, because emails are unique (OD-21); and there is no account recovery at all (OD-34). See [authentication.md](system-design/authentication.md). |
| F-12 | `Next` and termination semantics are explicitly unfinalized. | Open specification | Escalated: OD-07. The call state machine supports every candidate semantics. |
| F-13 | Multiple tabs or devices could queue or call twice under one identity. | Race condition | Resolved: AD-06. The UX for multiple tabs is escalated as OD-17. |
| F-14 | A registered user may block a guest, whose identity is temporary. | Gap | Resolved: blocks target the ARIL ID. Persistence after a guest registers depends on OD-02. |
| F-15 | Per-user gender targets conflict when two users with different targets are paired. | Design tension | Resolved: mutual scoring that combines both users' deficits, as best-effort targets (AD-24). |
| F-16 | Deletion-pending users still appear in other users' saved lists and request flows. | Consistency gap | Resolved: deletion events hide them everywhere and block new interactions (AD-17, AD-21). |
| F-17 | The development online-count placeholder (100) could leak into production. | Operational risk | Resolved: AD-22. |
| F-18 | Anyone who saves a user after a single call can watch that user's online status. | Privacy risk | Escalated: OD-14. |
| F-19 | "No recording by default" implies that some non-default recording might exist. | Ambiguity | Escalated: OD-24. The architecture has no recording path. |
| F-20 | Concurrent mutual connection requests, or acceptance racing with matchmaking, could double-book a user. | Race condition | Resolved: AD-07 and AD-18. |
| F-21 | Blocks or sanctions applied while a match is being reserved could be bypassed. | Race condition | Resolved: AD-08 and AD-17. |
| F-22 | A gateway instance crash could leave stale presence and orphaned calls. | Reliability | Resolved: lease-based presence and call heartbeats (AD-14). See [observability-and-recovery.md](system-design/observability-and-recovery.md). |
| F-23 | Duplicate saved-user online notifications could come from multiple tabs or presence flapping. | Duplication | Resolved: AD-18 plus debounced online transitions. |
| F-24 | Guests have no durable identity, so their sanctions are easy to evade. | Safety gap | Escalated: OD-11. |
| F-25 | "Matchmaking monitoring", "safety controls" and "configuration" modules overlap. | Duplicate responsibility | Resolved: clear module ownership in [admin-dashboard.md](system-design/admin-dashboard.md). Configuration owns parameters, Safety Controls owns restrictions, and the monitoring modules are read-only. |
