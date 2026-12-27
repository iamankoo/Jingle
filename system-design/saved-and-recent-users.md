# Saved Users, Recent Users and Connection Requests

> **Implementation status: Saved users and blocks (Phase 4), connection requests (Phase 6) and Recent Users (Phase 7) are implemented; Phases 6 and 7 were closed by the owner on 2026-12-20 with exceptions (Phases.md).** A recent-entry reference is bound to the page session it was issued to. Saving needs no consent and sends no notification (DBD-75).

## 1. Overview and Purpose

This document covers three related features:

- **Saved Users:** a permanent, account-linked list kept by registered users, with an optional online notification for each entry.
- **Recent Users:** a temporary, page-session-only timeline of completed-call partners.
- **Connection Requests:** the request-and-accept flow used to reconnect with someone, which ends in an atomically reserved call.

## 2. Responsibilities

- Add, remove and list saved users. Registered users only, permanently stored (Social Graph module).
- Keep Recent Users preserved during in-app navigation and cleared on refresh, exit, logout and account switch, without touching Saved Users (AD-15).
- Allow reconnection only through a request that the recipient accepts. Requests expire, are rate-limited, need both parties available, and never expose an Invisible user's presence (AD-14).
- Prevent duplicate and concurrent request races (AD-18), and double booking (AD-07).

## 3. Main Components

| Component | Module | Store |
|---|---|---|
| Saved Users Service | Social Graph | Durable: `(owner ARIL, saved ARIL, notify flag, created at)`, unique per pair |
| Recent Users Store | Web Client | Client memory only |
| Recent-Entry Reference Service | Identity & Access (Reference Service) | Ephemeral, bound to `(viewer identity, page-session ID)` |
| Connection Request Service | Connection Requests | Durable request records, plus ephemeral rate-limit counters |
| Request Expiry Job | Background Workers | Expires stale requests |

## 4. Inputs and Outputs

| Input | Output |
|---|---|
| `call.ended` for an `ACTIVE`-reached call | The client appends `{username, recent-entry reference, ended at}` to Recent Users |
| `SaveUser(reference)` | A saved relationship plus a saved-entry reference |
| `RemoveSavedUser(saved-entry reference)` | The relationship is deleted |
| `SetSavedUserNotify(saved-entry reference, on/off)` | The notification opt-in is updated |
| `SendConnectionRequest(saved-entry reference)` | A request reference, or a uniform "unavailable" |
| `RespondToConnectionRequest(request reference, accept/decline)` | On accept: a reservation and then `match.found` to both. On decline: `request.updated`. |

## 5. Interactions with Other Components

- **Call Orchestrator:** the `call.ended` delivery tells the client to add a recent entry. On acceptance, the reservation creates the call ([video-call.md](video-call.md)).
- **Presence:** decides availability without revealing it (AD-14) ([presence-and-notifications.md](presence-and-notifications.md)).
- **Social Graph blocks:** while a block exists, saved relationships in both directions are suspended (hidden and inactive), pending requests are cancelled, and new requests are prevented.
- **Account Lifecycle:** deletion-pending accounts are hidden from others' saved lists and cannot send or receive requests.
- **Notifications:** saved-user online notifications ([presence-and-notifications.md](presence-and-notifications.md)).

## 6. Data Flow

### 6.1 Recent Users (AD-15)

```mermaid
flowchart TD
    E["call.ended, call reached ACTIVE"] --> R["Server issues a recent-entry reference bound to viewer and page-session ID"]
    R --> C["Client appends the entry to the in-memory Recent Users list"]
    C --> N{"Event"}
    N -->|"In-app navigation"| K["List kept"]
    N -->|"Refresh, tab close, site exit"| X["Memory gone. The old page session's references expire by TTL."]
    N -->|"Logout or account switch"| L["Client clears the list. Server invalidates all of the identity's recent-entry references."]
    K --> C
```

- Recent Users never touches Saved Users.
- A recent-entry reference can be used to save the user (registered viewers only, and only if the recent partner is a registered user), to block them, or to report them within the report window.
- The server reference TTL is short (a parameter) and bounded by the page session. The reference is invalid on a new page-session ID.

### 6.2 Connection request

```mermaid
sequenceDiagram
    participant A as Requester A
    participant CR as Connection Requests
    participant PR as Presence
    participant CO as Call Orchestrator
    participant B as Recipient B
    A->>CR: SendConnectionRequest with saved-entry reference
    CR->>CR: Resolve reference, rate-limit A and the pair, check no block, both accounts active
    CR->>PR: Is B available: Online visibility, connected, not in call
    alt B available and no pending request for the pair
        CR->>CR: Create pending request with expiry, unique per unordered pair
        CR->>B: request.received
        CR-->>A: Request reference, pending
    else Pending request already exists for the pair
        CR-->>A: Existing request reference
    else B unavailable for any reason
        CR-->>A: Uniform unavailable result
    end
    B->>CR: Accept
    CR->>CO: Reserve A and B, each expected IDLE or QUEUED
    alt Reservation succeeds
        CO-->>A: match.found
        CO-->>B: match.found
        CR->>CR: Mark request accepted
    else Either became unavailable
        CR-->>B: request.updated failed, unavailable
        CR->>CR: Mark request failed
    end
```

