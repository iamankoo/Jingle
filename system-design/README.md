# Jingle Mingle — System Design Index

> **Implementation status: these documents describe the target architecture. What is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

This folder holds the architecture of **Jingle Mingle** ("Meet Strangers. Make Connections."), an 18+ random video-chat platform. The root entry point is [`../architecture.md`](../architecture.md), which summarizes the architecture, lists every finalized architectural decision (AD-xx) and records the review findings. This index explains how the documents are organized, defines shared vocabulary and maps each finalized product requirement to the documents that cover it.

The component documents describe infrastructure by responsibility ("durable store", "ephemeral state store", "event bus"), not by product name. The technology stack was approved by the owner at G2 on 2026-12-11 ([../techstack.md](../techstack.md)): the durable store is PostgreSQL and the ephemeral state store is Valkey. The G3 database design that maps these responsibilities to concrete tables and keys is [../database-design.md](../database-design.md) (approved by the owner on 2026-12-11, with mandatory review corrections incorporated).

## 2. Responsibilities

- Act as the navigation hub for all architecture documents.
- Define the canonical component names and glossary that every document uses.
- Provide requirement-to-document traceability.
- Define documentation conventions (section structure, decision and open-question identifiers).

## 3. Main Components

The document map:

| Document | Covers (required architecture items, numbered as in the brief) |
|---|---|
| [../architecture.md](../architecture.md) | Root summary, decision register (AD-xx), review findings |
| [overview.md](overview.md) | 1 Overall system architecture, 30 End-to-end user journeys |
| [frontend-architecture.md](frontend-architecture.md) | 2 Frontend architecture |
| [backend-architecture.md](backend-architecture.md) | 3 Backend application architecture, 29 API boundaries |
| [authentication.md](authentication.md) | 4 Authentication, 5 Guest-session architecture |
| [identity-and-aril-id.md](identity-and-aril-id.md) | 4 Identity architecture, ARIL identifier system |
| [matchmaking.md](matchmaking.md) | 6 Matchmaking, 7 Gender distribution and weighted preferences, 8 Language and geographic preferences |
| [realtime-communication.md](realtime-communication.md) | 9 WebSocket and real-time communication, 29 Real-time event boundaries |
| [webrtc-and-media.md](webrtc-and-media.md) | 10 WebRTC signaling, 11 STUN/TURN media |
| [video-call.md](video-call.md) | 12 Video-call lifecycle, call controls, video layouts |
| [live-chat.md](live-chat.md) | 13 Live-chat architecture |
| [camera-enhancements.md](camera-enhancements.md) | 14 Camera-enhancement architecture |
| [user-profile.md](user-profile.md) | 15 User profile architecture |
| [saved-and-recent-users.md](saved-and-recent-users.md) | 16 Saved and recent users, 17 Connection requests |
| [presence-and-notifications.md](presence-and-notifications.md) | 18 Presence and notifications, online counter |
| [reporting-and-moderation.md](reporting-and-moderation.md) | 19 Reporting and blocking, 20 Moderation |
| [admin-dashboard.md](admin-dashboard.md) | 21 Administration and RBAC |
| [security.md](security.md) | 23 Security architecture |
| [deployment-and-scalability.md](deployment-and-scalability.md) | 24 Deployment, 25 Scalability |
| [data-lifecycle.md](data-lifecycle.md) | 22 Database and temporary-state boundaries, 28 Data retention and deletion, account deletion |
| [observability-and-recovery.md](observability-and-recovery.md) | 26 Monitoring and observability, 27 Failure recovery and disaster recovery |
| [open-decisions.md](open-decisions.md) | Every unresolved architectural decision (OD-xx) |

## 4. Inputs and Outputs

- **Input:** the finalized product requirements for Jingle Mingle (sections 3.1–3.13 of the product brief), summarized in [../architecture.md](../architecture.md).
- **Output:** a consistent architecture that a later execution can use to select a technology stack, then plan implementation phases.

## 5. Interactions with Other Components

Not applicable: this is an index. Each linked document describes its component's interactions.

## 6. Data Flow

Not applicable: see [overview.md](overview.md) for the system-level data flow.

## 7. API / Event Boundaries

- HTTP operation catalogue: [backend-architecture.md](backend-architecture.md).
- Real-time event catalogue: [realtime-communication.md](realtime-communication.md).

## 8. Authentication and Authorization

Covered by [authentication.md](authentication.md), [identity-and-aril-id.md](identity-and-aril-id.md), [admin-dashboard.md](admin-dashboard.md) (RBAC) and [security.md](security.md).

## 9. Security and Privacy Considerations

Covered by [security.md](security.md) and [data-lifecycle.md](data-lifecycle.md). Each document also has its own security section.

## 10. Failure Handling

Covered by [observability-and-recovery.md](observability-and-recovery.md). Each document also has its own failure section.

## 11. Scalability Considerations

Covered by [deployment-and-scalability.md](deployment-and-scalability.md).

## 12. Architectural Decisions

Finalized decisions are registered as **AD-01 … AD-26** in [../architecture.md](../architecture.md). Component documents refer to them by identifier.

## 13. Open Questions

All open questions are registered as **OD-01 … OD-42** in [open-decisions.md](open-decisions.md). Component documents refer to them by identifier and do not redefine them.

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.

---

## Documentation Conventions

Every component document uses these 14 sections, in this order:

