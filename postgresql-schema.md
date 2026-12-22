# Jingle Mingle — PostgreSQL Schema (G3)

> **Status: G3 APPROVED by the owner (2026-12-11), with the mandatory review corrections incorporated** ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)). Part of the G3 document set described in [database-design.md](database-design.md).
>
> This is a **design document, not a migration.** It defines tables, columns, types, keys, constraints and indexes in prose and tables so that the owner can review them. No SQL migration, schema object or database exists. Constraint expressions are written in SQL notation only to make them unambiguous.
>
> Labels: **[provisional]** depends on an open decision or on a value still to be set; **[proposal]** marks a design choice that G3 proposed and the owner approved with G3 ([database-decisions.md §5](database-decisions.md#5-approved-proposals)); **[correction]** marks a change made by the mandatory G3 review corrections ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)); **[verify]** must be checked against current PostgreSQL or provider documentation.

## Contents

1. [Conventions](#1-conventions)
2. [Schema `identity`](#2-schema-identity)
3. [Schema `profiles`](#3-schema-profiles)
4. [Schema `social`](#4-schema-social)
5. [Schema `matching`](#5-schema-matching)
6. [Schema `moderation`](#6-schema-moderation)
7. [Schema `administration`](#7-schema-administration)
8. [Schema `platform`](#8-schema-platform)
9. [Foreign-key summary](#9-foreign-key-summary)
10. [Index summary](#10-index-summary)
11. [Deletion and retention summary](#11-deletion-and-retention-summary)
12. [Provisional items](#12-provisional-items)

---

## 1. Conventions

| Topic | Convention |
|---|---|
| PostgreSQL version | A currently supported major version that provides `gen_random_uuid()` (built in since 13), stored generated columns (since 12) used as foreign-key columns, partial indexes, deferrable foreign keys and `BEFORE INSERT` triggers [verify against the chosen provider, OD-41]. No `UNLOGGED` table is used ([correction], DBD-57). |
| Names | `snake_case`. Tables are plural nouns. Constraints: `pk_`, `fk_`, `uq_`, `ck_`; indexes `ix_` (non-unique) and `uq_` (unique). |
| Internal identity key | `user_id bigint`, equal to the ARIL counter value. Internal only, never returned to clients (AD-04). |
| Other surrogate keys | `bigint GENERATED ALWAYS AS IDENTITY` for permanent rows; `uuid DEFAULT gen_random_uuid()` where the identifier must be random and non-enumerable (call ID, session IDs) |
| Client-facing references | `public_ref uuid DEFAULT gen_random_uuid()`, unique, random, bound to a viewer by the query that resolves it (for example `WHERE public_ref = $ref AND owner_user_id = $viewer`). Never derived from `user_id` or the ARIL ID (AD-04). |
| Time | `timestamptz`, stored in UTC, defaulting to `now()` where a default is listed |
| Allowed values | `text` plus a `CHECK` constraint, not enum types, so values can change with a constraint swap |
| Optimistic concurrency | `row_version integer NOT NULL DEFAULT 1`, incremented by every update; updates use `WHERE row_version = $expected` |
| Kind-restricted foreign keys | Where only registered identities are allowed (credentials, profiles, saved users, blocks by the blocker, requests), the table carries a constant column such as `owner_kind text NOT NULL DEFAULT 'registered' CHECK (owner_kind = 'registered')`, and the foreign key is composite: `(owner_user_id, owner_kind) → identity.users(user_id, identity_kind)`. This lets the database itself refuse a guest. |
| `ON DELETE` | `RESTRICT` (the default) unless stated. `identity.users` rows are never deleted, so references to them never cascade. Cascades are used only inside one aggregate (a request and its events, a match and its participants). |
| Nullability | Every column is `NOT NULL` unless the table marks it `NULL` |

Column tables use: **Column**, **Type**, **Null** (`NO` or `YES`), **Default**, **Notes**.

---

## 2. Schema `identity`

Owner: Identity & Access. Account-state columns of `users` are written by Account Lifecycle through Identity & Access's interface.

### 2.1 Sequence `identity.aril_counter`

| Property | Value |
|---|---|
| Type | `bigint` |
| Start / increment | **11** / 1 |
| Minimum / maximum | **11** / 99,999,999 **[provisional, OD-01]** |
| Cycle | `NO CYCLE`: once the maximum is reached, `nextval` fails, so allocation refuses rather than guessing the continuation (OD-01) |
| Cache | 1 |

- **Reserved IDs [owner decision, DBD-68]:** values 1–10 (`ARIL00000001` … `ARIL00000010`) are permanently reserved (section 2.7). Start and minimum are 11, so `nextval` can never return a reserved value, and `setval` below 11 is an error, also during a restore.
- **Atomic and sequential:** `nextval` is atomic across all sessions and instances.
- **Gaps:** `nextval` is not rolled back when a transaction aborts, so allocated values may have gaps. IDs stay unique and increasing. Whether gaps are acceptable is part of OD-01.
- **Never reused:** the sequence is never reset, has `NO CYCLE`, and no `identity.users` row is ever deleted. **Allocation is capped by an externally recorded high-water mark** ([correction], DBD-62): the database refuses any value above `identity.aril_allocation_ceiling.committed_ceiling` (section 2.6), and that ceiling is always written to an append-only ledger outside the database before it takes effect. After a backup restore, the sequence is set from that ledger, never from an estimate ([data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration)).
- **The continuation alphabet and rollover sequence are not defined here.** When OD-01 is decided, the maximum, the `aril_id` check constraint on `users` and the application's `encode(n)` function change together.

### 2.2 `identity.users`

**Purpose:** one row per identity, guest or registered, holding its ARIL ID and account state. It is also the permanent tombstone that retires the ARIL ID. **It contains no personal data** (no email, username or profile).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `user_id` | `bigint` | NO | `nextval('identity.aril_counter')` | Primary key. The ARIL counter value `n`. |
| `aril_id` | `text` | NO | — | `ARIL` + 8-character suffix, computed by the allocator's `encode(n)`. Internal only. |
| `identity_kind` | `text` | NO | — | `guest` or `registered` |
| `account_status` | `text` | NO | `'active'` | Registered: `active`, `deletion_pending`, `purged`. Guest: `active`, `expired`. |
| `created_at` | `timestamptz` | NO | `now()` | |
| `registered_at` | `timestamptz` | YES | — | Set when the identity becomes registered |
| `deletion_requested_at` | `timestamptz` | YES | — | Set on entering `deletion_pending` |
| `purge_after` | `timestamptz` | YES | — | `deletion_requested_at` + 30 days |
| `retired_at` | `timestamptz` | YES | — | Set when the identity is `purged` or `expired`: the ARIL ID is retired |
| `status_changed_at` | `timestamptz` | NO | `now()` | |
| `row_version` | `integer` | NO | `1` | |

**Keys and constraints**

| Name | Definition |
|---|---|
| `pk_users` | `PRIMARY KEY (user_id)` |
| `uq_users_aril_id` | `UNIQUE (aril_id)`: the uniqueness backstop of AD-05 |
| `uq_users_id_kind` | `UNIQUE (user_id, identity_kind)`: target of the kind-restricted composite foreign keys |
| `uq_users_id_kind_status` | `UNIQUE (user_id, identity_kind, account_status)`: target of the guest-session foreign key, which ties a guest session to an **active guest** identity ([correction], DBD-63) |
| `ck_users_kind` | `identity_kind IN ('guest', 'registered')` |
| `ck_users_status_by_kind` | `(identity_kind = 'guest' AND account_status IN ('active', 'expired')) OR (identity_kind = 'registered' AND account_status IN ('active', 'deletion_pending', 'purged'))` |
| `ck_users_aril_numeric` **[provisional, OD-01]** | `aril_id = 'ARIL' \|\| lpad(user_id::text, 8, '0') AND user_id BETWEEN 1 AND 99999999`. Covers the numeric range only. Replaced when OD-01 defines the continuation. |
| `ck_users_registered_at` | `(identity_kind = 'registered') = (registered_at IS NOT NULL)` |
| `ck_users_deletion_pending` | `(account_status = 'deletion_pending') = (deletion_requested_at IS NOT NULL)` |
| `ck_users_purge_after` | `(deletion_requested_at IS NULL AND purge_after IS NULL) OR (purge_after >= deletion_requested_at + interval '30 days')` |
| `ck_users_retired` | `(account_status IN ('purged', 'expired')) = (retired_at IS NOT NULL)` |

**Indexes**

| Name | Definition | Justification |
|---|---|---|
| `ix_users_purge_due` | `(purge_after) WHERE account_status = 'deletion_pending'` | The purge sweep finds accounts whose 30 days have passed |

**Trigger [correction, DBD-62]:** `trg_users_within_ceiling` (`BEFORE INSERT`) rejects a row whose `user_id` is greater than `identity.aril_allocation_ceiling.committed_ceiling`. The database itself therefore refuses an ARIL ID that the external ledger does not cover.

**Trigger [owner decision, DBD-68]:** `trg_users_reserved_ids` (`BEFORE INSERT OR UPDATE OF user_id`) rejects any row whose `user_id` is a reserved number (1–10, section 2.7), whoever inserts it. Ordinary registrations and guests therefore can never hold a reserved ID. The trigger is relaxed only by the reviewed, owner-authorized procedure of OD-43. Both triggers are created with this table in Phase 3. **Implementation addition (Phase 3):** `trg_users_transitions` (`BEFORE UPDATE` on `identity.users`; migration 0004; added by the Phase 3 implementation to protect the one-way lifecycle in this section). **Forbidden** (each raises `P0001` with constraint `trg_users_transitions`): changing `user_id` or `aril_id`; changing `identity_kind` from `registered` to `guest`; changing `account_status` of a row that is already `expired` or `purged` (to any other status, so an `expired` row cannot become `purged` by `UPDATE` either). **Permitted:** `guest` to `registered` (promotion, DBD-55); `account_status` changes out of `active` or other non-final statuses; updates that leave these columns unchanged (for example `row_version`, `status_changed_at`). Verification status: the permitted transitions are exercised by the integration suite (promotion, guest retirement); **direct integration tests of the forbidden transitions are still outstanding.** Owner confirmation of the trigger itself is still requested; note for Phase 4 review: it also blocks `expired` to `purged`.

**Relationships:** referenced by almost every table. **Deletion and retention:** rows are **never deleted**. Purge and guest expiry change the status and set `retired_at`; the row remains as the tombstone that prevents reuse. The application role has no `DELETE` privilege on this table (DBD-45). **Concurrency:** the participation lock protocol ([database-design.md §7.1](database-design.md#71-the-participation-lock-protocol)) locks these rows.

### 2.3 `identity.credentials`

**Purpose:** login credentials of a registered identity, kept separate from the identity row (owner decision).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `user_id` | `bigint` | NO | — | Primary key |
| `identity_kind` | `text` | NO | `'registered'` | Constant, for the composite foreign key |
| `email_address` | `text` | NO | — | As entered, after trimming surrounding whitespace. Shown only to the account owner and authorized staff (OD-18). |
| `email_normalized` | `text` | NO | — | Uniqueness key. Rule **[approved, DBD-35]**: `lower(btrim(email_address))`. No removal of dots or `+` tags. |
| `email_status` | `text` | NO | `'unverified'` | AD-25. The only allowed value is `unverified`. |
| `password_hash` | `text` | NO | — | Argon2id encoded hash string, including its parameters and salt (G2). Never logged or returned. |
| `password_changed_at` | `timestamptz` | NO | `now()` | |
| `created_at` | `timestamptz` | NO | `now()` | |
| `updated_at` | `timestamptz` | NO | `now()` | |
| `row_version` | `integer` | NO | `1` | |

| Name | Definition |
|---|---|
| `pk_credentials` | `PRIMARY KEY (user_id)` |
| `fk_credentials_user` | `(user_id, identity_kind) → identity.users(user_id, identity_kind)` |
| `uq_credentials_email_normalized` | `UNIQUE (email_normalized)`: email uniqueness, also the login lookup |
| `ck_credentials_kind` | `identity_kind = 'registered'` |
| `ck_credentials_email_status` | `email_status = 'unverified'`. Any future verification state requires an owner decision and a constraint change (AD-25). |
| `ck_credentials_email_length` | `char_length(email_address) BETWEEN 3 AND 254` |
| `ck_credentials_email_shape` | `email_address LIKE '%_@_%'` (basic shape only; full syntax validation is in the application) |
| `ck_credentials_email_normalized` **[approved, DBD-35]** | `email_normalized = lower(btrim(email_address))` |
| `ck_credentials_password_hash` | `password_hash LIKE '$argon2id$%'` |

**Indexes:** none beyond the primary key and `uq_credentials_email_normalized`. **Not stored:** no verification token, no reset token, no email-sent timestamp. AD-25 disables all of them, and no column exists for them. **Deletion:** the row is deleted at purge, which frees the email address. Whether an address may be reused during `deletion_pending` or after purge is OD-19. With this design it is blocked while the row exists (during `deletion_pending`) and free after purge.

### 2.4 `identity.sessions`

**Purpose:** sessions of registered identities. The raw token is only in the client cookie. The database stores its hash (G2).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `session_id` | `uuid` | NO | `gen_random_uuid()` | Primary key. Internal. |
| `user_id` | `bigint` | NO | — | |
| `identity_kind` | `text` | NO | `'registered'` | Constant, for the composite foreign key |
| `token_hash` | `bytea` | NO | — | SHA-256 of a 32-byte cryptographically random token. A fast hash is sufficient because the token has full entropy. |
| `age_confirmed_at` | `timestamptz` | NO | — | AD-19: the session carries the 18+ self-declaration |
| `created_at` | `timestamptz` | NO | `now()` | |
| `last_used_at` | `timestamptz` | NO | `now()` | Updated at most once per interval [provisional] to limit writes |
| `idle_expires_at` | `timestamptz` | NO | — | Sliding idle expiry [provisional values, DBD-37] |
| `absolute_expires_at` | `timestamptz` | NO | — | Hard maximum lifetime [provisional values, DBD-37] |
| `revoked_at` | `timestamptz` | YES | — | |
| `revoke_reason` | `text` | YES | — | `logout`, `rotated`, `deletion_requested`, `sanction`, `password_changed`, `admin`, `expired` |
| `replaced_by_session_id` | `uuid` | YES | — | The session that replaced this one at rotation. Always a session of the same user ([correction], DBD-65). |

| Name | Definition |
|---|---|
| `pk_sessions` | `PRIMARY KEY (session_id)` |
| `fk_sessions_user` | `(user_id, identity_kind) → identity.users(user_id, identity_kind)` |
| `fk_sessions_replaced_by` | `(replaced_by_session_id, user_id) → identity.sessions(session_id, user_id)` (`NO ACTION`): the replacement is a session **of the same user** [correction, DBD-65] |
| `uq_sessions_id_user` | `UNIQUE (session_id, user_id)`: target of the replacement foreign key |
| `uq_sessions_replaced_by` | `UNIQUE (replaced_by_session_id)`: a session replaces at most one session, so rotations form a simple chain |
| `uq_sessions_token_hash` | `UNIQUE (token_hash)`: the session lookup on every request (cache miss path) |
| `ck_sessions_kind` | `identity_kind = 'registered'` |
| `ck_sessions_token_hash_length` | `octet_length(token_hash) = 32` |
| `ck_sessions_revocation` | `(revoked_at IS NULL) = (revoke_reason IS NULL)` |
| `ck_sessions_revoke_reason` | `revoke_reason IS NULL OR revoke_reason IN ('logout', 'rotated', 'deletion_requested', 'sanction', 'password_changed', 'admin', 'expired')` |
| `ck_sessions_expiry` | `absolute_expires_at > created_at AND idle_expires_at <= absolute_expires_at` |
| `ck_sessions_replacement` | `(revoke_reason IS NOT DISTINCT FROM 'rotated') = (replaced_by_session_id IS NOT NULL) AND replaced_by_session_id IS DISTINCT FROM session_id`: only a rotated session names a replacement, and never itself |

| Index | Definition | Justification |
|---|---|---|
| `ix_sessions_user_active` | `(user_id) WHERE revoked_at IS NULL` | Revoke every session of a user on deletion, sanction or password change |
| `ix_sessions_absolute_expiry` | `(absolute_expires_at)` | Cleanup sweep |

**Not stored [proposal, DBD-36]:** IP address and user agent. **Deletion and retention:** rows are deleted by the cleanup sweep once revoked or expired [provisional]. A rotated session references its replacement without `ON DELETE SET NULL`, so the sweep deletes eligible sessions **in one statement** with a condition that is monotonic along a rotation chain (a session ended before the cutoff); a replaced session ended no later than its replacement, so a replacement is never deleted while an older session that names it remains. Any longer retention for security investigation is OD-20. All rows of a user are deleted at purge, in one statement.

### 2.5 `identity.guest_sessions`

**Purpose:** the session of a guest identity. Temporary, with expiry (G2). A guest identity has exactly one guest session while it is active; when the session ends, the guest identity is retired, unless it is promoted to a registered account (DBD-55).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `guest_session_id` | `uuid` | NO | `gen_random_uuid()` | Primary key |
| `user_id` | `bigint` | NO | — | The guest's identity row |
| `identity_kind` | `text` | NO | `'guest'` | Constant, for the composite foreign key |
| `user_status` | `text` | NO | `'active'` | Constant, for the composite foreign key [correction, DBD-63] |
| `token_hash` | `bytea` | NO | — | SHA-256 of a 32-byte random token |
| `username` | `text` | NO | — | The guest username. Format per DBD-69 (3 to 20 characters). **Not unique and not reserved** (owner decision, DBD-69). |
| `age_confirmed_at` | `timestamptz` | NO | — | AD-19 |
| `created_at` | `timestamptz` | NO | `now()` | |
| `last_used_at` | `timestamptz` | NO | `now()` | Throttled updates |
| `expires_at` | `timestamptz` | NO | — | Guest session lifetime [provisional, DBD-37] |

| Name | Definition |
|---|---|
| `pk_guest_sessions` | `PRIMARY KEY (guest_session_id)` |
| `fk_guest_sessions_user` | `(user_id, identity_kind, user_status) → identity.users(user_id, identity_kind, account_status)` (`NO ACTION`): a guest session can exist only for an **active guest** identity [correction, DBD-63] |
| `uq_guest_sessions_user` | `UNIQUE (user_id)`: one guest session per guest identity |
| `uq_guest_sessions_token_hash` | `UNIQUE (token_hash)` |
| `ck_guest_sessions_kind` | `identity_kind = 'guest'` |
| `ck_guest_sessions_user_status` | `user_status = 'active'` |
| `ck_guest_sessions_token_hash_length` | `octet_length(token_hash) = 32` |
| `ck_guest_sessions_username` | `char_length(username) BETWEEN 3 AND 20` (character set is validated in the application, DBD-69) |
| `ck_guest_sessions_expiry` | `expires_at > created_at` |

| Index | Definition | Justification |
|---|---|---|
| `ix_guest_sessions_expiry` | `(expires_at)` | Expiry sweep, which also retires the guest identity |

**Invariants [correction, DBD-63]:**

- A guest session exists only while its identity is a `guest` with `account_status = 'active'`. The foreign key enforces it: the identity cannot be set to `expired`, or promoted to `registered`, while its guest-session row exists. The row must be deleted first, in the same transaction.
- At most one guest session per identity (`uq_guest_sessions_user`). An expired guest identity never receives a new session, because a guest only moves from `active` to `expired` and never back.
- An active guest identity always has its guest session: both are created in one transaction, and the session is deleted only in the transaction that expires or promotes the identity. The expiry sweep retires any active guest identity found without a guest session, and the reconciliation check reports it as an error.

**Not stored here:** guest preferences (enhancement and last-used matchmaking preferences). They live only in the Valkey guest session entry ([valkey-design.md §4.2](valkey-design.md#42-session)), and are lost when it expires, as the earlier design intended. **Anonymous sessions** (age confirmed, no username) have no PostgreSQL row at all. **Deletion:** the row is deleted at logout or expiry, in the same transaction that sets the guest's `users` row to `expired`. On guest-to-registered promotion (DBD-55, [data-lifecycle.md §6.2](system-design/data-lifecycle.md#62-guest-to-registered-lifecycle)), the row is deleted in the promotion transaction before the identity changes kind; the foreign key enforces that order.

### 2.6 `identity.aril_allocation_ceiling` [correction, DBD-62]

**Purpose:** the auditable high-water mark for ARIL allocation. It holds the highest counter value that may be allocated. That value is always recorded first in an append-only **ARIL ledger** kept outside this database and outside its backups, so a restored database can never fall below a value that was already issued. Single row.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `ceiling_id` | `smallint` | NO | `1` | Primary key; always 1 |
| `committed_ceiling` | `bigint` | NO | — | The highest counter value that may be allocated. Created as `10`, the reserved floor (DBD-68), so no ordinary ID can be allocated before the first ledger entry exists. |
| `ledger_entry_no` | `bigint` | NO | — | The ledger entry that recorded this ceiling, for audit |
| `block_size` | `integer` | NO | — | Extension step [provisional: 1,000] |
| `extended_at` | `timestamptz` | NO | `now()` | |
| `row_version` | `integer` | NO | `1` | |

| Name | Definition |
|---|---|
| `pk_aril_allocation_ceiling` | `PRIMARY KEY (ceiling_id)` |
| `ck_aril_allocation_ceiling_singleton` | `ceiling_id = 1` |
| `ck_aril_allocation_ceiling_range` **[provisional, OD-01]** | `committed_ceiling BETWEEN 10 AND 99999999`: never inside the reserved range |
| `ck_aril_allocation_ceiling_block` | `block_size > 0` |

**Protocol:**

1. **Allocation**, inside the identity-creation transaction: `nextval('identity.aril_counter')`, then the insert into `identity.users`. The trigger `trg_users_within_ceiling` rejects the insert if the value is above `committed_ceiling`. The transaction rolls back, the value becomes a gap (never reissued), and the request fails with a retryable error. No network call happens inside this transaction.
2. **Extension**, by a Background Worker, before headroom runs out: when `committed_ceiling` minus the last allocated value falls below half a block [provisional], the worker (a) computes `new_ceiling = committed_ceiling + block_size`, capped at the sequence maximum; (b) appends a ledger entry `{entry_no, previous_ceiling, new_ceiling, reserved_through, written_at, previous_entry_hash, entry_hash}` (`reserved_through` is always 10, DBD-68; it is hashed, and an entry with a different value or a ceiling at or below it breaks verification) and waits until the ledger confirms it is durable; (c) only then updates this row with a `row_version` compare-and-set. No database lock is held during step (b). A concurrent extender that loses the compare-and-set leaves a ledger entry that is at least as high, which is harmless.
3. **Invariant:** every allocated `user_id` ≤ `committed_ceiling` ≤ the highest ceiling in the ledger. A crash between (b) and (c) leaves the ledger ahead of the database, never behind.
4. **Ledger unavailable:** extension fails and an alert fires. Allocation continues inside the remaining headroom, then refuses (fail closed). An ARIL ID is never issued without ledger coverage.
5. **Restore:** the procedure in [data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration) sets the sequence from the highest ledger ceiling, never below 11, checks the reservation register against the ledger's reserved range, and records every source value in the audit log.
6. **Reservation check:** before each extension, the worker checks that `identity.aril_reserved_ids` holds exactly the reserved set and that the sequence minimum is at least 11. If not, it extends nothing and alerts (fail closed).

**Ledger location:** outside the database provider's failure domain and outside the database backups, append-only, writable only with the extension worker's credential. **Where it lives is part of OD-42** and must be decided before the first production identity is created. Development and test environments use a local append-only file. **Block size:** at most one block of IDs is skipped after a restore. **Deletion:** never deleted.

### 2.7 `identity.aril_reserved_ids` [owner decision, DBD-68]

**Purpose:** the register of permanently reserved ARIL IDs (owner decision, 2026-12-11). **A row reserves a number; it is not an identity.** It creates no account, grants no role and is not referenced by `identity.users`. Ten rows, created by migration.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `user_id` | `bigint` | NO | — | Primary key. The reserved counter value, 1–10 |
| `aril_id` | `text` | NO | — | `ARIL` + the zero-padded value |
| `reservation` | `text` | NO | — | `founder`, `co_founder`, `platform` or `future` |
| `designation` | `text` | NO | — | The owner's wording, for example `Founder: Aniket Raj`; `Reserved for future owner-authorized use` for 5–10 |
| `reserved_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_aril_reserved_ids` | `PRIMARY KEY (user_id)` |
| `uq_aril_reserved_ids_aril_id` | `UNIQUE (aril_id)` |
| `ck_aril_reserved_ids_range` | `user_id BETWEEN 1 AND 10` |
| `ck_aril_reserved_ids_format` | `aril_id = 'ARIL' \|\| lpad(user_id::text, 8, '0')` |
| `ck_aril_reserved_ids_reservation` | `reservation IN ('founder', 'co_founder', 'platform', 'future')` |

| Row | `aril_id` | `reservation` | `designation` |
|---|---|---|---|
| 1 | `ARIL00000001` | `founder` | Founder: Aniket Raj |
| 2 | `ARIL00000002` | `co_founder` | Co-Founder: Lakshya Singh |
| 3 | `ARIL00000003` | `co_founder` | Co-Founder: Rishi Raj |
| 4 | `ARIL00000004` | `platform` | Platform identity: Jingle Mingle |
| 5–10 | `ARIL00000005` … `ARIL00000010` | `future` | Reserved for future owner-authorized use |

**Triggers:** `trg_aril_reserved_ids_permanent` (`BEFORE UPDATE OR DELETE`) refuses deleting a row and changing `user_id` or `aril_id`; `trg_aril_reserved_ids_no_truncate` refuses `TRUNCATE`. Both apply to every role, including the schema owner. Only `designation` and `reservation` may change, and only through a reviewed, owner-authorized migration.

**Privileges:** the application and read-only roles have `SELECT` only. **Deletion:** never. **Backup and restore:** backed up with the database; the restore checks it against the ledger's reserved range (section 2.6).

---

## 3. Schema `profiles`

Owner: Profile & Preferences. **Registered identities only.** Guest profile data stays in the temporary guest session ([user-profile.md](system-design/user-profile.md) §3.1).

### 3.1 `profiles.user_profiles`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `user_id` | `bigint` | NO | — | Primary key |
| `identity_kind` | `text` | NO | `'registered'` | Constant |
| `username` | `text` | NO | — | Display username, NFC-normalized, 3 to 20 characters (DBD-69). |
| `username_normalized` | `text` | NO | — | Comparison key. Unique key (DBD-69): NFKC-normalized, locale-independent Unicode case-folded name, computed in the application [owner-confirmed 2026-12-13]. |
| `visibility_mode` | `text` | NO | — (no database default) | `online` or `invisible`. The default for new accounts is OD-14, so the application supplies it from configuration. |
| `saved_user_notifications_enabled` | `boolean` | NO | `false` | Global opt-in for saved-user online notifications. Notifications are opt-in by requirement 3.10. Granularity: OD-15. |
| `enhancement_preferences` | `jsonb` | NO | `'{}'` | Camera-enhancement settings. Contents: OD-23 [provisional]. |
| `created_at` | `timestamptz` | NO | `now()` | |
| `updated_at` | `timestamptz` | NO | `now()` | |
| `row_version` | `integer` | NO | `1` | |

| Name | Definition |
|---|---|
| `pk_user_profiles` | `PRIMARY KEY (user_id)` |
| `fk_user_profiles_user` | `(user_id, identity_kind) → identity.users(user_id, identity_kind)` |
| `ck_user_profiles_kind` | `identity_kind = 'registered'` |
| `ck_user_profiles_username` | `char_length(username) BETWEEN 3 AND 20 AND char_length(username_normalized) > 0` |
| `ck_user_profiles_visibility` | `visibility_mode IN ('online', 'invisible')` |
| `ck_user_profiles_enhancement_object` | `jsonb_typeof(enhancement_preferences) = 'object'` |

| Index | Definition | Justification |
|---|---|---|
| `uq_user_profiles_username_normalized` **[owner decision, DBD-69]** | `UNIQUE (username_normalized)` | Staff user search by username ([admin-dashboard.md](system-design/admin-dashboard.md) §3.1) and the registration collision check. Unique among registered accounts only; guests are not in this table. |

**No profile-picture column exists.** Profile pictures are not part of the current requirements, and their policy is open (OD-39). **Deletion:** deleted at purge. Hidden from others while `deletion_pending` (enforced by queries joining `identity.users`).

### 3.2 `profiles.user_attributes` [provisional, OD-04, OD-05, OD-25]

> **Phase 4 implementation note (2026-12-16): this table is deliberately NOT created.** OD-04 and OD-05 are resolved as "own gender, languages and country are not collected until matching needs them" (DBD-74). The design below is kept for Phase 6.

**Purpose:** a registered user's own attributes used for matching: gender, spoken languages and country. **Nothing is written to this table until OD-04 and OD-05 decide where these values come from.** The structure supports self-declared and derived sources without change.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `user_id` | `bigint` | NO | — | |
| `identity_kind` | `text` | NO | `'registered'` | Constant |
| `attribute_kind` | `text` | NO | — | `gender`, `language` or `country` |
| `attribute_value` | `text` | NO | — | A code from the catalogue that OD-04 (gender options), OD-05 (languages) or OD-25 (countries) defines |
| `source` | `text` | NO | — | How the value was obtained. **Allowed values are not defined** until OD-04 and OD-05 decide, so no check constraint exists yet. |
| `created_at` | `timestamptz` | NO | `now()` | |
| `updated_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_user_attributes` | `PRIMARY KEY (user_id, attribute_kind, attribute_value)` |
| `fk_user_attributes_user` | `(user_id, identity_kind) → identity.users(user_id, identity_kind)` |
| `ck_user_attributes_kind` | `identity_kind = 'registered'` |
| `ck_user_attributes_attribute_kind` | `attribute_kind IN ('gender', 'language', 'country')` |
| `ck_user_attributes_value` | `char_length(attribute_value) > 0` |
| `uq_user_attributes_single_gender` | Partial unique index `(user_id) WHERE attribute_kind = 'gender'`: at most one own gender |
| `uq_user_attributes_single_country` **[provisional, OD-05]** | Partial unique index `(user_id) WHERE attribute_kind = 'country'`: at most one country |

**Indexes:** the primary key serves "all attributes of a user". No index by value: matching reads attributes from the search snapshot and Valkey indexes, not from this table. **Sensitivity:** self-declared gender and location are sensitive personal data ([user-profile.md](system-design/user-profile.md) §9). They are never shown to other users unless OD-22 decides otherwise. **Deletion:** deleted at purge, and when the user clears a value.

### 3.3 `profiles.matchmaking_preferences`

**Purpose:** a registered user's last-used Find People preferences, used to pre-fill the form. Each live search keeps its own snapshot in `matching.match_searches`.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `user_id` | `bigint` | NO | — | Primary key |
| `identity_kind` | `text` | NO | `'registered'` | Constant |
| `gender_preference` | `text` | NO | — | `female`, `male` or `any` (requirement 3.4) |
| `languages` | `text[]` | NO | `'{}'` | Selected language codes. Catalogue: OD-05. |
| `geography_mode` | `text` | NO | — | `all`, or `continents` |
| `continents` | `text[]` | NO | `'{}'` | 1–3 continent codes when `geography_mode = 'continents'`. Continent model: OD-25. |
| `deselected_countries` | `text[]` | NO | `'{}'` | Countries deselected inside the selected continents. Country list: OD-25. |
| `updated_at` | `timestamptz` | NO | `now()` | |
| `row_version` | `integer` | NO | `1` | |

| Name | Definition |
|---|---|
| `pk_matchmaking_preferences` | `PRIMARY KEY (user_id)` |
| `fk_matchmaking_preferences_user` | `(user_id, identity_kind) → identity.users(user_id, identity_kind)` |
| `ck_matchmaking_preferences_kind` | `identity_kind = 'registered'` |
| `ck_matchmaking_preferences_gender` | `gender_preference IN ('female', 'male', 'any')` |
| `ck_matchmaking_preferences_geography` | `(geography_mode = 'all' AND cardinality(continents) = 0 AND cardinality(deselected_countries) = 0) OR (geography_mode = 'continents' AND cardinality(continents) BETWEEN 1 AND 3)` |
| `ck_matchmaking_preferences_no_nulls` | `array_position(languages, NULL) IS NULL AND array_position(continents, NULL) IS NULL AND array_position(deselected_countries, NULL) IS NULL` |

**Not stored here:** matching weights and gender targets (60/40, 50/50). They are configuration (OD-06), not user data. **Indexes:** primary key only. **Deletion:** deleted at purge.

### 3.4 `profiles.user_keywords`

**Purpose:** a registered user's saved custom keywords, used to pre-fill Find People.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `user_id` | `bigint` | NO | — | |
| `identity_kind` | `text` | NO | `'registered'` | Constant |
| `keyword_normalized` | `text` | NO | — | Normalization rule: OD-32 [provisional] |
| `keyword_display` | `text` | NO | — | As the user typed it |
| `created_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_user_keywords` | `PRIMARY KEY (user_id, keyword_normalized)`: no duplicate keyword per user |
| `fk_user_keywords_user` | `(user_id, identity_kind) → identity.users(user_id, identity_kind)` |
| `ck_user_keywords_kind` | `identity_kind = 'registered'` |
| `ck_user_keywords_value` | `char_length(keyword_normalized) > 0 AND char_length(keyword_display) > 0` |

**Limits:** the maximum count and length per user are OD-32 and are enforced by the application. **Indexes:** primary key only. No index by keyword, because keyword matching uses the Valkey queue indexes built from live searches. **Deletion:** deleted at purge or removal.

---

## 4. Schema `social`

Owners: Social Graph (`saved_users`, `blocked_users`) and Connection Requests (`connection_requests`, `connection_request_events`).

### 4.0 `social.block_set_versions` (added in Phase 4, DBD-77)

`(user_id bigint PRIMARY KEY → identity.users, version bigint NOT NULL DEFAULT 0)`. Every block or unblock increments the version of both users in the same transaction; the Valkey block-set cache stores the version and is replaced only by a higher one.

> **Phase 4 notes:** `moderation.user_sanctions` is created without the foreign keys to `moderation.reports` and `administration.admin_users` (those tables arrive in Phase 8). Migration 0010 widens `ck_outbox_events_type` to 17 event types (adds `profile.updated`, `visibility.changed`).

> **Phase 6 notes (migration 0011):** creates `matching.match_searches`, `matching.matches`, `matching.match_reservations`, `matching.match_events`, `social.connection_requests` and `social.connection_request_events` as designed in sections 4.3 and 4.4 and 5, with the deferred mutual foreign keys (a reservation's peer reservation exists, checked at commit), `uq_match_reservations_user` (a user holds at most one reservation), and the partial unique index on one pending request per unordered pair. The outbox event-type constraint is unchanged. Grants: `jingle_application` read/write, `jingle_readonly` read. Verified: the migration applies to an empty database and a second run applies nothing.

> **Closure notes (migration 0012):** adds the owning tab of a participation (OD-17): nullable `owner_page text` (at most 64 characters) and `owner_session uuid` on `matching.match_searches` and `matching.match_reservations`, and `requester_page` and `requester_session` on `social.connection_requests`. NULL means no owner is recorded. They are live state and are removed with their row (a resolved connection request keeps them until it is purged).

> **Phase 8 notes (migration 0014):** creates the `administration` tables of section 7 and `moderation.user_reports`, `report_reviews` and `moderation_events` of section 6, and adds the foreign keys that 0009 left open. One addition to the design: `administration.admin_users.totp_secret_sealed` (`bytea`, the staff TOTP secret encrypted with `ADMIN_SECRET_KEY`) and `totp_last_step` (`bigint`, so a code cannot be used twice); interim until OD-18 decides staff sign-in.

> **Owner-decision notes (migration 0015, 2026-12-22):** adds `moderation.report_reviews.underage_finding` (`credible` or `not_established`, nullable; OD-12); creates `administration.metrics_hourly (hour, metric, value)`, primary key `(hour, metric)`, counts only and no identifier of any kind (OD-29); adds `ix_connection_requests_resolved` for the 90-day cleanup; replaces `administration.refuse_audit_change()` so that a `DELETE` is allowed only for an entry older than 2 years and every `UPDATE` and `TRUNCATE` stays refused, for every role (OD-20); creates `administration.purge_expired_audit(batch)` and `moderation.purge_expired_moderation(batch)`, `SECURITY DEFINER` with a fixed `search_path`, executable by `jingle_application` only, batch 1 to 10000. The application role still has no `DELETE` privilege on audit, report, review, event or sanction tables. Migration `0014` is unchanged.

> **Owner-decision notes (migration 0016, 2026-12-22):** `moderation.user_reports.reporter_user_id` becomes nullable and `reporter_anonymized_at` is added with `ck_user_reports_reporter_anonymized` (OD-19: a purged reporter is no longer named; the not-self check still holds). Creates `administration.departments (department_id, code, name, created_at, created_by_admin_id)` with the ten departments named by the owner, and `administration.staff_departments (admin_id, department_id, assigned_by_admin_id, assigned_at)`: organisation labels and default dashboard focus, **never read by an authorization check** (OD-18). Migrations `0014` and `0015` are unchanged.

### 4.1 `social.saved_users`

**Purpose:** permanent saved relationships. **Registered users only, on both sides** (owner decision; [saved-and-recent-users.md](system-design/saved-and-recent-users.md) §8).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `saved_user_entry_id` | `bigint` | NO | identity | Primary key |
| `public_ref` | `uuid` | NO | `gen_random_uuid()` | The saved-entry reference given to the owner (AD-04) |
| `owner_user_id` | `bigint` | NO | — | The user who saved |
| `owner_kind` | `text` | NO | `'registered'` | Constant |
| `saved_user_id` | `bigint` | NO | — | The user who was saved |
| `saved_kind` | `text` | NO | `'registered'` | Constant: guests cannot be saved permanently |
| `notify_online` | `boolean` | NO | `false` | Per-entry online-notification opt-in |
| `created_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_saved_users` | `PRIMARY KEY (saved_user_entry_id)` |
| `uq_saved_users_public_ref` | `UNIQUE (public_ref)` |
| `uq_saved_users_pair` | `UNIQUE (owner_user_id, saved_user_id)`: makes `SaveUser` idempotent; also serves "list my saved users" |
| `fk_saved_users_owner` | `(owner_user_id, owner_kind) → identity.users(user_id, identity_kind)` |
| `fk_saved_users_saved` | `(saved_user_id, saved_kind) → identity.users(user_id, identity_kind)` |
| `ck_saved_users_kinds` | `owner_kind = 'registered' AND saved_kind = 'registered'` |
| `ck_saved_users_not_self` | `owner_user_id <> saved_user_id` |

| Index | Definition | Justification |
|---|---|---|
| `ix_saved_users_saved_user` | `(saved_user_id)` | Watcher fan-out ("who saved X and opted in") and purge of relationships in both directions |

**Block suspension is computed, not stored:** while a block exists in either direction, queries exclude the relationship by joining `blocked_users`. No flag can drift out of step with the block. Whether unblocking restores the relationship is OD-14; with this design it reappears unless OD-14 decides it must be deleted. **Deletion:** deleted on removal, and in both directions when either user is purged. Hidden while either account is `deletion_pending`.

### 4.2 `social.blocked_users`

**Purpose:** permanent blocks. **The blocker must be registered** (guests cannot block permanently). The blocked identity may be a guest (blocks target the ARIL ID, [reporting-and-moderation.md](system-design/reporting-and-moderation.md) §6.2).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `block_id` | `bigint` | NO | identity | Primary key |
| `public_ref` | `uuid` | NO | `gen_random_uuid()` | The blocked-entry reference given to the blocker |
| `blocker_user_id` | `bigint` | NO | — | |
| `blocker_kind` | `text` | NO | `'registered'` | Constant |
| `blocked_user_id` | `bigint` | NO | — | Guest or registered |
| `created_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_blocked_users` | `PRIMARY KEY (block_id)` |
| `uq_blocked_users_public_ref` | `UNIQUE (public_ref)` |
| `uq_blocked_users_pair` | `UNIQUE (blocker_user_id, blocked_user_id)`: idempotent; also serves "list my blocked users" and the "does A block B" check |
| `fk_blocked_users_blocker` | `(blocker_user_id, blocker_kind) → identity.users(user_id, identity_kind)` |
| `fk_blocked_users_blocked` | `(blocked_user_id) → identity.users(user_id)` |
| `ck_blocked_users_kind` | `blocker_kind = 'registered'` |
| `ck_blocked_users_not_self` | `blocker_user_id <> blocked_user_id` |

| Index | Definition | Justification |
|---|---|---|
| `ix_blocked_users_blocked` | `(blocked_user_id, blocker_user_id)` | The reverse-direction check ("does B block A") in the reservation and request transactions, the block-set cache build, and purge |

**Concurrency:** creating or removing a block takes the participation locks of both users, so it serializes with reservations (AD-08, AD-17). **Deletion:** deleted on unblock. At purge, the user's blocks and blocks against the user are deleted [provisional, OD-19]. When a guest identity expires without promotion, blocks against it are deleted, because the ID can never return.

### 4.3 `social.connection_requests`

**Purpose:** reconnection requests between registered users, which need the recipient's acceptance, expire, and are rate-limited.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `request_id` | `bigint` | NO | identity | Primary key |
| `public_ref` | `uuid` | NO | `gen_random_uuid()` | The request reference (AD-04) |
| `requester_user_id` | `bigint` | NO | — | |
| `requester_kind` | `text` | NO | `'registered'` | Constant [provisional, OD-16 may widen scope] |
| `recipient_user_id` | `bigint` | NO | — | |
| `recipient_kind` | `text` | NO | `'registered'` | Constant [provisional, OD-16] |
| `pair_low_user_id` | `bigint` | NO | generated: `LEAST(requester_user_id, recipient_user_id)` | Stored generated column |
| `pair_high_user_id` | `bigint` | NO | generated: `GREATEST(requester_user_id, recipient_user_id)` | Stored generated column |
| `status` | `text` | NO | `'pending'` | `pending`, `accepted`, `declined`, `cancelled`, `expired`, `failed` |
| `created_at` | `timestamptz` | NO | `now()` | |
| `expires_at` | `timestamptz` | NO | — | Lifetime: OD-16 [provisional] |
| `resolved_at` | `timestamptz` | YES | — | |
| `row_version` | `integer` | NO | `1` | |

| Name | Definition |
|---|---|
| `pk_connection_requests` | `PRIMARY KEY (request_id)` |
| `uq_connection_requests_public_ref` | `UNIQUE (public_ref)` |
| `fk_connection_requests_requester` | `(requester_user_id, requester_kind) → identity.users(user_id, identity_kind)` |
| `fk_connection_requests_recipient` | `(recipient_user_id, recipient_kind) → identity.users(user_id, identity_kind)` |
| `ck_connection_requests_kinds` | `requester_kind = 'registered' AND recipient_kind = 'registered'` |
| `ck_connection_requests_not_self` | `requester_user_id <> recipient_user_id` |
| `ck_connection_requests_status` | `status IN ('pending', 'accepted', 'declined', 'cancelled', 'expired', 'failed')` |
| `ck_connection_requests_resolution` | `(status = 'pending') = (resolved_at IS NULL)` |
| `ck_connection_requests_expiry` | `expires_at > created_at` |
| `uq_connection_requests_pending_pair` | Partial unique index `(pair_low_user_id, pair_high_user_id) WHERE status = 'pending'`: **at most one pending request per unordered pair** (AD-18). A reverse request finds and returns the existing one. |

| Index | Definition | Justification |
|---|---|---|
| `ix_connection_requests_recipient_pending` | `(recipient_user_id, created_at) WHERE status = 'pending'` | Incoming requests list |
| `ix_connection_requests_requester` | `(requester_user_id, created_at)` | Outgoing list, per-requester abuse review, purge |
| `ix_connection_requests_pending_expiry` | `(expires_at) WHERE status = 'pending'` | Expiry sweep |

**Acceptance** is a conditional update inside the reservation transaction: `status = 'pending' AND expires_at > now() AND recipient_user_id = $viewer`. If no row matches, acceptance fails and no reservation is made. **Rate limits** (per requester, per pair, cooldown after decline) live in Valkey ([valkey-design.md §4.8](valkey-design.md#48-rate_limit)). **Deletion and retention:** resolved requests are deleted after a retention period [provisional, OD-20; DBD-46]. All requests of a user are deleted at purge. Pending requests are cancelled when a block is created or an account enters `deletion_pending`.

### 4.4 `social.connection_request_events`

**Purpose:** the lifecycle history of each request, for support, the decline cooldown and abuse review. Append-only.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `event_id` | `bigint` | NO | identity | Primary key |
| `request_id` | `bigint` | NO | — | |
| `event_type` | `text` | NO | — | `created`, `accepted`, `declined`, `cancelled`, `expired`, `failed` |
| `actor_user_id` | `bigint` | YES | — | Null when the system acted (expiry, enforcement) |
| `occurred_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_connection_request_events` | `PRIMARY KEY (event_id)` |
| `fk_connection_request_events_request` | `(request_id) → social.connection_requests(request_id) ON DELETE CASCADE` |
| `fk_connection_request_events_actor` | `(actor_user_id) → identity.users(user_id)` |
| `ck_connection_request_events_type` | `event_type IN ('created', 'accepted', 'declined', 'cancelled', 'expired', 'failed')` |

| Index | Definition | Justification |
|---|---|---|
| `ix_connection_request_events_request` | `(request_id, occurred_at)` | Read a request's history; cascade deletes |

**Deletion:** deleted together with its request.

---

## 5. Schema `matching`

Owners: Matchmaking (`match_searches`) and Call Orchestrator (`match_reservations`, `matches`, `match_events`).

**All four tables hold only live, transient state.** A row exists only while its search or match is live and is deleted when it ends. They are not history (owner decision: no call history).

**Logged, not `UNLOGGED` [correction, DBD-57].** The earlier proposal to create these tables `UNLOGGED` (DBD-31) is replaced. Provider support for unlogged tables cannot be verified while no provider is chosen (OD-41), and an unlogged design would need its own verified crash-recovery path. The tables are ordinary logged tables, with this recovery design:

- **PostgreSQL crash or restart:** committed rows survive. Every live row carries a deadline (`match_searches.liveness_deadline_at`, `matches.connect_deadline_at`, `matches.liveness_deadline_at`) that is extended only while a gateway sees the user's connection. When the runtime roles reconnect, the sweeps run at once and delete every row whose deadline has passed. Rows of users who are still connected are kept and continue. No row outlives its deadline by more than one sweep interval [provisional].
- **Valkey keys of ended calls:** removed by the call-end step, bounded by their TTLs, and deleted by the reconciliation sweep when no `matches` row exists ([valkey-design.md §8](valkey-design.md#8-chat-and-call-cleanup)).
- **Write-ahead log and backups:** live rows pass through the WAL. Logical backups **exclude the data of the `matching` schema** (`pg_dump --exclude-table-data`, [verify]), so a restored database starts with no live state. A provider snapshot or point-in-time backup that cannot exclude a schema would hold the searches and calls that were live at that moment until the snapshot expires. Whether that is acceptable is part of **OD-42**; it needs the owner's decision before such a backup method is chosen.

No permanent table references these tables.

Participant state is derived from these rows ([database-design.md §8.1](database-design.md#81-participant-state-is-derived-from-postgresql-rows)).

### 5.1 `matching.match_searches`

**Purpose:** one live matchmaking search per user (the authoritative queue entry). Guests and registered users.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `search_id` | `uuid` | NO | `gen_random_uuid()` | Primary key |
| `user_id` | `bigint` | NO | — | |
| `row_version` | `integer` | NO | `1` | The "entry version" used for compare-and-set by workers |
| `relaxation_stage` | `text` | NO | `'preferred'` | `preferred` (first 45 seconds), `relaxed`. More stages: OD-06. |
| `preferences` | `jsonb` | NO | — | Snapshot of this search: keywords, gender preference, languages, geographic selection, and own attributes where OD-04 and OD-05 provide them. Used to rebuild Valkey indexes after a Valkey loss. |
| `enqueued_at` | `timestamptz` | NO | `now()` | Start of the 45-second window and fairness order |
| `stage_changed_at` | `timestamptz` | NO | `now()` | |
| `liveness_deadline_at` | `timestamptz` | NO | — | Extended while the user's connection is alive; the backstop for disconnects |

| Name | Definition |
|---|---|
| `pk_match_searches` | `PRIMARY KEY (search_id)` |
| `uq_match_searches_user` | `UNIQUE (user_id)`: **one active search per user** |
| `fk_match_searches_user` | `(user_id) → identity.users(user_id)` |
| `ck_match_searches_stage` | `relaxation_stage IN ('preferred', 'relaxed')` [provisional, OD-06] |
| `ck_match_searches_preferences_object` | `jsonb_typeof(preferences) = 'object'` |

| Index | Definition | Justification |
|---|---|---|
| `ix_match_searches_enqueued` | `(enqueued_at)` | Oldest-first processing and rebuilding the Valkey indexes |
| `ix_match_searches_liveness` | `(liveness_deadline_at)` | Sweep of abandoned searches |

**Deletion:** deleted when the search is reserved, cancelled, times out (OD-06), loses its connection beyond the grace period, or is removed by enforcement (block, sanction, deletion).

### 5.2 `matching.matches`

**Purpose:** one live match (the call), from reservation to the end of the call. The `match_id` is the call ID: random, non-enumerable, delivered only to the two participants ([video-call.md](system-design/video-call.md) §8).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `match_id` | `uuid` | NO | `gen_random_uuid()` | Primary key |
| `origin` | `text` | NO | — | `matchmaking` or `connection_request` |
| `low_user_id` | `bigint` | NO | — | The participant with the lower `user_id` [correction, DBD-56] |
| `high_user_id` | `bigint` | NO | — | The participant with the higher `user_id` |
| `state` | `text` | NO | `'connecting'` | `connecting`, `active`. There is no `ended` state: ending deletes the row. |
| `created_at` | `timestamptz` | NO | `now()` | |
| `connect_deadline_at` | `timestamptz` | NO | — | Connection-establishment timeout [provisional value] |
| `activated_at` | `timestamptz` | YES | — | When both participants reported connected |
| `liveness_deadline_at` | `timestamptz` | NO | — | Extended [provisional: every 30 s] while at least one participant holds a live connection. The backstop that ends calls whose participants vanished, including after a PostgreSQL restart or during a Valkey outage [correction, DBD-57]. |
| `row_version` | `integer` | NO | `1` | |

| Name | Definition |
|---|---|
| `pk_matches` | `PRIMARY KEY (match_id)` |
| `ck_matches_origin` | `origin IN ('matchmaking', 'connection_request')` |
| `ck_matches_state` | `state IN ('connecting', 'active')` |
| `ck_matches_activation` | `(state = 'active') = (activated_at IS NOT NULL)` |
| `ck_matches_deadline` | `connect_deadline_at > created_at` |
| `ck_matches_pair` | `low_user_id < high_user_id`: two different users, in a fixed order |
| `uq_matches_participants` | `UNIQUE (match_id, low_user_id, high_user_id)`: target of the reservations' pair foreign key |
| `fk_matches_low_user` | `(low_user_id) → identity.users(user_id)` |
| `fk_matches_high_user` | `(high_user_id) → identity.users(user_id)` |
| `fk_matches_reservation` | `(match_id, low_user_id, high_user_id) → matching.match_reservations(match_id, user_id, peer_user_id) DEFERRABLE INITIALLY DEFERRED`: the lower participant's reservation must exist at commit, so a match never commits without its participants [correction, DBD-56] |

| Index | Definition | Justification |
|---|---|---|
| `ix_matches_connecting_deadline` | `(connect_deadline_at) WHERE state = 'connecting'` | Connect-timeout sweep |
| `ix_matches_liveness` | `(liveness_deadline_at)` | Liveness sweep, including the sweep right after a restart |

**Not stored:** no end reason, duration, quality statistics or chat. **Deletion:** the row is deleted when the call ends for any reason. Its reservations and events cascade.

### 5.3 `matching.match_reservations`

**Purpose:** the two participants of a match. A row is the user's reservation (`RESERVED`, then `IN_CALL`). **Unique per user, so one reservation or match per user (AD-06).**

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `match_id` | `uuid` | NO | — | |
| `user_id` | `bigint` | NO | — | This participant |
| `peer_user_id` | `bigint` | NO | — | The other participant |
| `pair_low_user_id` | `bigint` | NO | generated | `GENERATED ALWAYS AS (least(user_id, peer_user_id)) STORED` [correction, DBD-56] |
| `pair_high_user_id` | `bigint` | NO | generated | `GENERATED ALWAYS AS (greatest(user_id, peer_user_id)) STORED` |
| `participant_ref` | `uuid` | NO | `gen_random_uuid()` | The call-participant reference given to **this** participant to refer to the peer (report, block). AD-04. |
| `reserved_at` | `timestamptz` | NO | `now()` | |
| `connected_at` | `timestamptz` | YES | — | This participant reported the media connection established |

| Name | Definition |
|---|---|
| `pk_match_reservations` | `PRIMARY KEY (match_id, user_id)` |
| `uq_match_reservations_user` | `UNIQUE (user_id)`: **one active reservation or match per user.** It also prevents the same user from appearing twice in one match. |
| `uq_match_reservations_peer` | `UNIQUE (match_id, peer_user_id)`: each participant is the peer of exactly one row |
| `uq_match_reservations_participant_ref` | `UNIQUE (participant_ref)` |
| `uq_match_reservations_pair_row` | `UNIQUE (match_id, user_id, peer_user_id)`: target of the mutual foreign key and of the match's participant foreign key |
| `fk_match_reservations_match` | `(match_id, pair_low_user_id, pair_high_user_id) → matching.matches(match_id, low_user_id, high_user_id) ON DELETE CASCADE`: the row's two users must be **exactly the match's two participants** [correction, DBD-56; verify that stored generated columns may be referencing columns with `ON DELETE CASCADE`] |
| `fk_match_reservations_user` | `(user_id) → identity.users(user_id)` |
| `fk_match_reservations_peer_user` | `(peer_user_id) → identity.users(user_id)` |
| `fk_match_reservations_mutual` | `(match_id, peer_user_id, user_id) → matching.match_reservations(match_id, user_id, peer_user_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED`: the peer's own row, naming this user back, must exist at commit |
| `ck_match_reservations_no_self` | `user_id <> peer_user_id`: **no self-matching** |

**Exactly two participants [correction, DBD-56].** The earlier constraints (a unique peer per match plus a deferred peer-row key) still allowed a cycle of three rows in one match: A→B, B→C, C→A. The corrected constraints make anything other than one mutual pair impossible at commit:

1. Every row's unordered pair `{user_id, peer_user_id}` must equal the match's `{low_user_id, high_user_id}` (`fk_match_reservations_match`), and the match's two users differ (section 5.2). So each row is either (low → high) or (high → low).
2. `uq_match_reservations_user` allows each user only one row. So a match has at most those two rows.
3. `fk_match_reservations_mutual` requires the reverse of every row, and the match's own deferred key requires the lower participant's row (section 5.2). So both rows exist.

A three-row cycle fails rule 1, because its third user is not in the match's pair. A match with one row, or with none, fails rule 3 at commit. **Indexes:** the primary key and unique constraints cover every lookup (by user, by match, by reference). **Deletion:** cascades from `matches`.

### 5.4 `matching.match_events`

**Purpose:** an ordered transition log of one **live** match, used for idempotent handling of repeated client events (for example a retried `call.connected`) and for diagnosing a match while it is live. It is not call history: it is deleted with the match.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `event_id` | `bigint` | NO | identity | Primary key |
| `match_id` | `uuid` | NO | — | |
| `user_id` | `bigint` | YES | — | The participant who caused the event, if any |
| `event_type` | `text` | NO | — | `reserved`, `participant_connected`, `activated` |
| `idempotency_key` | `text` | YES | — | Client- or worker-supplied key of the triggering message |
| `occurred_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_match_events` | `PRIMARY KEY (event_id)` |
| `fk_match_events_match` | `(match_id) → matching.matches(match_id) ON DELETE CASCADE` |
| `fk_match_events_participant` | `(match_id, user_id) → matching.match_reservations(match_id, user_id) ON DELETE CASCADE`: the acting user must be a participant of this match [correction] |
| `ck_match_events_type` | `event_type IN ('reserved', 'participant_connected', 'activated')` |
| `uq_match_events_idempotency` | Partial unique index `(match_id, idempotency_key) WHERE idempotency_key IS NOT NULL` |

| Index | Definition | Justification |
|---|---|---|
| `ix_match_events_match` | `(match_id, event_id)` | Read a match's transitions in order; cascade deletes |

**Deletion:** cascades from `matches` at call end.

---

## 6. Schema `moderation`

Owners: Moderation (`user_reports`, `report_reviews`, `moderation_events`) and Safety Policy (`user_sanctions`). **No evidence table exists**: no automatic chat or video evidence (owner decision). Reporter-initiated evidence is OD-10 and is not designed.

### 6.1 `moderation.user_reports`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `report_id` | `bigint` | NO | identity | Primary key. Internal; not shown to reporters. |
| `reporter_user_id` | `bigint` | YES | — | Guest or registered. **NULL once the reporter's account was purged (OD-19, migration 0016)**; `ck_user_reports_reporter_anonymized` ties it to `reporter_anonymized_at` |
| `reporter_anonymized_at` | `timestamptz` | YES | — | Set when the reporter's account was purged (migration 0016) |
| `reported_user_id` | `bigint` | NO | — | Resolved on the server from a call-participant or recent-entry reference, never supplied by the client |
| `category` | `text` | NO | — | One of the eight finalized categories |
| `description` | `text` | YES | — | Optional reporter text. Maximum length [provisional]. |
| `status` | `text` | NO | `'open'` | `open`, `in_review`, `actioned`, `dismissed` |
| `priority` | `smallint` | NO | — | Derived from the category; "suspected underage user" is highest (OD-12) |
| `created_at` | `timestamptz` | NO | `now()` | |
| `updated_at` | `timestamptz` | NO | `now()` | |
| `closed_at` | `timestamptz` | YES | — | |
| `row_version` | `integer` | NO | `1` | |

| Name | Definition |
|---|---|
| `pk_user_reports` | `PRIMARY KEY (report_id)` |
| `fk_user_reports_reporter` | `(reporter_user_id) → identity.users(user_id)` |
| `fk_user_reports_reported` | `(reported_user_id) → identity.users(user_id)` |
| `uq_user_reports_id_reported` | `UNIQUE (report_id, reported_user_id)`: target of the composite foreign keys that tie sanctions and case events to the reported user [correction, DBD-66] |
| `ck_user_reports_not_self` | `reporter_user_id <> reported_user_id` |
| `ck_user_reports_category` | `category IN ('nudity_sexual_content', 'harassment_bullying', 'threats_abuse', 'suspected_underage', 'spam_advertising', 'impersonation', 'scam', 'other_inappropriate')` |
| `ck_user_reports_status` | `status IN ('open', 'in_review', 'actioned', 'dismissed')` |
| `ck_user_reports_closed` | `(status IN ('actioned', 'dismissed')) = (closed_at IS NOT NULL)` |

| Index | Definition | Justification |
|---|---|---|
| `ix_user_reports_queue` | `(priority DESC, created_at) WHERE status IN ('open', 'in_review')` | The staff review queue |
| `ix_user_reports_reported` | `(reported_user_id, created_at)` | Staff user detail; repeat-offender patterns |
| `ix_user_reports_reporter` | `(reporter_user_id, created_at)` | Report-flooding checks; staff user detail |

**Not stored:** no call ID, chat text, recording, snapshot, video frame or call-quality data. **Retention:** OD-20. Reports by or about a purged user: OD-19.

### 6.2 `moderation.report_reviews`

**Purpose:** each staff review outcome on a report. Append-only.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `review_id` | `bigint` | NO | identity | Primary key |
| `report_id` | `bigint` | NO | — | |
| `reviewer_admin_id` | `bigint` | NO | — | |
| `outcome` | `text` | NO | — | `no_action`, `sanction_applied`, `escalated`, `dismissed` |
| `sanction_id` | `bigint` | YES | — | The sanction this review applied |
| `notes` | `text` | YES | — | Internal staff notes; access-restricted (OD-18) |
| `created_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_report_reviews` | `PRIMARY KEY (review_id)` |
| `fk_report_reviews_report` | `(report_id) → moderation.user_reports(report_id) ON DELETE CASCADE` |
| `fk_report_reviews_reviewer` | `(reviewer_admin_id) → administration.admin_users(admin_id)` |
| `fk_report_reviews_sanction` | `(sanction_id, report_id) → moderation.user_sanctions(sanction_id, report_id) DEFERRABLE INITIALLY DEFERRED`: the applied sanction must have been issued **for this report** [correction, DBD-66] |
| `ck_report_reviews_outcome` | `outcome IN ('no_action', 'sanction_applied', 'escalated', 'dismissed')` |
| `ck_report_reviews_sanction` | `(outcome = 'sanction_applied') = (sanction_id IS NOT NULL)` |

| Index | Definition | Justification |
|---|---|---|
| `ix_report_reviews_report` | `(report_id, created_at)` | A report's review history; cascade deletes |

**Retention:** with its report (OD-20).

### 6.3 `moderation.user_sanctions`

**Purpose:** sanctions and restrictions, active and historical. Safety Policy owns it.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `sanction_id` | `bigint` | NO | identity | Primary key |
| `user_id` | `bigint` | NO | — | Guest or registered (guest sanctions: OD-11) |
| `sanction_type` | `text` | NO | — | `warning`, `matchmaking_restriction`, `temporary_suspension`, `permanent_ban` |
| `reason_code` | `text` | NO | — | From the sanction catalogue, a Super Admin policy decision (not yet defined) |
| `report_id` | `bigint` | YES | — | The report that led to it, if any |
| `issued_by_kind` | `text` | NO | — | `admin`, or `system` (for example an interim restriction after an underage report, if OD-12 adopts one) |
| `issued_by_admin_id` | `bigint` | YES | — | |
| `starts_at` | `timestamptz` | NO | `now()` | |
| `ends_at` | `timestamptz` | YES | — | Null for warnings and permanent bans |
| `acknowledged_at` | `timestamptz` | YES | — | When a warning was shown to the user |
| `lifted_at` | `timestamptz` | YES | — | Early lifting |
| `lifted_by_admin_id` | `bigint` | YES | — | |
| `lift_reason` | `text` | YES | — | |
| `created_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_user_sanctions` | `PRIMARY KEY (sanction_id)` |
| `fk_user_sanctions_user` | `(user_id) → identity.users(user_id)` |
| `fk_user_sanctions_report` | `(report_id, user_id) → moderation.user_reports(report_id, reported_user_id)`: a sanction based on a report is against **the reported user** [correction, DBD-66]. There is no `ON DELETE SET NULL`, because on a composite key it would also null `user_id`; the retention job clears `report_id` explicitly before deleting a report. |
| `uq_user_sanctions_id_user` | `UNIQUE (sanction_id, user_id)`: target of the case-event foreign key |
| `uq_user_sanctions_id_report` | `UNIQUE (sanction_id, report_id)`: target of the review foreign key |
| `fk_user_sanctions_issued_by` | `(issued_by_admin_id) → administration.admin_users(admin_id)` |
| `fk_user_sanctions_lifted_by` | `(lifted_by_admin_id) → administration.admin_users(admin_id)` |
| `ck_user_sanctions_type` | `sanction_type IN ('warning', 'matchmaking_restriction', 'temporary_suspension', 'permanent_ban')` |
| `ck_user_sanctions_issuer` | `issued_by_kind IN ('admin', 'system') AND (issued_by_kind = 'admin') = (issued_by_admin_id IS NOT NULL)` |
| `ck_user_sanctions_duration` | `(sanction_type IN ('matchmaking_restriction', 'temporary_suspension') AND ends_at IS NOT NULL AND ends_at > starts_at) OR (sanction_type IN ('warning', 'permanent_ban') AND ends_at IS NULL)` |
| `ck_user_sanctions_lift` | `(lifted_at IS NULL) = (lifted_by_admin_id IS NULL) AND (lifted_at IS NULL) = (lift_reason IS NULL)` |

| Index | Definition | Justification |
|---|---|---|
| `ix_user_sanctions_unlifted` | `(user_id) WHERE lifted_at IS NULL` | Login, queue admission, reservation and request checks. A sanction is in effect when it is unlifted, `starts_at <= now()`, and `ends_at` is null or in the future; time cannot be part of an index predicate, so the query applies it. |

**Concurrency:** applying or lifting a sanction takes the user's participation lock. **Retention:** history is kept (OD-20).

### 6.4 `moderation.moderation_events`

**Purpose:** the append-only timeline of a moderation case or sanction (created, status changed, reviewed, sanction applied, lifted or expired). It is the case history shown in report detail. Staff accountability is recorded separately in `administration.admin_audit_logs`, in the same transaction.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `event_id` | `bigint` | NO | identity | Primary key |
| `report_id` | `bigint` | YES | — | |
| `sanction_id` | `bigint` | YES | — | |
| `subject_user_id` | `bigint` | NO | — | The user the case is about. Equal to the report's reported user and to the sanction's user [correction, DBD-66]. |
| `event_type` | `text` | NO | — | `report_created`, `report_status_changed`, `review_recorded`, `sanction_applied`, `sanction_lifted`, `sanction_expired` |
| `actor_kind` | `text` | NO | — | `user`, `admin`, `system` |
| `actor_admin_id` | `bigint` | YES | — | |
| `details` | `jsonb` | NO | `'{}'` | Status values and reason codes only. No evidence, chat or credentials. |
| `occurred_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_moderation_events` | `PRIMARY KEY (event_id)` |
| `fk_moderation_events_report` | `(report_id, subject_user_id) → moderation.user_reports(report_id, reported_user_id)` (`RESTRICT`) |
| `fk_moderation_events_sanction` | `(sanction_id, subject_user_id) → moderation.user_sanctions(sanction_id, user_id)` (`RESTRICT`) |
| `fk_moderation_events_subject` | `(subject_user_id) → identity.users(user_id)` |
| `fk_moderation_events_actor` | `(actor_admin_id) → administration.admin_users(admin_id)` |
| `ck_moderation_events_target` | `report_id IS NOT NULL OR sanction_id IS NOT NULL` |
| `ck_moderation_events_parent_by_type` | `(event_type IN ('report_created', 'report_status_changed', 'review_recorded') AND report_id IS NOT NULL) OR (event_type IN ('sanction_applied', 'sanction_lifted', 'sanction_expired') AND sanction_id IS NOT NULL)`: each event type has the parent it describes |
| `ck_moderation_events_type` | `event_type IN ('report_created', 'report_status_changed', 'review_recorded', 'sanction_applied', 'sanction_lifted', 'sanction_expired')` |
| `ck_moderation_events_actor` | `actor_kind IN ('user', 'admin', 'system') AND (actor_kind = 'admin') = (actor_admin_id IS NOT NULL)` |
| `ck_moderation_events_details_object` | `jsonb_typeof(details) = 'object'` |

| Index | Definition | Justification |
|---|---|---|
| `ix_moderation_events_report` | `(report_id, occurred_at) WHERE report_id IS NOT NULL` | Case timeline |
| `ix_moderation_events_subject` | `(subject_user_id, occurred_at)` | A user's moderation history for staff |
| `ix_moderation_events_sanction` | `(sanction_id, occurred_at) WHERE sanction_id IS NOT NULL` | Sanction timeline; the restrict check when retention deletes a sanction |

**Parent relationships [correction, DBD-66]:** the earlier design let an event name a subject different from its report or sanction, allowed a report-type event without a report, and cascaded deletes from either parent, so deleting a sanction could silently remove part of a report's timeline. Now the composite foreign keys fix the subject, the event type fixes the required parent, and neither parent cascades. **Retention:** OD-20. The retention job deletes a case in one transaction, in this order: the case's events; `report_id` cleared on any of its sanctions that are kept; the report, whose reviews cascade.

---

## 7. Schema `administration`

Owner: Admin. Staff accounts are **separate from user accounts** [provisional, OD-18 recommends separation].

### 7.1 `administration.admin_users`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `admin_id` | `bigint` | NO | identity | Primary key |
| `login_name` | `text` | NO | — | Staff login identifier. Its form (for example an email-like name) is OD-18. |
| `login_name_normalized` | `text` | NO | — | Lowercased comparison key |
| `display_name` | `text` | NO | — | |
| `role` | `text` | NO | — | `super_admin`, `admin`. Future roles: OD-18. |
| `status` | `text` | NO | `'active'` | `active`, `disabled` |
| `password_hash` | `text` | NO | — | Argon2id [provisional, OD-18] |
| `created_at` | `timestamptz` | NO | `now()` | |
| `created_by_admin_id` | `bigint` | YES | — | Null only for bootstrap-provisioned founders (OD-18) |
| `disabled_at` | `timestamptz` | YES | — | |
| `row_version` | `integer` | NO | `1` | |

| Name | Definition |
|---|---|
| `pk_admin_users` | `PRIMARY KEY (admin_id)` |
| `uq_admin_users_login_name` | `UNIQUE (login_name_normalized)` |
| `fk_admin_users_created_by` | `(created_by_admin_id) → administration.admin_users(admin_id)` |
| `ck_admin_users_role` | `role IN ('super_admin', 'admin')` [provisional, OD-18] |
| `ck_admin_users_status` | `status IN ('active', 'disabled') AND (status = 'disabled') = (disabled_at IS NOT NULL)` |
| `ck_admin_users_password_hash` | `password_hash LIKE '$argon2id$%'` |
| `uq_admin_users_one_super_admin` **[provisional, OD-18; proposal DBD-50]** | Partial unique index `((true)) WHERE role = 'super_admin' AND status = 'active'`: at most one active Super Admin |

**Not modelled yet:** multi-factor authentication. OD-18 recommends mandatory MFA, and its storage is designed once OD-18 decides. **Staff sessions** are kept in Valkey only [proposal, DBD-38]. **No credentials or personal details of the founders appear in any document or seed**; they are provisioned as data through the bootstrap procedure (OD-18). **Deletion:** never deleted, because audit and moderation rows reference them. Disabled instead.

### 7.2 `administration.admin_permissions`

**Purpose:** permissions granted to each staff account. The role gives the default set in application configuration; this table records the explicit grants that RBAC checks.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `admin_id` | `bigint` | NO | — | |
| `permission_code` | `text` | NO | — | For example `reports.decide`. The catalogue and the Super Admin/Admin split are OD-18. |
| `granted_by_admin_id` | `bigint` | YES | — | Null only for bootstrap grants |
| `granted_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_admin_permissions` | `PRIMARY KEY (admin_id, permission_code)` |
| `fk_admin_permissions_admin` | `(admin_id) → administration.admin_users(admin_id)` |
| `fk_admin_permissions_granted_by` | `(granted_by_admin_id) → administration.admin_users(admin_id)` |
| `ck_admin_permissions_code` | `permission_code ~ '^[a-z_]+\.[a-z_]+$'` |

**Indexes:** the primary key serves the permission check. **Deletion:** a revoked permission is deleted; the audit log keeps the record of the grant and the revocation. Only the Super Admin manages staff and roles ([admin-dashboard.md](system-design/admin-dashboard.md) §3.2).

### 7.3 `administration.admin_audit_logs`

**Purpose:** the append-only record of every staff action, including denied attempts and reads of sensitive data (AD-20).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `audit_id` | `bigint` | NO | identity | Primary key |
| `occurred_at` | `timestamptz` | NO | `now()` | |
| `actor_admin_id` | `bigint` | YES | — | Null only for denied attempts without an authenticated staff identity |
| `action` | `text` | NO | — | For example `user.search`, `report.view`, `sanction.apply`, `config.update` |
| `outcome` | `text` | NO | — | `allowed`, `denied`, `failed` |
| `target_kind` | `text` | YES | — | For example `user`, `report`, `sanction`, `config`, `admin` |
| `target_id` | `text` | YES | — | Internal identifier of the target |
| `reason` | `text` | YES | — | Staff-entered reason |
| `before_state` | `jsonb` | YES | — | Minimized; never passwords, hashes, tokens or secrets |
| `after_state` | `jsonb` | YES | — | Same rules |
| `request_id` | `text` | YES | — | Correlation ID |
| `previous_hash` | `bytea` | YES | — | Tamper evidence [proposal, DBD-49]: the previous entry's hash |
| `entry_hash` | `bytea` | NO | — | Hash over this entry and `previous_hash` |

| Name | Definition |
|---|---|
| `pk_admin_audit_logs` | `PRIMARY KEY (audit_id)` |
| `fk_admin_audit_logs_actor` | `(actor_admin_id) → administration.admin_users(admin_id)` |
| `ck_admin_audit_logs_outcome` | `outcome IN ('allowed', 'denied', 'failed')` |
| `ck_admin_audit_logs_target` | `(target_kind IS NULL) = (target_id IS NULL)` |

| Index | Definition | Justification |
|---|---|---|
| `ix_admin_audit_logs_occurred` | `(occurred_at)` | Time-range listing and retention deletion |
| `ix_admin_audit_logs_actor` | `(actor_admin_id, occurred_at)` | "What did this staff member do" |
| `ix_admin_audit_logs_target` | `(target_kind, target_id, occurred_at)` | "Who touched this user or report" |

**Append-only enforcement:** the application role has only `INSERT` and `SELECT` on this table, and a trigger rejects `UPDATE` and `DELETE` from any role other than the retention role (DBD-45). Entries are chained under a transaction-scoped advisory lock so the chain stays linear. **Retention:** OD-20; deletion only by the retention role.

### 7.4 `administration.configuration_versions` [proposal, DBD-42]

**Purpose:** versioned runtime configuration (matchmaking parameters, rate limits, feature flags, keyword blocklist) with one active version per key ([admin-dashboard.md](system-design/admin-dashboard.md) §2, §10). Not in the owner's table list.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `config_version_id` | `bigint` | NO | identity | Primary key |
| `config_key` | `text` | NO | — | For example `matchmaking`, `rate_limits` |
| `version` | `integer` | NO | — | Increasing per key |
| `value` | `jsonb` | NO | — | Validated by the owning module before activation |
| `is_active` | `boolean` | NO | `false` | |
| `created_by_admin_id` | `bigint` | YES | — | Null for the initial defaults |
| `created_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_configuration_versions` | `PRIMARY KEY (config_version_id)` |
| `uq_configuration_versions_key_version` | `UNIQUE (config_key, version)` |
| `uq_configuration_versions_active` | Partial unique index `(config_key) WHERE is_active`: one active version per key |
| `fk_configuration_versions_created_by` | `(created_by_admin_id) → administration.admin_users(admin_id)` |
| `ck_configuration_versions_value_object` | `jsonb_typeof(value) = 'object'` |

**Deletion:** old versions are kept for rollback and audit (retention OD-20). The finalized product values (the 45-second window and the gender targets) are configuration defaults whose change is a product decision ([admin-dashboard.md](system-design/admin-dashboard.md) §9).

---

## 8. Schema `platform`

**[proposal, DBD-40; approved with G3]** A small infrastructure schema for the transactional outbox that AD-16 requires. Owner: the infrastructure layer (layer 0 in [backend-architecture.md](system-design/backend-architecture.md) §3.2). Every module writes its events here through the outbox adapter. The owner approved the event architecture: PostgreSQL transactional outbox with Valkey Pub/Sub for transient delivery (DBD-41).

### 8.1 `platform.outbox_events`

**Purpose:** durable **domain** events, written in the same transaction as the change they describe.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `event_id` | `bigint` | NO | identity | Primary key; per-aggregate order |
| `event_uuid` | `uuid` | NO | `gen_random_uuid()` | Stable identity for consumers and for client de-duplication |
| `aggregate_type` | `text` | NO | — | `user`, `report`, `sanction`, `config` |
| `aggregate_id` | `text` | NO | — | The aggregate's internal identifier (for `user`, the `user_id`) |
| `event_type` | `text` | NO | — | One of the durable event types below |
| `schema_version` | `smallint` | NO | `1` | Version of the payload schema of this event type |
| `payload` | `jsonb` | NO | — | Only the fields allowed for the event type (payload rules below) |
| `occurred_at` | `timestamptz` | NO | `now()` | |
| `status` | `text` | NO | `'pending'` | `pending`, `dispatched`, `dead` |
| `attempts` | `integer` | NO | `0` | Failed dispatch attempts |
| `next_attempt_at` | `timestamptz` | NO | `now()` | Earliest next attempt (backoff) |
| `claimed_by` | `text` | YES | — | Worker instance holding the claim |
| `claimed_until` | `timestamptz` | YES | — | Claim lease; an expired claim may be taken over |
| `last_error` | `text` | YES | — | Error class only, without personal data |
| `dispatched_at` | `timestamptz` | YES | — | Set when every subscribed handler has succeeded |
| `dead_at` | `timestamptz` | YES | — | Set when the event becomes dead (migration 0013) |

| Name | Definition |
|---|---|
| `pk_outbox_events` | `PRIMARY KEY (event_id)` |
| `uq_outbox_events_uuid` | `UNIQUE (event_uuid)` |
| `ck_outbox_events_aggregate_type` | `aggregate_type IN ('user', 'report', 'sanction', 'config')` |
| `ck_outbox_events_type` | `event_type IN ('identity.created', 'identity.promoted', 'session.revoked', 'saved.created', 'saved.removed', 'block.created', 'block.removed', 'report.created', 'moderation.decided', 'sanction.applied', 'sanction.lifted', 'account.deletion_requested', 'account.restored', 'account.purged', 'config.changed')`: durable domain events only [correction, DBD-59] |
| `ck_outbox_events_status` | `status IN ('pending', 'dispatched', 'dead')` |
| `ck_outbox_events_dispatched` | `(status = 'dispatched') = (dispatched_at IS NOT NULL)` |
| `ck_outbox_events_claim` | `(claimed_by IS NULL) = (claimed_until IS NULL)` |
| `ck_outbox_events_payload_object` | `jsonb_typeof(payload) = 'object'` |
| `ck_outbox_events_attempts` | `attempts >= 0` |

| Index | Definition | Justification |
|---|---|---|
| `ix_outbox_events_claimable` | `(next_attempt_at, event_id) WHERE status = 'pending'` | The dispatcher's claim query |
| `ix_outbox_events_aggregate_open` | `(aggregate_type, aggregate_id, event_id) WHERE status <> 'dispatched'` | The ordering check: is an earlier event of this aggregate still open? |
| `ix_outbox_events_dispatched_at` | `(dispatched_at) WHERE status = 'dispatched'` | Retention cleanup |
| `ix_outbox_events_dead_at` | `(dead_at) WHERE status = 'dead'` | Retention cleanup of dead events |

**Payload rules [correction, DBD-59]:**

- **Allowed:** the aggregate's identifier; the internal `user_id`s directly affected by a durable relationship (for example the blocker and the blocked user); status values; reason codes; `row_version` values.
- **Never allowed:** any call- or match-specific data (`match_id`, `search_id`, match state or timestamps, call end reasons, or anything that says two users were in a call); call-participant or recent-entry references; chat content; signaling payloads (SDP, ICE) and TURN credentials; tokens or token hashes; passwords or password hashes; email addresses; free-text report descriptions; staff notes.
- **No matching or call event uses the outbox.** `match.found`, `match.relaxed`, `call.ended`, chat and signaling are transient deliveries, published straight to Valkey Pub/Sub after the PostgreSQL commit. Their recovery comes from PostgreSQL state (client resync reads the live `matching` rows) and from deadlines, not from a durable event.
- A block during a call emits `block.created` with only the two `user_id`s. The handler that ends a call between them looks up live state in PostgreSQL itself, so the event never names the call.
- **Enforcement:** `ck_outbox_events_type` limits the event types. The outbox adapter validates each payload against a per-type allow-list of fields and rejects unknown fields. Automated tests assert that no forbidden field appears in any event type's schema.

**Dispatch, retries, ordering and failure recovery [correction, DBD-60]:**

| Topic | Rule |
|---|---|
| Delivery guarantee | **At least once** to each handler. Effects are made exactly-once by idempotency (below). |
| Claiming | A dispatcher claims a batch in a short transaction: `status = 'pending'`, `next_attempt_at <= now()`, no live claim, and **no earlier open (`pending` or `dead`) event of the same aggregate**, in `event_id` order, `FOR UPDATE SKIP LOCKED`. It sets `claimed_by` and `claimed_until` [provisional: 30 s] and commits. Several dispatchers can run at once; no advisory lock is needed. |
| Ordering | **Per aggregate only.** Writes for one aggregate take its row lock first (the participation lock for users), so its events receive increasing `event_id` values in commit order, and the claim rule never releases an event while an earlier one of the same aggregate is open. Consumers must not assume any order across aggregates. |
| Handler idempotency | A dispatcher runs each subscribed handler that has no `platform.consumed_events` row for the event. A handler with PostgreSQL effects writes its effect and its `consumed_events` row **in one transaction**, so the effect happens exactly once. A handler with Valkey or Pub/Sub effects uses only idempotent operations (deletes, set-to-value, `SET NX` keyed by `event_uuid`), then records its `consumed_events` row. Client deliveries carry `event_uuid`, and clients ignore a repeated one. |
| Success | When every handler has its `consumed_events` row: `status = 'dispatched'`, `dispatched_at = now()`, claim cleared. |
| Retry | On a handler failure: `attempts + 1`, `last_error` (error class only), claim cleared, `next_attempt_at = now() + min(base × 2^attempts, cap)` with jitter [provisional: base 1 s, cap 5 min]. Handlers that already succeeded are not repeated. |
| Poison events | After [provisional: 10] attempts the event becomes `dead` and an alert fires (Alertmanager). A dead event keeps blocking later events of the **same aggregate**, which preserves ordering; other aggregates are unaffected. An operator fixes the cause and re-queues it (`pending`, attempts reset) through an audited action. Skipping it also needs an audited action with a reason. |
| Dispatcher crash | Its claim lease expires and another dispatcher takes the event over. Handlers already recorded in `consumed_events` are skipped; idempotent Valkey effects may repeat harmlessly. |
| Wake-up | Writers publish `bus:wake:outbox` after commit, and dispatchers also poll [provisional: every 1 s], so a lost wake-up or a Valkey outage only delays dispatch. |
| Safety independence | No safety decision waits for an event. Blocks, sanctions, account state and reservations are re-read from PostgreSQL where they are enforced (AD-08). Consumers only speed up cleanup: ending calls, dropping queue entries, deleting caches. |
| Monitoring | Metrics: age of the oldest pending event, pending count, dead count, attempts. Alerts on any dead event and when the oldest pending event is older than [provisional: 1 min]. |

**Retention (owner, 2026-12-20; OD-20):** dispatched and dead events are deleted 7 days after `dispatched_at` or `dead_at`, with their `consumed_events` rows. One sweep deletes a bounded number; pending events are never deleted. Deleting a dead event gives up its effect and releases later events of the same aggregate, so a dead event must be acted on within those 7 days. Logs carry counts per event type only.

### 8.2 `platform.consumed_events`

**Purpose:** one row for each handler that has taken effect for an event.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `consumer_name` | `text` | NO | — | The handler, for example `matchmaking.purge_on_block` |
| `event_id` | `bigint` | NO | — | |
| `processed_at` | `timestamptz` | NO | `now()` | |

| Name | Definition |
|---|---|
| `pk_consumed_events` | `PRIMARY KEY (consumer_name, event_id)`: a handler takes effect once per event |
| `fk_consumed_events_event` | `(event_id) → platform.outbox_events(event_id) ON DELETE CASCADE` |

**Deletion:** cascades with the outbox event.

---

## 9. Foreign-key summary

Every foreign key in this document, for the validation in [database-decisions.md §8](database-decisions.md#9-validation-record).

| # | Constraint | From | To | On delete |
|---|---|---|---|---|
| 1 | `fk_credentials_user` | `identity.credentials(user_id, identity_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 2 | `fk_sessions_user` | `identity.sessions(user_id, identity_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 3 | `fk_sessions_replaced_by` | `identity.sessions(replaced_by_session_id, user_id)` | `identity.sessions(session_id, user_id)` | No action |
| 4 | `fk_guest_sessions_user` | `identity.guest_sessions(user_id, identity_kind, user_status)` | `identity.users(user_id, identity_kind, account_status)` | No action |
| 5 | `fk_user_profiles_user` | `profiles.user_profiles(user_id, identity_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 6 | `fk_user_attributes_user` | `profiles.user_attributes(user_id, identity_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 7 | `fk_matchmaking_preferences_user` | `profiles.matchmaking_preferences(user_id, identity_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 8 | `fk_user_keywords_user` | `profiles.user_keywords(user_id, identity_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 9 | `fk_saved_users_owner` | `social.saved_users(owner_user_id, owner_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 10 | `fk_saved_users_saved` | `social.saved_users(saved_user_id, saved_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 11 | `fk_blocked_users_blocker` | `social.blocked_users(blocker_user_id, blocker_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 12 | `fk_blocked_users_blocked` | `social.blocked_users(blocked_user_id)` | `identity.users(user_id)` | Restrict |
| 13 | `fk_connection_requests_requester` | `social.connection_requests(requester_user_id, requester_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 14 | `fk_connection_requests_recipient` | `social.connection_requests(recipient_user_id, recipient_kind)` | `identity.users(user_id, identity_kind)` | Restrict |
| 15 | `fk_connection_request_events_request` | `social.connection_request_events(request_id)` | `social.connection_requests(request_id)` | Cascade |
| 16 | `fk_connection_request_events_actor` | `social.connection_request_events(actor_user_id)` | `identity.users(user_id)` | Restrict |
| 17 | `fk_match_searches_user` | `matching.match_searches(user_id)` | `identity.users(user_id)` | Restrict |
| 18 | `fk_matches_low_user` | `matching.matches(low_user_id)` | `identity.users(user_id)` | Restrict |
| 19 | `fk_matches_high_user` | `matching.matches(high_user_id)` | `identity.users(user_id)` | Restrict |
| 20 | `fk_matches_reservation` | `matching.matches(match_id, low_user_id, high_user_id)` | `matching.match_reservations(match_id, user_id, peer_user_id)` | No action, deferred |
| 21 | `fk_match_reservations_match` | `matching.match_reservations(match_id, pair_low_user_id, pair_high_user_id)` | `matching.matches(match_id, low_user_id, high_user_id)` | Cascade |
| 22 | `fk_match_reservations_user` | `matching.match_reservations(user_id)` | `identity.users(user_id)` | Restrict |
| 23 | `fk_match_reservations_peer_user` | `matching.match_reservations(peer_user_id)` | `identity.users(user_id)` | Restrict |
| 24 | `fk_match_reservations_mutual` | `matching.match_reservations(match_id, peer_user_id, user_id)` | `matching.match_reservations(match_id, user_id, peer_user_id)` | Cascade, deferred |
| 25 | `fk_match_events_match` | `matching.match_events(match_id)` | `matching.matches(match_id)` | Cascade |
| 26 | `fk_match_events_participant` | `matching.match_events(match_id, user_id)` | `matching.match_reservations(match_id, user_id)` | Cascade |
| 27 | `fk_user_reports_reporter` | `moderation.user_reports(reporter_user_id)` | `identity.users(user_id)` | Restrict |
| 28 | `fk_user_reports_reported` | `moderation.user_reports(reported_user_id)` | `identity.users(user_id)` | Restrict |
| 29 | `fk_report_reviews_report` | `moderation.report_reviews(report_id)` | `moderation.user_reports(report_id)` | Cascade |
| 30 | `fk_report_reviews_reviewer` | `moderation.report_reviews(reviewer_admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 31 | `fk_report_reviews_sanction` | `moderation.report_reviews(sanction_id, report_id)` | `moderation.user_sanctions(sanction_id, report_id)` | No action, deferred |
| 32 | `fk_user_sanctions_user` | `moderation.user_sanctions(user_id)` | `identity.users(user_id)` | Restrict |
| 33 | `fk_user_sanctions_report` | `moderation.user_sanctions(report_id, user_id)` | `moderation.user_reports(report_id, reported_user_id)` | Restrict |
| 34 | `fk_user_sanctions_issued_by` | `moderation.user_sanctions(issued_by_admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 35 | `fk_user_sanctions_lifted_by` | `moderation.user_sanctions(lifted_by_admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 36 | `fk_moderation_events_report` | `moderation.moderation_events(report_id, subject_user_id)` | `moderation.user_reports(report_id, reported_user_id)` | Restrict |
| 37 | `fk_moderation_events_sanction` | `moderation.moderation_events(sanction_id, subject_user_id)` | `moderation.user_sanctions(sanction_id, user_id)` | Restrict |
| 38 | `fk_moderation_events_subject` | `moderation.moderation_events(subject_user_id)` | `identity.users(user_id)` | Restrict |
| 39 | `fk_moderation_events_actor` | `moderation.moderation_events(actor_admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 40 | `fk_admin_users_created_by` | `administration.admin_users(created_by_admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 41 | `fk_admin_permissions_admin` | `administration.admin_permissions(admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 42 | `fk_admin_permissions_granted_by` | `administration.admin_permissions(granted_by_admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 43 | `fk_admin_audit_logs_actor` | `administration.admin_audit_logs(actor_admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 44 | `fk_configuration_versions_created_by` | `administration.configuration_versions(created_by_admin_id)` | `administration.admin_users(admin_id)` | Restrict |
| 45 | `fk_consumed_events_event` | `platform.consumed_events(event_id)` | `platform.outbox_events(event_id)` | Cascade |

**Cross-module references [DBD-48]:** foreign keys cross a schema boundary only toward `identity.users` (the identity root that every module depends on, layer 1) and toward `administration.admin_users` for staff actor columns in `moderation`. The latter points to a higher layer (Admin, layer 5). It is accepted because it records *who acted*, not a call dependency, and it is the documented split point if Moderation is ever extracted: the constraint would then be dropped and the column kept.

**Cascade reachability:** deleting a `matching.matches` row deletes its reservations through the pair key and again through the mutual key, and its events through the match key and the participant key. All paths delete the same rows in one statement. The match's deferred key to the lower reservation needs no check because the match row itself is gone.

**No-action keys used on purpose [correction]:** `fk_sessions_replaced_by` and `fk_guest_sessions_user` force the order of operations described in sections 2.4 and 2.5. The moderation keys restrict deletion so that a case is removed only by the retention job's ordered transaction (section 6.4).

## 10. Index summary

Unique constraints and indexes, other than primary keys:

| Table | Unique | Partial unique | Non-unique |
|---|---|---|---|
| `identity.users` | `uq_users_aril_id`, `uq_users_id_kind`, `uq_users_id_kind_status` | — | `ix_users_purge_due` (partial) |
| `identity.credentials` | `uq_credentials_email_normalized` | — | — |
| `identity.sessions` | `uq_sessions_token_hash`, `uq_sessions_id_user`, `uq_sessions_replaced_by` | — | `ix_sessions_user_active` (partial), `ix_sessions_absolute_expiry` |
| `identity.guest_sessions` | `uq_guest_sessions_user`, `uq_guest_sessions_token_hash` | — | `ix_guest_sessions_expiry` |
| `identity.aril_allocation_ceiling` | — | — | — |
| `identity.aril_reserved_ids` | `uq_aril_reserved_ids_aril_id` | — | — |
| `profiles.user_profiles` | — | — | `ix_user_profiles_username_normalized` [provisional] |
| `profiles.user_attributes` | — | `uq_user_attributes_single_gender`, `uq_user_attributes_single_country` [provisional] | — |
| `profiles.matchmaking_preferences` | — | — | — |
| `profiles.user_keywords` | — | — | — |
| `social.saved_users` | `uq_saved_users_public_ref`, `uq_saved_users_pair` | — | `ix_saved_users_saved_user` |
| `social.blocked_users` | `uq_blocked_users_public_ref`, `uq_blocked_users_pair` | — | `ix_blocked_users_blocked` |
| `social.connection_requests` | `uq_connection_requests_public_ref` | `uq_connection_requests_pending_pair` | `ix_connection_requests_recipient_pending` (partial), `ix_connection_requests_requester`, `ix_connection_requests_pending_expiry` (partial) |
| `social.connection_request_events` | — | — | `ix_connection_request_events_request` |
| `matching.match_searches` | `uq_match_searches_user` | — | `ix_match_searches_enqueued`, `ix_match_searches_liveness` |
| `matching.matches` | `uq_matches_participants` | — | `ix_matches_connecting_deadline` (partial), `ix_matches_liveness` |
| `matching.match_reservations` | `uq_match_reservations_user`, `uq_match_reservations_peer`, `uq_match_reservations_participant_ref`, `uq_match_reservations_pair_row` | — | — |
| `matching.match_events` | — | `uq_match_events_idempotency` | `ix_match_events_match` |
| `moderation.user_reports` | `uq_user_reports_id_reported` | — | `ix_user_reports_queue` (partial), `ix_user_reports_reported`, `ix_user_reports_reporter` |
| `moderation.report_reviews` | — | — | `ix_report_reviews_report` |
| `moderation.user_sanctions` | `uq_user_sanctions_id_user`, `uq_user_sanctions_id_report` | — | `ix_user_sanctions_unlifted` (partial) |
| `moderation.moderation_events` | — | — | `ix_moderation_events_report` (partial), `ix_moderation_events_subject`, `ix_moderation_events_sanction` (partial) |
| `administration.admin_users` | `uq_admin_users_login_name` | `uq_admin_users_one_super_admin` [provisional] | — |
| `administration.admin_permissions` | — | — | — |
| `administration.admin_audit_logs` | — | — | `ix_admin_audit_logs_occurred`, `ix_admin_audit_logs_actor`, `ix_admin_audit_logs_target` |
| `administration.configuration_versions` | `uq_configuration_versions_key_version` | `uq_configuration_versions_active` | — |
| `platform.outbox_events` | `uq_outbox_events_uuid` | — | `ix_outbox_events_claimable` (partial), `ix_outbox_events_aggregate_open` (partial), `ix_outbox_events_dispatched_at` (partial) |
| `platform.consumed_events` | — | — | — |

Foreign-key columns not covered by an index (for example `report_reviews.reviewer_admin_id`, `user_sanctions.issued_by_admin_id`) reference `administration.admin_users`, which is a handful of rows that are never deleted, so no index is needed to make deletes or joins fast. Tables without secondary indexes are read only by primary key.

## 11. Deletion and retention summary

| Table | Removed when | Retention period |
|---|---|---|
| `identity.users` | **Never** (tombstone) | Permanent; holds no personal data |
| `identity.aril_allocation_ceiling` | **Never** | Permanent; one row |
| `identity.aril_reserved_ids` | **Never** | Permanent; ten rows (DBD-68) |
| `identity.credentials` | Purge | Until purge |
| `identity.sessions` | Revocation or expiry (sweep); purge | [provisional] short; OD-20 |
| `identity.guest_sessions` | Logout or expiry; promotion | Session lifetime |
| `profiles.*` | Purge; user removal of a value | Until purge |
| `social.saved_users` | Removal; purge of either user | Until then |
| `social.blocked_users` | Unblock; purge of either user (OD-19); expiry of an unpromoted guest | Until then |
| `social.connection_requests` and events | Retention sweep after resolution; purge | [provisional] OD-20 |
| `matching.*` | End of search or call; deadline sweeps after a restart | **Live only; never retained.** Data excluded from logical backups (section 5). |
| `moderation.user_reports`, `report_reviews`, `moderation_events` | Retention job; events first, in one transaction (section 6.4) | OD-20; OD-19 for purged users |
| `moderation.user_sanctions` | Retention job | OD-20 |
| `administration.admin_users` | Never (disabled instead) | Permanent |
| `administration.admin_permissions` | Revocation | Until revoked |
| `administration.admin_audit_logs` | Retention role only | OD-20 |
| `administration.configuration_versions` | Retention job | OD-20 |
| `platform.outbox_events`, `consumed_events` | Dispatched and dead events after `OUTBOX_RETENTION_S` (7 days; bounded Background Workers sweep, consumer records cascade) | Owner, 2026-12-20 (OD-20) |

## 12. Provisional items

| Item | Depends on |
|---|---|
| `aril_counter` maximum; `ck_users_aril_numeric` | OD-01 |
| Username carried over at guest promotion | OD-03 (promotion itself decided: DBD-55) |
| Username rules, normalization and uniqueness; `ix_user_profiles_username_normalized` | OD-03 |
| `profiles.user_attributes` contents, sources and value catalogues | OD-04, OD-05, OD-25 |
| Relaxation stages; rematch cooldown; queue timeout | OD-06 |
| Report description length; any evidence field | OD-09, OD-10 |
| Guest sanctions | OD-11 |
| Default visibility mode | OD-14 |
| Notification opt-in granularity | OD-15 |
| Request expiry, scope (guests), rate limits | OD-16 |
| Staff login form, MFA, roles, permission catalogue, one-Super-Admin rule | OD-18 |
| Email reuse during and after deletion; purge of blocks and reports | OD-19 |
| Every retention period | OD-20 |
| Email normalization | OD-21 |
| Enhancement preference contents | OD-23 |
| Keyword normalization and limits | OD-32 |
| Session lifetimes, last-used throttle, connect timeout | DBD-37 (values to be set) |
| Liveness heartbeat and sweep intervals for searches and matches | DBD-37, DBD-57 (values to be set) |
| Outbox claim lease, backoff, attempt limit, poll interval, alert thresholds | DBD-60 (values to be set) |
| ARIL ledger location; ceiling block size | OD-42; DBD-62 |
| Exclusion of `matching` data from snapshot-based backups | OD-42 |
