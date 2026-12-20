# System Overview and End-to-End Journeys

> **Implementation status: this is a design document; what is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

This document describes the overall system architecture of Jingle Mingle: the runtime roles, the logical modules, the state tiers, and how they work together. It closes with the complete end-to-end user journeys, which tie every component document together.

## 2. Responsibilities

The system as a whole:

- admits only users who complete the 18+ self-declaration;
- issues sessions and ARIL-identified identities to guests and registered users;
- queues users for matching, ranks candidates and reserves pairs atomically;
- brokers WebRTC signaling, while media flows peer-to-peer or through TURN;
- relays call-scoped chat;
- maintains social relationships (saved and blocked users), presence, connection requests and notifications;
- collects reports and supports staff moderation and administration;
- manages the account lifecycle, including deletion with recovery.

## 3. Main Components

### 3.1 Runtime view

```mermaid
flowchart TB
    subgraph Browser["User device"]
        WC["Web Client"]
        MP["Media pipeline: capture and local enhancement"]
        PC["WebRTC peer connection"]
    end
    subgraph Staff["Staff device"]
        AC["Admin Console"]
    end
    EG["Edge Gateway"]
    API["HTTP API role"]
    RTG["Realtime Gateway role"]
    BW["Background Workers role"]
    DS[("Durable Store")]
    ES[("Ephemeral State Store")]
    BUS[["Event Bus"]]
    TURN["STUN / TURN"]
    MAIL["Email delivery: not in the initial release, AD-25"]

    WC --> EG
    AC --> EG
    EG --> API
    EG --> RTG
    MP --> PC
    PC <-->|"media"| TURN
    API --> DS
    API --> ES
    API --> BUS
    RTG --> ES
    RTG <--> BUS
    BW --> DS
    BW --> ES
    BW <--> BUS
    BW -.-> MAIL
```

The two peer connections in a call exchange media directly where possible (not drawn) and otherwise through TURN.

### 3.2 Logical modules

| Layer | Module | Owns |
|---|---|---|
| 1 | Identity & Access | Sessions, guest identities, registered credentials, the age-gate flag, password reset (disabled in the initial release, AD-25), the ARIL allocator |
| 2 | Profile & Preferences | Username, visibility mode, notification and enhancement preferences, saved matchmaking preferences |
| 2 | Social Graph | Saved-user relationships, blocks |
| 2 | Safety Policy | Active sanctions and restrictions (suspensions, bans, matchmaking restrictions) |
| 2 | Account Lifecycle | Account state (`ACTIVE`, `DELETION_PENDING`, `PURGED`) |
| 3 | Presence | Presence leases, visibility-filtered presence, the online counter |
| 3 | Call Orchestrator | Participant state, reservations, calls, signaling authorization, TURN credentials |
| 4 | Matchmaking | Queue entries, candidate ranking, gender distribution tracking, matchmaking workers |
| 4 | Connection Requests | Request records and their lifecycle |
| 4 | Chat | Call-scoped message relay, typing indicators, chat rate limits, ephemeral buffers |
| 4 | Notifications | Notification fan-out, de-duplication, preferences enforcement |
| 4 | Moderation | Reports, review queues, moderation decisions |
| 5 | Admin | RBAC, configuration, staff-facing aggregates, audit log |

A module calls only modules in lower layers. Anything that must flow upward goes as a domain event (AD-02). Full detail: [backend-architecture.md](backend-architecture.md).

### 3.3 State tiers (AD-03)

| Tier | Holds | Properties |
|---|---|---|
| Durable Store | Accounts, credentials (hashed), usernames, preferences, saved users, blocks, sanctions, reports, moderation decisions, connection requests, ARIL counter and tombstones, audit log, outbox | Transactional, backed up, the system of record |
| Ephemeral State Store | Guest session data, presence leases, participant state, queue entries, reservations, call records, chat buffers, rate-limit counters, recent-entry references, cached block sets | Low latency, TTL-bound, atomic conditional operations. Loss is recoverable. |
| Client memory | Recent Users list, live chat transcript, media streams, layout state | Cleared on refresh or exit by design |

## 4. Inputs and Outputs

| Input | Source | Output |
|---|---|---|
| Age confirmation | User | Session with the age-gate flag |
| Username, credentials | User | Guest identity or registered account |
| Preferences (keywords, gender, languages, geography) | User | Queue entry, then a match |
| SDP offers/answers and ICE candidates | Web Client | Relayed to the peer in the same call |
| Media | Camera and microphone | Peer-to-peer or TURN-relayed stream |
| Chat text | User | Delivered to the peer, plus acknowledgement |
| Reports, blocks | User | Report record, block enforcement |
| Staff actions | Admin Console | Moderation decisions, configuration, audit records |

## 5. Interactions with Other Components

