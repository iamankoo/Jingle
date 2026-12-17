# Real-Time Communication (WebSocket)

> **Implementation status: Partially implemented in Phase 5** (handshake, registry, heartbeats, grace and resume, `session.*`, `presence.count`, `notification.*`, delivery across instances, rate limits, drain). Match, signaling and chat events arrive in Phases 6 and 7; they currently get a generic `error` reply. The WebSocket goes straight to the gateway and never through EdgeFlow; locally the Vite `/ws` proxy stands in for the entry proxy (OD-35, Phase 9). Close codes: 4401 session revoked or expired, 4408 idle, 1008 rate limited, 1009 oversized, 1012 draining.

## 1. Overview and Purpose

The Realtime Gateway keeps one persistent WebSocket connection per page session and carries everything live: the online counter, presence, queue status, matches, WebRTC signaling, chat, notifications and enforcement events (session revocation, call termination). This document defines the connection model, multi-instance routing, the authorization rules for routing, and the complete real-time event catalogue.

The gateway is **transport, not business logic**. It authenticates, validates, rate-limits and routes. Modules decide.

## 2. Responsibilities

- Authenticate WebSocket connections using the session (age flag required).
- Maintain a connection registry (identity → connections → gateway instance).
- Maintain presence heartbeats and leases on behalf of the Presence module.
- Route client events to module commands, and module deliveries to the right connections, across instances.
- Enforce **call-scoped routing** for signaling and chat (AD-09).
- Apply per-connection and per-event rate limits.
- Close connections on `session.revoked`.

## 3. Main Components

| Component | Responsibility |
|---|---|
| Connection Handler | Handshake, session validation, origin check, assignment of a connection ID |
| Connection Registry | Ephemeral entries `identity → {connectionId, gatewayInstance, pageSessionId}` with TTL refreshed by heartbeats |
| Event Router | Validates each event schema and passes it to the owning module command |
| Delivery Subscriber | Subscribes to Event Bus delivery topics for the identities and connections it hosts, and writes to the sockets |
| Heartbeat Manager | Ping/pong, heartbeat-driven lease refresh, and disconnect detection with a grace period |
| Rate Limiter | Token buckets per connection and per event type, backed by the ephemeral store for cross-instance limits |

### 3.1 Multi-instance routing

```mermaid
flowchart LR
    A["Client A"] --> G1["Gateway instance 1"]
    B["Client B"] --> G2["Gateway instance 2"]
    G1 -->|"command"| MOD["Module, for example Call Orchestrator"]
    MOD -->|"delivery addressed to identity B"| BUS[["Event Bus"]]
    BUS --> G2
    G2 --> B
    G1 --- REG[("Connection Registry in Ephemeral State Store")]
    G2 --- REG
```

- Deliveries are addressed to an **identity**, or to a specific connection. Every gateway instance subscribes to the delivery channel for the identities it hosts, so no sticky routing is needed after the handshake.
- A delivery to an identity fans out to all of that identity's connections. One exception: call-scoped events go only to the connection that holds the participation (OD-17).

## 4. Inputs and Outputs

- **Inputs:** client events (below), module deliveries from the Event Bus, session revocations.
- **Outputs:** module commands, socket messages to clients, heartbeat refreshes to Presence.

## 5. Interactions with Other Components

- **Identity & Access:** session validation at handshake and on periodic re-validation.
- **Presence:** lease refresh on heartbeat; offline after the grace period.
- **Matchmaking, Call Orchestrator, Chat, Notifications, Connection Requests:** targets of routed commands and sources of deliveries.
- **Event Bus:** cross-instance delivery.

## 6. Data Flow

### 6.1 Connection lifecycle

```mermaid
sequenceDiagram
    participant C as Web Client
    participant G as Realtime Gateway
    participant IA as Identity and Access
    participant PR as Presence
    C->>G: WebSocket handshake with session cookie and page-session ID
    G->>IA: Validate session and age flag
    IA-->>G: Identity, kind, flags
    G->>G: Register connection
    G->>PR: Acquire presence lease
    G-->>C: session.ready
    loop Every heartbeat interval
        C->>G: Heartbeat
        G->>PR: Refresh lease
    end
    C--xG: Connection lost
    G->>G: Start disconnect grace period
    alt Reconnect within grace
        C->>G: Handshake with same page-session ID
        G-->>C: session.ready with resumed state
    else Grace expires
        G->>PR: Release lease
        G->>G: Notify modules: participant disconnected
    end
```

### 6.2 Call-scoped routing (AD-09)

