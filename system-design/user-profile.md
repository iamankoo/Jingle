# User Profile

> **Implementation status: Implemented in Phase 4 (2026-12-16), verified in a Codespace (GitHub Actions passed later, on pull request 1).** Profile, visibility, notification opt-in, enhancement and Find People preferences, keywords. Own gender, language and country are not collected (DBD-74); the public profile is the username only. See [Phases.md](../Phases.md) Phase 4.

## 1. Overview and Purpose

The **Profile & Preferences** module owns what a user says about themselves and how they want the platform to behave: username, visibility mode, notification preferences, enhancement preferences, saved matchmaking preferences, and any self-declared attributes used for matching (OD-04, OD-05). It also defines what other users can see (the public profile, OD-22).

## 2. Responsibilities

- Store the username for guests (in the guest session) and registered users (durably), and reuse it without prompting again.
- Store the visibility mode (Online or Invisible; registered users only, because presence applies only to saved users) and notification preferences.
- Store enhancement preferences (all users).
- Store the last-used matchmaking preferences, so Find People is pre-filled.
- Store self-declared matching attributes, pending OD-04 and OD-05.
- Serve the **public profile projection**: the minimal data shown to other users. Interim: username only (OD-22).

## 3. Main Components

| Component | Responsibility |
|---|---|
| Profile Store | Durable profile records for registered users; ephemeral records for guests |
| Preference Validator | Validates usernames (OD-03), keyword limits (OD-32), language and geography values (OD-25) |
| Public Projection | An allow-listed view of the profile for other users |

### 3.1 Profile data

| Field | Guest | Registered | Visible to others |
|---|---|---|---|
| Username | Ephemeral (session) | Durable | Yes |
| Email (unique; stored as unverified, AD-25) | — | Durable | No |
| Visibility mode | — | Durable (default: not specified, so this is part of OD-14) | Indirectly (presence) |
| Online-notification opt-in (global and per saved user) | — | Durable (OD-15) | No |
| Enhancement preferences | Ephemeral (session) | Durable | No |
| Last-used matchmaking preferences | Ephemeral (session) | Durable | No |
| Own gender, languages, country (if self-declared) | Ephemeral (session) | Durable (OD-04, OD-05) | No, unless OD-22 decides otherwise |
| ARIL ID | Internal only | Internal only | **Never** |

## 4. Inputs and Outputs

- **Inputs:** `CreateGuestIdentity` (username), `Register` (username), `UpdateProfile`, `SetVisibility`, `UpdateNotificationPreferences`.
- **Outputs:** profile views for the owner; the public projection for others; `visibility.changed` and `profile.updated` events.

## 5. Interactions with Other Components

- **Identity & Access:** creates the profile together with the identity.
- **Matchmaking:** reads saved preferences and self-declared attributes.
- **Presence:** subscribes to `visibility.changed` ([presence-and-notifications.md](presence-and-notifications.md)).
- **Notifications:** reads opt-ins.
- **Account Lifecycle:** profiles are hidden while deletion is pending and purged afterwards ([data-lifecycle.md](data-lifecycle.md)).

## 6. Data Flow

1. A guest gives a username on the first Find People. It is stored in the guest session and reused until the session ends.
2. On registration the username is carried over (a name already taken by a registered account must be changed by the user, DBD-69). Guest enhancement and matchmaking preferences may be carried over in the same step.
3. A visibility change writes durably plus an outbox event. Presence reacts within seconds (AD-16).

## 7. API / Event Boundaries

`GetProfile`, `UpdateProfile`, `SetVisibility`, `UpdateNotificationPreferences` ([backend-architecture.md](backend-architecture.md)); events `profile.updated` and `visibility.changed`.

## 8. Authentication and Authorization

- Owners read and write their own profile. Others get only the public projection, and only in context (a current call, saved users, requests).
- There is no profile browsing or search for users. Users cannot look up others by ARIL ID or by any other field.
- Staff access follows RBAC (OD-18).

## 9. Security and Privacy Considerations

- Self-declared gender, languages and location are sensitive and **unverified**. They are used only for matching, never displayed as facts, and are subject to the retention rules in [data-lifecycle.md](data-lifecycle.md).
- The public projection is allow-listed. New fields are hidden unless explicitly added.
- Usernames can be used for impersonation, a report category. Username rules are decided (DBD-69): unique among registered accounts, case-insensitive, 3 to 20 characters. Profanity filtering is deferred.

## 10. Failure Handling

- Profile writes are transactional. Event publication is guaranteed by the outbox.
- Guest profile data is lost with the guest session, which is acceptable because it is temporary.

## 11. Scalability Considerations

Read-heavy, low-write data. Matchmaking and Presence cache what they need in the ephemeral store, and invalidate it on events.

## 12. Architectural Decisions

AD-04, AD-16. In addition:

- An allow-listed public projection.
- Guests' profile data is ephemeral.

## 13. Open Questions

OD-04, OD-05, OD-14 (default visibility and eligibility), OD-15, OD-22. (OD-03 is decided, DBD-69; profanity filtering is deferred.)

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.
