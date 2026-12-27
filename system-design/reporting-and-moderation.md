# Reporting, Blocking and Moderation

> **Implementation status: Implemented in Phase 8 (built and tested in CI; Phase 8 is not formally closed). Nothing is deployed; see section 14 and [Phases.md](../Phases.md).**

## 1. Overview and Purpose

This document covers user-facing safety tools (reporting for everyone, permanent blocking for registered users) and the staff moderation workflow that reviews reports and applies sanctions. It also covers how blocks and sanctions are enforced across the platform (AD-17).

## 2. Responsibilities

- Accept reports from guests and registered users in the eight finalized categories:
  1. Nudity or sexual content
  2. Harassment or bullying
  3. Threats or abuse
  4. Suspected underage user
  5. Spam or advertising
  6. Impersonation
  7. Scams
  8. Other inappropriate behavior
- Resolve the reported identity on the server from a call-participant or recent-entry reference. The client never supplies an identity.
- Store reports securely, triage them into review queues, and support staff review and decisions.
- Provide permanent blocking and blocked-user management to registered users.
- Apply and enforce sanctions (warnings, matchmaking restrictions, temporary suspensions, bans) through Safety Policy.
- Enforce blocks and sanctions at every edge: matchmaking admission and reservation, connection requests, notifications, presence, and active calls.

## 3. Main Components

| Component | Module | Responsibility |
|---|---|---|
| Report Intake | Moderation | Validates and stores reports (a category and a written description only: no evidence is attached, OD-10), assigns priority |
| Review Queues | Moderation | Prioritized queues by category and severity. "Suspected underage user" is prioritized (OD-12). |
| Decision Service | Moderation | Records decisions, calls Safety Policy, writes audit entries |
| Block Service | Social Graph | Creates and removes blocks, lists blocked users |
| Sanctions Registry | Safety Policy | Active sanctions with scope and expiry |
| Enforcement Consumers | Matchmaking, Call Orchestrator, Connection Requests, Notifications, Presence | Subscribe to `block.created`, `sanction.applied` and related events, and enforce them |

## 4. Inputs and Outputs

| Input | Output |
|---|---|
| `SubmitReport(reference, category, optional description)` | A report record and an acknowledgement (no outcome is disclosed) |
| `BlockUser(reference)` | A block record, `block.created`, and the call ends if one is active |
| `UnblockUser(blocked-entry reference)` | The block is removed, `block.removed` |
| Staff decision | A sanction, `sanction.applied`, an audit record |

## 5. Interactions with Other Components

```mermaid
flowchart LR
    U["Web Client"] -->|"SubmitReport"| RI["Report Intake"]
    U -->|"BlockUser"| BS["Block Service"]
    RI --> CO["Call Orchestrator: resolve reference"]
    RI --> CHB["Chat buffer snapshot, if OD-09 allows"]
    RI --> RQ["Review Queues"]
    AC["Admin Console"] --> RQ
    AC --> DSV["Decision Service"]
    DSV --> SP["Safety Policy: Sanctions Registry"]
    DSV --> AUD["Audit Log"]
    BS -->|"block.created via outbox"| ENF["Enforcement Consumers"]
    SP -->|"sanction.applied via outbox"| ENF
```

## 6. Data Flow

### 6.1 Block during a call

1. A registered user presses Block. The client sends `BlockUser` with the call-participant reference.
2. Social Graph resolves the reference to the ARIL ID, writes the block and an outbox event in one transaction, and updates the cached block set in the ephemeral store synchronously (AD-16).
3. The Call Orchestrator ends the call with reason `blocked`. Both receive `call.ended`, and the blocked party is not told the reason (they see a generic end).
4. Matchmaking, Connection Requests and Notifications enforce the block for all future interactions. Saved relationships between the two are suspended ([saved-and-recent-users.md](saved-and-recent-users.md)).

### 6.2 Blocks involving guests

- **Guests cannot block permanently** (finalized requirement). Session-scoped avoidance is OD-11.
- **A registered user may block a guest.** The block targets the guest's ARIL ID. It is effective for as long as that identity exists, and it persists across registration if the guest ID is promoted (OD-02).

### 6.3 Moderation decision

```mermaid
sequenceDiagram
    participant S as Staff in Admin Console
    participant MOD as Moderation
    participant SP as Safety Policy
    participant AUD as Audit Log
    participant ENF as Enforcement Consumers
    S->>MOD: Open report from queue
    MOD->>AUD: Record report viewed
    S->>MOD: Decide, for example suspend 7 days with reason
    MOD->>SP: Apply sanction
    SP->>SP: Write sanction and outbox event in one transaction
    MOD->>AUD: Record decision, actor, reason
    SP-->>ENF: sanction.applied
    ENF->>ENF: Revoke sessions if required, end active call, purge queue entry
```

