# Jingle Mingle — Database Design (G3)

> **Status: G3 APPROVED by the owner on 2026-12-11, subject to the mandatory review corrections, which are incorporated in this version** ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)). This document and its four companions make up the G3 database design.
>
> **Date:** 2026-12-11. **Based on:** the owner's G2 approval (2026-12-11, recorded in [techstack.md](techstack.md)) and the owner's G3 database-design review decisions and the owner's G3 approval with mandatory corrections (both 2026-12-11, recorded in [database-decisions.md](database-decisions.md)).
>
> This document does not:
> - approve G0 or G1, or close any open decision that the owner has not decided;
> - authorize implementation, schema creation, migrations, package installation or deployment;
> - start Phase 1.
>
> **Labels used in the G3 documents:**
> - **[provisional]**: a field, constraint or value that depends on an open decision (OD-xx) or that needs owner approval. It is designed so the decision can change it without restructuring.
> - **[proposal]**: a technical choice proposed by the G3 design and **approved by the owner with G3**. Each one is listed in [database-decisions.md §5](database-decisions.md#5-approved-proposals).
> - **[correction]**: a change made by the mandatory G3 review corrections ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)).
> - **[verify]**: a fact about third-party software or a hosting provider that was not checked against current official sources. It must be checked before the phase that depends on it.
> - **[estimate]**: a sizing figure that is a planning assumption, not a measurement.

## The G3 document set

| Document | Contents |
|---|---|
| **database-design.md** (this document) | Overall architecture, store responsibilities, schemas, ownership, consistency, ER diagrams, transaction boundaries, concurrency, pooling, rationale |
| [postgresql-schema.md](postgresql-schema.md) | Every proposed table: columns, types, keys, constraints, indexes, relationships, deletion and retention |
| [valkey-design.md](valkey-design.md) | Key namespaces, formats, data structures, TTLs, atomic operations, cleanup, restart and recovery |
| [system-design/data-lifecycle.md](system-design/data-lifecycle.md) | Account creation, guest-to-registered, deletion and 30-day recovery, ARIL retirement, retention, cleanup, backup and restoration, privacy guarantees |
| [database-decisions.md](database-decisions.md) | Owner decisions, derived decisions and corrections, approved proposals, rejected or replaced proposals, open questions linked to OD numbers, conflicts and consequences |

