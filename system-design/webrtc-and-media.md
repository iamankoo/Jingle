# WebRTC Signaling and STUN/TURN Media

> **Implementation status: Implemented in Phase 7; closure pending.** A call whose media cannot recover ends after 30 s (see section 14 and [Phases.md](../Phases.md)). Physical devices are untested.

## 1. Overview and Purpose

Video and audio use **WebRTC** as the media transport: peer-to-peer first, **STUN** for connectivity discovery, and **TURN** relay when a direct path fails. Signaling (session descriptions and ICE candidates) is a separate service path through the Realtime Gateway and the Call Orchestrator, and **never carries media**. This document defines the signaling protocol, its authorization, TURN credential handling, and media privacy.

## 2. Responsibilities

- Exchange SDP offers and answers and ICE candidates between exactly the two participants of a call (AD-09).
- Assign the offerer and answerer roles deterministically per call, so the two sides never both send an offer.
- Issue short-lived TURN credentials per call to its participants only (AD-11).
- Operate STUN/TURN infrastructure, with relay capacity for clients that cannot connect directly.
- Keep media end-to-end encrypted between browsers. WebRTC mandates media encryption, and TURN relays only encrypted packets.
- Support in-call track changes (camera switch, enhancement toggles, camera on/off) without renegotiation where possible.

## 3. Main Components

| Component | Location | Responsibility |
|---|---|---|
| Peer Connection Manager | Web Client | Creates the peer connection with the server-issued ICE configuration. Adds the processed local track. Handles renegotiation and ICE restarts. |
| Signaling Relay | Call Orchestrator, through the Realtime Gateway | Validates and forwards `signal.*` events between call participants. |
| TURN Credential Issuer | Call Orchestrator | Derives time-limited credentials from a secret shared with the TURN service. |
| STUN service | Infrastructure | Lets clients discover their public addresses. |
| TURN service | Infrastructure | Relays encrypted media when a direct path fails. Validates time-limited credentials. |

```mermaid
flowchart LR
    subgraph A["Participant A browser"]
        PA["Peer connection A"]
    end
    subgraph B["Participant B browser"]
        PB["Peer connection B"]
    end
    SIG["Signaling: Realtime Gateway plus Call Orchestrator"]
    STUN["STUN"]
    TURN["TURN relay"]
    PA <-->|"SDP and ICE over WebSocket"| SIG
    PB <-->|"SDP and ICE over WebSocket"| SIG
    PA -.->|"address discovery"| STUN
    PB -.->|"address discovery"| STUN
    PA <==>|"media, direct path preferred"| PB
    PA <==>|"media, fallback"| TURN
    TURN <==>|"media, fallback"| PB
```

## 4. Inputs and Outputs

- **Inputs:** `match.found` (call ID, role, ICE servers, TURN credentials); `signal.*` events from the peer; local processed media tracks.
- **Outputs:** `signal.*` events to the peer; encrypted media; `call.connected`; optional `call.quality` statistics (round-trip time, packet loss, whether relayed).

## 5. Interactions with Other Components

- **Call Orchestrator** ([video-call.md](video-call.md)): owns the call state that authorizes signaling. It moves the call to `ACTIVE` when media connects.
- **Realtime Gateway** ([realtime-communication.md](realtime-communication.md)): transports the signaling.
- **Camera Enhancement Pipeline** ([camera-enhancements.md](camera-enhancements.md)): supplies the outgoing video track.
- **Observability:** collects connection success, relay share and quality metrics ([observability-and-recovery.md](observability-and-recovery.md)).

## 6. Data Flow

```mermaid
sequenceDiagram
    participant A as Client A, offerer
    participant CO as Call Orchestrator via Gateway
    participant B as Client B, answerer
    participant T as STUN and TURN
    CO-->>A: match.found with call ID, role offerer, ICE servers, TURN credentials
    CO-->>B: match.found with call ID, role answerer, ICE servers, TURN credentials
    A->>A: Create peer connection, add processed tracks
    A->>CO: signal.offer for call ID
    CO->>CO: Verify A is a participant and the call is CONNECTING
    CO->>B: signal.offer
    B->>CO: signal.answer for call ID
    CO->>A: signal.answer
    A->>T: Gather candidates
    B->>T: Gather candidates
    A->>CO: signal.ice_candidate
    CO->>B: signal.ice_candidate
    B->>CO: signal.ice_candidate
    CO->>A: signal.ice_candidate
    A-->>B: Media connects, direct or relayed
    A->>CO: call.connected
    B->>CO: call.connected
```

- **Role assignment:** the Call Orchestrator assigns the offerer role (for example to the participant whose reservation was processed first). Assignment is deterministic and included in `match.found`.
- **Connection-establishment timeout:** if `call.connected` does not arrive from both sides within the configured timeout, the call ends with reason `connect_timeout`.
- **ICE restart:** when the network changes during a call, the client may trigger an ICE restart over the same call-scoped signaling, which is allowed in state `ACTIVE`.
- **Track changes:** switching camera and toggling enhancements replace the outgoing track on the existing sender, without renegotiation. Camera off disables the track, or sends no frames, and signals `call.media_state`.

## 7. API / Event Boundaries

