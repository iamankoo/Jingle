# Data Lifecycle: Storage Boundaries, Retention and Deletion

> **Implementation status: Account deletion, 30-day recovery and purge implemented in Phase 4 (2026-12-16), verified in a Codespace (GitHub Actions passed later, on pull request 1).** The retention schedule (OD-20, owner decision 2026-12-22) is implemented in Phase 8 for the data classes of section 3.3 and tested in CI; it is not yet verified in a Codespace. The end-to-end deletion audit remains Phase 9 (DBD-76).
>
> **Revised 2026-12-11 for G3. G3 was approved by the owner on 2026-12-11, with the mandatory review corrections incorporated** ([../database-decisions.md §4.1](../database-decisions.md#41-mandatory-g3-review-corrections)). This document now maps every data item to the concrete PostgreSQL tables and Valkey keys of the G3 design: [../database-design.md](../database-design.md), [../postgresql-schema.md](../postgresql-schema.md), [../valkey-design.md](../valkey-design.md) and [../database-decisions.md](../database-decisions.md). Retention **periods** were decided by the owner on 2026-12-22 (OD-20, section 3.3); reports of deleted accounts (OD-19) and backups (OD-42) stay open. Only the owner's decisions recorded in [../database-decisions.md](../database-decisions.md) close open decisions.

## 1. Overview and Purpose

This document defines **where each kind of data lives** (PostgreSQL, Valkey or client memory), **who owns it**, **how the stores stay consistent**, **how long data is kept**, and **how identities are created, promoted, deleted, restored and retired** (AD-03, AD-16, AD-21). It also defines temporary session cleanup, moderation retention, backup and restoration, and the privacy guarantees that follow from the owner's decisions.

## 2. Responsibilities

- Assign every data item to exactly one owner module and one storage tier.
- Define the consistency rules between PostgreSQL and Valkey.
- Define creation, promotion, deletion, restoration, purge and retirement for every identity.
- Define retention and deletion triggers. Durations are the owner's decision of 2026-12-22 (OD-20, section 3.3).
- Guarantee that no permanent call, chat, signaling, recording or call-quality record exists (owner decision, G3).
- Keep legally required records separately, once OD-19 and OD-26 define them.

## 3. Main Components

### 3.1 Data inventory

| Data | Owner module | Tier and location | Retention / deletion trigger |
|---|---|---|---|
| Age-gate flag | Identity & Access | Anonymous: Valkey `session:anon:*`. Guest and registered: the session row (`age_confirmed_at`). | With the session |
| Anonymous sessions | Identity & Access | Valkey only | Idle TTL |
| Guest session and guest username | Identity & Access | PostgreSQL `identity.guest_sessions`; Valkey cache `session:guest:*` | Logout or expiry |
| Guest preferences (enhancement, last-used matchmaking) | Profile & Preferences | Valkey `session:guest:*` only | With the guest session |
| Identity and ARIL ID (guest or registered) | Identity & Access | PostgreSQL `identity.users` | **Never deleted**: permanent tombstone without personal data |
| ARIL allocation high-water mark | Identity & Access | PostgreSQL `identity.aril_allocation_ceiling`; external append-only ARIL ledger (location: OD-42) | Never deleted |
| Reserved ARIL IDs (`ARIL00000001` … `ARIL00000010`, DBD-68) | Identity & Access | PostgreSQL `identity.aril_reserved_ids`; the reserved range is also in every ARIL ledger entry | Never deleted |
| Credentials (email stored as unverified per AD-25, Argon2id password hash) | Identity & Access | PostgreSQL `identity.credentials` | Purge |
| Registered sessions | Identity & Access | PostgreSQL `identity.sessions`; Valkey cache `session:reg:*` | Revocation or expiry, then cleanup sweep (OD-20) |
| Password-reset tokens | Identity & Access | **None.** Email-based reset is disabled (AD-25); no table or key exists. | — |
| Profile, visibility, notification and enhancement preferences | Profile & Preferences | PostgreSQL `profiles.user_profiles` (registered only) | Purge |
| Own gender, languages, country | Profile & Preferences | PostgreSQL `profiles.user_attributes`, **unused until OD-04 and OD-05 decide** | Purge or user removal |
| Saved matchmaking preferences and keywords | Profile & Preferences | PostgreSQL `profiles.matchmaking_preferences`, `profiles.user_keywords` | Purge |
| Saved relationships | Social Graph | PostgreSQL `social.saved_users` | Removal, or purge of either party |
| Blocks | Social Graph | PostgreSQL `social.blocked_users`; cached block sets in Valkey | Unblock, purge (OD-19), or expiry of an unpromoted guest |
| Connection requests and their history | Connection Requests | PostgreSQL `social.connection_requests`, `social.connection_request_events` | Retention after resolution (OD-20); purge |
| Sanctions | Safety Policy | PostgreSQL `moderation.user_sanctions` | History retained (OD-20) |
| Presence leases, online counter | Presence | Valkey `presence:*` | TTL |
| Connection registry | Realtime Gateway | Valkey `connection:*` | TTL |
| Live search (queue entry) | Matchmaking | PostgreSQL `matching.match_searches` (authoritative); Valkey `match:queue:*` (indexes) | **End of the search** |
| Gender distribution window | Matchmaking | Valkey `match:queue:gender-window:*` only | TTL (OD-06) |
| Rematch cooldown | Matchmaking | Valkey `match:queue:cooldown:*` only | TTL (OD-06) |
| Reservation and live call (participants, state, deadlines, participant references) | Call Orchestrator | PostgreSQL `matching.matches`, `matching.match_reservations`, `matching.match_events`; Valkey `call:active:*`, `match:reservation:*` | **End of the call** |
| Signaling (SDP, ICE) | Call Orchestrator | **Not stored.** Relayed through Pub/Sub only. | In transit only |
| Chat sequencing, de-duplication, undelivered messages | Chat | Valkey `chat:session:*` only | **End of the call**; undelivered messages at the end of the disconnect grace |
| Recent-entry references | Identity & Access | Valkey `session:page:*:recent` | Page-session TTL, logout, account switch |
| Recent Users list, chat transcript | Web Client | Client memory | Refresh, exit, logout, call end (transcript) |
| Reports | Moderation | PostgreSQL `moderation.user_reports`, `report_reviews`, `moderation_events` | OD-20, OD-26; OD-19 for purged users |
| Report evidence | Moderation | **None.** No automatic chat or video evidence (owner decision). Reporter-initiated evidence is OD-10. | — |
| Staff accounts and permissions | Admin | PostgreSQL `administration.admin_users`, `admin_permissions` | Staff accounts are disabled, never deleted |
| Staff sessions | Admin | Valkey `session:admin:*` [proposal] | Short TTL |
| Audit log | Admin | PostgreSQL `administration.admin_audit_logs`, append-only | OD-20 |
| Runtime configuration | Admin | PostgreSQL `administration.configuration_versions` [proposal] | OD-20 |
| Outbox events (durable domain events only; never call, chat or participant data, DBD-59) | Infrastructure | PostgreSQL `platform.outbox_events`, `platform.consumed_events` | Delivered and dead events deleted after 7 days (OD-20); pending events are kept |
| Rate-limit and notification de-duplication state | Owning modules | Valkey `rate_limit:*`, `notification:*` | TTL |
| Operational logs and metrics | Observability | Observability tooling | OD-20 |
| Analytics events | Admin | Not designed (OD-29) | OD-29 |

### 3.2 Consistency rules (PostgreSQL ↔ Valkey)

1. **PostgreSQL is authoritative** for identities, credentials, sessions of registered users, account state, blocks, sanctions, saved relationships, requests, reports and **matchmaking reservations** (owner decision, G3). Valkey holds caches of these and owned real-time state (presence, connections, candidate indexes, chat sequencing, rate limits).
2. A durable change and its domain event are committed together (outbox, AD-16). Valkey is updated **after** the commit; the event, sweeps and cache misses repair it.
3. Cached safety data carries a version. On a miss or version gap, the read goes to PostgreSQL. If PostgreSQL is unreachable, safety checks **fail closed**.
4. Valkey-owned real-time state has no durable copy. Its loss is handled by rebuilding and client resync ([../valkey-design.md §9](../valkey-design.md#9-restart-and-recovery)).
5. No component writes to both stores outside these rules ([../database-design.md §4](../database-design.md#4-data-ownership-and-consistency-rules)).

### 3.3 Retention schedule

| Data class | Retention | Decided? |
|---|---|---|
| Live searches, matches, reservations, match events, call routing caches, chat sequencing | Only while live | **Yes** (owner decision: no call or chat history) |
| Undelivered chat messages | Disconnect grace period at most | **Yes** (follows from the owner decision); grace length is a parameter |
| Identity tombstones (`identity.users`) | Permanent | **Yes** (ARIL IDs are never reused) |
| Credentials, profile, preferences, keywords, attributes, saved users, the user's blocks and requests | Until purge (30 days after a deletion request) | Yes for the trigger; OD-19 decides what is kept about blocks and reports |
| Registered sessions after revocation or expiry | **30 days**, then deleted (`SESSION_RETENTION_S`, default 2592000) | **Yes: owner, 2026-12-22 (OD-20)**. Enforced by the session sweep |
| Resolved connection requests and their events | **90 days after resolution**; pending requests never | **Yes: owner, 2026-12-22 (OD-20)**. Enforced by the retention job (`purgeResolved`) |
| Reports, reviews and their timeline | **1 year after resolution**; open reports never | **Yes: owner, 2026-12-22 (OD-20)**. Enforced by `moderation.purge_expired_moderation`. Reports of deleted accounts follow the same period (OD-19, decided 2026-12-22); a purged reporter is anonymized at the purge |
| Sanction history | **1 year after the sanction ended** (lifted, expired, or a warning confirmed); a sanction in effect never; a permanent ban never until lifted | **Yes: owner, 2026-12-22 (OD-20)**. Same function |
| Audit log | **2 years**; deleted only through `administration.purge_expired_audit`, which the trigger allows only for entries older than 2 years | **Yes: owner, 2026-12-22 (OD-20)** |
| Outbox events | Delivered: 7 days after dispatch. Dead: 7 days after death. Then deleted in bounded batches; pending never (`OUTBOX_RETENTION_S`) | **Yes: owner, 2026-12-20 (OD-20)** |
| Aggregated non-identifying metrics (`administration.metrics_hourly`) | **12 months** | **Yes: owner, 2026-12-22 (OD-20, OD-29)**. Enforced by the retention job |
| Operational logs | **30 days** | **Yes: owner, 2026-12-22 (OD-20). Policy only**: log shipping and storage are not built, so nothing deletes them yet |
| Backups | **30 days**, subject to OD-42 and legal requirements | **Policy only**: no backup system is built; the method is open (OD-42). Nothing here claims a backup is deleted |

**Rules that apply to every row.** Legal preservation overrides the period (OD-26). Audit logs cannot be deleted by staff or by application code other than the retention function. Historical data is deleted only by the schedule: building this deleted nothing by hand. Backups must expire on a documented schedule once a backup method is chosen (OD-42).

## 4. Inputs and Outputs

- **Inputs:** writes from modules, deletion and restoration requests, guest-session expiry, retention schedules, restore operations.
- **Outputs:** purges, tombstones, retired ARIL IDs, cleaned transient state, deletion confirmations, retained records.

## 5. Interactions with Other Components

- **Account Lifecycle** drives deletion. Every module consumes `account.deletion_requested`, `account.restored` and `account.purged`.
- **Identity & Access** drives guest creation, promotion and expiry, and publishes `identity.created` and `identity.promoted`.
- **Call Orchestrator and Chat** drive transient cleanup at call end ([../valkey-design.md §8](../valkey-design.md#8-chat-and-call-cleanup)).
- **Background Workers** run the purge, expiry, retention and reconciliation sweeps.

## 6. Data Flow

### 6.1 Account and identity creation

| Step | Anonymous | Guest | Registered (no guest) |
|---|---|---|---|
| Trigger | `ConfirmAge` (18+ self-declaration, AD-19) | `CreateGuestIdentity` with a username, on the first Find People | `Register` with username, email, password, confirmation |
| PostgreSQL | Nothing | One transaction: allocate the ARIL ID (`nextval` on `identity.aril_counter`, within the ledger-covered ceiling); insert `identity.users` (`guest`, `active`); insert `identity.guest_sessions` with the token hash, username and `age_confirmed_at` | One transaction: allocate the ARIL ID; insert `identity.users` (`registered`); insert `identity.credentials` (email `unverified`, Argon2id hash); insert `profiles.user_profiles`; insert `identity.sessions`; outbox `identity.created` |
| Valkey | `session:anon:*` | `session:guest:*` cache | `session:reg:*` cache |
| Email | — | — | **No email is sent** (AD-25). The email is checked for basic syntax and uniqueness (`email_normalized`, OD-21) and stored as unverified. |

Allocation is atomic: a failed transaction creates no identity row. Its counter value may be skipped (a gap), but never reissued ([../postgresql-schema.md §2.1](../postgresql-schema.md#21-sequence-identityaril_counter)). The database refuses any value above the ARIL allocation ceiling, which is always recorded in the external ledger first (DBD-62).

### 6.2 Guest-to-registered lifecycle

```mermaid
flowchart TD
    G["Guest identity: identity.users kind guest and active, guest_sessions row, Valkey guest data"] --> R["Registers with username, email and password"]
    R --> P["One transaction under the participation lock: check an active guest with a valid guest session; delete guest_sessions; set kind registered and registered_at on the same users row; insert credentials, user_profiles and sessions; outbox identity.promoted"]
    P --> K["Same ARIL ID, owner decision DBD-55. Blocks, reports and sanctions recorded against the guest follow the person."]
    K --> U["Username carried over, subject to OD-03. Guest preferences may be copied from Valkey into profiles."]
    U --> S["New session token; the guest token stops working. Page-session state and Recent Users cleared as an account switch."]
```

- **Owner decision (2026-12-11, DBD-55):** a guest who registers keeps the same ARIL ID. OD-02's option (b), a new ID, is not used, and option (c), a separate guest namespace, is not supported.
- **Order enforced by the database [correction, DBD-63, DBD-64]:** the guest-session foreign key includes the identity's kind and status, so the identity cannot change to `registered` while its guest-session row exists. The promotion transaction therefore deletes that row first. Credential and profile rows can be inserted only after the change, because their composite foreign keys require `registered`. An expired guest identity cannot be promoted: promotion requires `active`, and an expired guest never returns to `active`.
- **Live search or call:** the participation lock serializes promotion with matchmaking. The search or call continues under the same ID, because its rows reference the unchanged `user_id`.
- **Failure:** any failure (for example, the email address is already taken) rolls back the whole transaction, and the user is still a guest with a valid session.
- **Username conflicts** (a guest name already taken by a registered account) remain OD-03.

### 6.3 Account deletion and 30-day recovery (AD-21)

> **Implementation note (Phase 9.2, 2026-12-26).** Events and caches that a crashed or late consumer leaves behind (presence lease, search, call, pending request, call hint, cached block set of a non-active account) are repaired by the deletion and lifecycle reconciliation job ([observability-and-recovery.md §10.2](observability-and-recovery.md)); PostgreSQL stays authoritative. Operational-log and backup retention remain policy only (OD-41, OD-42). Per-class audit: [docs/testing/data-lifecycle-audit-9-2.md](../docs/testing/data-lifecycle-audit-9-2.md).

```mermaid
stateDiagram-v2
    [*] --> active
    active --> deletion_pending: user requests deletion after re-authentication
    deletion_pending --> active: restored within 30 days by logging in with the current password
    deletion_pending --> purged: purge_after reached, purge sweep
    purged --> [*]
```

| On entering | One PostgreSQL transaction (under the user's participation lock) | After commit |
|---|---|---|
| `deletion_pending` | Set `account_status`, `deletion_requested_at`, `purge_after` (= request time + 30 days); revoke all `identity.sessions`; delete the user's `match_searches`; end the user's match (delete `matches`, which cascades); cancel pending `connection_requests` in both directions; outbox `account.deletion_requested` | Delete session caches, presence lease, queue entries and call keys; notify the peer of an ended call with a generic reason. Others' saved lists hide the user. |
| `active` (restoration) | Conditional update: only if `account_status = 'deletion_pending' AND now() < purge_after`. Clear `deletion_requested_at` and `purge_after`; insert a new session; outbox `account.restored` | Cache the session |
| `purged` | Conditional: only if `account_status = 'deletion_pending' AND purge_after <= now()`. Delete credentials, sessions, profile, attributes, matchmaking preferences, keywords, saved relationships in both directions, blocks in both directions [provisional, OD-19], and connection requests with their events. Set `account_status = 'purged'` and `retired_at`. Outbox `account.purged`. | — |

- **Restoration authentication:** "appropriate authentication" (OD-19) is, under AD-25, **logging in with the current password only**. Email-based reset is disabled, and the unverified email is never accepted as proof of ownership. A user who has forgotten the password cannot restore the account (OD-34). No other recovery method is designed.
- **Restoration and purge cannot both succeed:** both are conditional updates on the same row, under the same lock, with complementary time conditions.
- **Purge is idempotent and resumable:** a crash mid-purge rolls back that account's transaction; the next sweep repeats it.
- **Email reuse:** the email becomes free when `identity.credentials` is deleted at purge. During `deletion_pending` it is still taken. Confirmed by the owner (OD-19, 2026-12-22).
- **Staff-initiated deletion or restoration** uses the same transactions, plus an audit row in the same transaction ([admin-dashboard.md](admin-dashboard.md)).

### 6.4 Permanent ARIL retirement

- An ARIL ID is retired when its identity becomes `purged` (registered) or `expired` (guest). `retired_at` is set; the `identity.users` row stays forever.
- **Never reused:** the counter never decreases or cycles; the row is never deleted (the application role has no `DELETE` privilege on `identity.users`); `aril_id` is unique; the counter starts at 11 so the reserved IDs `ARIL00000001` … `ARIL00000010` are never issued (DBD-68); allocation is capped by a ceiling recorded in the external ARIL ledger, and after a restore the counter is set from that ledger (section 6.7).
- The tombstone holds no personal data: no email, username, profile or preferences. Those live in other tables and are deleted.
- Records that legitimately outlive the person (reports, sanctions, audit entries) keep referring to the retired `user_id`, under the OD-20 schedule. **Decided (OD-19, 2026-12-22):** a report filed BY a purged account no longer names its reporter (`reporter_user_id` NULL, `reporter_anonymized_at` set); a report ABOUT one stays on the tombstone, which holds no name or e-mail.
- **Guest expiry:** when a guest session expires or the guest logs out, one transaction deletes `identity.guest_sessions`, deletes blocks against the guest identity, ends any search or call, and sets the identity to `expired`. Reports and sanctions involving the guest are kept per OD-20 and OD-11.

### 6.5 Temporary session cleanup

| Ends | What is removed | Where |
|---|---|---|
| A search (reserved, cancelled, timed out, disconnected, enforced) | `match_searches` row; queue entry and index memberships | PostgreSQL; Valkey |
| A call (any reason) | `matches`, `match_reservations`, `match_events`; `call:active:*`; `call:ended:*` (kept 10 minutes for recovery); all `chat:session:*` keys; reservation hints; the client's chat transcript | PostgreSQL; Valkey ([../valkey-design.md §8](../valkey-design.md#8-chat-and-call-cleanup)); client |
| A disconnect grace period | Undelivered chat for that user; the user's search or call (if no reconnect) | Valkey; PostgreSQL |
| A page session (refresh, exit, logout, account switch) | Recent Users list; recent-entry references | Client; Valkey |
| A registered session (logout, rotation, expiry, revocation) | Session marked revoked, later deleted; cache key | PostgreSQL; Valkey |
| A guest session | Guest session row; guest cache and preferences; identity set to `expired` | PostgreSQL; Valkey |
| An anonymous session | Its Valkey key | Valkey |

Every removal has a backstop: a TTL in Valkey, a deadline column swept by Background Workers in PostgreSQL, or the reconciliation jobs of [observability-and-recovery.md](observability-and-recovery.md) §10.2.

### 6.6 Moderation retention

- **Stored:** reports (reporter, reported user, category, optional description, status, times), staff reviews, sanctions with their history, the moderation event timeline, and the staff audit log.
- **Never stored:** chat text, video frames, recordings, call IDs, call history or quality data. No evidence is attached automatically (owner decision). Whether a reporter may ever attach evidence is OD-10. Chat limits and any reporter-supplied excerpt are OD-09.
- **Access:** report details are visible only in report review, to staff with the permission (OD-18). Every view is written to the audit log.
- **Retention periods (owner, 2026-12-22, OD-20):** reports and reviews 1 year after resolution; sanction history 1 year after the sanction ended; audit log 2 years (section 3.3). Reports by or about a purged user: kept, anonymized or deleted per OD-19, **still open**. Legal obligations to keep or report illegal content: OD-26.
- **Deletion mechanism (as built, migration 0015):** the application role has no `DELETE` on these tables. The worker runs two `SECURITY DEFINER` database functions hourly, in bounded batches (500 rows, at most 20 batches per run): `moderation.purge_expired_moderation(batch)` and `administration.purge_expired_audit(batch)`. The schedule is inside each function, so the application can run it but cannot choose what to delete. The audit trigger refuses every update and truncation, and refuses a delete of an entry under two years old, for every statement that reaches it (the application role, staff and the retention function included). **It is not a barrier against the table owner or a superuser, who can switch the trigger off:** the hash chain makes any such edit or deletion detectable (tested), it cannot prevent it. A sanction in effect, an unconfirmed warning, an unlifted permanent ban, an open report and a report whose sanction is still referenced are never selected. The hash chain verification accepts a log whose oldest entries were deleted. The dedicated NOLOGIN retention role of the original design exists but is not used by this build.

### 6.7 Backup and restoration

**Status:** the policy was **approved by the owner on 2026-12-22 (OD-42)**: daily encrypted PostgreSQL backups, outside the database provider's failure domain, kept 30 days, access limited to designated administrators, a restore test before launch and periodic tests after, Valkey not backed up. **Nothing is configured or tested** and no provider is chosen; see [../docs/backup-and-restore-policy.md](../docs/backup-and-restore-policy.md). The RPO and RTO are to be defined once the provider is known (OD-27). Purged personal data leaves backups within the 30-day retention, so it can remain for up to 30 days after the purge. The requirements below apply to whatever method is chosen.

**What is backed up:** every PostgreSQL table except the data of the `matching` schema, which holds only live state and is excluded from logical backups (DBD-57). If the chosen method cannot exclude it (a provider snapshot or point-in-time backup), the searches and calls live at that moment stay in the backup until it expires; that needs the owner's decision under OD-42. Valkey is not backed up. **The ARIL ledger is not part of the database backup.** It is kept separately (DBD-62), so a restore cannot roll it back.

**Backup requirements:** encrypted; stored outside the database provider's failure domain; access-restricted; periodically test-restored; expired on a documented schedule so that purged personal data leaves the backups within a known period (OD-20, OD-26).

**Restoration procedure (runbook outline):**

1. Stop all runtime roles.
2. Restore PostgreSQL to the chosen point.
3. **Restore the ARIL high-water mark from the ledger** [correction, DBD-62; replaces the estimate of DBD-12]:
   1. Read four values: the restored `last_value` of `identity.aril_counter`; the restored `max(user_id)` of `identity.users`; the restored `committed_ceiling`; and the **highest ceiling in the ARIL ledger**, after verifying the ledger's hash chain. Also read the ledger's reserved range (`reserved_through`).
   2. **Check the reserved IDs (DBD-68):** the ledger's reserved range must be 10; `identity.aril_reserved_ids` must hold exactly `ARIL00000001` … `ARIL00000010` with their reservations; the sequence's minimum must be 11; and no `identity.users` row may hold a reserved number unless the OD-43 procedure recorded it. On any difference, **stop** (step 5).
   3. Let `H` be the largest of the four values and 10 (the reserved floor). Every ID ever issued was at most the ledger ceiling in force when it was issued, so `H` covers every issued ID, including IDs whose rows the restore lost.
   4. If `H` is 10 (nothing was ever allocated), `setval('identity.aril_counter', 11, false)`; otherwise `setval('identity.aril_counter', H)`. Either way the next value is at least 11, never a reserved ID. Set `committed_ceiling = H`. New allocations are refused until the extension worker writes a new ledger entry above `H`, which it does before the runtime roles start.
   5. Write an `administration.admin_audit_logs` entry, action `aril.high_water_mark_restored`, recording the backup identifier, all four source values, the result of the reservation check, the ledger entry number and hash, `H`, and the operator. The IDs between the restored maximum and `H` are recorded as a permanent gap.
   6. If the ledger cannot be read, its hash chain does not verify, or the reservation check fails, **stop**: allocation stays disabled and the owner decides the next step. No estimate is substituted.
4. **Flush Valkey.** Its caches, hints and queue indexes may refer to rows that no longer exist.
5. Run the purge sweep, so that accounts whose 30 days elapsed after the restore point are purged again.
6. Record the restore in the incident log, including the lost interval. Within that interval, registrations, deletion requests, restorations, blocks, reports and sanctions were lost. **A deletion request made in the lost interval is undone by the restore.** The owner decides how affected users are informed (OD-26, OD-27).
7. Start the runtime roles. Clients resync; all users start `IDLE`.

### 6.8 Privacy and deletion guarantees

| Guarantee | How it is met |
|---|---|
| No permanent call, chat, signaling, recording or call-quality record | No such table or key; transient rows deleted at call end; signaling never stored; Valkey persistence off [proposal]; logs exclude content |
| Chat and call state exist only for the current session | Section 6.5; TTL backstops |
| No automatic evidence | No evidence table or column; no chat snapshot |
| ARIL IDs never exposed or reused | Internal-only columns; opaque references; tombstones; counter rules |
| Unverified email never proves ownership | `email_status` is always `unverified`; no reset or recovery path exists (AD-25, OD-34) |
| Deleted accounts lose their personal data | Purge deletes every personal-data row; the tombstone holds none |
| Purged data leaves backups | Backup expiry schedule (OD-42, OD-20) |
| Guests cannot save or block permanently | Database constraints on the composite kind keys ([../postgresql-schema.md §4](../postgresql-schema.md#4-schema-social)) |

## 7. API / Event Boundaries

- HTTP: `RequestAccountDeletion`, `RestoreAccount` (and the restoration path through `Login`).
- Events: `identity.created`, `identity.promoted`, `account.deletion_requested`, `account.restored`, `account.purged`, `session.revoked`.

## 8. Authentication and Authorization

- Deletion requires a registered session plus re-authentication (entering the current password).
- Restoration requires logging in with the current password (AD-25, OD-19, OD-34). The unverified email is never accepted as proof of ownership.
- Staff-initiated deletion or restoration is permission-checked and audited ([admin-dashboard.md](admin-dashboard.md)).

## 9. Security and Privacy Considerations

- Data minimization: real-time data is transient; `identity.users` holds no personal data; sessions store no IP address or user agent [proposal].
- Report data and audit logs are the most sensitive durable data. Access is restricted, and every access is audited.
- Data-subject rights beyond deletion (export, correction) depend on jurisdiction (OD-26).
- Data residency of PostgreSQL, Valkey and backups depends on the providers chosen (OD-41, OD-26).

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Purge sweep crash mid-run | Each account is one transaction. The next run repeats unfinished accounts. |
| A consumer misses the deletion event | Outbox redelivery plus the reconciliation jobs |
| Restoration during a purge | Prevented by the conditional transitions under the same row lock |
| Call-end cleanup fails in Valkey | TTL expiry and the reconciliation sweep remove the keys |
| Valkey loss | Recovery per [../valkey-design.md §9](../valkey-design.md#9-restart-and-recovery); no durable data or reservation is lost |
| Database restore | Section 6.7, including the ARIL high-water-mark restoration |
| PostgreSQL crash or restart | Live matching rows survive; deadline sweeps run at once and remove abandoned searches and calls (DBD-57) |
| ARIL ledger unreachable | Allocation continues within the remaining ceiling headroom, then refuses; an alert fires (DBD-62) |

## 11. Scalability Considerations

- Purge, expiry and retention sweeps run in small batches using the deadline indexes, during low-traffic windows.
- Valkey memory is bounded by TTLs on every key class.
- Guest identities accumulate as permanent tombstones; their count is monitored against ARIL capacity.

## 12. Architectural Decisions

AD-03, AD-16, AD-21, AD-25. In addition (G3, approved with the mandatory corrections, [../database-decisions.md](../database-decisions.md)):

- Transient matching state is deleted at the end of each search and call.
- `identity.users` is a permanent tombstone without personal data.
- ARIL allocation is capped by a ceiling recorded in an external ledger, and a restore sets the counter from it (DBD-62).
- A guest who registers keeps the same ARIL ID (owner decision, DBD-55).
- Fail-closed safety checks; reconciliation jobs; conditional transitions for restoration against purge.

## 13. Open Questions

OD-03 (username carry-over), OD-04, OD-05, OD-06, OD-09, OD-19, OD-26, OD-27, OD-34, OD-42. (OD-10, OD-11, OD-20 and OD-29 were decided on 2026-12-22.)

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.
