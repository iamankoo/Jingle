# Phase 9.10 evidence reconciliation

Date of this audit: 2026-12-28. Code audited: `origin/main` at `205a174` (merge of PR #14) plus the branch `phase9-10-9-11-final-acceptance` (PR #15). Evidence is taken from the CI runs named below. Where an earlier report says something that a later run changed, both are kept and the later one is marked as superseding; no historical result was rewritten.

Status words: **PASS** (verified with evidence of the right kind), **BLOCKED** (needs infrastructure, a device or a person that is not available), **NOT TESTED** (no valid evidence), **OWNER DECISION REQUIRED**. Local-topology or emulated evidence is stated as such and never counted as staging, device or production evidence.

## 1. Evidence base

| Item | Reference |
|---|---|
| Last green main-equivalent CI run | GitHub Actions run 52162799903 on PR #14 head `4f02bc8` (all seven jobs), plus the `device-matrix` and `recovery` workflows on the same head and `j13-stability` run 52162796788 (J13 30/30) |
| Counts in that run | unit and web 643 passed, 1 skipped; integration 394 passed; real-backend browser 42 passed, 3 skipped (pre-existing); UI tests (mock UI, axe, responsive) 51 passed; device matrix 51 passed in each of Chromium, Firefox and WebKit |
| Branch CI | PR #15, results in the final report |

## 2. Per subsection

### 9.1 Staging environment
| Requirement | Implementation | Evidence | Status |
|---|---|---|---|
| Staging definition with production configuration semantics, entry proxy, EdgeFlow, direct `/ws` | `infra/staging/*` | `staging-config.test.ts` (unit, CI); CI jobs `staging entry proxy`, `staging stack`, `staging images on arm64` all green; `staging:verify-stack`, `staging:verify-edge`, `staging:verify-edgeflow` | PASS as a **local single-host topology in CI** |
| A real deployed staging environment | – | none: nothing is provisioned (OD-41 open) | **BLOCKED** |
| Admin surface restricted behind a real staff path (G-10) | staff API on a private port, not routed by Caddy | verified in the local topology; the real staff path does not exist | BLOCKED |

Superseding note: the 2026-12-24 follow-up in `Phases.md` said the staging CI jobs "have not run". They have since run and pass (see CI history from PR #10 onwards).

### 9.2 Retention and lifecycle
| Requirement | Evidence | Status |
|---|---|---|
| Retention, purge and reconciliation for every data class in OD-20 | `data-lifecycle-audit-9-2.md`; `phase9-lifecycle.test.ts` (13) in the green integration job | PASS for the classes the application owns |
| Operational-log and backup retention | policy only, no provider (OD-41, OD-42) | BLOCKED |
| Backup ageing consistent with deletion | the restore tooling re-applies deletions (`phase9-7` drill: a purged account stays purged) but no scheduled ageing exists | BLOCKED (OD-42) |

### 9.3 Journeys J1 to J13
| Requirement | Evidence | Status |
|---|---|---|
| J1 to J13 pass end to end | real-backend browser job: 42 passed, 3 skipped (pre-existing); `j1-j13-traceability.md`; J13 30/30 repeated twice (9.4/9.5) and once more on PR #14 | PASS in containerised CI |
| In real public staging | – | **BLOCKED** (nothing deployed) |
| The 3 skipped real-backend tests | skipped before Phase 9 (pre-existing); not examined by 9.10 individually | recorded, not resolved here |

History kept: the 9.3 first CI run failed three of four new scenarios and the second failed J13 for test defects; the J13 flake of the full-suite run was an unexplained failure until 9.6 found the cause (a vanished user ended a call as the neutral `ended`, which issues no Recent Users entry) and fixed it. The traceability matrix's "result of the last runs" table (run 51980684084, `3906e20`) is superseded by section 1 above and has been updated there.

### 9.4 Security assessment
| Requirement | Evidence | Status |
|---|---|---|
| No open critical or high findings in what is scanned | all six staging images scanned in CI with the strict gate: 0 CRITICAL, 0 HIGH apart from the owner-approved Caddy go-jose exception (expires 2027-01-25, tests keep it narrow) | PASS (images) |
| Authorization matrix, session replay, privilege-field injection, error leakage, Valkey outage | `phase9-security.test.ts` in the green integration job | PASS |
| Identifier-leak scan across all client output; full privilege matrix | the 9.4 report says these were **not redone**; the integration suite's scan (`identity.test.ts`) runs on every response of that suite | PARTIAL |
| Penetration test (internal or external) | none performed | **NOT TESTED / OWNER DECISION REQUIRED** (the owner chooses internal or external) |
| Dependency audit | `npm audit` job green | PASS |

The `identity.test.ts` "no ARIL ID … in ANY response" failure seen once in PR #14's integration job (run 52157918240): `/ARIL/i` was matched over a transcript that contains random 22-plus-character identifiers. A random base64url string contains the four letters "aril" in any case with probability (1/32)^4 per position, about one in a million, and a suite transcript holds thousands of positions, so a chance hit is plausible. **It could not be reproduced or located** (the failure message truncates the transcript, and two later full runs passed), so the cause is *not proven*. The test was changed on this branch to search for a real ARIL ID exactly (`ARIL` and eight digits, whole transcript) and for the bare word with random 22-plus-character tokens removed (an ARIL ID is 12 characters and is never removed); the sibling test has done the same for `pg_` since an earlier flake. This does not reduce what the test can detect.

### 9.5 Performance and load
| Requirement | Evidence | Status |
|---|---|---|
| OD-27 provisional objectives (API p50/p95/p99, realtime p95, presence, 1,000 connections, 100 req/s, recovery, outbox drain) | `phase9-5-performance-report.md`, Linux CI: 4.5/7.9/35.2 ms at 100 req/s, 0 errors; 1,000 WebSockets; delivery p95 ≤ 5 ms; presence p95 0.59 s; process recovery < 1 s; drain 15 s | PASS against the **provisional** objectives on one host, loopback |
| TURN relay throughput | not tested (no TURN host) | **BLOCKED** |
| On a host sized like production, through the real edge | not done | BLOCKED (OD-41) |
| Availability, time-to-match, call-setup success | no approved target | **OWNER DECISION REQUIRED** |
| 9.9 change to request and event paths | two read-only queries in a gauge refresh, one counter increment. The `performance` workflow is path-filtered and did **not** run on PR #14; it was dispatched on PR #15's branch (run 52166619221, all checks passed): API p50/p95/p99 4.2/7.7/33.3 ms at 100 req/s with 0 errors (baseline 4.5/7.9/35.2), 1,000 of 1,000 WebSockets, presence propagation p95 552 ms, server-boundary delivery p95 ≤ 5 ms | no regression against the 9.5 baseline |

### 9.6 Failure and recovery
| Requirement | Evidence | Status |
|---|---|---|
| 13 failure scenarios recover as documented | `phase9-6-recovery-results.md`; `recovery` workflow green on PR #14 head | PASS (CI runner, containers) |
| Windows-only gaps | SD-1 and SD-2 skip on Windows; they run on Linux CI | PASS on CI |
| Real orchestrator restart, ephemeral-store failover (OD-28) | not available | BLOCKED |

### 9.7 Backup and disaster recovery
| Requirement | Evidence | Status |
|---|---|---|
| Backup, verification, restore tooling and drills | DR-1 29/29 and DR-2 33/33 checks, encrypted, synthetic data, CI | PASS for the tooling |
| Production RPO ≤ 15 min and RTO ≤ 4 h | tool time 5.3 s to 5.7 s with a 62 s backup age, **excluding provisioning and a real schedule** | **BLOCKED** (OD-42) |
| Off-site storage, key custody, schedule, ageing | – | **OWNER DECISION REQUIRED** (OD-42) |
| External deletion ledger | the ARIL high-water mark is restored from the database; an external ledger decision is open | OWNER DECISION REQUIRED |

### 9.8 Device and accessibility
| Requirement | Evidence | Status |
|---|---|---|
| Responsive and accessibility automation on 3 engines | 9 viewports × 18 states × 3 engines; PR #14 `device-matrix` green; five defects fixed | PASS (emulated, synthetic media) |
| Physical devices, Safari, real networks | `phase9-8-manual-device-checklist.md`, every row | **BLOCKED** |
| Screen reader (NVDA, VoiceOver) | not run | **BLOCKED** |
| Application error boundary | added in PR #15 | see section 4 |
| Dark default theme with a light option | not implemented | **OWNER-DIRECTED POST-PHASE-9 UI WORK** (see the acceptance matrix, row 9.8-f) |

### 9.9 Observability
| Requirement | Evidence | Status |
|---|---|---|
| Metrics, logs, correlation, redaction | `observability.test.ts` (13), `phase9-observability.test.ts`, redaction tests | PASS |
| Dashboards and alerts for every metric area | alert catalogue written; no collector exists | **BLOCKED** (OD-41) |
| Alert tests (each alert fires in a simulated condition) | not done: no alert engine exists | **NOT TESTED** |
| Backup-age visibility | no runtime backup metric | BLOCKED (OD-42) |
| Request id carried into outbox events | not built; would need a schema or payload change | OWNER DECISION REQUIRED (see section 3) |

### 9.10 Documentation reconciliation
This document, the acceptance matrix and the updates listed in section 5. Reconciled statements are listed there. `PRD.md`, `architecture.md`, `techstack.md` and `database.md` were **not** re-audited line by line in this batch: the system-design documents' *Implementation status* sections were not each re-read. **NOT COMPLETE.**

### 9.11 EdgeFlow integration, load and failure
| Requirement | Evidence (local topology, CI) | Status |
|---|---|---|
| API journeys through the proxy and EdgeFlow; `X-Request-Id` end to end; client address and scheme; registry token enforcement; internal paths denied | `staging:verify-edge`, `staging:verify-edgeflow`, `edgeflow.test.ts` | PASS (local) |
| Latency EdgeFlow adds against a direct path | `staging:verify-edgeflow`, 300 sequential requests each, CI runner (run 52166437998): direct p50 0.64 ms / p95 1.26 ms; through EdgeFlow 1.15 / 1.89 ms; EdgeFlow adds 0.51 ms at p50 and 0.62 ms at p95. Sequential, one host, no load: **not** a capacity figure | measured, local only |
| EdgeFlow CPU and memory beside other services; concurrent WebSockets with HTTP load | 9.5 has 1,000 WebSockets with HTTP load without EdgeFlow's resource use | NOT TESTED through the staging stack |
| API killed and hung | killed: 502 in 254 to 278 ms; hung (`docker pause`): **504 after 10.1 s**, which matches the configured `proxy.upstream_timeout_ms: 10000` (upstream attempt) inside `reliability.timeout.total_timeout_ms: 12000`. The 5 s `server.request_timeout_ms` is EdgeFlow's INBOUND read timeout and does not bound a request it has already received, so the earlier expectation of 5 s was a misreading of the setting, not a defect. A retry (GET is retryable, 3 attempts) cannot fit inside the 12 s total after a 10 s attempt, and the elapsed time is one attempt. The staging verification now sends a request id and counts it in the API log after the API resumes to prove a single attempt (CI run 52172773867 on `313def4`: 3 log lines for the hung request against 3 for a normal one, so one attempt; 504 in 10085 ms; recovery run 52172776711, ci and device-matrix runs on the same head all green). The body is `the backend did not respond in time`, no internal name. A person waits about 10 s on a hung API; whether that is acceptable is a product decision (shorten `upstream_timeout_ms` in our config, not in EdgeFlow source) | PASS (local); 10 s is the configured upstream timeout (explained) |
| EdgeFlow restarted; no WebSocket closed | an open WebSocket through Caddy to the Gateway stayed open (`closed=false`) and answered a ping across an EdgeFlow stop and start and across an API stop and start (run 52166437998) | PASS (local) |
| Registry PostgreSQL outage: fast failure, recovery without restart | PostgreSQL stopped: `/v1/session` answered **503 in 2 ms**; after PostgreSQL returned the path recovered with no EdgeFlow or API restart (registry and application share one PostgreSQL here) | PASS (local) |
| Rolling deploy with `draining`: zero failed requests | `edgeflow.test.ts` proves no new request goes to a draining instance; zero failures under load not measured | PARTIAL |
| Entry-proxy reload with open WebSockets | `staging:verify-edge` | PASS (local) |
| EdgeFlow image digest pinned and scanned | `sha256:049eb00a1ed5572fd1aa8968f6159ec898b6d6b88b81531262c002a6699ec55f`, 0 CRITICAL, 0 HIGH | PASS |
| EdgeFlow's own test suite at the pinned commit | not run here | **NOT TESTED** |
| On staging, on a host sized like production | – | **BLOCKED** (OD-41) |

## 3. Outstanding technical findings, resolved or classified

| Finding | Decision |
|---|---|
| **A. Dead outbox event blocks its aggregate** | Behaviour is correct by design (ordering). Visibility exists (`outbox_dead`, `outbox_blocked_events`, `outbox_blocked_aggregates`) and the safe operator response is in `phase9-9-observability-report.md` section 7. An audited unblock command was evaluated and **not built**: it must write an audit row and move exactly one event from `dead` to `pending`, and *who may run it, how it is authorised and where the audit is kept* are owner decisions (staff role versus database access). Design kept in section 6 of the acceptance matrix. Status: OWNER DECISION REQUIRED; not an acceptance blocker if the manual procedure is accepted. |
| **B. Notification quiet window opens at detection** | Documented and now observable (`store_resets_detected_total`). Gateway detects within 5 s, Workers within 10 s. Product notification policy unchanged. Status: documented; any shortening is a design decision. |
| **C. Request id not carried into outbox events** | Not mandatory for Phase 9 acceptance (no criterion names it); the event id correlates every dispatch and dead event. Adding it needs a migration (0017) or a payload change affecting event schemas. Not done; owner may request it. |
| **D. Dashboard and alert delivery** | Blocked on OD-41 (no collector). No claim that any alert has fired. |
| **E. Backup visibility** | Blocked on OD-42. |
| **F. Physical devices and screen reader** | BLOCKED; not represented as done anywhere. |
| **No error boundary** | Fixed in PR #15. |
| **Light theme only** | Not a defect; the owner has directed a dark default with a light option as the next UI phase. |
| **`identity.test.ts` ARIL assertion flake** | see 9.4 above; probable chance match, unproven; test made exact. |

## 4. Error boundary (PR #15)

`apps/web/src/features/shell/ErrorBoundary.tsx`, mounted inside the router around the whole app. A render exception no longer blanks the page: the person sees an alert (`role="alert"`, one `h1`, one `main`) with a retry button (offered once per route, so no retry loop) and a plain link to the home page. A route change tries the new route afresh. The fallback is plain markup with no hooks, services or router, so it cannot fail the way the screen did. One structured line is logged with only the error class, the first component name, the route and a UTC time; messages, stacks and typed values are never logged or shown. Eight unit tests cover these points, including that a secret thrown inside an error message appears neither on the page nor in the log. Not covered: a browser-level test of the fallback (a production build has no safe way to trigger a render error) and a contrast scan of the fallback (it reuses the existing error-panel colours and the brand-700 button).

## 5. Documents reconciled in this batch

- `docs/testing/j1-j13-traceability.md`: "result of the last runs" updated with the PR #14 run counts; the earlier table is kept below it as history.
- `Phases.md` and `CHANGELOG.md`: 9.10 and 9.11 progress notes; no acceptance box ticked.
- The two ARIL assertion changes and the error boundary are recorded in the changelog.

The status-claim audit of every document was done in the PR #15 follow-up: see [phase9-ac6-documentation-audit.md](phase9-ac6-documentation-audit.md).