- The Web Client uses the HTTP API for request/response operations (auth, profile, saved users, blocks, reports, requests) and the Realtime Gateway for everything live (presence, queue updates, matches, signaling, chat, notifications).
- The Realtime Gateway does not own business rules. It authenticates connections and passes events to modules (Matchmaking, Call Orchestrator, Chat, Presence), then delivers module output to the right connections through the Event Bus.
- Background Workers run matchmaking passes, dispatch outbox events, expire requests and run deletion and retention jobs.
- Media never touches the application runtime roles (AD-12).

## 6. Data Flow

```mermaid
sequenceDiagram
    participant U as Web Client
    participant API as HTTP API
    participant RTG as Realtime Gateway
    participant MM as Matchmaking workers
    participant CO as Call Orchestrator
    participant P as Peer Web Client
    U->>API: Confirm age and create or resume session
    U->>RTG: Open authenticated WebSocket
    U->>RTG: match.join with preferences
    RTG->>MM: Enqueue participant
    MM->>CO: Reserve pair atomically
    CO-->>RTG: match.found for both participants
    RTG-->>U: match.found with call ID and TURN credentials
    RTG-->>P: match.found with call ID and TURN credentials
    U->>RTG: signal.offer for call ID
    RTG->>P: signal.offer
    P->>RTG: signal.answer for call ID
    RTG->>U: signal.answer
    U-->>P: Media flows peer-to-peer or via TURN
```

## 7. API / Event Boundaries

- HTTP operations: [backend-architecture.md](backend-architecture.md).
- Real-time events: [realtime-communication.md](realtime-communication.md).

## 8. Authentication and Authorization

- Every HTTP request and every WebSocket connection must carry a valid session that has the age-gate flag set (AD-19).
- Registered-only operations (saved users, blocks, connection requests, account deletion) check for an authenticated registered session.
- Call-scoped actions check that the sender is a current participant of the call (AD-09).
- Staff actions go through the admin surface with RBAC (AD-20).

## 9. Security and Privacy Considerations

ARIL IDs are internal only (AD-04). Usernames are the only identifying data shown to other users (OD-22). There is no recording (AD-12). Chat is ephemeral (AD-10). Invisible users leave no individual presence trail (AD-14). IP exposure through peer-to-peer media is open (OD-08). See [security.md](security.md).

## 10. Failure Handling

Each runtime role is stateless apart from live connections. Ephemeral state is lease-based and expires on its own, so crashed instances leave no permanent stale state. See [observability-and-recovery.md](observability-and-recovery.md).

## 11. Scalability Considerations

The runtime roles scale horizontally and independently. The expected bottlenecks are TURN bandwidth, the number of WebSocket connections, and the throughput of matchmaking candidate evaluation. See [deployment-and-scalability.md](deployment-and-scalability.md).

## 12. Architectural Decisions

AD-01, AD-02, AD-03, AD-09, AD-12 (see [../architecture.md](../architecture.md)).

## 13. Open Questions

OD-31 (technology stack), OD-30 (deployment topology), OD-27 (targets).

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.

---

## End-to-End User Journeys

Each journey names the components involved and links to the document with the detailed design.

### J1 — First visit and age gate

1. The visitor opens the homepage. The Web Client shows the age gate before any platform content ([frontend-architecture.md](frontend-architecture.md)).
2. **Confirms 18+:** `ConfirmAge` creates an anonymous session with the age-gate flag set, held in a secure, HTTP-only cookie ([authentication.md](authentication.md)). The homepage then shows the headline "Connect with World...", the live online counter, and the Find People and About Jingle Mingle cards.
3. **Declares under 18:** access is denied. No session with the flag is created. Retry is blocked by a browser-scoped cookie (DBD-71); stronger assurance remains OD-12.
4. The online counter subscribes to `presence.count` over the real-time connection ([presence-and-notifications.md](presence-and-notifications.md)).

### J2 — Guest finds a match and calls

1. The guest clicks **Find People**. There is no username yet, so the client asks for one. `CreateGuestIdentity` allocates a temporary guest identity with an ARIL ID ([identity-and-aril-id.md](identity-and-aril-id.md), OD-02).
2. The guest selects keywords, gender preference, languages and geography ([matchmaking.md](matchmaking.md)).
3. The call screen shows the 50/50 matching layout: the local camera on the left (desktop) or top (mobile), and the finding-match card on the right or bottom. The camera starts only after browser permission is granted ([video-call.md](video-call.md)).
4. `match.join` creates a queue entry. Workers rank candidates by mutual compatibility. After 45 seconds soft preferences relax, and hard constraints never do.
5. The Call Orchestrator reserves both participants atomically and creates a call. Both clients receive `match.found` with the call ID, their role (offerer or answerer), the peer's username and short-lived TURN credentials ([webrtc-and-media.md](webrtc-and-media.md)).
6. Signaling is exchanged and media connects. The layout switches to remote full-screen with local picture-in-picture.
7. Chat messages are relayed through the gateway, scoped to the call ([live-chat.md](live-chat.md)).
8. When the call ends, the client adds the partner to Recent Users in memory ([saved-and-recent-users.md](saved-and-recent-users.md)).

