# Authentication and Guest Sessions

> **Implementation status: this is a design document; what is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

This document defines how people gain access to Jingle Mingle: the server-enforced 18+ age gate, anonymous and guest sessions, registration, login, logout, the email policy, and session revocation. **Password recovery by email is disabled in the initial release** (AD-25, section 6.2). Identifier allocation and the ARIL system are covered in [identity-and-aril-id.md](identity-and-aril-id.md).

## 2. Responsibilities

- Record the 18+ self-declaration per session, and refuse every platform feature without it (AD-19).
- Create and manage **anonymous sessions** (age confirmed, no username yet), **guest sessions** (username plus temporary identity) and **registered sessions**.
- Register accounts with username, email, password and password confirmation. Validate the email syntax, enforce email uniqueness (the normalization rule is part of OD-21), and store the email as **unverified** (AD-25). Hash passwords securely.
- Authenticate logins with email and password.
- Keep email-based password reset and account recovery **disabled** while email ownership is unverified (AD-25). No other recovery method is approved (OD-34).
- Carry a guest username, and possibly the guest identity (OD-02), into registration.
- Revoke sessions on logout, account deletion and sanctions.

## 3. Main Components

All of these live inside the **Identity & Access** module ([backend-architecture.md](backend-architecture.md)).

| Component | Responsibility |
|---|---|
| Age Gate Recorder | Sets the age-gate flag on a session after the 18+ declaration. Never stores more than the declaration and its timestamp. |
| Session Manager | Issues, rotates, validates and revokes sessions. Each session is an opaque random token in a secure cookie. The server-side record holds the identity reference, session kind, flags and expiry. |
| Guest Identity Service | Creates a guest identity (username plus ARIL ID from the allocator) bound to the session. |
| Credential Service | Registration, password hashing and verification, login throttling. |
| Password Reset Service | **Not built in the initial release (AD-25).** Reserved design (section 6.2) for when email ownership can be established securely. |
| Email adapter | **Not built in the initial release (AD-25).** No email of any kind is sent. |

### 3.1 Session kinds

```mermaid
stateDiagram-v2
    [*] --> NoSession
    NoSession --> Denied: declares under 18
    NoSession --> Anonymous: ConfirmAge 18+
    Anonymous --> Guest: CreateGuestIdentity with username
    Anonymous --> Registered: Register or Login
    Guest --> Registered: Register carrying username or Login
    Registered --> Anonymous: Logout
    Guest --> Anonymous: Guest session expires
    Registered --> [*]: Revoked by deletion or sanction
    Denied --> [*]
```

| Kind | Has age flag | Has username | Has ARIL ID | Storage of the session record |
|---|---|---|---|---|
| Anonymous | Yes | No | No | Ephemeral State Store only (`session:anon:*`); no PostgreSQL row |
| Guest | Yes | Yes | Yes, temporary | **PostgreSQL `identity.guest_sessions` (authoritative, with `expires_at`), cached in Valkey `session:guest:*`**; the identity is an `identity.users` row (G3, DBD-63, C-6) |
| Registered | Yes | Yes | Yes, permanent | Durable Store, with a cache in the Ephemeral State Store |

A logout returns the browser to an anonymous session that keeps the age-gate flag, so the age gate is not repeated within the same browser session. Whether the guest username is kept after logout is part of OD-03.

## 4. Inputs and Outputs

| Operation | Input | Output |
|---|---|---|
| `ConfirmAge` | 18+ declaration | Session cookie with the age flag |
| `CreateGuestIdentity` | Username | Guest session (no ARIL ID is returned) |
| `Register` | Username, email, password, password confirmation | Registered session |
| `Login` | Email, password | Registered session (rotated token) |
| `Logout` | Session | Session revoked; new anonymous session |
| `RequestPasswordReset` | — | **Not exposed in the initial release (AD-25).** Reserved design: email in, the same generic response every time. |
| `ResetPassword` | — | **Not exposed in the initial release (AD-25).** Reserved design: reset token, new password and confirmation in; password updated and all sessions revoked. |

## 5. Interactions with Other Components

- **ARIL Allocator** ([identity-and-aril-id.md](identity-and-aril-id.md)): allocates IDs for guests and accounts.
- **Profile & Preferences:** stores the username and preferences once an identity exists.
- **Account Lifecycle:** login to an account in `DELETION_PENDING` leads to the restoration flow ([data-lifecycle.md](data-lifecycle.md)).
- **Safety Policy:** login and session validation check for active bans.
- **Realtime Gateway:** validates the session when a WebSocket opens and on every re-authentication. It receives `session.revoked` to close connections.
- **Background Workers:** none for authentication in the initial release. No emails are sent (AD-25).

## 6. Data Flow

### 6.1 Guest to registered

```mermaid
sequenceDiagram
    participant WC as Web Client
    participant IA as Identity and Access
    participant AL as ARIL Allocator
    participant DS as Durable Store
    WC->>IA: Register with username, email, password, confirmation
    IA->>IA: Validate email format and password policy
    IA->>DS: Check email and username constraints
    alt Guest identity present and promotion chosen in OD-02
        IA->>DS: Create account bound to the guest ARIL ID
    else No guest identity, or no promotion
        IA->>AL: Allocate new ARIL ID
        AL-->>IA: New ID
        IA->>DS: Create account with the new ID
    end
    IA->>DS: Store password hash and outbox event identity.promoted or identity.created
    IA-->>WC: Rotate session token, registered session
```

### 6.2 Password reset: disabled in the initial release

**Status: disabled (AD-25).** Email addresses are unverified, so possession of an address cannot prove account ownership. The initial release therefore exposes no reset operation, sends no reset email and stores no reset tokens. The UI explains that password recovery is not available. No alternative recovery method is approved or designed (OD-34).