`signal.offer`, `signal.answer`, `signal.ice_candidate`, `call.connected`, `call.media_state`, `call.quality` (client → server); the relayed `signal.*` events and `call.peer_media_state` (server → client). See [realtime-communication.md](realtime-communication.md).

## 8. Authentication and Authorization

- Signaling is accepted only from the authenticated identity that is a participant of the given call ID, in an allowed call state (AD-09).
- **TURN credentials (AD-11):**
  - Generated per call and per participant as time-limited credentials: a username encoding the expiry plus a call-scoped nonce, and a password derived with a keyed hash of that username using a secret shared only between the backend and the TURN service.
  - Lifetime: long enough to set up the call and to cover ICE restarts during a typical call, then expiry. Refresh happens over signaling if the call lasts longer.
  - Never stored in the client beyond the call, and never logged.
  - The shared secret is rotated with overlap, and kept in secrets management ([security.md](security.md)).
- The TURN service refuses relaying to internal or private network ranges, which prevents the relay being used as a proxy into infrastructure.

## 9. Security and Privacy Considerations

- **No recording (AD-12):** there is no server-side media path. TURN forwards encrypted packets and cannot decrypt them. Admin "active-call monitoring" uses metadata only ([admin-dashboard.md](admin-dashboard.md)). Whether "by default" allows any exception is OD-24.
- **IP address exposure (F-09, OD-08):** direct peer-to-peer media and ICE candidates reveal each participant's network addresses to the stranger. Options are recorded in OD-08. The architecture supports a relay-only policy per call (the ICE transport policy and candidate filtering in the Call Orchestrator) without structural change.
- **Signaling payload hygiene:** SDP and ICE payloads are size-limited and schema-validated, and never logged.
- **Permissions:** the camera and microphone are requested only by explicit user action, never pre-acquired ([frontend-architecture.md](frontend-architecture.md)).

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Direct connection fails | ICE falls back to TURN automatically. |
| TURN unavailable or overloaded | Connections that need a relay fail with `connect_timeout`. An alert fires. Clients may requeue (OD-07). |
| Media path drops mid-call | The client attempts an ICE restart. If not recovered within a grace window, the client sends `call.end` with a failure reason, or the server times out the call. |
| Signaling WebSocket drops while media continues | The call continues. The server keeps the call within the gateway disconnect grace period ([video-call.md](video-call.md)). |
| Credential expiry during an ICE restart | The client requests refreshed credentials through a call-scoped signaling event. |

## 11. Scalability Considerations

- TURN bandwidth is the dominant variable cost. Per relayed call it is roughly the sum of both participants' upstream and downstream bitrates through the relay. The relay share depends on network types and on OD-08 (relay-only would mean close to 100%).
- TURN servers should be placed close to user populations, with clients given several TURN endpoints (OD-30).
- The signaling load is small and bounded per call (a few dozen messages plus ICE restarts).
- Metrics: ICE success rate, relay share, time to connect, round-trip time and loss percentiles, and TURN utilization ([observability-and-recovery.md](observability-and-recovery.md)).

## 12. Architectural Decisions

AD-09, AD-11, AD-12. In addition:

- Roles are assigned deterministically by the server.
- Track replacement is used for in-call device and processing changes.
- The relay-only capability exists but is not enabled by policy (OD-08).

## 13. Open Questions

OD-08 (IP exposure), OD-24 (recording wording), OD-30 (TURN placement), OD-31 (TURN implementation).

## 14. Implementation Status

**Implemented in Phase 7 (2026-12-17), verified in the Codespace with two real browser contexts.** Signaling is relayed by the Call Orchestrator through the Realtime Gateway (`signal.offer`, `signal.answer`, `signal.ice_candidate`): the sender must hold the participation in the named call, the recipient is derived from the call record, the offer is the offerer's and the answer the answerer's, payloads are schema-validated and size-limited (SDP 12,000 characters, a 16 KiB frame for signaling only) and are never logged. TURN credentials are the standard `use-auth-secret` form (username `<expiry>:<callId>.<participant reference>`, HMAC-SHA1 credential), per call and per participant, 1 hour by default (`TURN_CREDENTIAL_TTL_S`, provisional), delivered in `match.found` and refreshed through `call.ice_refresh`; without `TURN_SHARED_SECRET` no TURN credential exists (STUN only). `ICE_RELAY_ONLY` is the per-call relay-only capability (off; OD-08 stays open). The Peer Connection Manager (`services/realtime/peer.ts`) creates the connection from the server's ICE configuration, offers by the assigned role only, buffers candidates until the remote description is set, reports `call.connected`, and lets the offerer restart ICE after a failed connection or a disconnect lasting more than 3 s. Media capture (`media.ts`) happens only from the explicit permission click, every track stops when the call screen is left, an unplugged device is reported. A local coturn (`infra/local/docker-compose.yml`, image pinned by digest) provides STUN/TURN with the private, link-local and shared ranges denied as relay peers. **Evidence:** real-backend Playwright, direct path and forced-relay path (the selected candidate pair was asserted to be `relay`); coturn refused a 10.x peer until one test address was explicitly allowed. **Not verified:** ICE restart after a real network change in a browser (unit-tested with fakes only), a TURN host separate from the application, TURN throughput per relayed call, and browsers other than Chromium.