### J3 — Registration and login

1. **Registration:** username (pre-filled from the guest username if there is one), email (syntax-checked, unique, stored as unverified, AD-25), password and confirmation. The account is created and the password is hashed. The identity is promoted or newly allocated according to OD-02 ([authentication.md](authentication.md)).
2. **Login:** email and password. Then the session is rotated, the page-session state resets, and Recent Users are cleared (account switch).

### J4 — Password reset (disabled in the initial release)

Email addresses are unverified, so email-based password reset and account recovery are **disabled** (AD-25). The user who chooses "Forgot password" sees that password recovery is not available. No email is sent, and no reset operation is exposed. No alternative recovery method is approved (OD-34). The reserved reset design is in [authentication.md](authentication.md) §6.2.

### J5 — Next during a call

The user presses **Next**. `call.next` ends the call with reason `next`. The peer receives `call.ended`. Both participants return to `IDLE`, and requeueing follows OD-07. The previous partner is added to Recent Users if the call reached the active state.

### J6 — Fallback after 45 seconds

The queue entry's relaxation stage advances at 45 seconds. Candidate eligibility widens to other languages and other continents, and gender, keyword and geography priorities lose weight. Blocks, sanctions, account state and active-call exclusion stay in force. The client receives `match.relaxed` so the UI can show that the search has widened.

### J7 — Save a recent user and get an online notification

1. A registered user opens Recent Users and saves an entry. `SaveUser` takes the recent-entry reference, resolves it on the server to the ARIL ID, and creates a saved relationship ([saved-and-recent-users.md](saved-and-recent-users.md)). The person saved must be registered, because guests cannot be saved permanently.
2. If the user opts in to notifications for that person, then the next time that person becomes Online (and is not Invisible), the Notifications module sends one de-duplicated `notification.saved_user_online` ([presence-and-notifications.md](presence-and-notifications.md)).

### J8 — Connection request and acceptance

1. A sends a connection request to saved user B (OD-16). If B is Invisible, offline, blocked or in a call, A sees the same "unavailable" outcome in every case (AD-14).
2. B receives `request.received` and accepts. The Call Orchestrator reserves both participants atomically, removing them from the queue if they were waiting. If either is no longer available, the acceptance fails cleanly.
3. The call proceeds as in J2 steps 5–8.

### J9 — Report and block during a call

1. The user reports with a category. The server resolves the reported party from the call ID; the client never supplies an identity. A chat snapshot is attached according to OD-09 ([reporting-and-moderation.md](reporting-and-moderation.md)).
2. **Registered user blocks:** the block is written to the durable store with an outbox event. The active call ends with reason `blocked`. Future matching, requests and notifications between the two are prevented.
3. **Guest:** no permanent block. Session-scoped avoidance is OD-11.

### J10 — Switching to Invisible

The visibility change is stored in Profile & Preferences. Presence stops publishing the user's individual status to watchers. Pending saved-user notifications about the user are suppressed. Random matchmaking and any active call continue ([presence-and-notifications.md](presence-and-notifications.md)).

### J11 — Account deletion and restoration

1. `RequestAccountDeletion` (after re-authentication) moves the account to `DELETION_PENDING`. An outbox event revokes all sessions, closes WebSockets, ends any active call, removes any queue entry, withdraws presence and hides the account from other users' saved lists and requests ([data-lifecycle.md](data-lifecycle.md)).
2. **Within 30 days:** logging in with valid credentials offers restoration (exact authentication: OD-19). Restoration returns the account to `ACTIVE`.
3. **After 30 days:** the purge job deletes personal data, tombstones the ARIL ID and keeps only legally required records, separately.

### J12 — Staff moderation of a report

A staff member opens the report queue in the Admin Console. "Suspected underage user" reports are prioritized (OD-12). The staff member reviews the report metadata and any attached evidence (OD-09, OD-10) and takes an action, such as dismiss, warn, restrict, suspend or ban. The action is written to Safety Policy with an outbox event, which ends active calls and removes queue entries when required. Every step is written to the audit log ([admin-dashboard.md](admin-dashboard.md), [reporting-and-moderation.md](reporting-and-moderation.md)).

### J13 — Refresh, exit and logout

- **Refresh or tab close:** client memory is lost, so Recent Users and chat disappear. The new page session receives a new page-session ID. Recent-entry references from the old page session expire on their own. The guest or registered session continues (cookie), so the username is not asked for again.
- **Logout or account switch:** the server revokes the session and invalidates all recent-entry references for that identity. The client clears Recent Users. The saved-users list is unaffected.
