# Phase 8 closure assessment (2026-12-22; closed by the owner 2026-12-23)

**Update 2026-12-23: the owner closed Phase 8** ("Everything is good we can close phase 8 now and mark it as finished"). That instruction is recorded as acceptance of the permission matrix and as an explicit, documented exception for items B2 to B6 below, which stay **unverified and carried forward**. Nothing below was run or verified after this assessment. Items B2 to B6 and section C remain open work, not completed work.

**Verdict at the time of writing (2026-12-22): Phase 8 was NOT formally closed.** The build is complete and verified in automation; closure is blocked by items only the owner (or a real device, or a Linux host) can supply. Nothing below is waived silently.

Legend: **Approved** = the owner decided it; **Implemented** = it is in the code; **Tested** = an automated test proves it (environment named); **Deployed** = running in a real environment (nothing is).

## A. Completed (approved, implemented, tested, documented)

| Item | Approved | Tested where |
|---|---|---|
| Report intake in 8 categories, server-resolved identity, no evidence (OD-10) | 2026-12-22 | integration (CI and local Docker) |
| Review queue, priority, decisions, sanction enforcement across sessions, queue, calls | earlier | integration |
| Guest sanctions on the original identity, no linkage (OD-11) | 2026-12-22 | integration |
| Underage handling: self-attestation 18+ gate; finding-based decisions (OD-12) | 2026-12-22 | web unit tests, integration |
| Retention schedule, hourly bounded purge (OD-20), audit retention 2 years | 2026-12-22 | integration |
| Aggregate analytics with the threshold of 5 (OD-29) | 2026-12-22 | integration, unit |
| Keyword rules (OD-32) | 2026-12-22 | integration, unit |
| **Chat limits (OD-09):** 1,000 characters; 10 messages per 10 s per user with a burst; sliding window; no storage | 2026-12-22 | unit (11 tests in `chat/service.test.ts`) |
| **Founders unrestricted (OD-18):** all three hold all 20 permissions; ordinary staff default-deny; step-up and audit unchanged; departments never limit | 2026-12-22 | integration (`phase8.test.ts`, 64 tests incl. the new set), admin UI tests |
| **Departments:** ten seeded, create and assign with step-up and audit, default focus in the console, switcher | 2026-12-22 | integration, admin unit tests |
| **Purge (OD-19):** blocks deleted both ways; reports kept per OD-20; reporter anonymized; tombstone has no name or e-mail | 2026-12-22 | integration (5 tests), migration upgrade test |
| Migration 0016, additive, clean-DB and 15-to-16 upgrade | n/a | integration |
| Docs: permission matrix, backup policy, pre-launch gates, Linux commands, checklists | n/a | reviewed |

## B. Outstanding (blocks formal closure)

| # | Item | Why it blocks | Who |
|---|---|---|---|
| B1 | **Permission matrix sign-off** (and its four questions) | Closure rule: the matrix needs owner sign-off | Owner |
| B2 | **Founder bootstrap not run** (no real staff account exists) | Closure rule: done by the owner, or explicitly allowed after closure | Owner |
| B3 | **Real-backend Chromium, Firefox, WebKit and forced-relay on the final code** | Never run on Windows Docker (EdgeFlow and coturn need Linux host networking); Chromium passed in CI on the previous commit and a run on this commit comes with the pull request | Linux host or CI; commands in [linux-verification.md](linux-verification.md) |
| B4 | **Manual device checks (16)**: Windows, Safari/iPhone, Android, tablet, network switching, permission changes | Real devices only; 0 run | Owner or tester; [manual-test-checklist.md](manual-test-checklist.md) |
| B5 | **Two integration tests fail on the Windows Docker host** | `capacity-baseline` ("160 queued users") and the `roles` SIGTERM test fail identically on the commit before this work (`67ca42a`) and pass in CI on Linux; they are host limits, reproduced, not a code change. They must pass on Linux for closure | CI |
| B6 | `edgeflow.test.ts` could not run locally (no EdgeFlow) | Passes in CI | CI |
| B7 | Optional question: step-up for the keyword list; Admin Console pages for Staff and Departments (API-only today) | Product choice | Owner |

## C. Pre-launch gates (not Phase 8 acceptance criteria; see [pre-launch-gates.md](pre-launch-gates.md))

Legal review (OD-26); hosting jurisdiction and data region (none chosen); age-assurance review (OD-12); provider and backup capability and cost review (OD-41/42); **a backup restore test** and **RPO/RTO** (OD-27, Phase 9); the external ARIL ledger location; production staff access (OD-31). These may be deferred to Phase 9 and launch because they depend on a hosting provider the owner has not chosen; none of them is an acceptance criterion of Phase 8, and none is waived: each stays a gate.

## Acceptance criteria of Phase 8

| Criterion (Phases.md) | Implementation | Automated | Browser | Manual | Owner approval |
|---|---|---|---|---|---|
| Reports in 8 categories; identity resolved on the server | yes | pass | Chromium (CI) | not run | yes (OD-10) |
| Sanctions take effect across sessions, queue, calls, requests, notifications | yes | pass | Chromium (CI) | not run | yes |
| Every staff action, including denied attempts, in the immutable audit log | yes | pass | n/a | not run | yes |
| RBAC enforced on the server; staff management by `staff.manage` holders (the three founders) | yes | pass | n/a | not run | decided; **matrix unsigned** |
| All 11 modules; monitoring shows metadata only | yes | pass | Chromium mock (24 passed locally) | not run | yes |

Result: all five are implemented and pass automated tests; none has manual evidence; the matrix awaits signature. **Not closable today.**
