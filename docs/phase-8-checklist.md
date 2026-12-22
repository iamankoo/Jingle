# Phase 8 execution checklist

Requirement by requirement against [Phases.md](../Phases.md) Phase 8. Test files: `apps/server/test/integration/phase8.test.ts` (**P8**), `upgrade.test.ts`, `phase6.test.ts`, `apps/admin/src/App.test.tsx` (**admin**), `apps/web/e2e-real/phase8.spec.ts` (**E2E**). Exact results are in "Test results" below.

Before Phase 8 the repository had the sanctions registry and its enforcement in sign-in, matchmaking and calls (Phases 4 to 7), a report button that did nothing real, and an admin shell with no sign-in.

Status values: **Verified**, **Unverified** (built, no passing evidence), **Not implemented**, **Owner decision**.

| ID | Requirement | Built in Phase 8 | Main files | Evidence | Status |
|---|---|---|---|---|---|
| 8.1 | Report intake: 8 categories, optional details, server-side identity, rate limits, `report.created`, guests and registered | `POST /v1/reports`; duplicate open reports stored once; 5 per 10 minutes and 20 per day | `modules/moderation`, `http/safety-routes.ts`, migration 0014 | P8 "report intake"; E2E J9 | **Verified** |
| 8.1a | Chat snapshot | Nothing attached, by owner decision OD-09 | — | P8 | **Verified** |
| 8.1b | Visual evidence | **OD-10, decided 2026-12-22:** category and description only; the body is strict and refuses evidence fields; no evidence column exists | `modules/moderation`, `http/safety-routes.ts` | P8 "OD-10" | **Verified in CI** (not in a Codespace) |
| 8.2 | Queues, severity order, underage first, backlog metrics | Priority per category; backlog on the overview and queue | `modules/moderation` | P8 "review and decisions" | **Verified** |
| 8.2a | Suspected underage users | **OD-12, decided 2026-12-22:** reviewed first, nothing automatic; a suspension or ban needs a credible finding and written reasons, stored with the review (migration 0015); dismiss, escalate and warn need none | `modules/moderation`, `http/admin-app.ts`, `apps/admin` | unit `owner-decisions.test.ts`; P8 "OD-12"; `identity.test.ts` (24-hour cookie) | **Verified in CI** |
| 8.3 | Decisions, reason, enforcement, lifting, guest sanctions | Dismiss, escalate, warn, restrict, suspend, ban; lift; expiry sweep; a suspended or banned guest identity is ended | `modules/safety-policy`, `modules/moderation`, `roles/compose.ts` | P8; `phase6.test.ts` "enforcement"; E2E J12 | **Verified** |
| 8.4 | Guest sanctions and avoidance | **OD-11, decided 2026-12-22:** sanctions on the original guest identity; rate limits; no address, device or fingerprint linkage; evasion by a new guest identity is accepted and documented | `roles/compose.ts` | P8 "OD-11" and "a ban of a guest"; unit schema scan | **Verified in CI** |
| 8.5 | Separate admin API and origin, staff sign-in, short sessions, re-authentication, RBAC | Own port and origin; password and TOTP; 15 minute idle, 8 hour limit; step-up for destructive actions; 20 permissions checked on the server | `modules/admin`, `http/admin-app.ts`, `roles/compose-admin.ts` | P8 "staff sign-in", "RBAC"; admin; E2E J12 | **Verified** |
| 8.6 | One-time audited founder bootstrap | `npm run admin:bootstrap`; refuses if any staff exists | `roles/admin-bootstrap.ts` | P8; E2E `beforeAll` runs the command | **Verified** |
| 8.6a | Creating the three named founder accounts | **Not done.** Exact instructions: [founder-bootstrap.md](founder-bootstrap.md). The operator runs the command with their own passwords; automated bootstrap tests do not count as the real accounts | — | — | **Owner action, outstanding** |
| 8.7 | Append-only audit, denied attempts, tamper evidence, action fails if the audit write fails | Database trigger and grants; hash chain; audit in the action's transaction | `modules/admin/audit.ts`, migration 0014 | P8 "audit"; E2E J12 | **Verified** |
| 8.8 | Versioned validated configuration, `config.changed`, rollback, audit | 7 keys; optimistic versions; applied by every role within 2 seconds | `modules/admin/config-store.ts`, `roles/runtime-config.ts` | P8 "configuration" | **Verified** |
| 8.9 | 11 modules, monitoring by metadata only | All 11 wired to `/admin/v1` | `apps/admin/src` | admin; E2E J12 (all modules, axe, 360 px) | **Verified** |
| 8.9a | Analytics | **OD-29, decided 2026-12-22:** aggregate counts per day, week and month, a small-group threshold of 5, peak online as "active users", no per-user data; `administration.metrics_hourly`, 12 months | `modules/admin/metrics.ts`, `modules/admin/stats.ts`, `apps/admin` | P8 "OD-29"; admin | **Verified in CI** |
| 8.11 | Retention (OD-20) | **Decided 2026-12-22:** sessions 30 days; resolved requests 90 days; reports and reviews 1 year after resolution; sanction history 1 year after ending; audit 2 years; metrics 12 months; hourly, bounded, enforced in the database. Logs 30 days and backups 30 days are **policy only** (not built) | migration 0015, `roles/workers/main.ts` | P8 "OD-20" | **Verified in CI** for the built classes |
| 8.12 | Keywords (OD-32) | **Decided 2026-12-22:** 10 of 30 characters, NFC, case-insensitive equality only, control characters refused, rate-limited; the client mirrors the server | `modules/profile-preferences`, `apps/web/src/domain` | unit; web; P8 "OD-32" | **Verified in CI** |
| 8.10 | Report control in call, chat panel and Recent Users | Dialog with categories, sending, sent and error states; warnings and announcements shown | `apps/web/src/features/safety` | web tests; E2E J9 | **Verified** |

