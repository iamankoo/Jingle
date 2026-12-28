# Phase 9 final acceptance matrix

Date: 2026-12-28. Code: `main` at `205a174` plus PR #15. Evidence detail is in [phase9-10-evidence-reconciliation.md](phase9-10-evidence-reconciliation.md). Statuses: PASS, FAIL, BLOCKED, OWNER DECISION REQUIRED, NOT TESTED, DEFERRED (none are deferred: the owner has approved no deferral). A BLOCKED row is never counted as passed.

**Phase 9 closure recommendation: NOT READY, REMAINING BLOCKERS.** Phase 9 stays open and no overall acceptance box is ticked.

## 1. The seven acceptance criteria (Phases.md, section E)

| ID | Requirement | Implementation | Evidence | Status | Remaining dependency | Owner action |
|---|---|---|---|---|---|---|
| AC-1 | Journeys J1 to J13 pass end to end **in staging** | `apps/web/e2e-real/*`, `phase9-journeys.spec.ts` | Real-backend browser job 42 passed, 3 skipped (pre-existing), PR #14 head; J13 30/30 three times; containerised CI, not staging | **BLOCKED** (CI part PASS) | A deployed staging environment (OD-41) | Decide the hosting and staging provider (OD-41) |
| AC-2 | No open critical or high security findings | 9.4 fixes, image gate, owner-approved Caddy exception to 2027-01-25 | Six images 0 CRITICAL / 0 HIGH apart from the exception; authorization and outage tests; `npm audit` green | **PARTIAL: PASS for images and automated tests; penetration test NOT TESTED** | A penetration test (internal or external) and the identifier-leak scan across all client output redone | Choose internal or external penetration testing; renew or remove the Caddy exception before 2027-01-25 |
| AC-3 | Performance meets the OD-27 targets or deviations are approved | `tools/performance/perf.mjs`, `performance.yml` | Linux CI: all provisional objectives met on one host, loopback, no TURN | **PARTIAL: PASS (provisional, one host); TURN not tested; no availability, time-to-match or call-setup target exists** | A production-like host with TURN (OD-41); approved availability, time-to-match and call-setup targets | Approve the three missing targets and confirm the provisional objectives are final |
| AC-4 | Every failure mode recovers as documented and the DR drill meets RPO and RTO | `tools/reliability`, `tools/backup`, drills DR-1, DR-2 | 13 scenarios and 62 drill checks green in CI; tooling time 5.3 to 5.7 s | **BLOCKED** (tooling PASS) | A real backup location, schedule and key custody (OD-42), real infrastructure to measure RTO and a measured RPO | Decide the backup method and location, key custody and schedule (OD-42) |
| AC-5 | Retention and purge jobs are verified for every data class | lifecycle jobs, reconciler | `phase9-lifecycle.test.ts` and the 9.2 audit in CI; policy-only classes: operational logs and backups | **PARTIAL: PASS for application data; BLOCKED for logs and backups** | A log pipeline and a backup store (OD-41, OD-42) | Same decisions as AC-4 |
| AC-6 | Documentation matches the implementation | Phase 9 reports, traceability matrix, [AC-6 audit](phase9-ac6-documentation-audit.md) | Every status claim in README, architecture, techstack, database-design/-decisions and the 19 system-design documents was compared with Phases.md, the code and the evidence; 9 stale or contradictory statements corrected, history kept (there is no `PRD.md`; requirements are in `architecture.md`). Not covered: line-by-line functional claims (J1 to J13 traceability covers them) and two `[verify]` items in `techstack.md` that stayed unsettled (job-runner candidates; Actions pricing) | **PASS (status claims)**; 2 `[verify]` items open | Owner may want the `[verify]` third-party and price statements re-checked before Phase 10 | None |
| AC-7 | EdgeFlow integration, load and failure tests pass and internal paths are unreachable from the internet | `staging:verify-edgeflow`, `staging:verify-edge`, `edgeflow.test.ts` | Local topology in CI: routing, internal-path privacy, EdgeFlow/API/Gateway/PostgreSQL outages, a WebSocket surviving an EdgeFlow and an API outage, hung API answered 504 after 10.1 s (twice the 5 s setting, a finding), EdgeFlow added 0.6 ms at p95 sequentially | **BLOCKED** (local PASS) | Staging on a host sized like production (OD-41); EdgeFlow load (CPU and memory) and its own test suite not run | Same as AC-1 |

## 2. The eleven completion items