### 6.4 Sanction types

| Sanction | Effect |
|---|---|
| Warning | Shown to the user at next login or connection. No functional restriction. |
| Matchmaking restriction | The user cannot join the queue or accept requests for the duration. |
| Temporary suspension | Sessions revoked, login refused until expiry. |
| Permanent ban | Sessions revoked, login refused. Guest bans: OD-11. |

The exact sanction catalogue and its durations are a policy decision for the Super Admin. The architecture supports scoped, time-bounded sanctions in general.

## 7. API / Event Boundaries

- HTTP (users): `SubmitReport`, `BlockUser`, `UnblockUser`, `ListBlockedUsers`.
- HTTP (staff): report queue, report detail, decision, sanction lift ([admin-dashboard.md](admin-dashboard.md)).
- Events: `report.created`, `moderation.decided`, `block.created`, `block.removed`, `sanction.applied`, `sanction.lifted`.

## 8. Authentication and Authorization

- `SubmitReport`: any session with a username, and a reference the reporter holds (a current call, or a recent entry within the report window). Rate-limited per reporter to prevent report flooding.
- `BlockUser`, `UnblockUser`, `ListBlockedUsers`: registered sessions only.
- Moderation actions: staff with the corresponding permission, all audited (AD-20).

## 9. Security and Privacy Considerations

- **Report confidentiality:** the reported user is never told who reported them. Reporters are not told outcomes in detail (policy choice).
- **Evidence (OD-10, owner, 2026-12-22):** a report is a **category and an optional written description only**. There is no recording (AD-12), no attachment or upload, and no automatic capture of screenshots, chat, audio or video; no evidence storage exists, and the intake refuses any other field. Reports are never described as containing captured evidence. Chat limits and any excerpt follow OD-09, which stays open.
- **Underage reports (OD-12, owner, 2026-12-22):** reviewed first (highest priority) but **nothing is restricted automatically**, and **an unverified accusation alone never justifies a permanent ban**. Staff record a finding with the decision. A suspension or a ban on a suspected-underage report needs the finding **credible** and the reasons in writing; dismissing, escalating or warning needs no finding (**not established** may be recorded). A finding on a report of another category is refused. The finding is stored with the review and shown in the report. The 18+ gate is a self-attestation and is never called verification; an under-18 declaration blocks that browser with a 24-hour cookie. Third-party age assurance is deferred to a pre-launch review. Legal obligations for illegal content are OD-26.
- **False reporting:** reporters with repeated unfounded reports can be rate-limited or sanctioned. Report reputation is a future enhancement.
- **Ban evasion (OD-11, owner, 2026-12-22):** a sanction is enforced against the original guest identity, and the guest, report and request rate limits apply. Nothing links a guest across sessions: no address, device or fingerprint is kept and there is no hidden identity graph. **Accepted limitation:** a determined person can evade a guest sanction with a new guest identity, and the same is possible for registered users with new emails.

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Block written but the synchronous cache update fails | The outbox event repairs the cache. The reservation re-check reads cache entries that carry a version, and falls back to the durable store on a cache miss. |
| Enforcement consumer down | Events persist in the outbox and bus, and enforcement catches up. Login checks read the durable sanctions directly, so new logins are refused immediately. |
| Report submitted after the call ended | Accepted within the report window, using the recent-entry reference. The chat snapshot may no longer be available. |

## 11. Scalability Considerations

- Report volume grows with calls. Queues are prioritized, and staff dashboards show the backlog ([admin-dashboard.md](admin-dashboard.md)).
- Block sets are cached per identity for fast checks in matchmaking.

## 12. Architectural Decisions

AD-08, AD-16, AD-17, AD-20. In addition:

- The reported identity is always resolved on the server.
- A block ends the active call immediately.
- Blocks target ARIL IDs, including guests' IDs.

## 13. Open Questions

OD-02, OD-09, OD-26. (OD-10, OD-11, OD-12, OD-20 and OD-32 were decided on 2026-12-22.)

## 14. Implementation Status

**Built in Phase 8** (verification: [phase-8-checklist.md](../docs/phase-8-checklist.md)): report intake, the review queue, staff decisions, sanctions and lifting. No chat snapshot is attached (OD-09). Owner decisions of 2026-12-22, built after Phase 8: category and description only (OD-10), guest sanctions on the original identity with no cross-session linkage (OD-11), the underage finding on decisions (OD-12), and retention of reports, reviews and sanctions (OD-20: 1 year after resolution or ending, in bounded hourly batches). Verified by unit tests and by integration tests that run in CI; not yet by the Codespace real-backend, WebKit and relay suites.