## Acceptance criteria

| Criterion | Status |
|---|---|
| Guests and registered users can report in all 8 categories; identity resolved on the server | **Verified** |
| Sanctions take effect across sessions, queue, calls, requests and notifications | **Verified** |
| Every staff action, including denied attempts, is in the immutable audit log | **Verified** |
| RBAC enforced on the server; staff management by `staff.manage` holders only (the three founders, OD-18 2026-12-22) | **Verified (automated)** |
| All 11 modules exist; monitoring shows metadata only | **Verified** |

## Closure review of 2026-12-22 (pull request 2)

- **Permission matrix, engineering review:** every `/admin/v1` route was compared with its server-side permission (reports.view/decide, sanctions.apply/lift, users.view/restore/delete/view_contact, config.view/update/update_safety, safety.view/emergency/keywords, announcements.send, audit.view, staff.manage, analytics.view, monitoring.view, overview.view). Each route authorizes on the server before reading or writing; the Admin Console only hides what the server would refuse. Two integration tests now try every route as staff holding only `overview.view` (all 403) and the Super-Admin-only operations as an Admin (403, e-mail withheld). **The owner's own sign-off on the matrix (OD-18) is still outstanding.**
- **Findings fixed:** the sanctions-in-effect count in analytics was not withheld when 1 to 4 (now withheld); documents and a migration comment overstated the audit log's protection (the table owner or a superuser can switch the trigger off; the hash chain makes that detectable, tested). No critical or high finding was open at merge.
- **Known and accepted, not defects:** staff can apply a sanction to a user directly (`POST /users/:id/sanctions`, with a written reason and, for a ban or suspension, password confirmation) without going through a report, so the credible-finding rule binds the report path only; the old report analytics method in the moderation module is unused.

## Closure attempt, local Docker run (2026-12-22)

Codespaces stays blocked (HTTP 402); the owner allowed local Docker as a temporary substitute. Environment: Windows 11, Docker Desktop 29.3.1 (3.5 GiB VM, about 1 GB of host memory free). The pinned PostgreSQL 17.6 and Valkey images could not be pulled (repeated TLS timeouts to the registry), so **PostgreSQL 16 (alpine) and Valkey 8 (alpine) from local images** were used, on ports 15432 and 16379 in a separate Compose project, because another project's containers already hold ports 5432 and 6379 (they were not touched). EdgeFlow and TURN were **not** started: their Compose services use host networking, which does not reach a Windows host, and the EdgeFlow image build did not fit. The throwaway containers and volume were removed afterwards.

