# Phase 9.10 follow-up: AC-6 documentation audit (2026-12-28)

Scope: every status claim in `architecture.md`, `techstack.md`, `database-design.md`, `database-decisions.md`, `README.md` and the 19 documents under `system-design/` (header status line and section 14), compared with `Phases.md`, the code on `main` and the evidence recorded in `docs/acceptance/`. Historical text is kept; where a statement is out of date it now says it was superseded and when.

**There is no `PRD.md` in the repository.** The product requirements (G1) are section 3 and the requirement tables of `architecture.md`; the audit covered those. The acceptance matrix named `PRD.md` and `database.md`; the real files are `architecture.md` and `database-design.md` (and `database-decisions.md`, `postgresql-schema.md`, `valkey-design.md`).

## Findings and what was done

| Document | Claim found | Finding | Action |
|---|---|---|---|
| `README.md` | "Phases 1 to 4 complete; 5 to 7 not yet closed; 8 to 10 not started" (2026-12-18) | **Stale**: 1 to 7 closed (5 to 7 on 2026-12-20), 8 implemented not closed, 9 in progress | Status line rewritten, 2026-12-28 |
| `system-design/presence-and-notifications.md`, `matchmaking.md`, `live-chat.md`, `camera-enhancements.md`, `video-call.md`, `webrtc-and-media.md`, `realtime-communication.md`, `saved-and-recent-users.md` | "Implemented in Phase N; closure pending" | **Stale**: closed by the owner 2026-12-20 with exceptions (Phases.md) | Header lines corrected |
| `system-design/admin-dashboard.md`, `reporting-and-moderation.md` | Header "Not implemented." while section 14 says "Built in Phase 8" | **Contradiction** inside the document | Header says implemented in Phase 8, not formally closed, nothing deployed |
| `system-design/identity-and-aril-id.md` | Section 14 "Partly implemented (Phase 1)" | **Stale**: allocation, users, sessions, ledger done in Phase 3 | Superseded note added; the Phase 1 text kept as history |
| `system-design/backend-architecture.md` | Section 14 only describes Phase 1 | **Stale** | Superseded note added |
| `system-design/observability-and-recovery.md` | Section 14 only points to Phases.md | **Incomplete**: no statement of what exists | Audit note: what is implemented and what is not (collector, dashboards, alert delivery, runtime backup metrics, RPO/RTO) |
| `system-design/deployment-and-scalability.md` | "Not implemented", staging definition added in 9.1 | **Accurate** (no deployment; staging definition is described in section 14) | None |
| `system-design/data-lifecycle.md` | Retention implemented in Phase 8; "end-to-end deletion audit remains Phase 9" | Phase 9.2 built the end-to-end lifecycle tests and reconciliation; external backup ageing and deletion ledger remain OD-42 | Left; the matrix AC-5 row records the split (app data PASS, logs and backups BLOCKED) |
| `system-design/authentication.md`, `frontend-architecture.md`, `open-decisions.md`, `overview.md`, `security.md`, `README.md` (system-design), `user-profile.md` | "Design document; see Phases.md" | **Accurate** as pointers; they do not claim a state | None |
| `architecture.md` | Section 14 points to Phases.md | Accurate | None |
| `techstack.md` | 26 rows labelled "Proposed"; several statements "Phase 1 will choose" | Label reflects the G2 gate state, not the build. Implementation choices are recorded in `Phases.md` and the code. **Not rewritten**: it is an approved gate record and rewriting would erase history | Recorded here; no change |
| `database-design.md`, `database-decisions.md` | G3 approval statements | Gate record; accurate as history | None |
| `techstack.md` references to "tests Phase 9, task 9.11" | Work done in 9.11 (EdgeFlow tests, load, outage) | Consistent | None |

## What this audit did NOT establish

- It compared status claims, not every functional sentence of the requirement tables against the code. The functional claims are covered by the J1 to J13 traceability matrix and the test suites, not by this audit.
- Statements about third-party software and prices marked `[verify]` in `techstack.md` were re-checked on 2026-12-28 by web search (table under the legend in `techstack.md`): six confirmed or resolved by the build; **two remain unsettled** (graphile-worker or pg-boss: no result; GitHub Actions free allowance and overage price: sources conflict) and neither is used or relied on by the build.
- No document was changed to claim a deployment, a physical-device check, a screen-reader pass, a penetration test, real TURN media or a production RPO/RTO.

## AC-6 status

**PASS for status claims** (the contradictions above are corrected and the remaining documents state no state of their own); **two `[verify]` items stay open (job-runner candidates, Actions pricing) and are recorded in `techstack.md`.** The matrix row reflects this.
