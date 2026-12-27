# Identity and the ARIL ID System

> **Implementation status: this is a design document; what is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

Every identity in Jingle Mingle, guest or registered, has a unique internal **ARIL ID**. This document defines the identity model, the format and allocation of ARIL IDs, the rules that keep them internal, the opaque references that clients use instead, and guest-to-registered migration.

## 2. Responsibilities

- Allocate ARIL IDs deterministically, atomically and safely under concurrency, and never reuse them (AD-05).
- Bind each guest identity (temporary) and registered account (permanent) to exactly one ARIL ID.
- Keep ARIL IDs out of every user-facing surface: UI, API responses, URLs, chat, public profiles, notifications, emails (AD-04).
- Issue and resolve **opaque references** so clients can act on other users without seeing their IDs.
- Use ARIL IDs internally for saved users, blocking, recent-user references, rematching, reports, sanctions and audit.

## 3. Main Components

| Component | Responsibility |
|---|---|
| ARIL Allocator | A monotonic durable counter plus the deterministic encoding function `encode(n)`. |
| Identity Registry | The mapping from ARIL ID to identity kind (guest or registered), status and creation time, plus tombstones for purged and expired identities. |
| Reference Service | Issues and resolves scoped opaque references (see 3.3). |

### 3.1 Format

- Exactly 12 characters: the prefix `ARIL` followed by an 8-character suffix.
- The specified sequence:
  1. `ARIL00000001` … `ARIL99999999` (numeric range)
  2. `ARIL0A000001` … `ARIL0A999999`
  3. `ARIL0B000001` … `ARIL0B999999`
  4. "continue the defined alphanumeric sequence"
- **The continuation after step 3 is not derivable from the specification and is recorded as OD-01.** This document deliberately does not define it.

### 3.1.1 Permanently reserved IDs (owner decision 2026-12-11, DBD-68)

| ARIL ID | Reservation |
|---|---|
| `ARIL00000001` | Founder: Aniket Raj |
| `ARIL00000002` | Co-Founder: Lakshya Singh |
| `ARIL00000003` | Co-Founder: Rishi Raj |
| `ARIL00000004` | Platform identity: Jingle Mingle |
| `ARIL00000005` … `ARIL00000010` | Reserved for future owner-authorized use |