1. Overview and Purpose
2. Responsibilities
3. Main Components
4. Inputs and Outputs
5. Interactions with Other Components
6. Data Flow
7. API / Event Boundaries
8. Authentication and Authorization
9. Security and Privacy Considerations
10. Failure Handling
11. Scalability Considerations
12. Architectural Decisions
13. Open Questions
14. Implementation Status

Rules:

- **AD-xx** marks a finalized architectural decision, defined once in [../architecture.md](../architecture.md).
- **OD-xx** marks an open decision, defined once in [open-decisions.md](open-decisions.md).
- Operation and event names (for example `JoinQueue` or `match.found`) are **logical contract names**. They are not final URL paths, message formats or source-code identifiers.
- Time values written as *parameters* (for example "connection-establishment timeout") are tunable and not yet set, unless the product requirements set them (for example the 45-second preferred-match window).
- Mermaid diagrams must agree with the text. If they disagree, the text is authoritative and the diagram is a defect.

## Glossary (Canonical Component Names)

| Term | Meaning |
|---|---|
| **Web Client** | The user-facing browser application (homepage, Find People, call screen, account pages). |
| **Admin Console** | The separate administrative browser application used by staff. |
| **Edge Gateway** | Entry point that terminates TLS, serves static assets through a content delivery layer, applies coarse rate limits and routes to runtime roles. |
| **HTTP API** | Runtime role that serves request/response operations. |
| **Realtime Gateway** | Runtime role that holds persistent WebSocket connections, authenticates them, and routes real-time events. |
| **Background Workers** | Runtime role that runs matchmaking workers, the outbox dispatcher and scheduled jobs. |
| **Module** | A logical service with its own data ownership and interface (for example the Matchmaking module). Modules run inside runtime roles and can later be split into independently deployed services. |
| **Durable Store** | The system of record for long-lived data (accounts, saved users, blocks, reports, audit logs). Product not selected. |
| **Ephemeral State Store** | Low-latency, TTL-capable store with atomic conditional operations, used for real-time state (queue, reservations, presence, calls, chat buffers, rate limits). Product not selected. |
| **Event Bus** | Publish/subscribe channel for cross-instance fan-out and asynchronous domain events. Product not selected. |
| **Outbox** | Durable-store table of pending domain events, written in the same transaction as the change and published by the outbox dispatcher. |
| **ARIL ID** | The internal 12-character identifier of every identity (`ARIL` + 8-character suffix). Never shown to users. |
| **Opaque Reference** | A non-enumerable, scoped token given to clients in place of an ARIL ID (for example a saved-user entry reference or a call participant reference). |
| **Identity** | Anything that holds an ARIL ID: a guest identity or a registered account. |
| **Guest Identity** | A temporary identity bound to a guest session. |
| **Page Session** | One load of the Web Client in one browser tab. It ends on refresh, tab close or website exit. Recent Users are scoped to it. |
| **Participant State** | The real-time availability of an identity: `IDLE`, `QUEUED`, `RESERVED`, `IN_CALL` (see [video-call.md](video-call.md)). |
| **Reservation** | The atomic transition of two participants into `RESERVED` for one new call. |
| **Call** | A server-side record linking exactly two participants for one WebRTC session, identified by a server-issued call ID. |
| **Hard constraint** | A matchmaking rule that is never relaxed (blocks, sanctions, account state, active-call exclusion, self-exclusion). |
| **Soft preference** | A matchmaking preference that can be relaxed after the preferred-match window (keywords, gender target, language, geography). |
| **Preferred-match window** | The first 45 seconds of a queue entry, during which soft preferences apply at full strength. |
| **Watcher** | A registered user who has saved another user and opted in to that user's online notifications. |

## Requirement Traceability

| Product requirement (brief section) | Primary documents |
|---|---|
| 3.1 Homepage and age gate | [frontend-architecture.md](frontend-architecture.md), [authentication.md](authentication.md), [presence-and-notifications.md](presence-and-notifications.md) (online counter), [security.md](security.md) |
| 3.2 Authentication (password recovery disabled in the initial release, AD-25) | [authentication.md](authentication.md), [user-profile.md](user-profile.md) |
| 3.3 ARIL internal identity system | [identity-and-aril-id.md](identity-and-aril-id.md) |
| 3.4 Find People and matchmaking | [matchmaking.md](matchmaking.md), [frontend-architecture.md](frontend-architecture.md) |
| 3.5 Video and audio | [webrtc-and-media.md](webrtc-and-media.md), [video-call.md](video-call.md) |
| 3.6 Video layout | [video-call.md](video-call.md), [frontend-architecture.md](frontend-architecture.md) |
| 3.7 Camera enhancements | [camera-enhancements.md](camera-enhancements.md) |
| 3.8 Live chat | [live-chat.md](live-chat.md) |
| 3.9 Saved users, recent users, connection requests | [saved-and-recent-users.md](saved-and-recent-users.md) |
| 3.10 Online visibility | [presence-and-notifications.md](presence-and-notifications.md), [user-profile.md](user-profile.md) |
| 3.11 Safety | [reporting-and-moderation.md](reporting-and-moderation.md), [security.md](security.md) |
| 3.12 Account deletion | [data-lifecycle.md](data-lifecycle.md), [authentication.md](authentication.md) |
| 3.13 Administration | [admin-dashboard.md](admin-dashboard.md) |