| Check | Result |
|---|---|
| Migrations 1 to 15 on an empty PostgreSQL 16 | applied |
| `npm run test:integration` | 351 passed, 9 skipped, **2 failed** of 362 (plus 1 suite that cannot start) |
| `edgeflow.test.ts` | cannot start: EdgeFlow is not running (expected in this setup) |
| `capacity-baseline.test.ts` "160 queued users" | fails ("timed out waiting for match.found"); **fails identically on the commit before this work (`67ca42a`) on the same machine**, and passes in CI, so it is this host's capacity, not a regression |
| `roles.test.ts` "drains with 1012 on SIGTERM" | gets close code 1006 instead of 1012; **fails identically on `67ca42a`**; Windows has no real SIGTERM, so the process is killed |
| Bootstrap command against the throwaway database, with two test identities and random passwords | created both, printed each authenticator link once; a second run refused. The test file was deleted; no real founder account was involved |
| `npm run audit:deps` | could not run (the registry endpoint hung up); the CI run of the same code passed it |
| Real-backend Chromium, Firefox, WebKit, forced relay, mock responsive suites | **not run** (need EdgeFlow, TURN and the Linux host network; the mock responsive suite also rewrites the 13 protected screenshots) |

Deliverables prepared: [permission-matrix.md](permission-matrix.md), [phase-8-owner-decisions-brief.md](phase-8-owner-decisions-brief.md), [manual-test-checklist.md](manual-test-checklist.md), [founder-bootstrap.md](founder-bootstrap.md).

## Second closure pass (2026-12-22, owner decisions OD-09, 12, 18, 19, 26, 42)

Environment as above (local Docker, PostgreSQL 16, Valkey 8, no EdgeFlow or coturn; Windows 11). Codespaces still blocked.

| Command | Result |
|---|---|
| `npm run ci` (format, lint, typecheck, boundaries, unit and web, build) | exit 0; **586 passed, 1 skipped** (44 files) |
| `npm run db:migrate` on an empty database | migrations 1 to 16 applied |
| `npx vitest run --project integration apps/server/test/integration/upgrade-0016.test.ts` | 1 passed (15 to 16 with data, constraints, grants) |
| `npx vitest run --project integration apps/server/test/integration/phase8.test.ts` | **64 passed** |
| `npm run test:integration` (whole suite) | **363 passed, 2 failed, 9 skipped** of 374. Failures: `capacity-baseline` 160 queued users and `roles` SIGTERM; both **reproduced on the commit before this work (`67ca42a`)**. `edgeflow.test.ts` skipped (no EdgeFlow) |
| `npx vitest run --project web apps/admin` | 10 passed |
| `npx playwright test` in `apps/web` (mock UI: journey, responsive, axe, admin) | **24 passed**, Chromium on Windows; screenshots written to `test-results`, the 13 protected images untouched |
| `npm run audit:deps` | 0 vulnerabilities |
| Real-backend Chromium, Firefox, WebKit, forced relay | **not run**: need EdgeFlow and coturn on Linux ([linux-verification.md](linux-verification.md)) |
| Secret scan (gitleaks) | not run locally (not installed); CI job runs it |

[closure assessment](phase-8-closure-assessment.md) | [permission matrix](permission-matrix.md) | [backup policy](backup-and-restore-policy.md) | [pre-launch gates](pre-launch-gates.md)

## Manual checks still open

- The owner signs off the permission matrix in [admin-dashboard.md](../system-design/admin-dashboard.md).
- **Not done:** manual testing of the new Admin Console analytics page and the underage finding on a real device or browser; the founder bootstrap run for real (the operator creates the three founder accounts with their own passwords; none were created); the full WebKit and forced-relay runs on the final code (the Codespace cannot be started: HTTP 402, billing).
- **Still open owner decisions that touch Phase 8:** OD-09, OD-18, OD-19, OD-26, OD-42 (and the third-party age-assurance review of OD-12).

## Test results after the owner decisions of 2026-12-22 (GitHub Actions, pull request 2, run 51074014911)

