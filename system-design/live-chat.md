# Live Chat

> **Implementation status: Implemented in Phase 7; closed by the owner on 2026-12-20 with exceptions (Phases.md).** Delivery through the reconnect grace period was added in closure step 6 (see section 14).

## 1. Overview and Purpose

Live chat lets the two participants of an active call exchange text messages and emojis. It is call-scoped, temporary and rate-limited, and it is relayed through the Realtime Gateway, not over a peer-to-peer data channel (AD-10). This allows server-side authorization, rate limiting, enforcement of blocks and report evidence (OD-09), without permanent storage of ordinary chat history.

## 2. Responsibilities

- Accept text messages (including emoji) only from a participant of the call, and deliver them only to the other participant (AD-09).
- Show the sending state, the sent or failed acknowledgement, server timestamps and a typing indicator.
- Enforce message size limits and rate limits (OD-09).
- Keep messages only in an ephemeral, call-scoped buffer, which is destroyed at call end, subject to the abuse-prevention retention policy (OD-09).
- Reject everything except text in the MVP: no images, videos, files, links rendered as rich previews, or markup.

## 3. Main Components

| Component | Location | Responsibility |
|---|---|---|
| Chat panel | Web Client | Message list with timestamps and statuses, emoji input, copy message, auto-scroll, typing indicator, report and block controls |
| Chat Service | Web Client | Client message IDs, retries, state transitions (`sending` → `sent` / `failed`), in-memory transcript |
| Chat module | Backend (layer 4) | Membership check through the Call Orchestrator, validation, rate limiting, relay, buffer |
| Call Chat Buffer | Ephemeral State Store | Bounded, call-scoped rolling buffer with a TTL tied to the call |

## 4. Inputs and Outputs

| Input | Output |
|---|---|
| `chat.send {callId, clientMsgId, text}` | `chat.ack {clientMsgId, status, messageId, serverTs}` to the sender; `chat.message {messageId, text, serverTs}` to the peer |
| `chat.typing {callId}` (throttled) | `chat.typing` to the peer |
| `call.ended` | Buffer destroyed (or snapshotted for a report, OD-09); client transcript cleared |

## 5. Interactions with Other Components

- **Call Orchestrator:** membership and call state (`ACTIVE`; whether chat is allowed during `CONNECTING` is a UX detail). Chat never decides who the peer is on its own.
- **Realtime Gateway:** transport and per-connection rate-limit pre-checks.
- **Moderation:** on `SubmitReport` linked to a call, it requests a buffer snapshot (OD-09).
- **Social Graph:** a block ends the call, which ends the chat.

## 6. Data Flow

```mermaid
sequenceDiagram
    participant A as Client A
    participant G as Realtime Gateway
    participant CH as Chat module
    participant CO as Call Orchestrator
    participant B as Client B
    A->>A: Show message as sending
    A->>G: chat.send with call ID, client message ID, text
    G->>CH: Forward with authenticated identity
    CH->>CO: Is A a participant of an active call with this ID
    CO-->>CH: Yes, peer is B
    CH->>CH: Validate length, text only, rate limit, de-duplicate client message ID
    alt Accepted
        CH->>CH: Append to call buffer
        CH->>B: chat.message via Event Bus and gateway
        CH-->>A: chat.ack sent with server timestamp
    else Rejected
        CH-->>A: chat.ack failed with reason
    end
```

- **De-duplication:** `clientMsgId` is unique per sender per call. The receiving client shows each ID once, so a retransmission never produces a duplicate message.
- **Delivery and failure state:** `chat.ack` means the server accepted and relayed the message. The receiving client answers `chat.delivered {callId, clientMsgId}`, which reaches the sender as `chat.delivered`; only then is the message `sent`. Until then the sender retransmits the same `clientMsgId` (every 3 seconds and after a reconnect). After 20 seconds it marks the message `failed` and offers a retry. The server stores no text: only short-lived ID markers (relayed, throttled, delivered).
- **Ordering:** server timestamps and per-call sequence numbers give a single order shown to both participants.
- **Call end:** the client clears its in-memory transcript. The server deletes the buffer, unless a report snapshot is taken (OD-09).

## 7. API / Event Boundaries

`chat.send`, `chat.typing` (client → server); `chat.message`, `chat.ack`, `chat.typing` (server → client). There is no HTTP operation for chat history, because none exists.

## 8. Authentication and Authorization

- The sender must be the authenticated identity holding the participation in the call, and the call must be in an allowed state (AD-09).
- The recipient is derived from the call record. Messages cannot be addressed to an arbitrary user.
- Messages sent after `call.ended` are rejected.

## 9. Security and Privacy Considerations

- **No permanent storage:** ordinary chat exists only in client memory and in the ephemeral, call-scoped buffer. Logs and metrics never contain message text, only counts and rejection reasons.
- **Rendering:** messages are rendered strictly as text. Emoji are Unicode characters. Links are not turned into rich previews in the MVP (whether they are clickable at all is a product detail, and the safe default is not clickable).
- **Abuse:** rate limits per sender (burst and sustained). Repeated rate-limit violations can feed abuse signals for Moderation. Content filtering of chat text (spam, solicitation) is not specified; if adopted, it must run on the server, with no external AI APIs.
- **Report evidence:** governed by OD-09. If snapshots are taken, they are copied into the report record with restricted access and the retention period in OD-20.

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Gateway disconnect | The client keeps outgoing messages as `sending` and retransmits them after it reconnects; after the delivery window or the end of the call they are `failed`. |
| Buffer write failure | Delivery still happens (the buffer exists only for evidence). The event is logged as a metric. |
| Peer offline in grace period | Deliveries to the peer are retried until the grace period ends. If the peer never returns, the call ends. |
| Ephemeral store loss | Chat for affected calls fails, and the calls are treated as ended (see [video-call.md](video-call.md)). |

## 11. Scalability Considerations

- Chat traffic is per call and small. The load scales with the number of active calls, multiplied by the message rate, bounded by rate limits.
- Buffers are bounded in message count and size, with TTLs, so memory use is predictable.

## 12. Architectural Decisions

AD-09, AD-10. In addition:

- Chat is text-only in the MVP.
- `clientMsgId` de-duplication and server-assigned ordering.

## 13. Open Questions

OD-09 (limits and buffer retention), OD-20 (retention of report snapshots).

## 14. Implementation Status

**Implemented in Phase 7 (2026-12-17).** `modules/chat`: `chat.send` (validated text, at most 1,000 characters, no control or bidirectional-override characters; at most 10 messages per 10 s per user; both PROVISIONAL, OD-09), `chat.ack`, `chat.message` and throttled `chat.typing`. The server checks membership through the Call Orchestrator on every message, de-duplicates by `clientMsgId` (a retry is acknowledged, not relayed twice), numbers messages per call, and relays to the peer's delivery channel. Nothing of a message is stored: there is no buffer and no snapshot (OD-09 owner decision of 2026-12-11); Valkey holds only the per-call counter (destroyed at call end), content-free duplicate markers and rate counters. The client shows `sending`, `sent` and `failed` with retry (the same client id), clears the transcript at call end, and renders text as text. **Evidence:** integration tests (ordering, de-duplication, flood, stranger, chat after the call, content absent from logs, Valkey and PostgreSQL) and the real-browser chat test. Report intake with evidence is Phase 8.

**Closure step 6 (2026-12-18):** delivery confirmation and retransmission as described in section 8. The limits are configurable (`CHAT_*`, closure step 7); `chat.message` also carries `clientMsgId`.
