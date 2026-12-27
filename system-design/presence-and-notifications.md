# Presence and Notifications

> **Implementation status: Implemented in Phase 5; closed by the owner on 2026-12-20 with exceptions (Phases.md)** (leases, epochs, Transition Detector, Visibility Filter, Counter Aggregator, Notification Dispatcher; verified in a Codespace, see Phases.md). Implementation notes:
>
> - Timings are provisional: lease 45 s, connection 60 s, disconnect grace 10 s, flap debounce 5 s, epoch 24 h, pair cooldown 60 s, store-reset recovery window 30 s, counter broadcast every 5 s, presence sweep every 15 s.
> - Presence changes are applied atomically with Valkey Lua scripts (`modules/presence/scripts.ts`), so the application ACL needs `+@scripting`. Offline detection is a sweep of the `presence:live` sorted set; keyspace notifications are not used.
> - The gateway announces a new Online epoch in-process (`notifications.onUserOnline`). `visibility.changed` and `account.deletion_requested` reach presence through the outbox (idempotent handlers). No handler reacts to `block.created`: a resync after a block would tell the blocked user about it. Blocks are enforced at dispatch, failing closed.
> - Notifications are best effort and not durable: a watcher with no live connection gets nothing, and the attempt is released so a later epoch can notify. Payload: `{id, ref, username}` only.
> - Visibility is read from PostgreSQL on every heartbeat on purpose, so a stale cache can never re-announce a user who just went Invisible.

## 1. Overview and Purpose

**Presence** tracks who is connected, applies the visibility modes (**Online** and **Invisible**), and produces the live online-user counter on the homepage. **Notifications** delivers saved-user online notifications and connection-request alerts, without duplicates and without ever exposing an Invisible user's presence (AD-14, AD-18, AD-22).

## 2. Responsibilities

### Presence

- Maintain a **presence lease** per identity, refreshed by heartbeats from any of its connections, with a disconnect grace period.
- Apply visibility. **Online** users' status is visible to eligible users (OD-14). **Invisible** users emit no individual presence signal at all.
- Answer availability questions for Connection Requests without revealing the reason for unavailability.
- Compute the online counter: the number of distinct identities with live leases (AD-22, OD-13).

### Notifications

- Notify opted-in watchers when a saved user becomes Online, but only if the saved user is in Online visibility, there is no block, and both accounts are active.
- Deliver connection-request events.
- De-duplicate across tabs, devices, reconnects and presence flapping.
- Respect user preferences (global and per saved user, OD-15).

## 3. Main Components

| Component | Responsibility |
|---|---|
| Lease Manager | Per-identity lease keys with TTL in the Ephemeral State Store. Each connection's heartbeat refreshes the lease. |
| Transition Detector | Emits `presence.online` when a lease is created for an identity in Online visibility, and `presence.offline` when the lease expires, after debouncing. |
| Visibility Filter | Suppresses individual events for Invisible identities. Reacts to `visibility.changed`. |
| Counter Aggregator | Periodically counts distinct live leases, caches the aggregate and broadcasts `presence.count`. |
| Watcher Index | "Who has saved X and opted in": read from Social Graph and cached. |
| Notification Dispatcher | Builds notifications, applies the de-duplication key and cooldown, and delivers to all connections of the watcher. |

## 4. Inputs and Outputs

- **Inputs:** heartbeats, connection open and close, `visibility.changed`, `block.created`, `account.deletion_requested`, saved-relationship changes, preference changes, `request.created` and `request.resolved`.
- **Outputs:** `presence.count`; `notification.saved_user_online`; `request.received` and `request.updated` deliveries; availability answers (internal).

## 5. Interactions with Other Components

- **Realtime Gateway:** heartbeats and deliveries ([realtime-communication.md](realtime-communication.md)).
- **Profile & Preferences:** visibility mode and opt-ins ([user-profile.md](user-profile.md)).
- **Social Graph:** saved relationships, blocks.
- **Connection Requests:** availability checks ([saved-and-recent-users.md](saved-and-recent-users.md)).
- **Call Orchestrator:** participant state (`IN_CALL`) for availability. Busy is reported only internally, as "unavailable".

## 6. Data Flow

