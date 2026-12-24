# Jingle Mingle — Database Decisions (G3)

> **Status: G3 APPROVED by the owner on 2026-12-11, subject to the mandatory review corrections, which are incorporated in this version (section 4.1).** Part of the G3 document set described in [database-design.md](database-design.md).
>
> This register separates the kinds of decision so that nothing is silently treated as approved:
>
> | Kind | Meaning |
> |---|---|
> | **Owner (G2)** | Approved by the owner in the G2 approval of 2026-12-11 |
> | **Owner (G3)** | Approved by the owner in the G3 database-design review, or stated by the owner in the G3 approval, both of 2026-12-11 |
> | **Derived** | Follows directly from owner decisions, existing AD decisions or PostgreSQL behaviour, with no real alternative |
> | **Correction** | A change the owner required before G3 could be marked approved (section 4.1). The resolution is a design derived to meet the owner's requirement; the owner may still change any of it. |
> | **Approved proposal** | A technical choice proposed by the G3 design and approved by the owner with G3 (section 5) |
> | **Rejected or replaced** | A proposal the owner's corrections rejected, and what replaced it (section 6) |
> | **Open** | An OD item that stays open (section 7) |
>
> Decision IDs `DBD-01` … `DBD-77` are local to the G3 documents. Each links to the AD and OD numbers it depends on.

## Contents