| ID | Requirement | Implementation | Evidence | Status | Remaining dependency | Owner action |
|---|---|---|---|---|---|---|
| 9.1 | Staging environment | `infra/staging` | CI topology, arm64, scans green; nothing deployed | **BLOCKED** | OD-41 | OD-41 |
| 9.2 | Retention and lifecycle jobs | Workers jobs | see AC-5 | PARTIAL | OD-41, OD-42 | – |
| 9.3 | End-to-end journey suite | `e2e-real` | see AC-1; includes J13 stability | PASS in CI; staging BLOCKED | OD-41 | – |
| 9.4 | Security assessment and fixes | see AC-2 | see AC-2 | PARTIAL | penetration test | choose test route |
| 9.5 | Performance and load testing | see AC-3 | see AC-3 | PARTIAL | TURN, targets | approve targets |
| 9.6 | Failure and recovery testing | `tools/reliability` | 13 scenarios CI green | PASS on CI containers; real orchestrator BLOCKED | OD-41 | – |
| 9.7 | Backup and DR drill | `tools/backup` | see AC-4 | **BLOCKED** | OD-42 | OD-42 |
| 9.8 | Cross-device, browser and accessibility testing | `phase9-8-matrix.spec.ts`, error boundary | emulated matrix PASS on three engines; physical devices, Safari and screen reader **BLOCKED**; manual rows 1 to 22 BLOCKED | **BLOCKED** (automation PASS) | physical devices and assistive-technology tester | Run the manual device checklist or approve a different treatment in writing |
| 9.8-f | Dark theme by default with a light option | not implemented | – | **OWNER-DIRECTED POST-PHASE-9 UI WORK** | the dedicated UI phase and the reference PDFs | none now |
| 9.9 | Observability completeness | metrics, logs, correlation | tests PASS; dashboards, alert delivery, alert-firing tests, backup-age visibility not possible | **BLOCKED / NOT TESTED** | OD-41, OD-42 | – |
| 9.10 | Documentation reconciliation | this folder, [AC-6 audit](phase9-ac6-documentation-audit.md) | Phase 9 evidence reconciled; status claims of every document audited; `[verify]` statements re-checked (2 unsettled) | **PASS** (status claims; 2 `[verify]` items open) | none | – |
| 9.11 | EdgeFlow integration, load and failure testing | see AC-7 | see AC-7 | **BLOCKED** (local PASS) | OD-41 | OD-41 |

## 3. Owner decisions and infrastructure blockers

| Item | Why it is required | Missing evidence | Exact owner action |
|---|---|---|---|
| OD-41 hosting and staging provider | AC-1, AC-3, AC-7, 9.1, 9.9 need a deployed environment | no environment exists | Choose the provider (the approved direction is Cloudflare Free plus Oracle Cloud Always Free) and authorise creating the staging account |
| OD-42 backup method and location | AC-4, AC-5, 9.7 | no backup location, schedule, ageing or key custody | Choose where backups live, who holds the encryption key, the schedule and ageing |
| External deletion ledger | the ARIL high-water mark must survive loss of the database | the file-ledger and restore command exist; the external ledger decision is open | Decide the ledger's location and custody |
| Availability, time-to-match, call-setup targets | AC-3 | none approved | State the numbers (or explicitly accept none for launch) |
| Physical device checks | 9.8 | all rows BLOCKED | Run [the checklist](../testing/phase9-8-manual-device-checklist.md) on real devices, or approve in writing an alternative |
| Screen-reader pass | 9.8 | not run | Run NVDA and VoiceOver on the report dialog, forms and Admin tables |
| Penetration test | AC-2 | none done | Choose internal or external, authorise it |
| Real TURN and WebRTC media | 9.5, AC-1 | no relay exists | Provide a TURN host under OD-41 |
| Production RPO and RTO | AC-4 | tool time only | measured only after OD-41 and OD-42 |
| Legal and age-assurance acceptance, founder bootstrap | launch gates (Phase 10) | open | decide before Phase 10 |
| Unblock command for dead outbox events | operator safety (finding A) | design only | decide who may run it and where the audit is kept |

The same list with options, cost and consequences: [phase9-owner-decision-brief.md](phase9-owner-decision-brief.md).

## 4. Remaining closure checklist (smallest set)

1. Owner: decide OD-41 and OD-42 (this unblocks AC-1, AC-4, AC-5, AC-7, 9.1, 9.7, 9.9, 9.11).
2. Owner or tester: run the physical-device checklist and a screen-reader pass (9.8), or approve a written alternative.
3. Owner: approve the availability, time-to-match and call-setup targets (AC-3); choose the penetration-test route (AC-2).
4. Engineering after 1: stand up staging at no cost, rerun J1 to J13, `staging:verify-edgeflow`, the performance run and the DR drill there; run EdgeFlow load and its test suite.
5. Done in the PR #15 follow-up: AC-6 status-claim audit; identifier-leak scan of HTTP, WebSocket, log and rendered output with positive controls; browser error-boundary and contrast test; hung-API 504 explained by configuration.

Items 1 to 3 are decisions or manual work that cannot be done by automation. Until they are done Phase 9 remains open.