### 6.1 Saved-user online notification

```mermaid
sequenceDiagram
    participant X as User X connects
    participant G as Realtime Gateway
    participant PR as Presence
    participant NT as Notifications
    participant W as Watcher W
    X->>G: WebSocket handshake
    G->>PR: Acquire lease for X
    PR->>PR: New lease, X visibility is Online, not a flap within the debounce window
    PR->>NT: presence.online for X
    NT->>NT: Find watchers of X: saved X, opted in, no block, both active
    NT->>NT: De-duplication key: watcher, X, online epoch
    NT->>W: notification.saved_user_online to all of W's connections
```

- **Online epoch:** each new lease after an expiry starts a new epoch. Reconnects inside the grace period keep the same lease, so no new notification is sent. A repeat for the same `(watcher, target, epoch)` is suppressed. A per-pair cooldown also stops notification storms when someone's connection is unstable.
- **Invisible does not interrupt use:** an Invisible user can still use random matchmaking, and an existing call continues when they switch.
- **Invisible:** an Invisible identity's lease exists (for internal availability only; an Invisible registered user is not counted in the aggregate, OD-13 decided 2026-12-17), but `presence.online` and `presence.offline` are never emitted for it. Switching Online → Invisible emits nothing to watchers; the user simply appears offline. Switching Invisible → Online while connected starts a new epoch and may notify watchers.

### 6.2 Online counter

- `count = number of distinct identities with a live lease, excluding Invisible registered users`. Several tabs or devices of one identity count once. Age-confirmed anonymous sessions (no username yet) have no identity. Whether they are counted, once per session, is OD-13; the interim assumption is that they are counted, as unique active users.
- Recomputed and broadcast at a fixed interval (a parameter), not per change.
- **Development placeholder:** the value 100 is returned only when the non-production configuration flag is set. Production deployments reject that flag at startup (AD-22).

## 7. API / Event Boundaries

- Real-time: `heartbeat` (in); `presence.count`, `notification.saved_user_online`, `request.received`, `request.updated` (out); `notification.ack` (in).
- HTTP: `GetOnlineCount` (fallback), `SetVisibility`, `UpdateNotificationPreferences`, `SetSavedUserNotify`.
- Internal: `presence.online` and `presence.offline` (Online-visibility users only), `isAvailableForRequest(identity) → boolean`.

## 8. Authentication and Authorization

- Presence and notifications apply to registered users (saved users are registered only). Guests contribute to the counter and to internal availability only.
- A watcher receives a notification only if they still meet every eligibility condition at **dispatch time**, not only when the notification was created.

## 9. Security and Privacy Considerations

- **No presence leaks (F-08):** Invisible users are indistinguishable from offline users through notifications, saved-list status, request outcomes, response timing (uniform responses) and error messages.
- **Busy status is never exposed:** "in a call" is collapsed into "unavailable".
- **Aggregate privacy:** the counter is an aggregate. Bucketing of low counts is OD-13.
- Notifications contain the saved-entry reference and the username only.

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Gateway crash | Leases expire by TTL, so there is no stale "online" beyond the lease length plus grace. |
| Presence flapping | The debounce window and per-pair cooldown suppress repeated notifications. |
| Ephemeral store loss | All leases are lost. Clients reconnect and rebuild them. The epoch reset could cause a burst of online notifications, so the Transition Detector suppresses notifications for a recovery window after a detected store reset. |
| Event Bus delay | Notifications arrive late, and are then re-checked for eligibility at dispatch (stale ones are dropped). |

## 11. Scalability Considerations

- Heartbeat writes scale with connections. The heartbeat interval and lease TTL are tuned together.
- Watcher fan-out: most users have few watchers. Large fan-outs are processed in batches by Background Workers.
- The counter is a periodic aggregate (or approximate distinct counting at very large scale) with a cached value.

## 12. Architectural Decisions

AD-14, AD-18, AD-22. In addition:

- Online epochs and debounce windows for notification de-duplication.
- Eligibility is re-checked at dispatch.
- Notifications are suppressed during the recovery window after a store reset.

## 13. Open Questions

OD-13 (counter semantics), OD-14 (eligibility, default visibility), OD-15 (channels and granularity).

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.