- **Ordinary allocation begins at `ARIL00000011`.** The counter's start and minimum are 11, so it can never return a reserved value, not even after a backup restore.
- Reserved IDs are never assigned to ordinary registrations or guests, never reused and never released.
- The reservations are held in the database (`identity.aril_reserved_ids`, [../postgresql-schema.md §2.7](../postgresql-schema.md#27-identityaril_reserved_ids-owner-decision-dbd-68)) and recorded in every entry of the external ARIL ledger (`reserved_through = 10`), so the restore procedure checks them from outside the database ([data-lifecycle.md §6.7](data-lifecycle.md#67-backup-and-restoration)).
- **Reserving an ID creates no account and grants no role.** How an account is created on a reserved ID, and how any privileged role is assigned, is a separate, owner-authorized and audited procedure that is not yet designed (OD-43). Until it exists, the database refuses every identity row with a reserved number.

### 3.2 Allocation design (AD-05)

```mermaid
flowchart LR
    REQ["Allocation request"] --> TX["Durable transaction"]
    TX --> INC["Atomically increment counter n<br/>(n >= 11; 1-10 reserved)"]
    INC --> ENC["suffix = encode n"]
    ENC --> INS["Insert identity row, unique on ARIL ID"]
    INS --> COMMIT["Commit"]
    COMMIT --> OUT["Return ARIL ID to the calling module only"]
```

- **Counter:** a single durable, monotonically increasing integer, incremented atomically in the same transaction that inserts the identity row. It starts at **11**; 1–10 are the reserved IDs of section 3.1.1 and are never produced by the counter.
- **Encoding function:** `encode(n)` maps the counter value to the suffix. For the numeric range, `encode(n)` is `n` zero-padded to 8 digits, for `1 ≤ n ≤ 99,999,999`. Mapping for `n ≥ 100,000,000` is defined only once OD-01 is resolved. Until then, the allocator **refuses** to allocate past the numeric range instead of guessing.
- **Uniqueness backstop:** a uniqueness constraint on the ARIL ID column makes a collision impossible even if the counter is misused.
- **Never reuse:** the counter never decreases. Purged accounts and expired guest identities leave **tombstones**, so an ID is never issued again (AD-21).
- **Gaps:** if a transaction aborts after incrementing, the counter value may be skipped, depending on the store. The sequence stays deterministic and strictly increasing but may have gaps. Whether gaps are acceptable is noted under OD-01.
- **Exhaustion monitoring:** the allocator emits remaining-capacity metrics per range ([observability-and-recovery.md](observability-and-recovery.md)).

### 3.3 Opaque references (AD-04)

| Reference | Scope | Issued when | Resolves to | Lifetime |
|---|---|---|---|---|
| Call participant reference | One call, one viewer | `match.found` | The peer's ARIL ID within that call | Call duration plus the report window (OD-09) |
| Recent-entry reference | One page session, one viewer | Call completed | The peer's ARIL ID | Until page-session expiry, logout or account switch (AD-15) |
| Saved-entry reference | One saved relationship | `SaveUser` | The saved relationship record | Until the relationship is removed |
| Blocked-entry reference | One block | `BlockUser` | The block record | Until the block is removed |
| Request reference | One connection request | `SendConnectionRequest` | The request record | Until the request is resolved or expires |

References are random, non-enumerable and bound to the viewer. A reference presented by any other session is rejected. They carry no information about the ARIL ID.

## 4. Inputs and Outputs

- **Inputs:** allocation requests from Identity & Access (guest creation, registration); resolution requests from modules handling client operations.
- **Outputs:** ARIL IDs (internal only), opaque references (to clients), tombstones.

## 5. Interactions with Other Components

- **Authentication** ([authentication.md](authentication.md)): asks for allocation during guest creation and registration.
- **Social Graph, Call Orchestrator, Moderation, Connection Requests:** store ARIL IDs and resolve opaque references.
- **Account Lifecycle:** tombstones IDs on purge ([data-lifecycle.md](data-lifecycle.md)).
- **Admin:** staff with permission may see ARIL IDs in the Admin Console. The restriction "users cannot view or search ARIL IDs" applies to users, not to authorized staff (OD-18).

## 6. Data Flow

### 6.1 Guest-to-registered migration

```mermaid
flowchart TD
    G["Guest identity: username, temporary ARIL ID"] --> R{"Registers"}
    R -->|"OD-02 option a: promote"| P["Account keeps the guest ARIL ID. Blocks and references against it persist."]
    R -->|"OD-02 option b: new ID"| N["Account gets a new ARIL ID. The guest ID is tombstoned."]
    P --> U["Username carried over, subject to OD-03"]
    N --> U
    U --> S["Session rotated. Page-session state reset. Recent Users cleared as an account switch."]
```

Interim assumption (OD-02): option a, promotion.

**Owner decision (2026-12-11, G3 approval):** option a. A guest who registers keeps the same ARIL ID ([../database-decisions.md](../database-decisions.md) DBD-55). Option b is not used. The transaction is in [data-lifecycle.md §6.2](data-lifecycle.md#62-guest-to-registered-lifecycle).

## 7. API / Event Boundaries

- No public operation accepts or returns an ARIL ID.
- Internal events (`identity.created`, `identity.promoted`, `account.purged`) carry ARIL IDs on the internal Event Bus only. The bus is never exposed to clients. Deliveries to clients go through a separate, sanitized delivery channel ([realtime-communication.md](realtime-communication.md)).

## 8. Authentication and Authorization

- Allocation can be called only by the Identity & Access module.
- Reference resolution checks that the presenting session is the reference's bound viewer.
- Users cannot search by ARIL ID. No user-facing search on ARIL IDs exists at all.

## 9. Security and Privacy Considerations

- ARIL IDs are sequential and therefore enumerable. That is acceptable **only because** they are never exposed. Any accidental exposure (logs shipped to clients, error messages, URLs) is a security defect.
- Response serialization uses an allow-list, so internal identifier fields cannot be returned by accident.
- Server logs containing ARIL IDs are access-controlled operational data ([data-lifecycle.md](data-lifecycle.md)).

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Two concurrent allocations | The atomic increment serializes them. The uniqueness constraint is the final guard. |
| Transaction abort after increment | A gap; no duplicate. |
| An insert names a reserved number (1–10) | Refused by the database (trigger `trg_users_reserved_ids`, Phase 3) until the owner-authorized procedure of OD-43 exists. |
| Reservation register or ledger reservation differs from the fixed set | Ceiling extension stops and an alert fires; a restore stops (fail closed). |
| Numeric range exhausted before OD-01 is resolved | Allocation refuses and alerts long before exhaustion. Capacity monitoring warns early. |
| Ephemeral store loss | No impact on allocation. The counter is durable. |

## 11. Scalability Considerations

- A single counter is a serialization point. At expected guest-creation rates it is cheap (one atomic increment). If it ever becomes a bottleneck, **block reservation** (each allocator instance reserves a contiguous range of counter values) keeps IDs unique and never reused. Allocation order between instances is then no longer globally strictly increasing, so whether that still counts as "deterministic" is part of OD-01.
- Guest volume consumes IDs permanently (OD-02).

## 12. Architectural Decisions

AD-04, AD-05, AD-21.

## 13. Open Questions

OD-01 (continuation sequence, boundaries, gaps), OD-02 (guest allocation and promotion), OD-03 (usernames), OD-18 (staff visibility of ARIL IDs), OD-43 (account creation and privileged roles on reserved IDs).

## 14. Implementation Status

**Superseded 2026-12-28 (Phase 9.10 audit): allocation, `identity.users`, its triggers, sessions and the ARIL ledger were implemented in Phase 3 (closed 2026-12-13); account deletion in Phase 4. The Phase 1 status that follows is historical.**

**Partly implemented (Phase 1) — historical.** The counter (start and minimum 11), the reservation register, the allocation ceiling, the development ledger with the reserved range, and the ceiling-extension worker exist. Allocation itself, `identity.users` and its triggers come in Phase 3.
