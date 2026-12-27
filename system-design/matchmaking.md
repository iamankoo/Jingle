# Matchmaking

> **Implementation status: Implemented in Phase 6; closed by the owner on 2026-12-20 with exceptions (Phases.md).** A search belongs to the tab that started it (see section 14 and [Phases.md](../Phases.md)).

## 1. Overview and Purpose

Matchmaking pairs two eligible users for a video call. It uses keyword-priority, mutual compatibility scoring, weighted gender distribution targets, language and geographic preferences, and a 45-second preferred-match window followed by relaxation of soft preferences. This document covers the queue, candidate selection, scoring (including the gender distribution, language and geography designs), relaxation, concurrency, and match creation and cleanup.

## 2. Responsibilities

- Admit eligible participants to the queue, and handle cancellation and timeouts.
- Rank candidates by a mutual compatibility score (AD-24), where more shared keywords means higher priority.
- Track each participant's rolling gender distribution and bias ranking toward the target, never filtering (targets, not guarantees).
- Prioritize selected languages, then selected countries, then other countries in the selected continents. Widen after the window.
- After 45 seconds, relax soft preferences. **Never** relax hard constraints (AD-08).
- Fall back to random eligible candidates when no preferred candidate exists.
- Hand chosen pairs to the Call Orchestrator for **atomic reservation** of both participants (AD-07).
- Prevent duplicate matches: never more than one queue entry, reservation or call per identity (AD-06), and a rematch cooldown with the immediately previous partner (OD-06).
- Run safely with any number of concurrent workers (AD-23).

## 3. Main Components

| Component | Responsibility |
|---|---|
| Queue Admission | Validates `match.join`: session, age flag, username, account state, sanctions. Asks the Call Orchestrator to move the participant from `IDLE` to `QUEUED`, then creates the queue entry. |
| Queue Store | Queue entries in the Ephemeral State Store, indexed for candidate lookup (by keyword, language, country, continent, wait time). |
| Matchmaking Workers | Run in Background Workers. Each pass selects seekers, gathers candidates, scores them and attempts reservation. |
| Candidate Generator | Pulls a bounded candidate set from indexes. Applies hard-constraint filters and the current eligibility tier of both sides. |
| Scoring Engine | Computes the mutual compatibility score. |
| Gender Distribution Tracker | Per-participant rolling window of matched partners' genders. Computes the deficit. |
| Relaxation Scheduler | Advances a queue entry's relaxation stage at 45 seconds (and later stages if OD-06 adds them). Notifies the client. |
| Reservation (Call Orchestrator) | The atomic dual reservation ([video-call.md](video-call.md)). Owned outside Matchmaking. |

### 3.1 Queue entry

| Field | Notes |
|---|---|
| ARIL ID | Internal |
| Entry version | Incremented on every change. Used for compare-and-set. |
| Enqueued at | For the 45-second window and fairness |
| Relaxation stage | `PREFERRED` (0–45 s), then `RELAXED` (after 45 s). More stages are possible (OD-06). |
| Keywords | Normalized set: at most 10, 30 characters each, NFC, trimmed, spaces collapsed, compared case-insensitively, duplicates removed (OD-32, decided 2026-12-22) |
| Gender preference | Female, Male or Any |
| Own gender | Self-declared or unknown (OD-04) |
| Languages | Selected set |
| Own languages / location | Source is OD-05 |
| Geographic selection | All, or 1–3 continents plus the selected countries (all countries of a selected continent are selected by default, and individual countries can be deselected) |
| Identity kind | Guest or registered |

### 3.2 Hard constraints (never relaxed)

A pair (A, B) is **ineligible** if any of these hold:

1. A and B are the same identity.
2. Either has blocked the other (Social Graph, for registered users), or a session-scoped avoidance exists (the rematch cooldown; there is no cross-session guest identification, OD-11 decided 2026-12-22).
3. Either has an active sanction or matchmaking restriction (Safety Policy).
4. Either account is not `ACTIVE` (for example `DELETION_PENDING`).
5. Either is not in participant state `QUEUED` with the expected entry version, which rules out an active call or reservation.
6. The pair is within the rematch cooldown (duplicate-match prevention, OD-06).
7. Either session lacks the age-gate flag (defensive check).

Hard constraints are checked during candidate generation **and again** inside the atomic reservation (AD-08).

