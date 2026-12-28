# Video-Call Lifecycle, Controls and Layout

> **Implementation status: Implemented in Phases 6 and 7; closed by the owner on 2026-12-20 with exceptions (Phases.md).** Single-tab call ownership (OD-17) is implemented (see section 14 and [Phases.md](../Phases.md)).

## 1. Overview and Purpose

This document defines the life of a call from reservation to cleanup. It covers the **Call Orchestrator** (participant state, the atomic dual reservation, the call state machine), the in-call controls, and the video layouts. Signaling and media details are in [webrtc-and-media.md](webrtc-and-media.md).

## 2. Responsibilities

- Own the **participant state** of every identity (AD-06) and the **call records**.
- Provide the single **atomic dual-reservation** primitive used by Matchmaking and Connection Requests (AD-07).
- Drive the call state machine, including timeouts and every termination reason.
- Authorize signaling and provide call membership to Chat (AD-09).
- Issue TURN credentials (AD-11).
- End calls immediately on block, sanction, account deletion or session revocation (AD-17).
- Emit `call.started` and `call.ended` for recent users, metrics and moderation context.

## 3. Main Components

| Component | Responsibility |
|---|---|
| Participant State Store | `identity → {state, callId?, entryVersion, holdingConnection}` in the Ephemeral State Store |
| Reservation Engine | Atomic conditional transition of two participants into `RESERVED`, with hard-constraint re-validation |
| Call Registry | Call records: call ID, two participants, roles, state, timestamps, call-participant references |
| Call Timers | Connection-establishment timeout, disconnect grace, maximum call duration (if any) |
| Signaling Relay | [webrtc-and-media.md](webrtc-and-media.md) |
| Enforcement Listener | Subscribes to `block.created`, `sanction.applied`, `account.deletion_requested` and `session.revoked`, and ends affected calls |

### 3.1 Participant state machine (per identity)

```mermaid
stateDiagram-v2
    [*] --> IDLE: connected with username
    IDLE --> QUEUED: match.join admitted
    QUEUED --> IDLE: match.cancel or removal
    QUEUED --> RESERVED: reservation by matchmaking or accepted request
    IDLE --> RESERVED: reservation by accepted request
    RESERVED --> IN_CALL: call.connected from both
    RESERVED --> IDLE: connect timeout or failure
    IN_CALL --> IDLE: call ended for any reason
    IDLE --> [*]: disconnect grace expired
```

Only one participation exists per identity, regardless of tabs or devices (AD-06). A queued participant who accepts a connection request moves from `QUEUED` to `RESERVED` through the same reservation primitive. Its queue entry is then removed.

### 3.2 Call state machine (per call)

```mermaid
stateDiagram-v2
    [*] --> CONNECTING: reservation succeeded
    CONNECTING --> ACTIVE: both participants report connected
    CONNECTING --> ENDED: connect timeout, end, next, block, sanction, account state
    ACTIVE --> ENDED: end, next, peer disconnected, block, sanction, account state, server
    ENDED --> [*]: cleanup complete
```

- **Completed call:** a call that reached `ACTIVE`. Only completed calls add the partner to Recent Users ([saved-and-recent-users.md](saved-and-recent-users.md)).
- **Termination is symmetric:** whichever side or rule ends the call, both participants receive `call.ended` with a reason and return to `IDLE`. What happens next (requeue, partner screen) depends on the reason and OD-07.

### 3.3 Atomic dual reservation (AD-07)

Input: identities A and B, the expected state of each (`QUEUED` with a version, or `IDLE`), and the origin (matchmaking or request). In **one atomic conditional operation**:

1. Check that both are in the expected state and version.
2. Check that there is no block in either direction, no active sanction, both accounts `ACTIVE`, and the pair is not in the rematch cooldown. This reads the cached block sets and sanction flags, which are kept consistent by AD-16.
3. Set both to `RESERVED` with a new call ID.
4. Create the call record in `CONNECTING`.

If any check fails, nothing changes and the caller gets a conflict. After success, the orchestrator sends `match.found` to both with role, peer username, a call-participant reference and TURN credentials. If the store cannot provide multi-key atomicity, the two-phase ordered-lock protocol from [matchmaking.md](matchmaking.md) applies (OD-28).

## 4. Inputs and Outputs

- **Inputs:** reservation requests; `signal.*`, `call.connected`, `call.media_state`, `call.next`, `call.end` and `call.quality` events; enforcement events; disconnect notifications from the gateway.
- **Outputs:** `match.found`, relayed signaling, `call.peer_media_state`, `call.ended`; domain events `call.started` and `call.ended`; call metrics.

## 5. Interactions with Other Components

- **Matchmaking** and **Connection Requests:** callers of the reservation primitive.
- **Chat:** asks the Call Orchestrator for call membership and state before relaying ([live-chat.md](live-chat.md)).
- **Moderation:** resolves a call-participant reference to the reported identity ([reporting-and-moderation.md](reporting-and-moderation.md)).
- **Presence:** optionally reads `IN_CALL` to decide request availability. The busy state is never shown to other users as such ([presence-and-notifications.md](presence-and-notifications.md)).

## 6. Data Flow

### 6.1 In-call controls

| Control | Where handled | Server involvement |
|---|---|---|
| Camera on/off | Client: disable or enable the outgoing video track | `call.media_state` relayed to the peer |
| Microphone mute/unmute | Client: disable or enable the outgoing audio track | `call.media_state` relayed to the peer |
| Switch camera | Client: acquire the other device, run it through enhancement, replace the sender track | None |
| Fullscreen | Client: browser fullscreen on the call container | None |
| Camera filters and enhancement | Client pipeline ([camera-enhancements.md](camera-enhancements.md)) | None |
| Live chat | Chat module ([live-chat.md](live-chat.md)) | Relay |
| Network and connection status | Client: peer-connection statistics and WebSocket state | Optional `call.quality` metrics |
| Next | `call.next` → call ends with reason `next` | Semantics: OD-07 |
| End Call | `call.end` → call ends with reason `end` | Semantics: OD-07 |
| Report / Block | HTTP `SubmitReport` / `BlockUser` with the call-participant reference | A block ends the call (`blocked`) |