The earlier roadmap and documents call the G3 output `database.md`. That single file was never created. **This five-document set replaces it**, and the references were updated (see [database-decisions.md §7](database-decisions.md#8-conflicts-found-and-how-they-were-reconciled)).

## Contents

1. [Purpose and scope](#1-purpose-and-scope)
2. [Store responsibilities](#2-store-responsibilities)
3. [Logical schemas and module ownership](#3-logical-schemas-and-module-ownership)
4. [Data ownership and consistency rules](#4-data-ownership-and-consistency-rules)
5. [Entity relationship diagrams](#5-entity-relationship-diagrams)
6. [Transaction boundaries](#6-transaction-boundaries)
7. [Concurrency control](#7-concurrency-control)
8. [Matchmaking reservation design](#8-matchmaking-reservation-design)
9. [Communication privacy: transient and permanent data](#9-communication-privacy-transient-and-permanent-data)
10. [Transactional outbox and event delivery](#10-transactional-outbox-and-event-delivery)
11. [Multiple application instances](#11-multiple-application-instances)
12. [Connection pooling and the free-tier deployment model](#12-connection-pooling-and-the-free-tier-deployment-model)
13. [Capacity for the initial target](#13-capacity-for-the-initial-target)
14. [Database access control](#14-database-access-control)
15. [Backup and recovery requirements](#15-backup-and-recovery-requirements)
16. [Design rationale and rejected alternatives](#16-design-rationale-and-rejected-alternatives)
17. [Open decisions affecting the database](#17-open-decisions-affecting-the-database)
18. [Approval status](#18-approval-status)

---

## 1. Purpose and scope

This design realizes the logical three-tier state model (AD-03) with the two technologies the owner approved at G2:

- **PostgreSQL** is the permanent system of record and is authoritative for correctness.
- **Valkey** holds temporary, performance-oriented state. It is never the permanent source of truth.
- **Client memory** holds page-session data such as the Recent Users list and the chat transcript (AD-15).

It covers every data item in the inventory of [system-design/data-lifecycle.md](system-design/data-lifecycle.md) §3.1. It preserves the modular monolith (AD-01), the layered module dependencies (AD-02), and the responsibilities of the three runtime roles: HTTP API, Realtime Gateway and Background Workers.

**Out of scope:** SQL migrations, migration tooling, physical storage parameters and provider selection. The EdgeFlow service registry is also out of scope. It stays in its own separate database with its own least-privilege user ([techstack.md](techstack.md) §5A), and nothing in this design reads or writes it.

## 2. Store responsibilities

| Store | Holds | Authoritative for | Survives a restart | Backed up |
|---|---|---|---|---|
| PostgreSQL, **logged** tables | Identities and ARIL allocation, credentials, sessions, profiles, preferences, saved users, blocks, connection requests, reports, sanctions, staff accounts, permissions, audit log, configuration, outbox | All durable records, eligibility (account state, blocks, sanctions) and ARIL uniqueness | Yes | Yes |
| PostgreSQL, **transient matching** tables (logged [correction, DBD-57]) | Live searches, live reservations, live matches and their transition log | Reservation correctness: one search, reservation or match per user; exactly two participants per match | Yes; rows past their deadlines are swept right after a restart | Data excluded from logical backups (snapshot methods: OD-42) |
| Valkey | Presence leases, session caches, anonymous sessions, connection registry, candidate queues and indexes, reservation hints, active-call routing caches, chat sequencing and undelivered messages, rate limits, notification de-duplication | Nothing permanent. It owns short-lived real-time state whose loss is recoverable ([valkey-design.md §9](valkey-design.md#9-restart-and-recovery)). | Not required (persistence off [proposal]) | No |
| Client memory | Recent Users list, chat transcript, call UI state | Nothing on the server | No | No |
| Operational logs and metrics | Counters, histograms, structured events without message text, credentials, tokens or signaling payloads | Nothing | Per tooling | Per OD-20 |

The governing rules:

1. **PostgreSQL decides; Valkey accelerates.** Any decision that affects correctness or safety (who may be matched, who is blocked or sanctioned, whether an account is active, whether a user already holds a reservation) is taken inside a PostgreSQL transaction. Valkey may pre-filter candidates or answer fast "probably busy" checks, but a Valkey answer never authorizes a reservation, a login or a block bypass.
2. **Valkey never holds the only copy of permanent data.** Everything in Valkey is a cache of PostgreSQL, or real-time state that may be lost and rebuilt.
3. **No permanent communication data exists anywhere** (section 9).

## 3. Logical schemas and module ownership

One PostgreSQL database contains the owner-approved logical schemas. Each table has exactly **one owning module**. Only that module writes it. Other modules read through the owner's interface or by subscribing to its events (AD-02). The one exception is the shared lock protocol in section 7, which reads rows in `identity.users`.

| Schema | Status | Owning modules ([backend-architecture.md](system-design/backend-architecture.md) §3.3) | Tables |
|---|---|---|---|
| `identity` | Owner-approved | Identity & Access; Account Lifecycle (account state columns) | `users`, `credentials`, `sessions`, `guest_sessions`, **[correction]** `aril_allocation_ceiling`, **[owner decision, DBD-68]** `aril_reserved_ids`; sequence `aril_counter` (starts at 11) |
| `profiles` | Owner-approved | Profile & Preferences | `user_profiles`, `user_attributes`, `matchmaking_preferences`, `user_keywords` |
| `social` | Owner-approved | Social Graph (saved users, blocks); Connection Requests (requests) | `saved_users`, `blocked_users`, `connection_requests`, `connection_request_events` |
| `matching` | Owner-approved | Matchmaking (`match_searches`); Call Orchestrator (`match_reservations`, `matches`, `match_events`) | `match_searches`, `match_reservations`, `matches`, `match_events` |
| `moderation` | Owner-approved | Moderation (reports, reviews, events); Safety Policy (sanctions) | `user_reports`, `report_reviews`, `user_sanctions`, `moderation_events` |
| `administration` | Owner-approved | Admin | `admin_users`, `admin_permissions`, `admin_audit_logs`; **[proposal]** `configuration_versions` |
| `platform` | **[proposal]**, approved with G3 (DBD-40) | Infrastructure layer (outbox dispatcher) | `outbox_events`, `consumed_events` |

**Table count:** 23 owner-listed tables in six schemas, plus 3 approved proposals (`administration.configuration_versions`, `platform.outbox_events`, `platform.consumed_events`) 1 table added by the mandatory corrections (`identity.aril_allocation_ceiling`, DBD-62) and 1 table added by the owner's ARIL reservation decision (`identity.aril_reserved_ids`, DBD-68, 2026-12-11): **28 tables in seven schemas**. There is also one sequence (`identity.aril_counter`). There is **no `communication` schema** and no permanent call or chat table (owner decision).

Why the additions exist:

- **Outbox (`platform`):** AD-16 requires a transactional outbox, and the owner asked for it to be included if the architecture requires it. The architecture does. One shared outbox in a small infrastructure schema keeps one dispatcher and one ordering rule. The alternative, one outbox table per schema, is listed in [database-decisions.md](database-decisions.md) DBD-40.
- **Configuration versions:** the Admin module owns versioned, audited runtime configuration that modules reload without a redeploy ([admin-dashboard.md](system-design/admin-dashboard.md) §2, §10). No owner-listed table holds it.
- **ARIL allocation ceiling:** the owner required an auditable high-water-mark restoration procedure for ARIL IDs instead of an estimate. The ceiling row lets the database refuse any ID that the external ARIL ledger has not recorded ([postgresql-schema.md §2](postgresql-schema.md#2-schema-identity)).
- **ARIL reservation register:** the owner permanently reserved `ARIL00000001` … `ARIL00000010` (DBD-68). The register holds those reservations in the database next to the counter, which starts at 11, so the restore procedure and the ceiling worker can check them against the external ledger.

## 4. Data ownership and consistency rules

These rules replace the abstract rules of the earlier data-lifecycle document with the concrete PostgreSQL and Valkey split.

1. **Single writer per table.** Each table is written only by its owning module. Cross-module needs go through the owner's interface or events.
2. **One unit of work per command.** A command that changes several modules' tables (for example, accepting a connection request) runs in one PostgreSQL transaction opened by the adapter (HTTP handler, gateway handler or worker). The adapter calls each module in that transaction, in dependency order. Modules never open nested transactions.
3. **Outbox with every durable change that others react to.** The change and its event row are committed together (AD-16, section 10).
4. **Valkey writes come after the PostgreSQL commit.** Cache updates, queue-index updates and deliveries are applied after commit. They are idempotent, and a later step (outbox consumer, sweep or cache miss) repairs them if they fail. A Valkey write never happens before a PostgreSQL decision that it depends on.
5. **Caches carry versions; misses fall through to PostgreSQL; safety checks fail closed.** If PostgreSQL is unreachable, every eligibility check (login, queue admission, reservation, request, notification) fails closed.
6. **Timers are data.** Deadlines (`connect_deadline_at`, `liveness_deadline_at`, `expires_at`, `purge_after`) are columns or key TTLs. Background Workers sweep them. No correctness depends on an in-process timer (as already required by [video-call.md](system-design/video-call.md)).
7. **Rows that represent live, transient state are deleted when the state ends.** They are not kept as history (section 9).

## 5. Entity relationship diagrams

The diagrams show every proposed table and every foreign key. Column lists are abbreviated to keys and the most important attributes. [postgresql-schema.md](postgresql-schema.md) is the complete definition. In Mermaid, entity names use `schema_table` because dots are not allowed.

### 5.1 Identity, profiles and social

```mermaid
erDiagram
    identity_users {
        bigint user_id PK
        text aril_id UK
        text identity_kind
        text account_status
    }
    identity_credentials {
        bigint user_id PK, FK
        text email_normalized UK
        text email_status
        text password_hash
    }
    identity_sessions {
        uuid session_id PK
        bigint user_id FK
        bytea token_hash UK
    }
    identity_guest_sessions {
        uuid guest_session_id PK
        bigint user_id FK, UK
        bytea token_hash UK
        text username
    }
    identity_aril_allocation_ceiling {
        smallint ceiling_id PK
        bigint committed_ceiling
        bigint ledger_entry_no
    }
    identity_aril_reserved_ids {
        bigint user_id PK
        text aril_id UK
        text reservation
        text designation
    }
    profiles_user_profiles {
        bigint user_id PK, FK
        text username
        text visibility_mode
    }
    profiles_user_attributes {
        bigint user_id PK, FK
        text attribute_kind PK
        text attribute_value PK
    }
    profiles_matchmaking_preferences {
        bigint user_id PK, FK
        text gender_preference
        text geography_mode
    }
    profiles_user_keywords {
        bigint user_id PK, FK
        text keyword_normalized PK
    }
    social_saved_users {
        bigint saved_user_entry_id PK
        uuid public_ref UK
        bigint owner_user_id FK
        bigint saved_user_id FK
    }
    social_blocked_users {
        bigint block_id PK
        uuid public_ref UK
        bigint blocker_user_id FK
        bigint blocked_user_id FK
    }
    social_connection_requests {
        bigint request_id PK
        uuid public_ref UK
        bigint requester_user_id FK
        bigint recipient_user_id FK
        text status
    }
    social_connection_request_events {
        bigint event_id PK
        bigint request_id FK
        bigint actor_user_id FK
    }
    identity_users ||--o| identity_credentials : "registered login"
    identity_users ||--o{ identity_sessions : "registered sessions"
    identity_users ||--o| identity_guest_sessions : "guest session"
    identity_sessions |o--o| identity_sessions : "replaced by"
    identity_users ||--o| profiles_user_profiles : "profile"
    identity_users ||--o{ profiles_user_attributes : "attributes"
    identity_users ||--o| profiles_matchmaking_preferences : "saved preferences"
    identity_users ||--o{ profiles_user_keywords : "saved keywords"
    identity_users ||--o{ social_saved_users : "owner"
    identity_users ||--o{ social_saved_users : "saved"
    identity_users ||--o{ social_blocked_users : "blocker"
    identity_users ||--o{ social_blocked_users : "blocked"
    identity_users ||--o{ social_connection_requests : "requester"
    identity_users ||--o{ social_connection_requests : "recipient"
    social_connection_requests ||--o{ social_connection_request_events : "history"
    identity_users |o--o{ social_connection_request_events : "actor"
```

### 5.2 Matching

```mermaid
erDiagram
    identity_users {
        bigint user_id PK
    }
    matching_match_searches {
        uuid search_id PK
        bigint user_id FK, UK
        integer row_version
        text relaxation_stage
    }
    matching_matches {
        uuid match_id PK
        bigint low_user_id FK
        bigint high_user_id FK
        text state
        timestamptz connect_deadline_at
        timestamptz liveness_deadline_at
    }
    matching_match_reservations {
        uuid match_id PK, FK
        bigint user_id PK, FK, UK
        bigint peer_user_id FK
        bigint pair_low_user_id FK
        bigint pair_high_user_id FK
        uuid participant_ref UK
    }
    matching_match_events {
        bigint event_id PK
        uuid match_id FK
        bigint user_id FK
        text event_type
    }
    identity_users ||--o| matching_match_searches : "live search"
    identity_users ||--o| matching_match_reservations : "live reservation"
    identity_users ||--o{ matching_match_reservations : "peer"
    identity_users ||--o{ matching_matches : "lower participant"
    identity_users ||--o{ matching_matches : "higher participant"
    matching_matches ||--|{ matching_match_reservations : "exactly the pair"
    matching_match_reservations ||--|| matching_matches : "lower participant row, deferred"
    matching_match_reservations ||--|| matching_match_reservations : "mutual row, deferred"
    matching_matches ||--o{ matching_match_events : "transitions"
    matching_match_reservations |o--o{ matching_match_events : "acting participant"
```

### 5.3 Moderation, administration and platform

```mermaid
erDiagram
    identity_users {
        bigint user_id PK
    }
    moderation_user_reports {
        bigint report_id PK
        bigint reporter_user_id FK
        bigint reported_user_id FK
        text category
        text status
    }
    moderation_report_reviews {
        bigint review_id PK
        bigint report_id FK
        bigint reviewer_admin_id FK
        bigint sanction_id FK
    }
    moderation_user_sanctions {
        bigint sanction_id PK
        bigint user_id FK
        bigint report_id FK
        bigint issued_by_admin_id FK
        bigint lifted_by_admin_id FK
    }
    moderation_moderation_events {
        bigint event_id PK
        bigint report_id FK
        bigint sanction_id FK
        bigint subject_user_id FK
        bigint actor_admin_id FK
    }
    administration_admin_users {
        bigint admin_id PK
        text login_name_normalized UK
        text role
        bigint created_by_admin_id FK
    }
    administration_admin_permissions {
        bigint admin_id PK, FK
        text permission_code PK
        bigint granted_by_admin_id FK
    }
    administration_admin_audit_logs {
        bigint audit_id PK
        bigint actor_admin_id FK
        text action
        text outcome
    }
    administration_configuration_versions {
        bigint config_version_id PK
        text config_key
        integer version
        bigint created_by_admin_id FK
    }
    platform_outbox_events {
        bigint event_id PK
        uuid event_uuid UK
        text event_type
    }
    platform_consumed_events {
        text consumer_name PK
        bigint event_id PK, FK
    }
    identity_users ||--o{ moderation_user_reports : "reporter"
    identity_users ||--o{ moderation_user_reports : "reported"
    moderation_user_reports ||--o{ moderation_report_reviews : "reviews"
    moderation_user_sanctions |o--o{ moderation_report_reviews : "applied by review"
    identity_users ||--o{ moderation_user_sanctions : "sanctioned"
    moderation_user_reports |o--o{ moderation_user_sanctions : "basis"
    moderation_user_reports |o--o{ moderation_moderation_events : "case events"
    moderation_user_sanctions |o--o{ moderation_moderation_events : "sanction events"
    identity_users |o--o{ moderation_moderation_events : "subject"
    administration_admin_users ||--o{ moderation_report_reviews : "reviewer"
    administration_admin_users |o--o{ moderation_user_sanctions : "issuer"
    administration_admin_users |o--o{ moderation_user_sanctions : "lifter"
    administration_admin_users |o--o{ moderation_moderation_events : "actor"
    administration_admin_users |o--o{ administration_admin_users : "created by"
    administration_admin_users ||--o{ administration_admin_permissions : "holds"
    administration_admin_users |o--o{ administration_admin_permissions : "granted by"
    administration_admin_users |o--o{ administration_admin_audit_logs : "actor"
    administration_admin_users |o--o{ administration_configuration_versions : "author"
    platform_outbox_events ||--o{ platform_consumed_events : "processed by"
```

## 6. Transaction boundaries

Each row is one PostgreSQL transaction. "After commit" steps are idempotent and repaired by the listed mechanism if they fail. All transactions use PostgreSQL's default `READ COMMITTED` isolation, with explicit row locks (section 7) where a check and a write must not interleave with another writer.

| Operation | Inside one transaction | After commit (best effort, repaired) | Repair if the after-commit step fails |
|---|---|---|---|
| Guest identity creation | `nextval` on `aril_counter`; insert `users` (guest; the ceiling trigger refuses a value the ARIL ledger does not cover, DBD-62); insert `guest_sessions` | Cache `session:guest:*` | Cache miss reads PostgreSQL |
| Registration (no guest) | Allocate ARIL; insert `users` (registered), `credentials`, `user_profiles`, `sessions`; outbox `identity.created` | Cache session | Cache miss |
| Registration from a guest | Lock the guest's `users` row; check it is an `active` guest with a valid guest session; delete `guest_sessions`; update the same `users` row to `registered` with `registered_at` (**the ARIL ID is kept**, DBD-55); insert `credentials`, `user_profiles`, `sessions`; outbox `identity.promoted` | Delete the guest session cache; rotate the cookie | Cache TTL |
| Login | Verify the password hash (outside the transaction, CPU-bound); then insert `sessions` and revoke the replaced session | Cache session | Cache miss |
| Logout / revoke | Set `revoked_at` on the session (registered) or delete `guest_sessions` and retire the guest identity | Delete caches; publish `session.revoked` | Outbox `session.revoked`; cache TTL |
| Save or remove a saved user | Insert or delete `saved_users` (unique pair makes retries idempotent); outbox `saved.created` / `saved.removed` | Update the watcher index cache | Outbox consumer |
| Block | Lock both `users` rows (section 7); insert `blocked_users`; cancel pending requests of the pair; outbox `block.created` | End any match between them; drop queue entries; update block caches | Outbox consumer ends the match; reservation re-checks PostgreSQL anyway |
| Unblock | Delete `blocked_users`; outbox `block.removed` | Update caches | Outbox consumer |
| Queue admission (`match.join`) | Lock the user's `users` row; check `ACTIVE`, no matchmaking sanction, no existing reservation; insert `match_searches` (unique per user) | Add the entry to the Valkey candidate indexes | Index rebuild from `match_searches` ([valkey-design.md §6](valkey-design.md#6-match-queue-and-reservation-coordination)) |
| Reservation (matchmaking or accepted request) | Section 8.2: lock both users, re-check everything, insert `matches` (with its ordered participant pair) and the two mutual `match_reservations`, delete searches, mark the request accepted | Remove queue-index entries; set `call:active:*`; publish `match.found` straight to Pub/Sub, never through the outbox (DBD-59) | Connect timeout ends an undelivered match; index entries are verified against PostgreSQL before use |
| Call connected | Set `connected_at` on the participant's reservation; if both are connected, set the match `active` | Update `call:active:*` | Cache miss reads PostgreSQL |
| Liveness heartbeat [correction, DBD-57] | Every [provisional: 30 s] while the user holds a live connection: extend `liveness_deadline_at` on the user's search or match | — | The liveness sweep deletes rows whose deadline passed |
| Call end (any reason) | Delete the `matches` row; reservations and match events cascade | Delete `call:active:*` and `chat:session:*` keys; publish `call.ended` to Pub/Sub (not the outbox) | TTLs; reconciliation sweep |
| Connection request | Lock both users; check no block, both active and registered; insert `connection_requests` (one pending per pair) and its event | Deliver `request.received` | Client refresh lists pending requests |
| Report | Insert `user_reports` and a `moderation_events` row; outbox `report.created` | — | — |
| Moderation decision | Insert `report_reviews`; optionally insert `user_sanctions` (locking the user row); update the report; insert `moderation_events` and `admin_audit_logs`; outbox `moderation.decided` and `sanction.applied` | Revoke sessions, end the match, drop queue entries | Outbox consumers |
| Any staff action | The action's own writes **plus** its `admin_audit_logs` row. If the audit insert fails, the action rolls back ([admin-dashboard.md](system-design/admin-dashboard.md) §10). | — | — |
| Deletion request | Lock the user row; set `deletion_pending` and `purge_after`; revoke all sessions; delete the user's search and end their match; cancel pending requests; outbox `account.deletion_requested` | Drop presence lease and caches | Outbox consumers; reconciliation |
| Restoration | Conditional update `deletion_pending` → `active` while `now() < purge_after`; insert a new session; outbox `account.restored` | — | — |
| Purge (per account) | Conditional on `deletion_pending` and `purge_after <= now()`: delete credentials, sessions, profile, attributes, preferences, keywords, saved users (both directions), blocks (both directions, OD-19), connection requests; set `users` to `purged` and `retired_at`; outbox `account.purged` | — | Purge is idempotent and resumable |
| Configuration change | Deactivate the old version, insert and activate the new one, audit row, outbox `config.changed` | — | Outbox consumer |

## 7. Concurrency control

### 7.1 The participation lock protocol

Every write that can change whether a user may be matched or called takes a **row lock on that user's `identity.users` row** before checking or writing anything else:

```
SELECT user_id, identity_kind, account_status
FROM identity.users
WHERE user_id = ANY(:ids)
ORDER BY user_id
FOR NO KEY UPDATE;
```

- **Who takes it:** queue admission, reservation (both users), call end, block and unblock (both users), connection-request creation and acceptance (both users), sanction application and lifting, deletion request, restoration, purge, guest promotion.
- **Why `FOR NO KEY UPDATE`:** it serializes all of the writes above for the same user. It does **not** conflict with the `FOR KEY SHARE` locks that foreign-key checks take, so inserts into other tables that merely reference the user are not blocked.
- **Deadlock avoidance:** locks are always taken in ascending `user_id` order, and a transaction takes all of its user locks in one statement before any other lock.
- **Short transactions:** no network call, password hash or Valkey round trip runs while these locks are held. `lock_timeout` and `statement_timeout` are set for the application role (values [provisional]).

The result: a block, a sanction or a deletion request that commits first is **always** seen by a reservation that commits later, because the reservation re-reads PostgreSQL under the same locks (AD-08). Neither can interleave between the other's check and write.

### 7.2 Other protections

| Mechanism | Where |
|---|---|
| Unique constraints as the final guard | One search per user, one reservation per user, one pending request per unordered pair, unique ARIL ID, unique email, unique token hashes, unique saved and blocked pairs |
| Partial unique indexes | One pending request per pair; at most one gender and one country attribute per user [provisional]; one active configuration version per key; at most one active Super Admin [provisional] |
| Optimistic concurrency (`row_version`) | Profiles, preferences, credentials, reports, requests, matches, searches (the matchmaking "entry version" compare-and-set) |
| Conditional updates | Request acceptance (`status = 'pending' AND expires_at > now()`), restoration versus purge, connect-timeout sweeps |
| `FOR UPDATE SKIP LOCKED` | Sweeps and outbox claiming, so several workers never process the same row twice |
| Deferred constraints | The mutual reservation key and the match's lower-participant key (exactly two participants, DBD-56); the review-to-sanction key in `moderation` |
| Transaction-scoped advisory lock | Appending to the audit hash chain only. Outbox dispatchers use `FOR UPDATE SKIP LOCKED` claims with leases instead (DBD-60). Never session-scoped advisory locks (section 12). |

## 8. Matchmaking reservation design

This section answers the questions that OD-28 and [techstack.md](techstack.md) §6.4 require the G3 design to answer. It applies the owner's decision that **PostgreSQL is authoritative for correctness and Valkey supports temporary candidate queues and fast lookups**. OD-28 stays open until the owner approves G3 and the concurrency and recovery tests in Phase 6 pass.

### 8.1 Participant state is derived from PostgreSQL rows

The participant state machine of AD-06 ([video-call.md](system-design/video-call.md) §3.1) is not stored as a separate column. It is derived from which transient row exists:

| Participant state | PostgreSQL evidence |
|---|---|
| `IDLE` | No `match_searches` row and no `match_reservations` row for the user |
| `QUEUED` | A `match_searches` row (at most one: unique on `user_id`) |
| `RESERVED` | A `match_reservations` row whose match is `connecting` |
| `IN_CALL` | A `match_reservations` row whose match is `active` |

A user can never hold two reservations, or be in two matches, because `match_reservations` is unique on `user_id`. A search row and a reservation row for the same user never coexist, because admission and reservation both run under the user's participation lock: admission refuses a user who has a reservation, and reservation deletes the searches it consumes.

### 8.2 The reservation transaction

```mermaid
sequenceDiagram
    participant W as Matchmaking Worker
    participant V as Valkey candidate indexes
    participant PG as PostgreSQL
    participant RT as Realtime Gateway
    W->>V: Read seeker and a bounded candidate set
    W->>W: Filter hard constraints from caches, score (AD-24)
    W->>V: Optional short pair-attempt marker, efficiency only
    W->>PG: BEGIN
    W->>PG: Lock both users rows FOR NO KEY UPDATE, ascending user_id
    W->>PG: Both ACTIVE? Both searches present with expected row_version?
    W->>PG: No block either way? No matchmaking sanction for either?
    alt All checks pass
        W->>PG: INSERT matches connecting, two match_reservations
        W->>PG: DELETE both match_searches, INSERT match_events reserved
        W->>PG: COMMIT
        W->>V: Remove queue-index entries, set call:active
        W->>RT: Publish match.found to both
    else Any check fails
        W->>PG: ROLLBACK
        W->>V: Remove a stale entry if the search no longer exists
        W->>W: Try the next candidate, bounded attempts
    end
```

- **Exactly-once reservation of both participants:** the unique index on `match_reservations.user_id` makes a second reservation for either user fail, even if two workers race on overlapping pairs (AD-23). The losing transaction rolls back entirely.
- **No self-matching:** `CHECK (low_user_id < high_user_id)` on the match and `CHECK (user_id <> peer_user_id)` on each reservation.
- **Exactly two participants [correction, DBD-56]:** each reservation's unordered pair must equal the match's ordered pair (a composite foreign key), each user holds at most one reservation, and deferred keys require both mutual rows at commit. A three-user cycle, a one-sided match or an empty match cannot commit ([postgresql-schema.md §5.3](postgresql-schema.md#53-matchingmatch_reservations)).
- **Recheck at reservation time (AD-08):** blocks, sanctions and account state are read **from PostgreSQL** inside the transaction, under the participation locks. Cached block sets are used only to discard candidates early.
- **Accepted connection requests** use the same transaction. The expected state is "no search, or the given search", and the request row is updated from `pending` to `accepted` in the same transaction (with its expiry re-checked), so acceptance races safely with matchmaking (AD-07).
- **Rematch cooldown (OD-06):** checked against a Valkey key before the transaction. It is a policy preference, not a safety rule. If Valkey loses it, a recent pair may rematch once. Whether that is acceptable is part of OD-06 and OD-28 ([database-decisions.md](database-decisions.md) DBD-33).

### 8.3 Expiry and recovery

| Situation | Handling |
|---|---|
| `match.found` not delivered, or a client never connects | `connect_deadline_at` passes; a sweep deletes the match (reservations cascade); both users are `IDLE`; requeueing follows OD-07 |
| A queued client disconnects | After the disconnect grace, the gateway deletes the search. Backstop: a sweep deletes searches whose `liveness_deadline_at` passed. |
| Worker crash mid-transaction | PostgreSQL rolls back. Nothing is half-reserved. |
| Worker crash after commit, before Valkey updates | Stale index entries point at deleted searches. Workers verify each candidate in PostgreSQL, and a periodic rebuild removes them. |
| Valkey restart or data loss | No reservation is lost. Candidate indexes are rebuilt from `match_searches`. `call:active:*` is rebuilt on demand from `matches`. Clients receive `session.resync` and re-register connections. Calls whose participants do not reconnect within the grace period are ended by the sweep. |
| PostgreSQL crash or restart | Committed live rows survive (the tables are logged, DBD-57). When the runtime roles reconnect, the sweeps run at once and delete searches and matches whose deadlines passed. Users who are still connected keep their search or call, because gateways keep extending `liveness_deadline_at`. Gateways send `session.resync`. Stale `call:active:*` keys are deleted on the next lookup or by the reconciliation sweep when no match row exists. |
| Orphaned match (both participants gone) | The grace-expiry sweep ends a match when neither participant holds a live connection after the grace period ([valkey-design.md §7](valkey-design.md#7-presence-and-connection-lifecycle)). Independently of Valkey, `matches.liveness_deadline_at` ends it when no gateway extends it, for example during a Valkey outage. |
| Two active calls for one person (AD-06) | Impossible by the unique `user_id` index on `match_reservations`. |

## 9. Communication privacy: transient and permanent data

The owner rejected permanent storage of calls and chat. The design therefore distinguishes **transient operational metadata**, which exists only while a search or call is live, from **permanent records**.

| Data | Where | How long | Permanent? |
|---|---|---|---|
| Live search (preferences snapshot) | `matching.match_searches`; Valkey queue entry and indexes | Until reserved, cancelled, timed out or disconnected | **No.** The row is deleted when the search ends. |
| Live reservation and match (two participant IDs, state, deadlines, participant references) | `matching.matches`, `matching.match_reservations`; Valkey `call:active:*` | Until the call ends | **No.** Deleted at call end. |
| Match transition log | `matching.match_events` | Until the call ends | **No.** Deleted with the match. |
| Signaling (SDP, ICE) | Relayed through Valkey Pub/Sub and the gateway; never written to a key or a table | In transit only | **No.** |
| Chat messages | Relayed through the gateway; Valkey holds only a sequence counter, recent client-message IDs for de-duplication, and messages not yet delivered to a peer inside its disconnect grace | Until delivered, the grace ends or the call ends | **No.** Deleted at call end. |
| Call quality statistics | Aggregated metrics only | Per metrics retention (OD-20) | Aggregates only; no per-call history |
| Audio and video | Never reach the application (AD-12) | — | **No recording.** |
| Report | `moderation.user_reports`: reporter, reported user, category, optional description, time | Per OD-20 | **Yes.** A report necessarily records that two users interacted, but it contains no call ID, chat text, recording, snapshot or call-quality data. |

Guarantees:

- No `communication` schema and no permanent call, chat, signaling or call-quality table exists.
- No automatic evidence: no chat snapshot or video frame is copied into a report. Reporter-initiated evidence is still OD-10 and is not designed.
- **At call end** the transaction deletes the match rows, and the after-commit step deletes `call:active:*` and every `chat:session:*` key of that match. Every such key has a TTL that is refreshed only while the call is live, and the reconciliation sweep deletes any such key whose match row no longer exists, so **no stale call or chat key outlives its TTL** ([valkey-design.md §8](valkey-design.md#8-chat-and-call-cleanup)).
- **Outbox:** no event type describes a search, match, call or chat, and payload allow-lists forbid call, participant and chat fields (DBD-59).
- **Backups [correction, DBD-57]:** the matching tables are logged, so live rows pass through the write-ahead log. Logical backups exclude the data of the `matching` schema, so no backup made that way holds call metadata. A snapshot or point-in-time method that cannot exclude a schema would keep the searches and calls that were live at that moment until the snapshot expires. That is an owner decision under OD-42 and is not assumed here.
- **Logs:** infrastructure and application logs never contain chat text, signaling payloads, tokens or passwords. Log entries about calls carry no participant identifiers beyond what an operator needs for an active incident, and per-call identifiers are not retained beyond the log retention period (OD-20).

## 10. Transactional outbox and event delivery

AD-16 requires the outbox, and the owner approved the event architecture: **PostgreSQL transactional outbox with Valkey Pub/Sub for transient delivery** (DBD-41). The full specification is in [postgresql-schema.md §8](postgresql-schema.md#8-schema-platform).

1. **Durable domain events only [correction, DBD-59].** The owning module writes its change and a `platform.outbox_events` row in one transaction. Only the fifteen durable event types allowed by `ck_outbox_events_type` exist: identity, session, saved-user, block, report, moderation, sanction, account-lifecycle and configuration events. Payloads carry identifiers and codes only. **No call-specific metadata, chat content, signaling payload or participant reference is ever persisted in the outbox.**
2. **Transient deliveries bypass the outbox.** `match.found`, `match.relaxed`, `call.ended`, chat, signaling and presence notifications are published straight to Valkey Pub/Sub after the PostgreSQL commit. A lost delivery is recovered from PostgreSQL state (the client's `session.resync` reads the live matching rows) and from deadlines.
3. **Consumers [correction, DBD-60]:** at-least-once dispatch; claims with `FOR UPDATE SKIP LOCKED` and a lease; per-aggregate ordering (no event is released while an earlier event of the same aggregate is open); handler idempotency through `platform.consumed_events`, written in the same transaction as each PostgreSQL effect, and idempotent Valkey operations; exponential backoff; poison events become `dead`, raise an alert, and are re-queued or skipped only by an audited action; a crashed dispatcher's claim expires and another dispatcher takes over.
4. **Safety never waits for an event.** Enforcement re-reads PostgreSQL (AD-08). Consumers only speed up cleanup.

**Event Bus realization (owner-approved):** outbox plus Valkey Pub/Sub, without Valkey Streams and without `LISTEN`/`NOTIFY`. This settles the choice left open in [techstack.md](techstack.md) §2.

## 11. Multiple application instances

Any number of HTTP API, Realtime Gateway and Background Worker instances may share one PostgreSQL database and one Valkey instance safely, because:

- **No authoritative state lives in process memory.** HTTP API and worker instances are stateless. A gateway instance holds only its sockets.
- **Every cross-instance decision is a PostgreSQL transaction** protected by row locks and constraints (section 7), or a single atomic Valkey operation (a single command, `MULTI`/`EXEC`, or a server-side script; [valkey-design.md §5](valkey-design.md#5-atomic-operations)).
- **Workers never need exclusivity for correctness (AD-23).** Valkey worker leases only reduce duplicate work. Sweeps use `FOR UPDATE SKIP LOCKED` and conditional deletes, so duplicate runs are harmless.
- **Deliveries are addressed by identity or connection** through Pub/Sub. No sticky routing is needed after the WebSocket handshake.
- **Gateway instances register themselves** with a heartbeat key. When one stops, its connections' keys expire, and the liveness sweeps end affected searches and calls after the grace period.
- **Idempotency keys** (client message IDs, event IDs, `match_events.idempotency_key`) make retries across instances safe.

## 12. Connection pooling and the free-tier deployment model

The owner chose a zero-cost-first deployment with free tiers and usage-based services, and asked that no permanently running database connection per serverless instance be assumed. The decision itself is open as **OD-40**. This section records the evaluation and the design constraints the schema already respects.

**Facts to verify before choosing ([verify], OD-40, OD-41):** each candidate PostgreSQL provider's maximum connection count, whether it offers a built-in pooler and in which mode, whether idle compute is suspended (with cold-start latency), and whether `gen_random_uuid()`, composite and deferrable foreign keys on stored generated columns, triggers and the other features used are available.

| Runtime shape | Pooling approach | Notes |
|---|---|---|
| Long-running Node processes (HTTP API, Realtime Gateway, Workers) on a container host | One small client-side pool per process [estimate: 2–5 connections each] | Total = instances × pool size, kept below the provider limit with headroom for migrations and operators |
| Compute that scales to zero or runs many short-lived instances | A server-side pooler in **transaction mode** (the provider's own, or PgBouncer [verify]) in front of PostgreSQL | Each request borrows a connection only for its transaction |
| Edge functions (for example Cloudflare Workers) | **Not assumed.** The three runtime roles are long-lived Node processes. If any HTTP API part later runs at the edge, it would need a provider HTTP driver or connection proxy [verify], decided under OD-40 and OD-41 | The owner's G2 note: not every component can run on Cloudflare Workers |

**Transaction-mode compatibility, built into the design:**

- No session-scoped state: no session advisory locks (only `pg_advisory_xact_lock`), no `LISTEN`/`NOTIFY` (wake-ups use Valkey Pub/Sub), no temporary tables, and `SET LOCAL` rather than `SET`.
- No reliance on server-side prepared statements surviving between transactions [verify the pooler's behaviour].
- All multi-statement logic sits inside one explicit transaction.
- Timeouts per role: `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` [provisional values].
- Migrations and the backup tool use a direct connection, never the transaction pooler.

## 13. Capacity for the initial target

The owner's initial target is **1,000 total unique users**, including registered, guest, active and video-call users. **This is not a target of 1,000 concurrent users**, and nothing here claims that capacity. Concurrent capacity depends on the providers chosen under OD-41 and must be measured (Phase 9 load tests).

| Item | Planning figure [estimate] |
|---|---|
| `identity.users` rows | Registered accounts plus **every guest identity ever created**, because each guest consumes a permanent ARIL ID (DBD-29, DBD-55). One person may create many guest identities over time. Thousands to tens of thousands of small rows per year. |
| Durable data volume | Well under 1 GB in the first year: rows are small, and no media, chat or call history is stored |
| Transient matching rows | At most one search or one reservation per connected user |
| Valkey memory | A few KB per connected user (lease, connection, session cache, queue entry), so a few MB at hundreds of connected users |
| Write rate | Dominated by session `last_used_at` updates (throttled), searches and reservations. Presence heartbeats go to Valkey, not PostgreSQL. |
| ARIL capacity | The numeric range holds 99,999,999 IDs. Guest churn consumes it. Remaining capacity is monitored ([identity-and-aril-id.md](system-design/identity-and-aril-id.md) §3.2). |

## 14. Database access control

[proposal, DBD-45]

| Role | Used by | Privileges |
|---|---|---|
| Schema owner (migrations) | Migration runs only | Owns all schemas and objects. Never used by running services. |
| Application role | HTTP API, Realtime Gateway, Workers | `SELECT`, `INSERT`, `UPDATE`, `DELETE` on the tables its modules own; `USAGE` on `identity.aril_counter`; `SELECT` only on `identity.aril_reserved_ids`; **no `DELETE` on `identity.users`** (tombstones are permanent); **only `INSERT` and `SELECT` on `administration.admin_audit_logs`**; no DDL |
| Retention role | The audit and moderation retention job only | `DELETE` on audit and moderation rows older than the retention period (OD-20), and nothing else |
| Read-only operator role | Incident investigation | `SELECT` on non-secret columns; access is itself audited operationally |
| EdgeFlow registry user | EdgeFlow | Only its own registry database ([techstack.md](techstack.md) §5A). No access to this database. |

If a free-tier provider limits the number of roles or databases [verify], the fallback must be documented under OD-41 and approved. The EdgeFlow registry must not share the application role in any case.

Secrets (database and Valkey credentials) are kept in protected host files or the provider's secret store, never in source code or Git (G2).

## 15. Backup and recovery requirements

The full procedure is in [system-design/data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration). The requirements on any backup method chosen under OD-42:

1. Back up every table except the data of the `matching` schema, which holds only live state (DBD-57). Do not back up Valkey. If the chosen method cannot exclude the `matching` data, the owner decides under OD-42.
2. Encrypt backups and store them outside the database provider's failure domain.
3. Meet the RPO and RTO objectives provisionally approved under OD-27 on 2026-12-23 (RPO ≤ 15 minutes, RTO ≤ 4 hours; [system-design/observability-and-recovery.md §10.3](system-design/observability-and-recovery.md), [docs/phase-9-od27-decision.md](docs/phase-9-od27-decision.md)). These are objectives, not capability: **no backup or recovery capability is claimed** until the provider, backup method, storage and restore process are implemented and verified. OD-41 and OD-42 remain open, and Phase 9 (task 9.7) must validate the objectives through a real backup and restore drill.
4. After any restore, **set `identity.aril_counter` from the ARIL high-water-mark ledger**, which lives outside the database and its backups, never below 11, check the reserved IDs against the ledger's reserved range, and record every source value in the audit log, so an ARIL ID is never reissued and a reserved ID is never issued (DBD-62, DBD-68).
5. After any restore, flush Valkey, re-run the purge sweep, and record that deletion requests made after the restore point were lost ([data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration)).
6. Expire backups so that purged personal data disappears from them within a documented period (OD-20, OD-26, OD-42).
7. Test restores periodically.

**Gap:** the earlier stack proposal met PITR through WAL archiving on a self-managed server. G2 replaced that hosting model, and no backup method for free-tier hosting is chosen yet (OD-42). G3 approval does not close that gap. The location of the ARIL ledger is part of the same decision.

## 16. Design rationale and rejected alternatives

| Decision | Rationale | Rejected alternative and why |
|---|---|---|
| One database, several schemas | Module boundaries are visible and enforced by privileges, while transactions can still span modules when a command requires it (for example, block plus request cancellation) | One database per module: no cross-module transactions and more connections, which free tiers penalize |
| PostgreSQL decides reservations | Correctness survives a Valkey restart or data loss, which the owner requires | Valkey-only atomic scripts: faster, but a lost or failed-over Valkey could lose or duplicate reservations |
| Participant state derived from transient rows | One source of truth; a unique index enforces AD-06 directly | A separate state column: two places to keep consistent |
| Transient matching tables deleted at call end, logged, excluded from logical backups | Meets "no permanent call records"; crash recovery uses the same deadline sweeps as any restart | `UNLOGGED` tables (DBD-31): replaced, because provider support is unverified and they would need a separate crash-recovery design. Keeping ended matches as history: rejected by the owner. |
| Ordered participant pair on the match, plus mutual reservation rows | The database itself guarantees exactly two participants (DBD-56) | A peer-row key alone: allowed a three-user cycle |
| ARIL ceiling recorded in an external ledger before use | A restore never relies on an estimate, and every step is auditable (DBD-62) | Advancing the counter by an estimated allocation rate (DBD-12): replaced |
| Guests as `identity.users` rows | Blocks, reports and sanctions can reference guests with real foreign keys; matches the owner's decision that promotion keeps the same ARIL ID (DBD-55) | A separate guest table without an ARIL row: would conflict with "every identity has an ARIL ID" |
| No personal data in `identity.users` | The permanent tombstone holds no email, username or profile, so retiring an ARIL ID needs no special scrubbing | Keeping the email on the identity row: would need scrubbing at purge |
| `text` plus `CHECK` instead of enum types | Allowed values change by a constraint swap, without enum migration limits | PostgreSQL enum types |
| Opaque references stored as random UUIDs on the relationship rows | Non-enumerable, scoped, never derived from the ARIL ID (AD-04) | Exposing surrogate keys |
| Outbox in PostgreSQL, deliveries through Valkey Pub/Sub | Durable events without another service; low-latency fan-out | Valkey Streams as the durable log: not the source of truth; adds consumer-group state to recover |
| No job-runner library initially | Sweeps are simple idempotent queries on indexed deadline columns | Adding a PostgreSQL job library ([techstack.md](techstack.md) §6.5) is still possible if durable scheduled jobs become necessary |

## 17. Open decisions affecting the database

Each is recorded in [system-design/open-decisions.md](system-design/open-decisions.md) and mapped to the design in [database-decisions.md §7](database-decisions.md#7-open-decisions-retained). At G3 approval the owner decided OD-02's central question: a guest keeps the same ARIL ID on registration (DBD-55). No other OD is resolved by this document.

OD-01 (ARIL continuation alphabet and rollover), OD-02 (decided for ARIL continuity; username carry-over follows OD-03), OD-03 (username format and uniqueness), OD-04 and OD-05 (sources of gender, language and location), OD-06 (matching weights, cooldown, windows), OD-09 and OD-10 (chat limits and evidence), OD-11 (guest sanctions), OD-12 (age assurance), OD-14, OD-15 and OD-16 (eligibility, notifications, request parameters), OD-18 (staff identity, MFA, permissions), OD-19 (deletion details), OD-20 (retention periods), OD-21 (email normalization and password policy), OD-22 (public profile), OD-25 (geography reference data), OD-26 (jurisdiction and residency), OD-27 (RPO and RTO), OD-28 (reservation state machine and Valkey failure recovery: design approved with G3; closes after the Phase 6 concurrency and recovery tests), OD-29 (analytics), OD-30 (topology), OD-32 (keywords), OD-34 (account recovery), **OD-39** (profile pictures), **OD-40** (connection pooling), **OD-41** (hosting providers under the ₹0 target), **OD-42** (backups under free-tier hosting, including the ARIL ledger location and the exclusion of `matching` data from snapshot backups).

## 18. Approval status

- G0 architecture: **approved by the owner on 2026-12-11** ([architecture.md](architecture.md)).
- G1 product requirements: **approved by the owner on 2026-12-11** (the requirements baseline in [architecture.md](architecture.md); no separate `PRD.md`).
- G2 technology stack: **approved by the owner on 2026-12-11** ([techstack.md](techstack.md)).
- G3 database design: **approved by the owner on 2026-12-11, subject to the mandatory review corrections**, which are incorporated in this version ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)). OD-28's design is approved; OD-28 closes after the Phase 6 concurrency and recovery tests.
- Phase 1: **authorized by the owner on 2026-12-11** ([Phases.md](Phases.md)).