### 3.3 Soft preferences and eligibility tiers

| Preference | `PREFERRED` stage (first 45 s) | `RELAXED` stage (after 45 s) |
|---|---|---|
| Keywords | Ranking factor; more shared keywords score higher. Whether at least one shared keyword is required is OD-06. | Ranking factor only |
| Gender | Never a filter. Weighted by distribution deficit. | Never a filter; lower weight |
| Language | Candidate must share at least one selected language, if any were selected. | Other languages allowed; shared language still scores higher. |
| Geography | Candidate must be in the selected continents (or anywhere if All). Selected countries score highest, other countries in those continents next. | Other continents allowed; the selected-country, then selected-continent priority still scores higher. |

A pair is tier-eligible only if **each** participant's current stage accepts the other (AD-24). For example, if A is `RELAXED` but B is still `PREFERRED` and A falls outside B's languages, the pair waits until B relaxes too.

When no tier-eligible candidate exists, the participant remains queued and is re-evaluated each pass. The random fallback is the `RELAXED` stage. Once every soft factor is near-zero weight, any hard-eligible candidate can be chosen, with ties broken randomly.

## 4. Inputs and Outputs

- **Inputs:** `match.join` (preferences), `match.cancel`, relaxation timer ticks, Social Graph and Safety Policy state, configuration (weights, window sizes).
- **Outputs:** `match.queued`, `match.relaxed`, a reservation request to the Call Orchestrator, and through it `match.found`, queue-entry cleanup, and matchmaking metrics.

## 5. Interactions with Other Components

```mermaid
flowchart LR
    RTG["Realtime Gateway"] -->|"match.join / match.cancel"| QA["Queue Admission"]
    QA --> QS[("Queue Store")]
    W["Matchmaking Workers"] --> QS
    W --> CG["Candidate Generator"]
    CG --> SG["Social Graph: block sets"]
    CG --> SP["Safety Policy: sanctions"]
    W --> SE["Scoring Engine"]
    SE --> GT["Gender Distribution Tracker"]
    W -->|"reserve pair"| CO["Call Orchestrator"]
    CO -->|"match.found via Event Bus"| RTG
```

- **Call Orchestrator:** reservation and call creation. Matchmaking never writes participant state directly.
- **Social Graph:** reads block sets (cached in the Ephemeral State Store, invalidated on `block.created` and `block.removed`).
- **Safety Policy and Account Lifecycle:** reads restrictions. Matchmaking subscribes to `sanction.applied` and `account.deletion_requested` to purge entries.
- **Profile & Preferences:** saved default preferences and self-declared attributes.

## 6. Data Flow

### 6.1 Scoring

For a tier-eligible pair (A, B):

```
score(A, B) = S_A(B) + S_B(A)
S_X(Y) = w_kw  · keywordScore(X, Y)
       + w_gen · genderScore(X, Y)
       + w_lang· languageScore(X, Y)
       + w_geo · geoScore(X, Y)
       + w_wait· waitBonus(X)
```

- **keywordScore:** the number of shared normalized keywords, optionally normalized by set size. To honour "keyword-priority matchmaking", `w_kw` is set so that one more shared keyword outranks any combination of the other factors during `PREFERRED`. The exact weights are OD-06.
- **genderScore:** based on X's deficit (see 6.2). It is positive when Y's gender reduces X's deficit and 0 when Y's gender is unknown (OD-04).
- **languageScore:** 1 if Y shares a language X selected, else 0.
- **geoScore:** 2 if Y is in one of X's selected countries, 1 if Y is in X's other selected-continent countries, 0 otherwise (or uniform when X chose All).
- **waitBonus:** grows with wait time, so long-waiting users are not starved.
- During `RELAXED`, `w_gen`, `w_lang` and `w_geo` decrease (values in OD-06). Hard constraints are unaffected.

### 6.2 Gender distribution tracking

| Selected preference | Target share of matched partners |
|---|---|
| Female | 60% female, 40% male |
| Male | 60% male, 40% female |
| Any | 50% female, 50% male |