The steps below are the **reserved design**. They may be enabled only after the owner approves a way to establish email ownership securely: an approved email provider, a privacy review and deliverability setup (OD-21), with this document and [../techstack.md](../techstack.md) updated first.

1. `RequestPasswordReset(email)`: always returns the same response. If an active or deletion-pending account exists, a random token is generated, **its hash** is stored with an expiry and a used flag, and an email job is queued.
2. The email contains a link with the token. Links must not embed identifiers other than the token.
3. `ResetPassword(token, password)`: looks up the hash, checks that it is unexpired and unused, and in one transaction sets the new hash, marks the token used and invalidates any other outstanding tokens for the account. Then it revokes all sessions.

### 6.3 Email policy for the initial release (AD-25)

- Registration accepts the email address the user enters.
- Only basic syntax is validated, and uniqueness is enforced (normalization per OD-21; a rule is proposed in [../database-decisions.md](../database-decisions.md), DBD-35).
- The address is stored as **unverified**. The system never claims that the user owns or controls it.
- No verification emails, password-reset emails or email notifications are sent. No email provider is used.
- An unverified email is never used to authorize a password reset, account recovery, account restoration or any staff action on an account.

## 7. API / Event Boundaries

- HTTP: `ConfirmAge`, `GetSession`, `CreateGuestIdentity`, `Register`, `Login`, `Logout` ([backend-architecture.md](backend-architecture.md)). `RequestPasswordReset` and `ResetPassword` are reserved and not exposed while AD-25 applies.
- Events: `identity.created`, `identity.promoted`, `session.revoked`.
- Real-time: `session.revoked` is delivered to all connections of the session ([realtime-communication.md](realtime-communication.md)).

## 8. Authentication and Authorization

- **Every** HTTP operation except `ConfirmAge` and static content needs a session with the age flag. The WebSocket handshake needs the same.
- Registered-only operations check the session kind.
- Re-authentication (entering the password again) is required for account deletion and other sensitive changes, such as changing the email if that is added later.
- Session tokens rotate on any privilege change (guest to registered, login, restoration) to prevent session fixation.

## 9. Security and Privacy Considerations

- **Age gate:** described in UI, documentation and legal text as a **self-declaration**, never as verification. After an under-18 declaration, a browser-scoped cookie blocks retry (owner decision, DBD-71); no IP address or fingerprint is used. The gate states that it is not age verification (OD-12, owner, 2026-12-22). Third-party age assurance is deferred to a pre-launch review; staff handling of suspected-underage reports requires a credible finding for a suspension or ban.
- **Passwords:** hashed with a modern, memory-hard, salted password-hashing function, with parameters reviewed periodically. Never logged, never returned.
- **Account enumeration:** registration and login give responses that do not reveal whether an email exists, as far as practical. Because emails are unique, a duplicate email at registration needs a careful message (OD-21).
- **Unverified email (F-11, AD-25):** a person could register with someone else's address. No email is ever sent to that address, and the address never authorizes recovery, so it cannot be used to reach the account. Remaining effects: the real owner cannot register with that address (uniqueness), and nobody can recover a forgotten password (OD-21, OD-34).
- **Brute force:** progressive backoff per account and per source, with no hard account lockout (owner decision, DBD-70).
- **Passwords:** 10 to 128 characters, no composition rules, checked against a locally bundled common-password list (DBD-70).
- **Usernames:** unique among registered accounts, case-insensitive; guests may repeat (DBD-69).
- **Cookies:** secure, HTTP-only, same-site, scoped to the user-facing origin. CSRF protection applies to state-changing requests.
- The session record stores the ARIL ID server-side only. `GetSession` never returns it (AD-04).

## 10. Failure Handling

| Failure | Handling |
|---|---|
| ARIL allocation fails | Registration or guest creation fails cleanly. No partial account (one transaction). |
| Email delivery down | Not applicable in the initial release: no email is sent (AD-25). |
| Ephemeral store loss | Anonymous sessions are lost, and those users repeat the age gate. Guest and registered sessions are rebuilt from their durable records; guest preferences, which live only in Valkey, are lost. |
| Concurrent registration with the same email or username | Durable uniqueness constraints decide. The loser gets a validation error. |
| Reset token replay | Not applicable while reset is disabled. In the reserved design, it is rejected by the used flag, and consuming a token and setting the password is atomic. |

## 11. Scalability Considerations

- Session validation is a hot path. Registered sessions are cached in the ephemeral store, with revocation published as an event to invalidate caches.
- Password hashing is CPU and memory heavy. Login throughput is sized and rate-limited accordingly.

## 12. Architectural Decisions

AD-04, AD-19, AD-25. In addition:

- Anonymous sessions exist, so the age flag is attached before any identity is created.
- Logout keeps the age flag within the browser session.
- If reset is enabled later, reset tokens are stored as hashes and consumed atomically.
- The owner approved **in-house authentication with vetted security primitives** at G2 (2026-12-11): Argon2id, random session tokens stored only as hashes, secure HttpOnly SameSite cookies, revocation and rotation ([../techstack.md](../techstack.md)). The tables are in [../postgresql-schema.md §2](../postgresql-schema.md#2-schema-identity).

## 13. Open Questions

Decided: OD-02 (DBD-55), OD-03 (DBD-69), OD-21 (DBD-70), and the Phase 3 retry rule of OD-12 (DBD-71). Still open: third-party age assurance (OD-12, deferred to the pre-launch review), OD-19 (restoration authentication), OD-21 (future email verification only), OD-34 (account recovery while email is unverified).

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.