1. The client sends `signal.offer {callId, sdp}` or `chat.send {callId, clientMsgId, text}`.
2. The gateway passes it to the Call Orchestrator (signaling) or Chat (chat) together with the **authenticated identity**, never an identity supplied by the client.
3. The module checks that the call exists, is in an allowed state, that the sender is one of its two participants, and that the sending connection holds the participation.
4. The module computes the **other** participant from the call record and publishes a delivery addressed to that participant.
5. Events naming an unknown call, a call the sender is not in, or a call in the wrong state are dropped with an `error` reply and counted as a security metric.

## 7. API / Event Boundaries

### 7.1 Client → server

| Event | Owner module | Notes |
|---|---|---|
| `heartbeat` | Presence (through the gateway) | Lease refresh |
| `match.join` | Matchmaking | Preferences |
| `match.cancel` | Matchmaking | |
| `signal.offer` / `signal.answer` / `signal.ice_candidate` | Call Orchestrator | Call-scoped |
| `call.connected` | Call Orchestrator | Client reports media connected |
| `call.media_state` | Call Orchestrator | Camera on/off, mic muted; relayed to the peer |
| `call.next` | Call Orchestrator | Semantics: OD-07 |
| `call.end` | Call Orchestrator | |
| `call.quality` | Call Orchestrator | Optional connection statistics for metrics (no media) |
| `chat.send` | Chat | `clientMsgId` for de-duplication |
| `chat.typing` | Chat | Throttled |
| `notification.ack` | Notifications | Marks delivered |

### 7.2 Server → client

| Event | Source module | Notes |
|---|---|---|
| `session.ready` | Gateway | Connection accepted |
| `session.revoked` | Identity & Access | Socket then closed |
| `session.resync` | Gateway | Server state was lost or reconciled; the client re-fetches state and rejoins if needed |
| `presence.count` | Presence | Online counter updates |
| `match.queued` / `match.relaxed` / `match.timeout` | Matchmaking | |
| `match.found` | Call Orchestrator | Call ID, role, peer username, peer call-participant reference, TURN credentials |
| `signal.offer` / `signal.answer` / `signal.ice_candidate` | Call Orchestrator | Relayed from the peer |
| `call.peer_media_state` | Call Orchestrator | Peer camera and mic state |
| `call.ended` | Call Orchestrator | Reason: `end`, `next`, `peer_disconnected`, `connect_timeout`, `blocked`, `sanctioned`, `account_state`, `server` |
| `chat.message` | Chat | Text, server timestamp, message ID |
| `chat.ack` | Chat | `clientMsgId` and status `sent` or `failed` (with reason, for example `rate_limited`) |
| `chat.typing` | Chat | Peer typing |
| `notification.saved_user_online` | Notifications | Saved-entry reference and username |
| `request.received` / `request.updated` | Connection Requests | Request reference and state |
| `error` | Gateway or module | Generic, non-revealing |

Every server → client payload is sanitized: no ARIL IDs (AD-04), no other users' attributes beyond what OD-22 allows.

## 8. Authentication and Authorization

- **Handshake:** the session cookie must be valid with the age flag set. The Origin header must match the user-facing origin. Connections without a username can still receive `presence.count`, but cannot send `match.join` until a username exists.
- **Re-validation:** sessions are re-checked periodically and immediately on `session.revoked`.
- **Per event:** the owning module authorizes with the authenticated identity. The client's claims about identity are never trusted.

## 9. Security and Privacy Considerations

- Schema validation and size limits apply to every inbound event. Signaling payloads are size-capped.
- Rate limits per event type stop signaling and chat floods ([live-chat.md](live-chat.md)).
- The gateway never logs signaling payloads (they contain network addresses) or chat text.
- Error responses do not reveal whether a call ID exists.

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Client network blip | The disconnect grace period preserves the queue entry, call participation and presence. |
| Gateway instance crash | Registry entries and presence leases expire through their TTL. Clients reconnect to another instance. Modules see "participant disconnected" after the grace period. |
| Event Bus interruption | Deliveries fail. Clients detect the stall through missing heartbeat acknowledgements, and the gateway sends `session.resync` after recovery. |
| Ephemeral store loss | Registry and leases rebuilt from reconnects. `session.resync` is sent. |

## 11. Scalability Considerations

- Gateway instances scale on concurrent connections. Each is independent apart from the shared registry and bus.
- Delivery fan-out is per identity, so bus traffic grows linearly with active users.
- The online counter is broadcast as a periodic aggregate, not on every change, to avoid broadcast storms ([presence-and-notifications.md](presence-and-notifications.md)).
- The gateway is the first candidate for extraction into an independent service (AD-01).

## 12. Architectural Decisions

AD-06, AD-09, AD-14. In addition:

- One WebSocket per page session.
- Delivery is addressed by identity or connection through the bus. No sticky routing.
- A disconnect grace period applies before any state is released.

## 13. Open Questions

OD-17 (multiple tabs), OD-28 (ephemeral durability), OD-31 (technology).

## 14. Implementation Status

**Not implemented.**