- Each participant has a **rolling window** of the last N matched partners' genders (N is OD-06). It is kept in the Ephemeral State Store for guests and may be persisted for registered users.
- `deficit(X, g) = target(X, g) − observedShare(X, g)`. Candidates of the gender with the larger positive deficit get a higher `genderScore`.
- For a new participant with an empty window, the deficit equals the target, so ranking follows the target proportions.
- Partners with unknown gender are recorded as unknown and **excluded** from the share calculation (interim, OD-04).
- Because scoring is mutual, two participants with conflicting targets are both served on a best-effort basis (F-15). The targets are statistical, not guarantees, and never filters.

### 6.3 Worker pass and reservation

```mermaid
sequenceDiagram
    participant W as Matchmaking Worker
    participant QS as Queue Store
    participant CO as Call Orchestrator
    participant ES as Ephemeral State Store
    W->>QS: Select seekers, oldest wait first, bounded batch
    loop For each seeker
        W->>QS: Fetch bounded candidate set from indexes
        W->>W: Filter hard constraints and tier eligibility
        W->>W: Score and rank candidates
        W->>CO: Reserve seeker and best candidate with entry versions
        CO->>ES: Atomic check: both QUEUED, versions match, no block, no sanction
        alt Reservation succeeds
            ES-->>CO: Both RESERVED, call created
            CO-->>W: Reserved with call ID
            W->>QS: Remove both queue entries
        else Reservation fails
            ES-->>CO: Conflict
            CO-->>W: Conflict
            W->>W: Try next candidate, up to a bounded number of attempts
        end
    end
```

- **Concurrency safety (AD-23):** workers may evaluate overlapping seekers and candidates. Safety comes only from the atomic reservation, which succeeds for at most one pair per participant. Seeker sharding (for example by hash of the ARIL ID, with leases) reduces wasted work but is not needed for correctness.
- **Atomicity requirement:** the reservation must move both participants' state from `QUEUED` to `RESERVED` in one atomic conditional operation. Participant state is owned by the Call Orchestrator and is authoritative. Queue entries are Matchmaking's index data and are removed after a successful reservation. A stale queue entry is harmless, because every eligibility check reads participant state. If the ephemeral store is partitioned and the two keys cannot be co-located, the fallback is a **two-phase reservation**: lock both participants in ARIL order (to avoid deadlock) with short lock TTLs, validate, commit, release. Stale locks expire through the TTL (OD-28).

### 6.4 Queue lifecycle

```mermaid
stateDiagram-v2
    [*] --> Preferred: match.join admitted
    Preferred --> Relaxed: 45 seconds elapsed
    Preferred --> Reserved: reservation succeeds
    Relaxed --> Reserved: reservation succeeds
    Preferred --> Removed: match.cancel, disconnect grace expired, block, sanction, deletion
    Relaxed --> Removed: match.cancel, timeout, disconnect grace expired, block, sanction, deletion
    Reserved --> [*]: handed to Call Orchestrator
    Removed --> [*]
```

## 7. API / Event Boundaries

| Event | Direction | Payload (logical) |
|---|---|---|
| `match.join` | Client → server | Keywords, gender preference, languages, geographic selection |
| `match.cancel` | Client → server | None |
| `match.queued` | Server → client | Queue status (no information about other users) |
| `match.relaxed` | Server → client | New stage |
| `match.timeout` | Server → client | Only if a maximum queue time is adopted (OD-06) |
| `match.found` | Server → client | Sent by the Call Orchestrator: call ID, role, peer username, TURN credentials ([video-call.md](video-call.md)) |

No event reveals queue contents, candidate counts by gender, or any other user's attributes.

## 8. Authentication and Authorization

- `match.join` requires a session with the age flag and a username (guest or registered), an `ACTIVE` account, no matchmaking restriction, and participant state `IDLE`.
- Invisible users may join (visibility does not affect matchmaking).
- Only the owning session can cancel its entry.

## 9. Security and Privacy Considerations

- Self-declared attributes (gender, languages, location) are **not** verified identity claims and are never shown to the peer, except as decided in OD-22.
- Queue indexes hold sensitive preference data in ephemeral storage only, deleted when the entry ends.
- **Abuse:** rate-limit `match.join` and cancel cycles. Keyword blocklists are an admin-managed configuration. **Keywords match by normalized equality only (OD-32, 2026-12-22):** no translation, stemming, synonyms or semantic or AI matching; the comparison key is the NFC form, lower-cased, so "Jazz" equals "jazz" and a precomposed and a decomposed "é" are equal, but "dog" does not equal "Hund" and the ligature "ﬁ" does not equal "fi". Profile keyword updates are rate-limited (provisional 20 per 10 minutes per user); a join is limited by the WebSocket rate limit.
- Block sets are checked in both directions. A blocked user cannot infer the block, because they simply never match.