Run on GitHub-hosted runners against real PostgreSQL, Valkey and EdgeFlow, on the final code of that branch. This is **not** a Codespace run.

| Check | Result |
|---|---|
| Format, lint, types, module boundaries, unit and web tests (including the 8 Admin Console tests), build, dependency audit | passed; 44 files, 576 passed, 1 skipped |
| Integration (15 files; includes `phase8.test.ts`, the new OD tests, `durable-store.test.ts` with migration 15 and `upgrade.test.ts`) | 359 of 359 passed (was 339) |
| Real-backend Chromium journeys (Phase 3 to 8 specs, with the Admin Console) | 38 passed, 3 skipped |
| Mock Playwright (axe, responsive), Admin Console included | 24 passed |
| Secret scan | passed |

After the closure review (commit `ab1c454`, run 51080277068): unit and web 576 passed, 1 skipped; integration 362 of 362; real-backend Chromium 38 passed, 3 skipped; mock UI 24 passed; secret scan passed. The three new tests are the permission-matrix and audit-chain tests.
| Real-backend Firefox and WebKit (full), forced relay, manual device checks | **not run on this code** |

## Test results before the owner decisions (2026-12-21)

Run in a GitHub Codespace against real PostgreSQL and Valkey, on the final code of that day unless stated. Historical.

| Check | Result |
|---|---|
| `npm run ci` (format, lint, typecheck, module boundaries, unit and web tests including the 8 Admin Console tests) | exit 0; 562 passed, 1 skipped |
| Integration (15 files, including `phase8.test.ts` and `upgrade.test.ts`) | 339 of 339 passed |
| Upgrade from a Phase 7 database (migrations 1 to 13 with data, then 14) | passed (`upgrade.test.ts`) |
| Dependency audit | 0 vulnerabilities |
| Secret scan, git history (28 commits) and working tree | no leaks |
| Mock Playwright (Chromium), including the Admin Console at 390 and 1920 px | 24 passed |
| Real-backend Chromium, with network faults | 40 passed, 1 skipped |
| Real-backend Chromium, without network faults | 38 passed, 3 skipped |
| Real-backend Firefox | 40 passed, 1 skipped |
| Real-backend WebKit, the two Phase 8 specs (J9, J12), final code | 2 passed |
| Real-backend WebKit, all other specs | 38 passed on the code of an earlier run the same day; the full WebKit and forced-relay runs on the final code did not finish: the Codespace could not be restarted (GitHub billing block, HTTP 402) |
| Forced relay (Chromium) | 9 passed, 5 skipped on the code of an earlier run the same day; not repeated on the final code |

The skipped tests are the ones the suite skips by design in that mode.

Faults found by these runs and fixed: the Phase 4 lifting test used a staff id that no longer has a row (the foreign key now requires one); a suspension test reused a password confirmation from an earlier test; report intake failed until the contracts package was rebuilt in the test clone; the mock admin responsive test described the old shell; scrollable tables without focusable content failed the axe rule `scrollable-region-focusable`, and every table is now a focusable named region.

GitHub Actions on commit `09fbd9d` (run 51063292862): quality, secret scan, UI tests and integration tests all passed. The integration job ran on the final code, so the integration result above is also confirmed there.

## Provisional choices to confirm

None of these is an owner decision. Each can be changed.

- Staff multi-factor authentication is required (TOTP). OD-18 recommends it.
- Admins do not get: contact details, permanent deletion, safety-critical settings, the emergency pause, the keyword list or staff management.
- Report limits: 5 per 10 minutes, 20 per day. Details: at most 500 characters.
- Priority: underage 5; threats and nudity 4; harassment and scam 3; impersonation and spam 2; other 1; escalated 6.

## Limits of what was built

- "Immutable" means the application role and staff cannot change the audit log, and the hash chain shows edits made by others. The database owner can still alter or delete it.
- No retention period deletes reports, reviews or audit entries (OD-20 is decided only for the outbox).
- Announcements are a banner inside the web app; nothing is sent by push or email.
- The TOTP secret and last used step are two columns on `administration.admin_users` that the schema design (G3) does not have.