1. [How the decisions relate to G2 and G3](#1-how-the-decisions-relate-to-g2-and-g3)
2. [Owner-approved G2 decisions used by the database](#2-owner-approved-g2-decisions-used-by-the-database)
3. [Owner-approved G3 decisions](#3-owner-approved-g3-decisions)
4. [Derived technical decisions](#4-derived-technical-decisions)
5. [Approved proposals](#5-approved-proposals)
6. [Rejected or replaced proposals](#6-rejected-or-replaced-proposals)
7. [Open decisions retained](#7-open-decisions-retained)
8. [Conflicts found and how they were reconciled](#8-conflicts-found-and-how-they-were-reconciled)
9. [Validation record](#9-validation-record)
10. [Consequences and dependencies](#10-consequences-and-dependencies)
11. [Approval status](#11-approval-status)

---

## 1. How the decisions relate to G2 and G3

- **G2** (approved 2026-12-11) set the technology and infrastructure direction. It is recorded in [techstack.md](techstack.md) ("Owner G2 approval" at the top). It is not reopened here.
- **G3** defines schemas, tables, columns, constraints, indexes, transactions, Valkey structures and recovery. The owner reviewed the G3 decisions in section 3 and then **approved the G3 database design on 2026-12-11, subject to the mandatory technical corrections in section 4.1**. Those corrections are incorporated in all five documents, so G3 is recorded as approved.
- The owner's G3 approval restated these decisions: one PostgreSQL database with the approved logical schemas (DBD-07); no permanent call history, chat history, messages, recordings, signaling records or call-quality history (DBD-08, DBD-23); ARIL IDs sequential, atomically allocated and never reused (DBD-09, DBD-10); **guest promotion keeps the same ARIL ID** (DBD-55); PostgreSQL transactional outbox with Valkey Pub/Sub for transient delivery (DBD-41); PostgreSQL authoritative for durable records and matching correctness (DBD-01, DBD-22); Valkey temporary and recoverable (DBD-02, DBD-26); no email verification, email delivery or email-based password recovery initially (DBD-04); no automatic call or chat evidence snapshots (DBD-23). All other G3 owner decisions are unchanged.
- Neither G2 nor G3 approval authorizes implementation or deployment by itself. Phase 1 also needs G0 and G1 ([Phases.md](Phases.md) §2).

## 2. Owner-approved G2 decisions used by the database

| ID | Kind | Decision | Related |
|---|---|---|---|
| DBD-01 | Owner (G2) | **PostgreSQL** is the permanent system of record and is authoritative for durable records and correctness. | AD-03; OD-28 |
| DBD-02 | Owner (G2) | **Valkey** is used, for temporary performance-oriented state: presence, matchmaking queues, temporary connection state, rate limits and session-scoped data. It must not become the permanent source of truth. Both technologies are used. | AD-03; OD-28 |
| DBD-03 | Owner (G2) | **In-house authentication:** Argon2id password hashing; cryptographically secure random session tokens; token hashes stored, never raw tokens; secure, HttpOnly, appropriately configured SameSite cookies; revocation and rotation; registered sessions persisted in PostgreSQL with temporary caching; guest sessions use temporary storage with expiry. | AD-19; OD-21 |
| DBD-04 | Owner (G2) | **Email policy:** no verification or email delivery initially; syntactically valid, unique email addresses stored as unverified; no email-based reset while unverified; no invented alternative recovery. | AD-25; OD-21; OD-34 |
| DBD-05 | Owner (G2) | **Zero-cost-first hosting:** ₹0 initial target, free tiers and usage-based services, Cloudflare preferred for frontend, DNS and edge services, Render or another free provider may be evaluated, no mandatory paid VPS, portability preserved. The ₹0 target is not guaranteed until provider limits are verified. Initial target: 1,000 total unique users, **not** 1,000 concurrent users. | OD-30; OD-40; OD-41; OD-42 |
| DBD-06 | Owner (G2, and AD-26) | EdgeFlow stays the HTTP API gateway with its documented limitations, and its registry stays in a **separate database** with its own least-privilege user. The application database never shares credentials with it. | AD-26; [techstack.md](techstack.md) §5A |

## 3. Owner-approved G3 decisions

Approved by the owner in the G3 database-design review and the G3 approval (2026-12-11).

| ID | Kind | Decision | Related | Realized in |
|---|---|---|---|---|
| DBD-07 | Owner (G3) | **One PostgreSQL database** with logical schemas `identity`, `profiles`, `social`, `matching`, `moderation`, `administration`. | AD-01, AD-02 | [database-design.md §3](database-design.md#3-logical-schemas-and-module-ownership) |
| DBD-08 | Owner (G3) | **No `communication` schema** and no table for permanent call or chat history. | AD-10, AD-12 | [database-design.md §9](database-design.md#9-communication-privacy-transient-and-permanent-data) |
| DBD-09 | Owner (G3) | **ARIL ID = `ARIL` + 8-character suffix, allocated sequentially in PostgreSQL, atomically.** | AD-05; OD-01 | [postgresql-schema.md §2.1](postgresql-schema.md#21-sequence-identityaril_counter) |
| DBD-10 | Owner (G3) | **ARIL IDs are never reused**, including after account deletion and after a restore. | AD-05, AD-21 | Tombstones; counter rules; DBD-62 |
| DBD-11 | Owner (G3) | ARIL IDs stay **internal only**; clients receive **opaque references**. | AD-04 | `public_ref` and `participant_ref` columns; Valkey recent-entry references |
| DBD-13 | Owner (G3) | Identity tables `identity.users`, `identity.credentials`, `identity.sessions`, `identity.guest_sessions`. **Identity is kept separate from credentials and session management.** | AD-19, AD-25 | [postgresql-schema.md §2](postgresql-schema.md#2-schema-identity) |
| DBD-14 | Owner (G3) | Profile tables `profiles.user_profiles`, `profiles.user_attributes`, `profiles.matchmaking_preferences`, `profiles.user_keywords`. Profile-picture policy and the sources of gender, language and location stay **unresolved**. | OD-04, OD-05, OD-39 | [postgresql-schema.md §3](postgresql-schema.md#3-schema-profiles) |
| DBD-15 | Owner (G3) | Social tables `social.saved_users`, `social.blocked_users`, `social.connection_requests`, `social.connection_request_events`. | AD-18 | [postgresql-schema.md §4](postgresql-schema.md#4-schema-social) |
| DBD-16 | Owner (G3) | **Guests cannot permanently save or block users.** | Requirement 3.9, 3.11 | Composite kind foreign keys |
| DBD-17 | Owner (G3) | **Blocking disconnects the users immediately** and prevents future matching, requests and notifications. | AD-17 | Block transaction; reservation re-check |
| DBD-18 | Owner (G3) | Connection requests **require recipient acceptance, expire and are rate-limited.** | AD-07, AD-18; OD-16 | `connection_requests`; `rate_limit:*` |
| DBD-19 | Owner (G3) | **Recent Users stays page-session scoped** and is not permanently stored. | AD-15 | Client memory; Valkey `session:page:*` |
| DBD-20 | Owner (G3) | Matching tables `matching.match_searches`, `matching.match_reservations`, `matching.matches`, `matching.match_events`. | AD-06, AD-07 | [postgresql-schema.md §5](postgresql-schema.md#5-schema-matching) |
| DBD-21 | Owner (G3) | **One active search, reservation or match per eligible user; no self-matching; atomic two-user reservation; blocks, sanctions and eligibility re-checked at reservation time.** Matching weights and preference sources are not invented. | AD-06, AD-07, AD-08, AD-23, AD-24; OD-06 | [database-design.md §8](database-design.md#8-matchmaking-reservation-design) |
| DBD-22 | Owner (G3) | **PostgreSQL is authoritative for matching correctness; Valkey supports temporary candidate queues and fast lookups.** | OD-28 | [valkey-design.md §6](valkey-design.md#6-match-queue-and-reservation-coordination) |
| DBD-23 | Owner (G3) | **No permanent communication data:** no call-session records, call history, permanent chat, messages, audio or video recording, permanent signaling records, call-quality history or automatic evidence snapshots. Chat and call state exist only for the current session and are cleared at termination. Infrastructure logs keep no call or chat content or unnecessary identifying metadata. | AD-10, AD-12; OD-09, OD-10, OD-24 | [database-design.md §9](database-design.md#9-communication-privacy-transient-and-permanent-data); [valkey-design.md §8](valkey-design.md#8-chat-and-call-cleanup) |
| DBD-24 | Owner (G3) | Moderation and administration tables `moderation.user_reports`, `moderation.report_reviews`, `moderation.user_sanctions`, `moderation.moderation_events`, `administration.admin_users`, `administration.admin_permissions`, `administration.admin_audit_logs`. Reports and decisions are stored; no automatic chat or video evidence; no admin access to live audio or video; retention and access control apply; staff actions stay auditable. Retention and evidence questions stay open. | AD-12, AD-20; OD-09, OD-10, OD-18, OD-20 | [postgresql-schema.md §6](postgresql-schema.md#6-schema-moderation), [§7](postgresql-schema.md#7-schema-administration) |
| DBD-25 | Owner (G3) | Valkey key groups `presence:*`, `session:*`, `match:queue:*`, `match:reservation:*`, `connection:*`, `call:active:*`, `chat:session:*`, `rate_limit:*`, `notification:*`. | — | [valkey-design.md §4](valkey-design.md#4-key-catalogue-by-group) |
| DBD-26 | Owner (G3) | Valkey requirements: explicit TTLs; atomic operations where necessary; safe cleanup and expiry; recovery after restart or data loss; reservation correctness never depends only on volatile state; session chat and call keys deleted at session termination; key ownership, format, expiry and recovery defined. Valkey stays temporary and recoverable. | OD-28 | [valkey-design.md](valkey-design.md) |
| DBD-55 | Owner (G3 approval) | **Guest identity promotion uses the same ARIL ID** when a guest registers. This decides OD-02's central question (option a). | AD-05; OD-02, OD-03 | [data-lifecycle.md §6.2](system-design/data-lifecycle.md#62-guest-to-registered-lifecycle); DBD-64 |
| DBD-68 | Owner (2026-12-11, after G3) | **Permanently reserved ARIL IDs.** `ARIL00000001` Founder: Aniket Raj; `ARIL00000002` Co-Founder: Lakshya Singh; `ARIL00000003` Co-Founder: Rishi Raj; `ARIL00000004` Platform identity: Jingle Mingle; `ARIL00000005` … `ARIL00000010` reserved for future owner-authorized use. Ordinary allocation begins at `ARIL00000011`. Reserved IDs are never assigned to ordinary registrations, reused, or issued after a restore. Realized by: the sequence's start and minimum of 11; the register `identity.aril_reserved_ids` (permanent rows); the ceiling's floor of 10; `reserved_through` in every ARIL ledger entry; the restore check; and the Phase 3 trigger `trg_users_reserved_ids`. Reserving creates no account and grants no role (OD-43). The format and all other ARIL rules are unchanged. Adds a 28th table. | AD-05; OD-01, OD-43 | [postgresql-schema.md §2.1, §2.7](postgresql-schema.md#27-identityaril_reserved_ids-owner-decision-dbd-68), [data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration) |
| DBD-69 | Owner (2026-12-13) | **Usernames (OD-03).** Unique among **registered** accounts, case-insensitive; guest usernames may repeat and are not reserved. 3 to 20 characters; Unicode letters, numbers, space, `_`, `-`, `.`; NFC-normalized for storage. A guest whose name is taken at registration must choose another. Profanity filtering deferred. **Confirmed by the owner (2026-12-13):** the comparison key `username_normalized` is computed in the application as the NFKC-normalized, locale-independent Unicode case-folded name (PostgreSQL `lower()` alone is not used), while the stored and displayed name stays NFC. Unicode letters, combining marks and numbers are allowed, with the approved space and punctuation. A database `UNIQUE` index on `profiles.user_profiles.username_normalized` is the final guard. Leading and trailing whitespace is trimmed and internal runs collapsed before validation and normalization. | OD-03 | [postgresql-schema.md §3.1](postgresql-schema.md), [authentication.md](system-design/authentication.md) |
| DBD-70 | Owner (2026-12-13) | **Password and authentication policy (OD-21).** Password 10 to 128 characters, no composition rules, checked against a locally bundled common-password list. Progressive backoff per account and per source, no hard lockout. Generic "email unavailable" message for duplicates. Squatting risk accepted and recorded. Email verification and delivery stay disabled. Passwords are measured in Unicode code points and are never normalized or trimmed. Email normalization remains DBD-35 (now approved, no longer provisional). | OD-21; AD-25; DBD-35, DBD-67 | [authentication.md §9](system-design/authentication.md) |
| DBD-71 | Owner (2026-12-13) | **Under-18 retry (OD-12), Phase 3 scope.** A persistent, browser-scoped cookie with a **24-hour lifetime** blocks retry after an under-18 declaration. It is a retry deterrent, not age verification. No IP or fingerprinting. The wording is self-declaration. Stronger assurance and report escalation deferred. | OD-12; AD-19 | [authentication.md](system-design/authentication.md) |
| DBD-72 | Owner (2026-12-13) | **Authentication implementation.** A custom Session Manager on Fastify cookie handling; Better Auth is not used. Primitives unchanged from G2: Argon2id, random tokens stored only as hashes, Secure HttpOnly SameSite cookies, CSRF protection, rotation and revocation. Dependencies are verified before installing. | AD-25; G2 | [techstack.md §6](techstack.md) |
| DBD-73 | Owner (2026-12-13) | **Username content rule (OD-03, confirmation).** A username must contain at least one Unicode letter or number, in addition to the DBD-69 length and character rules; names made only of spaces, underscores, hyphens or periods are refused. Added by the Phase 3 implementation and confirmed by the owner. | OD-03, DBD-69 |
| DBD-74 | Owner (2026-12-16, approved) | **Own attributes not collected (OD-04, OD-05).** No `profiles.user_attributes`; no own gender, language or country is stored. Only what the user wants to find is stored. Revisit in Phase 6. | OD-04, OD-05 | [user-profile.md](system-design/user-profile.md) |
| DBD-75 | Owner (2026-12-16, approved) | **Presence and notifications (OD-14, OD-15).** Default visibility `invisible`, meaning excluded from discoverability and from presence exposure, not only hidden in the UI; eligible viewer = saved the user, no block, both active; saving needs no consent. Notifications are in-app only, opt-in globally and per entry, both off by default. Quiet hours and rate caps in Phase 5. | OD-14, OD-15; AD-25 | [saved-and-recent-users.md](system-design/saved-and-recent-users.md) |
| DBD-76 | Owner (2026-12-16, approved with a condition: sanctions are retained subject to a legal-retention review of the period and basis in Phases 8 and 9) | **Deletion (OD-19, OD-22).** Email reserved while pending, freed at purge; restoration is login with the current password; blocks and saved entries deleted in both directions at purge; sanctions kept; public profile is the username only. | OD-19, OD-22; AD-25 | [data-lifecycle.md](system-design/data-lifecycle.md) |
| DBD-78 | Phase 6 implementation (technical detail; owner to confirm with the Phase 6 review) | **Phase 6 storage decisions.** Migration `0011` creates `matching.match_searches`, `matches`, `match_reservations`, `match_events` and `social.connection_requests`, `connection_request_events`; no outbox event type is added (DBD-59: search, match, call and chat are not outbox events). Participant state is derived from rows, never stored. The participation advisory lock (`lockParticipants`, ascending id) is the interim form of AD-08 and is reused by every module that changes participation. A call and its reservations are deleted when it ends (no history). `call:active:<matchId>` is a JSON string (not a Hash) written after commit as a hint; PostgreSQL decides. Queue index keys hash the keyword (`match:queue:idx:kw:<hash>`) so user text never forms a key name. Search preferences are stored as `jsonb` for the life of the search and are deleted with it. | AD-06, AD-07, AD-08, AD-23, DBD-59 | [postgresql-schema.md](postgresql-schema.md) |
| DBD-79 | Phase 6 implementation (provisional; owner decision pending) | **Own attributes stay uncollected through Phase 6 (DBD-74 revisit).** Gender and geography scoring is implemented but neutral (a candidate's gender and location are unknown); languages are matched using each user's selected languages. Collecting own attributes later needs only data capture: the scoring and queue code already read optional `attrs`. | DBD-74, OD-04, OD-05, OD-25 | [matchmaking.md §14](system-design/matchmaking.md) |
| DBD-77 | Phase 4 implementation (technical detail, no owner decision needed) | **Block-set versioning.** New table `social.block_set_versions` gives each user's cached block set a version so a slow writer can never overwrite a newer cache entry; the 17-type outbox constraint (migration 0010) adds `profile.updated` and `visibility.changed`. | AD-16, AD-17 | [postgresql-schema.md](postgresql-schema.md) |
| DBD-80 | Owner (2026-12-22) | **Six launch decisions, all option A (OD-10, OD-11, OD-12, OD-20, OD-29, OD-32).** Reports hold a category and a description only, with no evidence storage (OD-10). Guests are sanctioned on the original identity, with no address or device linkage and an accepted evasion limitation (OD-11). The 18+ gate stays a self-attestation; an unverified accusation never justifies a permanent ban and staff record a finding (OD-12; migration 0015 adds `moderation.report_reviews.underage_finding`). Retention: sessions 30 days, resolved requests 90 days, reports and reviews 1 year after resolution, sanction history 1 year after ending, audit 2 years, outbox 7 days, logs 30 days, metrics 12 months, backups 30 days (OD-20; migration 0015 adds bounded `SECURITY DEFINER` purge functions and replaces the audit trigger so that only entries older than 2 years can be deleted). Privacy-first aggregate analytics in `administration.metrics_hourly` (OD-29). Keywords: 10 of 30 characters, NFC, case-insensitive equality only (OD-32). | OD-10, OD-11, OD-12, OD-20, OD-29, OD-32 | [system-design/open-decisions.md](system-design/open-decisions.md) |
| DBD-81 | Owner (2026-12-22) | **OD-19 and OD-18 implemented (migration 0016).** `moderation.user_reports.reporter_user_id` becomes nullable and `reporter_anonymized_at` records the purge: a purged account's filed reports stay but no longer name the reporter (a CHECK ties the two columns together). `administration.departments` (ten seeded, owner-extendable) and `administration.staff_departments` hold organisation labels and default dashboard focus; **no authorization query reads them**. | Reports keep their accountability and the OD-20 schedule; departments never narrow a founder's rights | OD-18, OD-19 |

## 4. Derived technical decisions

| ID | Kind | Decision | Derived from |
|---|---|---|---|
| DBD-27 | Derived | **Participant state is derived from transient rows** (`match_searches` = queued; `match_reservations` with a `connecting` or `active` match = reserved or in call; neither = idle). A unique index on `match_reservations.user_id` enforces one reservation or match per user. | DBD-21, DBD-22; AD-06 |
| DBD-28 | Derived | **Participation lock protocol:** every write that affects matchability locks the affected `identity.users` rows `FOR NO KEY UPDATE` in ascending `user_id` order before checking or writing. | DBD-21 (re-check at reservation); AD-08 |
| DBD-30 | Derived | `identity.users` holds **no personal data** and is **never deleted**; it is the permanent tombstone that retires the ARIL ID. | DBD-10, DBD-13 |
| DBD-32 | Derived | Transient matching rows are **deleted when their search or call ends**; no ended-match row is kept. | DBD-08, DBD-23 |
| DBD-34 | Derived | `identity.credentials.email_status` may only be `unverified`; there is **no verification token, reset token or email-sent column** anywhere. | DBD-04; AD-25 |
| DBD-39 | Derived | Allowed values use `text` plus `CHECK` constraints; opaque references are random UUIDs; registered-only relationships use composite foreign keys on `(user_id, identity_kind)`. | DBD-11, DBD-16 |
| DBD-51 | Derived | **Transaction-pooling compatibility:** no session advisory locks, no `LISTEN`/`NOTIFY` on pooled connections, no temporary tables, `SET LOCAL` only; migrations and backups use direct connections. | DBD-05 (no permanent connection per serverless instance) |
| DBD-52 | Derived | **No server-side chat evidence buffer.** Valkey keeps only a per-call sequence, de-duplication IDs and messages awaiting delivery during the peer's disconnect grace. | DBD-23; replaces the OD-09 interim assumption |
| DBD-53 | Derived | Because reservations and matches live in PostgreSQL, **an active call can survive a Valkey restart** if both clients reconnect within the grace period. Earlier documents said such calls are treated as ended. | DBD-22 |

### 4.1 Mandatory G3 review corrections

The owner required these corrections before G3 could be marked approved. Each resolution is incorporated in the documents named.

| ID | Correction required by the owner | Resolution | Realized in |
|---|---|---|---|
| DBD-56 | Correct the exact-two-participant invariant; a three-participant cycle must be impossible at the database level. | `matching.matches` stores the ordered pair (`low_user_id < high_user_id`). Each reservation's generated pair must equal the match's pair (composite foreign key), each user holds one reservation, the reverse row is required by a deferred mutual key, and the match requires its lower participant's row by a deferred key. A three-row cycle, a one-sided match and an empty match cannot commit. | [postgresql-schema.md §5.2, §5.3](postgresql-schema.md#53-matchingmatch_reservations); [database-design.md §8.2](database-design.md#82-the-reservation-transaction) |
| DBD-57 | Revise the unlogged-table proposal: verify provider support, define crash recovery, and do not use unlogged tables without a complete and verified recovery design. | Provider support cannot be verified while no provider is chosen (OD-41), so **the matching tables are logged** (DBD-31 replaced). Crash recovery: every live row has a deadline extended only while the user is connected (new `matches.liveness_deadline_at`); sweeps run at once after any restart. Logical backups exclude `matching` data; snapshot methods that cannot exclude it need the owner's decision under OD-42. | [postgresql-schema.md §5](postgresql-schema.md#5-schema-matching); [data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration) |
| DBD-58 | Guarantee that stale Valkey call and chat keys are removed. | Every `call:active:*` and `chat:session:*` key has a TTL refreshed only by a live call; the call-end step deletes them; a reconciliation sweep (`SCAN`, every [provisional: 60 s] and after any restart) deletes keys whose match row is gone. | [valkey-design.md §8](valkey-design.md#8-chat-and-call-cleanup) |
| DBD-59 | Restrict durable outbox payloads to durable domain events; never persist call-specific metadata, chat content, signaling payloads or participant references. | Fifteen durable event types enforced by `ck_outbox_events_type`; per-type payload allow-lists; no match, call, chat or signaling event uses the outbox (they go straight to Pub/Sub and recover from PostgreSQL state). | [postgresql-schema.md §8](postgresql-schema.md#8-schema-platform); [database-design.md §10](database-design.md#10-transactional-outbox-and-event-delivery) |
| DBD-60 | Specify outbox consumer idempotency, retries, ordering and failure recovery. | At-least-once dispatch; `SKIP LOCKED` claims with leases; per-aggregate ordering; `consumed_events` written in the same transaction as each PostgreSQL effect; idempotent Valkey effects; exponential backoff; dead events with alerts and audited re-queue or skip; claim expiry after a dispatcher crash; polling as well as Pub/Sub wake-ups. | [postgresql-schema.md §8.1](postgresql-schema.md#81-platformoutbox_events) |
| DBD-61 | Document presence-key TTL exceptions and periodic cleanup. | All keys without a TTL or with members that cannot expire are listed, with a key-level TTL where possible and cleanup jobs with stated bounds. | [valkey-design.md §4.11](valkey-design.md#411-ttl-exceptions-and-periodic-cleanup-correction-dbd-61) |
| DBD-62 | Replace ARIL restore advancement based on allocation-rate estimates with an auditable high-water-mark restoration procedure. | New table `identity.aril_allocation_ceiling` and trigger: the database refuses any ID above a ceiling that is always written first to an append-only, hash-chained ARIL ledger outside the database and its backups. A restore sets the counter to the highest of the ledger ceiling and the restored values, and records every value in the audit log; an unreadable ledger stops allocation. The ledger location is part of OD-42. | [postgresql-schema.md §2](postgresql-schema.md#2-schema-identity); [data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration) |
| DBD-63 | Correct the guest-session invariants. | The guest-session foreign key includes the identity's kind and `active` status, so a guest session exists only for an active guest and must be deleted before the identity expires or is promoted. One session per identity; an expired guest never gets a new one. | [postgresql-schema.md §2.5](postgresql-schema.md#25-identityguest_sessions) |
| DBD-64 | Correct guest promotion. | One promotion path (same ARIL, DBD-55), in one transaction under the participation lock: check an active guest with a valid session, delete the guest session, change the same row to `registered`, insert credentials, profile and session. Database keys enforce the order. | [data-lifecycle.md §6.2](system-design/data-lifecycle.md#62-guest-to-registered-lifecycle); [database-design.md §6](database-design.md#6-transaction-boundaries) |
| DBD-65 | Correct the session replacement references. | The replacement key is `(replaced_by_session_id, user_id)`, so a replacement belongs to the same user; a session names at most one replacement and is replaced at most once; only rotated sessions name one, never themselves. Cleanup deletes chains in one statement instead of `ON DELETE SET NULL`. | [postgresql-schema.md §2.4](postgresql-schema.md#24-identitysessions) |
| DBD-66 | Correct the moderation-event parent relationships. | `subject_user_id` is required and tied by composite keys to the report's reported user and the sanction's user; each event type requires its parent; neither parent cascades. Sanctions based on a report must target the reported user, and a review's sanction must belong to its report. Retention deletes a case in one ordered transaction. | [postgresql-schema.md §6](postgresql-schema.md#6-schema-moderation) |
| DBD-67 | Reject the per-instance-only rate-limit fallback as a global protection; define safe behaviour when Valkey is unavailable. | Abuse-sensitive operations without a durable record (login, registration, guest creation, staff login) fail closed; writes that leave durable rows are limited globally from PostgreSQL; real-time operations are refused; safety and exit actions stay allowed; other writes fail closed. Per-instance limiting runs only as an extra local guard. | [valkey-design.md §4.8](valkey-design.md#48-rate_limit) |

The match-event participant key (`fk_match_events_participant`) was tightened at the same time, so a match event can only name a participant of that match.

## 5. Approved proposals

Proposed by the G3 design and approved by the owner with G3 on 2026-12-11. Where a proposal depends on an open decision, the dependent value stays provisional until that decision is made.

| ID | Approved proposal | Why | Still depends on |
|---|---|---|---|
| DBD-29 | **Guest identities are `identity.users` rows** from guest creation, drawing from the same ARIL sequence. | Blocks, reports and sanctions against guests use real foreign keys; consistent with DBD-55 | — |
| DBD-33 | **Rematch cooldown kept only in Valkey.** | A policy preference, not a safety rule; must not become a permanent pair history | OD-06 (duration) |
| DBD-35 | **Email normalization for uniqueness: `lower(btrim(address))`**, with no removal of dots or `+` tags. | Simple and predictable, no provider-specific rules | OD-21 (password policy and lockout stay open) |
| DBD-36 | **Sessions store no IP address and no user agent.** | Data minimization | OD-20, OD-26 |
| DBD-37 | **Session and timeout parameters are configuration**: registered idle and absolute lifetimes, guest and anonymous session lifetimes, `last_used_at` write interval, connect timeout, disconnect grace, lease TTL, liveness interval. | No such values exist in the requirements | The **values** are still to be set |
| DBD-38 | **Staff sessions are kept in Valkey only**, with short TTLs. | Short-lived, low volume; a Valkey loss only forces staff to log in again | OD-18 |
| DBD-40 | **A seventh schema, `platform`**, holding one shared `outbox_events` table and `consumed_events`. | AD-16 requires an outbox; one table gives one dispatcher and one ordering rule | — |
| DBD-41 | **Event Bus realization: PostgreSQL outbox processed by Background Workers, plus Valkey Pub/Sub for transient deliveries.** No Valkey Streams, no `LISTEN`/`NOTIFY`. Also stated explicitly by the owner in the G3 approval. | Durable events without another service; compatible with transaction pooling | — |
| DBD-42 | **`administration.configuration_versions`** for versioned runtime configuration. | Required by the Admin configuration module | — |
| DBD-43 | **Valkey persistence off and `noeviction`.** | Nothing needs to survive a restart; chat text never reaches disk; no silent eviction of safety-relevant keys | OD-41 (whether a provider forces persistence) |
| DBD-45 | **Database roles:** schema owner for migrations only; one application role without `DELETE` on `identity.users` and with only `INSERT`/`SELECT` on the audit log; a separate retention role; a read-only operator role. | Least privilege; enforces tombstones and the append-only audit log | OD-41 (provider role limits) |
| DBD-46 | **Short retention** for revoked or expired sessions, resolved connection requests and dispatched outbox events. *Periods set by the owner on 2026-12-22 (DBD-80): 30 days, 90 days, 7 days.* | Minimization by default | OD-20 |
| DBD-47 | **No PostgreSQL job-runner library initially.** Sweeps are idempotent queries on indexed deadline columns. | Fewer dependencies | — |
| DBD-48 | **Cross-schema foreign keys allowed only toward `identity.users`, and toward `administration.admin_users` for staff actor columns.** | Referential integrity at the identity root; actor columns record who acted | — |
| DBD-49 | **Hash-chained audit log entries** (`previous_hash`, `entry_hash`). | Tamper evidence | OD-18 |
| DBD-50 | **At most one active Super Admin**, enforced by a partial unique index. | The requirements name one Super Admin | OD-18 |
| DBD-54 | **Keyed hashes for IP addresses and free-text keywords in Valkey key names.** | No raw IP or user text in the keyspace | OD-26, OD-32 |

## 6. Rejected or replaced proposals

| ID | Original proposal | Status | Replaced by | Reason |
|---|---|---|---|---|
| DBD-12 | After a restore, advance `identity.aril_counter` by the restored value plus peak allocation rate × lost interval, plus a margin | **Replaced** | DBD-62 | The owner rejected an estimate; the restore must use an auditable high-water mark |
| DBD-31 | Create the four `matching` tables `UNLOGGED` | **Replaced** | DBD-57 | Provider support is unverified, and no complete, verified recovery design existed for unlogged tables |
| DBD-44 | If Valkey is unreachable, each instance applies conservative in-process limits | **Rejected as a global protection** | DBD-67 | Per-instance limits multiply with the number of instances |
| — | Mutual-peer pairing by `UNIQUE (match_id, peer_user_id)` plus a deferred peer-row key (earlier form of DBD-27) | **Replaced** | DBD-56 | It allowed a three-participant cycle |
| — | OD-02 option (b), a new ARIL ID at registration, and its transaction path | **Not used** | DBD-55 | Owner decision |

## 7. Open decisions retained

All existing OD numbers are preserved. **No OD item was closed by inference.** The owner's G3 approval decided OD-02's central question (DBD-55). OD-28's design was approved, and OD-28 closes only after the Phase 6 tests.

| OD | Question (short) | Effect on the database design | Status |
|---|---|---|---|
| OD-01 | ARIL continuation alphabet and rollover sequence | Sequence maximum 99,999,999, `ck_users_aril_numeric` and the ceiling range cover the numeric range only; allocation refuses beyond it. **The rollover is not defined.** | Open |
| OD-02 | Guest ARIL allocation and promotion | Same sequence; promotion keeps the same ARIL ID | **Decided by the owner (DBD-55).** Username carry-over follows OD-03. |
| OD-03 | Username format and uniqueness | `username_normalized` gets a UNIQUE index; format enforced in the application and by check constraints | **Decided by the owner (DBD-69)**, including the comparison-key rule. |
| OD-04 | Source and options of own gender | `profiles.user_attributes` unused for gender until decided; gender windows treat unknown as neutral | Open |
| OD-05 | Source of own languages and location | `profiles.user_attributes` unused until decided; `source` has no allowed values | Open |
| OD-06 | Matching weights, relaxation stages, gender window, cooldown, queue timeout | Stage check allows two stages; cooldown and window in Valkey; no weights stored | Open |
| OD-09 | Chat limits and any abuse-prevention buffer | **Partly constrained by the owner:** no automatic evidence snapshots (DBD-23). Message length and rate limits are still open. | Open (narrowed). **Decided 2026-12-22:** 1,000 characters, 10 messages per 10 s per user, burst allowed, no chat storage |
| OD-10 | Visual evidence for reports | No evidence table or column | **Decided 2026-12-22 (DBD-80):** category and description only; no evidence storage |
| OD-11 | Guest sanctions and ban evasion | `user_sanctions` accepts guest identities; no address or device signal is stored | **Decided 2026-12-22 (DBD-80):** original identity, rate limits, no linkage, evasion accepted |
| OD-12 | Age assurance and underage handling | No age-assurance data stored beyond `age_confirmed_at`; `issued_by_kind = 'system'` allows an interim restriction if adopted | **Decided 2026-12-22 (DBD-80)** except third-party age assurance, deferred to a pre-launch review (Phase 3 retry rule: DBD-71) |
| OD-13 | Online counter semantics | `presence:anon` exists only if anonymous sessions are counted | Open |
| OD-14 | Presence eligibility, default visibility, unblock behaviour | No default visibility in the schema; saved relationships reappear after unblock unless decided otherwise | Open |
| OD-15 | Notification channels and opt-in granularity | Global and per-entry opt-in columns exist | Open |
| OD-16 | Request expiry, rate limits, scope | Registered-only constants; expiry column; limits in Valkey, or from PostgreSQL rows while Valkey is down | Open |
| OD-18 | Staff identity, MFA, permissions, PII access | Staff accounts separate; no MFA columns yet; permission catalogue open | Open. **Decided 2026-12-22 (DBD-81):** all three founders hold every permission; departments are labels; matrix awaits sign-off |
| OD-19 | Account deletion details | Email freed at purge; blocks deleted at purge (provisional); reports by or about purged users undecided | Open. **Decided 2026-12-22 (DBD-81):** blocks deleted both ways; reports kept under OD-20 with the reporter anonymized |
| OD-20 | Retention periods per data class | Periods decided ([data-lifecycle.md §3.3](system-design/data-lifecycle.md#33-retention-schedule)); backups and logs are policy only | **Decided 2026-12-22 (DBD-80)**; OD-19 and OD-42 stay open |
| OD-21 | Password policy, lockout, email normalization | Normalization (DBD-35) approved; password policy, backoff and duplicate-email message decided (DBD-70) | Open only for future email verification |
| OD-22 | Public profile contents | Only the username is projected | Open |
| OD-23 | Camera enhancement settings | `enhancement_preferences` is an unconstrained object | Open |
| OD-25 | Geography reference data | Continent and country codes unconstrained | Open |
| OD-26 | Jurisdiction, data residency, legal records | Provider regions, legal holds and separate legal-record storage not designed | Open. **Policy 2026-12-22:** pre-launch gate; no jurisdiction chosen; no legal hold promised |
| OD-27 | SLOs, RPO, RTO | **Partially decided 2026-12-23; provisional RPO ≤ 15 minutes and RTO ≤ 4 hours approved; availability, time-to-match and call-setup-success targets remain unspecified; validation pending.** No recovery capability is claimed ([docs/phase-9-od27-decision.md](docs/phase-9-od27-decision.md)) | Partially decided |
| OD-28 | Reservation state machine and Valkey failure recovery | **Design approved with G3** ([database-design.md §8](database-design.md#8-matchmaking-reservation-design)); closes only after the Phase 6 concurrency and recovery tests | Open (design approved) |
| OD-29 | Analytics | `administration.metrics_hourly` holds counts only (migration 0015) | **Decided 2026-12-22 (DBD-80)** |
| OD-30 | Topology | Single database instance and single Valkey instance assumed for the initial target | Open |
| OD-32 | Keyword normalization and limits | Normalized keyword columns, limits in the application | **Decided 2026-12-22 (DBD-80)** |
| OD-34 | Account recovery while email is unverified | No recovery path in the schema | Open |
| **OD-39** | Profile-picture policy | **No picture column or storage** | Open |
| **OD-40** | Connection pooling and provider connection limits | Design is transaction-pooling compatible (DBD-51); pool sizes not set | Open |
| **OD-41** | Hosting providers under the ₹0 target | Provider support for roles, separate databases, triggers, generated-column foreign keys, Valkey Pub/Sub, `SCAN` in ACLs, persistence and connection limits to verify | Open |
| **OD-42** | Backup method, location and retention under free-tier hosting | Requirements defined ([data-lifecycle.md §6.7](system-design/data-lifecycle.md#67-backup-and-restoration)); method not chosen. **Now also covers:** the ARIL ledger location (needed before the first production identity) and whether snapshot backups that cannot exclude `matching` data are acceptable | Open. **Policy approved 2026-12-22**; nothing deployed or tested ([docs/backup-and-restore-policy.md](docs/backup-and-restore-policy.md)) |

The owner's minimum list maps as follows: ARIL rollover → OD-01; guest promotion → OD-02 (decided); username → OD-03; gender, language and location sources → OD-04, OD-05; profile pictures → OD-39; account recovery → OD-34; matching parameters → OD-06; reservation state machine and Valkey failure recovery → OD-28; moderation retention and evidence → OD-20, OD-09, OD-10; deletion details → OD-19; age assurance → OD-12; jurisdiction and residency → OD-26; backup retention and recovery objectives → OD-42, OD-27, OD-20; connection pooling → OD-40.

## 8. Conflicts found and how they were reconciled

| # | Conflict | Reconciliation |
|---|---|---|
| C-1 | The roadmap and several documents expected one file, `database.md`, for G3. The owner asked for five documents. | The five documents replace `database.md`. References in [Phases.md](Phases.md), [techstack.md](techstack.md), [open-decisions.md](system-design/open-decisions.md), [authentication.md](system-design/authentication.md) and [memory.md](memory.md) point to them. The dated EdgeFlow assessment still mentions `database.md` as written at the time; it was left unchanged as a historical record. |
| C-2 | [techstack.md](techstack.md) still described a pending proposal: Valkey optional, one VPS with Docker Compose, Caddy or Nginx, an authentication-library comparison, WAL archiving on the server. G2 approved Valkey in use, zero-cost hosting, Caddy and in-house authentication. | The G2 approval was recorded at the top of [techstack.md](techstack.md) and in §16, with a list of the body sections it supersedes. **The body of [techstack.md](techstack.md) and [deployment-and-scalability.md](system-design/deployment-and-scalability.md) were not rewritten**; that needs the owner's instruction. |
| C-3 | [video-call.md](system-design/video-call.md) and [matchmaking.md](system-design/matchmaking.md) keep participant state, reservations and calls in the Ephemeral State Store, with the atomic check there. The owner made PostgreSQL authoritative for matching correctness. | The G3 documents move them to PostgreSQL (DBD-22, DBD-27). The component documents are **not yet edited**; they are updated in the phase that implements them, before that phase starts. |
| C-4 | The OD-09 interim assumption, [live-chat.md](system-design/live-chat.md) and [reporting-and-moderation.md](system-design/reporting-and-moderation.md) describe a call-scoped chat buffer that can be snapshotted into a report. The owner rejected automatic evidence snapshots. | OD-09 was annotated in [open-decisions.md](system-design/open-decisions.md). The G3 design has no evidence buffer (DBD-52). The component documents still say "if OD-09 allows", which is now never; they are to be updated as in C-3. |
| C-5 | [video-call.md](system-design/video-call.md) §9 and [identity-and-aril-id.md](system-design/identity-and-aril-id.md) §3.3 keep call records and call-participant references for a post-call report window. The owner requires call state to be cleared at termination. | Call rows and participant references are deleted at call end. A report after the call uses the **recent-entry reference**, which is page-session scoped (AD-15). Component documents to be updated as in C-3. |
| C-6 | [authentication.md](system-design/authentication.md) §3.1 puts guest sessions in the Ephemeral State Store. | A PostgreSQL row with `expires_at` and an expiry sweep, plus a Valkey cache. Guest preferences stay in Valkey only. |
| C-7 | [matchmaking.md](system-design/matchmaking.md) §6.2 allows persisting registered users' gender windows. That would be a durable record of past partners. | Gender windows are Valkey-only with a TTL. |
| C-8 | [memory.md](memory.md) and [techstack.md](techstack.md) §13 say profile pictures are not a requirement; the owner's G3 brief says the profile-picture policy is unresolved. | No picture column or storage is designed. The policy is recorded as **OD-39** (open). The requirements baseline is unchanged. |
| C-9 | [video-call.md](system-design/video-call.md) §10 and [observability-and-recovery.md](system-design/observability-and-recovery.md) §10.1 treat calls as ended after an ephemeral-store loss. | With PostgreSQL authoritative, calls can survive if clients reconnect (DBD-53). The documents are to be updated as in C-3. |
| C-10 | The OD-21 text said the email normalization rule would be "recorded in `database.md`". | The rule is approved with G3 (DBD-35); OD-21 stays open for password policy and lockout. |
| C-11 | Free-tier hosting (G2) may conflict with parts of the approved stack: EdgeFlow as a C++ Docker service with its own registry database, Caddy terminating TLS where a platform may already terminate it, coturn needing UDP ports, and PostgreSQL features such as several roles, a second database and triggers. **None of this was verified** [verify]. | Recorded as **OD-41** without changing the approved direction. If verification shows an incompatibility, the evidence goes to the owner before any change (G2 rule). |
| C-12 | [deployment-and-scalability.md](system-design/deployment-and-scalability.md) §11.3 and [techstack.md](techstack.md) §11.3 rely on WAL archiving on a self-managed server for point-in-time recovery. | No longer assumed. Backup method recorded as **OD-42**. |
| C-13 | [identity-and-aril-id.md](system-design/identity-and-aril-id.md) §3 and [open-decisions.md](system-design/open-decisions.md) OD-02 still present both promotion options. | OD-02 is marked decided in [open-decisions.md](system-design/open-decisions.md), and a note was added under the diagram in [identity-and-aril-id.md](system-design/identity-and-aril-id.md). |

## 9. Validation record

The checks below were run by script on 2026-12-11, after the mandatory corrections were incorporated and the cross-references updated.

| # | Check | Result |
|---|---|---|
| 1 | Internal links and anchors in all Markdown files; code fences balanced; table column counts consistent | **Pass:** 34 files, 912 links; every relative link and anchor resolves; no unbalanced fence; no table column mismatch |
| 2 | Every foreign key in [postgresql-schema.md §9](postgresql-schema.md#9-foreign-key-summary) references a defined table and column, matches its definition in the table section, and targets a primary key or unique constraint | **Pass:** 45 foreign keys in the summary, 45 definitions in the table sections; all source and target columns exist; every target is a primary key or a listed unique constraint |
| 3 | Unique constraints and indexes in §10 match the table sections exactly, and every indexed column exists | **Pass:** 32 unique (`uq_`) and 30 non-unique (`ix_`) names, each listed under its own table; every indexed column exists |
| 4 | ER diagrams contain exactly the tables and one relationship per foreign key | **Pass:** 28 entities for 28 tables (27 at G3 approval; `identity.aril_reserved_ids` added by DBD-68); 45 relationship lines for 45 foreign keys, with equal counts for every table pair; every attribute shown exists |
| 5 | No permanent call or chat table; no call, chat or participant data in the outbox | **Pass:** no `communication` schema; no table for calls, chat, messages, signaling, recordings, quality data or evidence; none of the 15 outbox event types names a match, call, chat or signal |
| 6 | ARIL rollover remains unresolved | **Pass:** OD-01 open; the sequence and the ceiling range stop at 99,999,999; no continuation alphabet or sequence is defined |
| 7 | No email verification or email password reset introduced | **Pass:** no verification, reset or email-sent column or key; `email_status` is constrained to `unverified` |
| 8 | OD and AD references consistent | **Pass:** OD-01 … OD-42 defined, no reference to an undefined OD; AD-01 … AD-26 defined, no reference to an undefined AD; still exactly 10 phases |
| 9 | No implementation files, SQL migrations, packages or deployment files | **Pass:** the project folder contains only Markdown files; it is not a git repository; the EdgeFlow repository has no changes (commit `169b4c8`); `techstack_revised.md` is unchanged |
| 10 | Correction checks: no `UNLOGGED` table remains in use; no estimate-based ARIL advance remains; no per-instance-only fallback remains | **Pass:** `UNLOGGED`, the allocation-rate estimate and the in-process fallback appear only as replaced or rejected history (section 6) and in the corrections that replace them |

**Not validated by script:** the [verify] items (PostgreSQL and Valkey behaviour on the chosen providers) cannot be checked until providers are chosen (OD-41). They are listed in [memory.md](memory.md) for re-verification at Phase 1 start. **Remaining documentation conflicts:** C-2 to C-5, C-9 and C-12 in section 8, deferred as stated there.

## 10. Consequences and dependencies

| Phase ([Phases.md](Phases.md)) | Uses from G3 | Needs first |
|---|---|---|
| 1 | Schema and migration tooling, database roles (DBD-45), sequence, ARIL ceiling and development ledger, `platform` outbox and dispatcher, connection pooling | G0, G1; OD-40 for pool sizes; OD-41 for development parity |
| 3 | `identity.*`, `profiles.user_profiles`, `session:*`, guest promotion | OD-03, OD-21 parts, DBD-37 values |
| 4 | `profiles.*`, `social.saved_users`, `social.blocked_users`, deletion and purge | OD-14, OD-19 |
| 5 | `presence:*`, `connection:*`, `notification:*`, Pub/Sub, presence cleanup job | OD-13, OD-15 |
| 6 | `matching.*`, `match:queue:*`, `match:reservation:*`, connection requests; **the OD-28 concurrency and recovery tests** | OD-04, OD-05, OD-06, OD-16, OD-25, OD-32 |
| 7 | `call:active:*`, `chat:session:*`, call-end cleanup and the call-key reconciliation sweep | OD-07, OD-09 |
| 8 | `moderation.*`, `administration.*` | OD-18 (OD-10, OD-11, OD-12 decided 2026-12-22) |
| 9 | Retention sweeps (the OD-20 periods are decided and built in Phase 8), restore drill with the ARIL high-water-mark procedure, privacy tests | OD-42 |
| 10 | Production PostgreSQL, Valkey, backups and the ARIL ledger on the chosen providers | OD-26, OD-27, OD-30, OD-41, OD-42 |

**Tests that G3 implies:** concurrent reservation of overlapping pairs; an attempted three-participant cycle and a one-sided match must fail at commit; block or sanction racing a reservation; deletion racing a reservation; Valkey flush during queueing and during calls; PostgreSQL restart with live searches and calls (deadline sweeps); stale `call:active:*` and `chat:session:*` keys removed by TTL and by the sweep; outbox redelivery, handler retry, poison event, dispatcher crash and per-aggregate ordering; outbox payload allow-lists reject call, chat and participant fields; Valkey outage: login fails closed, reports limited from PostgreSQL, block still allowed; guest-session and promotion ordering enforced by keys; session replacement across users rejected; moderation event with a mismatched subject rejected; purge racing restoration; restore drill with the ARIL high-water mark and audit entry; no chat or call data after call end; logs without chat text or signaling payloads.

## 11. Approval status

- G2: **approved by the owner (2026-12-11).**
- G3: **approved by the owner (2026-12-11), subject to the mandatory review corrections in section 4.1, which are incorporated in this version.**
- G0 and G1: **approved by the owner on 2026-12-11** ([architecture.md](architecture.md)). Phase 1 is authorized, completed and verified (2026-12-11).
- Phase 1 implements migrations `0001`–`0003` (the seven schemas, the group roles of DBD-45, the `platform` outbox tables, the ARIL sequence starting at 11, the reservation register of DBD-68 and the ceiling) with the names in [postgresql-schema.md](postgresql-schema.md). The migration runner keeps its history in a tooling schema, `jingle_migrations`, outside the seven approved schemas and the 28-table count. This is tooling metadata, not a domain table, and is flagged for owner awareness ([Phases.md](Phases.md) Phase 1, section I).