## 10. Failure Handling

| Failure | Handling |
|---|---|
| Worker crash mid-pass | No partial state: reservation is atomic, and leases expire so another worker continues. |
| Client disconnects while queued | After the disconnect grace period ([realtime-communication.md](realtime-communication.md)) the entry is removed. A fast reconnect keeps it. |
| Reservation succeeds but a client is unreachable | The Call Orchestrator's connection-establishment timeout ends the call. The reachable participant may be requeued (OD-06, OD-07). |
| Block or sanction arrives during reservation | The re-check inside the atomic reservation rejects the pair. Events purge the entries. |
| Ephemeral store loss | Queue lost. Clients get `session.resync` and rejoin automatically, keeping their preferences ([observability-and-recovery.md](observability-and-recovery.md)). |

## 11. Scalability Considerations

- Candidate generation must be bounded. It uses indexes (language, country, continent, keyword) and samples instead of scanning the whole queue.
- At scale, partition the queue by a coarse region bucket during `PREFERRED`. Cross-partition search opens at `RELAXED`, which matches the geographic fallback semantics.
- Workers scale horizontally. Correctness does not depend on how many there are (AD-23).
- Metrics: time-to-match percentiles, relaxation rate, reservation conflict rate, the distribution of achieved gender shares compared with targets, and queue depth ([observability-and-recovery.md](observability-and-recovery.md)).

## 12. Architectural Decisions

AD-06, AD-07, AD-08, AD-23, AD-24. In addition:

- The relaxation stage is per queue entry, and the pair check uses both sides' stages.
- Unknown gender is neutral (interim, OD-04).
- Matchmaking never writes participant state. Only the Call Orchestrator does.

## 13. Open Questions

OD-04, OD-05, OD-06, OD-07, OD-25, OD-28. (OD-11 and OD-32 were decided on 2026-12-22.)

## 14. Implementation Status

**Implemented in Phase 6 (2026-12-17), Codespace verified; interim parameters are provisional (OD-06).**

- **Where:** `modules/matchmaking` (admission `match.join` / `match.cancel`, Valkey queue store, scoring and the gender window, worker pass, relaxation, liveness sweep, reconcile), `modules/call-orchestrator` (the atomic reservation, call end, sweeps), gateway routing in `roles/realtime-gateway`, loops in `roles/workers`, enforcement consumers in `roles/realtime/matching-handlers.ts`.
- **As designed:** participant state derived from rows; reservation in one PostgreSQL transaction under the participation locks with hard constraints (accounts, block in both directions, sanction, existing reservation) re-read there; the unique index on `match_reservations.user_id` as the final guard; oldest-first workers with bounded candidate generation (keyword and language indexes plus the oldest entries); mutual score with keyword dominance; one relaxation step at 45 s by compare-and-set on `row_version`, announced once with `match.relaxed`; a pair is tier-eligible only if both sides accept; Valkey rebuilt from PostgreSQL after a reset.
- **Interim, provisional launch values (kept provisional by the owner, 2026-12-18):** weights (keyword 1000, language 100, geography 200, gender 100, wait up to 100 over 5 minutes, relaxed factor 0.4); a shared keyword is a ranking factor, not a requirement (OD-06); gender window N = 20 (OD-06); rematch cooldown 5 minutes (OD-06); a failed connection requeues with the original `enqueued_at` and there is no maximum queue time (OD-06); connect timeout 30 s, liveness 60 s.
- **Inert until own attributes exist (DBD-74, OD-04, OD-05, OD-25):** a candidate's gender and location are unknown, so the gender and geography factors are neutral and never exclude; languages are matched by treating each user's selected languages as spoken and wanted. The scoring code already reads optional own attributes, so collecting them later needs no redesign.
- **Not done here:** keyword moderation list (hook `isKeywordBlocked`, empty by default; Phase 8), requeue after Next (OD-07, Phase 7), media-permission precondition (OD-33, decided: both permissions to enter, each device switchable afterwards; enforced on the client only).
- **Evidence:** see Phases.md Phase 6 section I.