- **Uniform unavailability (AD-14):** Invisible, offline, in a call, blocked by B, and deletion-pending all give the **same** response and the same timing envelope. A cannot tell why. While a request is pending, B switching to Invisible or going offline makes the request unavailable to B, and it expires silently.
- **One pending request per unordered pair (AD-18):** enforced by a uniqueness constraint on the pair key `(min ARIL, max ARIL)` for pending requests. A reverse request returns the existing request. Whether it should auto-accept is OD-16.
- **Atomic acceptance:** acceptance and reservation race safely with matchmaking. Whichever reservation commits first wins, and the other gets a conflict.
- **Expiry:** each request has an expiry time (OD-16). The Request Expiry Job marks expired requests and sends `request.updated` to the requester. Expiry is also checked at acceptance time, so a late acceptance of an expired request fails.
- **Rate limiting:** per requester, per pair, and a cooldown after a decline (OD-16).

## 7. API / Event Boundaries

- HTTP: `ListSavedUsers`, `SaveUser`, `RemoveSavedUser`, `SetSavedUserNotify`, `SendConnectionRequest`, `RespondToConnectionRequest`, `CancelConnectionRequest`, `ListConnectionRequests`.
- Real-time: `request.received`, `request.updated`, and `match.found` on acceptance.
- Every user reference is opaque (AD-04).

## 8. Authentication and Authorization

- Saved Users and Connection Requests: registered sessions only (OD-16 may widen the scope).
- A reference is usable only by its bound viewer.
- `SaveUser` from a recent-entry reference needs a registered viewer **and** a registered target (guests cannot be saved permanently).
- Only the recipient can accept or decline. Only the requester can cancel.

## 9. Security and Privacy Considerations

- **Stalking risk (F-18):** saving someone grants watch rights over their online status, depending on OD-14. The interim rules: the target must be Online, there is no block, and both accounts are active.
- **Blocks:** while a block exists, saved relationships in both directions are **suspended**: hidden from both lists, no presence, no notifications, no requests. Pending requests between the two are cancelled silently. Whether unblocking restores suspended saved entries is recorded under OD-14.
- The saved list shows usernames only, with no presence for Invisible users.
- Requests do not reveal the recipient's state (AD-14).

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Reservation conflict at acceptance | The request is marked failed. Both sides are informed neutrally. |
| Expiry job delayed | The expiry check at acceptance makes the result correct anyway. |
| Duplicate `SaveUser` (retries) | Idempotent through the unique pair constraint. |
| Client loses Recent Users on reconnect | Expected: the list is page-session memory. A WebSocket reconnect within the same page session does not clear it. |

## 11. Scalability Considerations

- Saved lists are small per user. Indexes on owner and on target support the presence fan-out ("who watches X").
- Requests are low volume. Rate limits bound abuse.
- Presence fan-out for users with many watchers is discussed in [presence-and-notifications.md](presence-and-notifications.md).

## 12. Architectural Decisions

AD-04, AD-07, AD-14, AD-15, AD-17, AD-18. In addition:

- Recent entries exist only for calls that reached `ACTIVE`.
- Blocking suspends saved relationships in both directions for as long as the block exists.

## 13. Open Questions

OD-14 (presence eligibility), OD-15 (notification channels), OD-16 (request parameters and scope), OD-02 (saving a guest who later registers).

## 14. Implementation Status

**Recent Users implemented in Phase 7 (2026-12-17).** When a call that reached `active` ends by a participant's action (End, Next, or the other person leaving), each side's `call.ended` carries a viewer-bound `recent-entry` reference and the other person's username (never an ARIL ID); a call that never connected, or that enforcement ended, yields none (so a block cannot be inferred). The reference lives in Valkey for 6 hours and works only for its viewer in the page session it was issued to; the client keeps the list in memory only, cleared by refresh, exit, logout and account switch, and Save and Block from an entry use the existing routes. Clearing never touches Saved Users.

**Connection requests implemented in Phase 6 (2026-12-17); Recent Users is not (Phase 7).** `modules/connection-requests` and the routes `POST /v1/requests`, `GET /v1/requests`, `POST /v1/requests/:ref/respond`, `DELETE /v1/requests/:ref` exist. Only registered users send requests, only to users they have saved; guests cannot send or receive. Every unavailable case (Invisible, offline, busy, blocked, deletion-pending, declined recently, unknown reference) returns the same `{status: "unavailable"}` after a constant minimum time and stores nothing. One pending request per unordered pair (a reverse request returns the existing one); expiry job; acceptance reserves both users through the Call Orchestrator in the same transaction as the status change. Provisional values (OD-16): expiry 2 minutes, 10 requests per requester per hour, 3 per pair per hour, 10 minutes decline cooldown (counted from PostgreSQL). The Recent Users page-session list and `SaveUser` from a call (the route that creates saved entries) arrive in Phase 7.