### 6.2 Video layouts

| Phase | Desktop | Mobile |
|---|---|---|
| Matching | 50/50 side by side: left the local camera, right the finding-match interface | 50/50 stacked: top the local camera, bottom the finding-match interface |
| Matched (default) | Remote full-screen; local picture-in-picture in the bottom-right corner | Same |
| User-selectable | 50/50 split, picture-in-picture, expanded selected video | Same |

**Layout independence (AD-13):** the Layout Manager only re-arranges view elements bound to the existing local and remote media streams. It never creates, closes or renegotiates the peer connection, and never restarts capture. Switching layouts therefore cannot interrupt WebRTC.

### 6.3 Disconnection during a call

- **WebSocket lost while media continues:** the call stays `ACTIVE` through the gateway disconnect grace period. When the client reconnects with the same page-session ID, its participation is restored.
- **Grace expires:** the call ends with `peer_disconnected`, and the remaining participant is notified.
- **A reload or a closed page (implemented, closure audit 2026-12-17):** the page that owns the call is the page that holds the media (`owner_page` on the participation row in PostgreSQL, removed with the call). When that page closes and the same page-session id has not returned after the presence grace period, the call ends: `left` for that user, `peer_left` for the partner. A new page of the same user (a reload) or another tab does not keep the call alive, because the media lived in the closed page. Resuming a call in a new page is not supported.
- **Media lost while signaling works:** the offerer restarts ICE every 10 seconds; after 30 seconds without recovery the client sends `call.end` with reason `media_failed`, and both participants receive `call.ended` with that reason (D5).

## 7. API / Event Boundaries

See section 7 of [realtime-communication.md](realtime-communication.md) for the `match.found`, `signal.*`, `call.*` events. The internal interface is `reserve(A, expectA, B, expectB, origin) → callId | conflict` and `endCall(callId, reason)`.

## 8. Authentication and Authorization

- Only the two participants may send call-scoped events, and only from the connection that holds the participation.
- `endCall` may also be invoked by the Enforcement Listener and by staff actions (with an audit record).
- The call ID is a random, non-enumerable identifier, delivered only to the two participants and never placed in a URL.

## 9. Security and Privacy Considerations

- Call records contain the two ARIL IDs, timestamps and an end reason. No media, no chat. They are ephemeral and kept only for the post-call report window (OD-09). Aggregates go to metrics.
- Peer information in `match.found` is limited to the username and an opaque reference (OD-22).
- There is no recording (AD-12).

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Reservation succeeds but `match.found` cannot be delivered | The connection-establishment timeout ends the call. Both return to `IDLE`. |
| One side never connects | `connect_timeout`; the other side is notified. Requeueing follows OD-07. |
| Orchestrator instance crash | State lives in the ephemeral store, so another instance continues. Timers are persisted as expiry timestamps and swept by workers, not held only in memory. |
| Ephemeral store loss | Calls cannot be authorized for new signaling. Existing peer-to-peer media may continue, but chat and signaling fail. Clients receive `session.resync` and the call is treated as ended ([observability-and-recovery.md](observability-and-recovery.md)). |
| Duplicate `call.end` from both sides | Idempotent. The first transition to `ENDED` wins. |

## 11. Scalability Considerations

- Participant and call state are small, keyed records. Throughput is bounded by reservations per second and by signaling messages.
- The reservation primitive is the main point of contention, and only for the two keys involved, so it scales with the number of independent pairs.

## 12. Architectural Decisions

AD-06, AD-07, AD-09, AD-11, AD-13, AD-17. In addition:

- Only calls that reached `ACTIVE` count as completed.
- Termination is symmetric and always carries a reason.
- Timers are stored as data, not as in-process timers.

## 13. Open Questions

OD-07 (Next and termination semantics), OD-17 (participation-holding connection), OD-22 (peer information shown), OD-28 (atomicity with a partitioned store).

## 14. Implementation Status

**Phase 7 (2026-12-17) completes the call lifecycle:** `call.connected` from both participants moves the call from `connecting` to `active` (`call.active` is delivered, the move is idempotent); `call.next` ends the call with reason `next` for the presser and `peer_left` for the other (OD-07, provisional: the presser searches again from the client with its preferences, the partner is not requeued, no confirmation step and no minimum duration); simultaneous Next or End ends the call once; enforcement (block, sanction, deletion, revocation) still ends calls with the neutral reason `ended`; `call.media_state` is relayed as `call.peer_media_state`; a block from inside a call uses the call-participant reference and ends the call. The disconnect grace period is the existing liveness window: a call whose participants both lose their sockets ends after the liveness deadline (60 s, provisional), and is kept while either holds a connection. Reconnect resume of a reserved call after a page reload is NOT built (the call ends).

**Partly implemented (Phase 6, 2026-12-17): the Call Orchestrator core.** Participant states, the atomic dual reservation, `match.found` (call id, role, peer username, participant reference), the connection-establishment timeout (`connect_timeout`), the liveness backstop, `call.end` and neutral `call.ended` are real and tested against PostgreSQL and Valkey. `match.found` has no TURN credentials. Signaling, WebRTC media, chat, `participant_connected` reporting from clients and Next/requeue (OD-07) are **not implemented** (Phase 7). No call, chat, signaling or media content is stored: ending a call deletes its rows.
