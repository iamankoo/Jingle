# Phase 8 execution checklist

Requirement by requirement against [Phases.md](../Phases.md) Phase 8. Test files: `apps/server/test/integration/phase8.test.ts` (**P8**), `upgrade.test.ts`, `phase6.test.ts`, `apps/admin/src/App.test.tsx` (**admin**), `apps/web/e2e-real/phase8.spec.ts` (**E2E**). Exact results are in "Test results" below.

Before Phase 8 the repository had the sanctions registry and its enforcement in sign-in, matchmaking and calls (Phases 4 to 7), a report button that did nothing real, and an admin shell with no sign-in.

Status values: **Verified**, **Unverified** (built, no passing evidence), **Not implemented**, **Owner decision**.

| ID | Requirement | Built in Phase 8 | Main files | Evidence | Status |
|---|---|---|---|---|---|
| 8.1 | Report intake: 8 categories, optional details, server-side identity, rate limits, `report.created`, guests and registered | `POST /v1/reports`; duplicate open reports stored once; 5 per 10 minutes and 20 per day | `modules/moderation`, `http/safety-routes.ts`, migration 0014 | P8 "report intake"; E2E J9 | **Verified** |
| 8.1a | Chat snapshot | Nothing attached, by owner decision OD-09 | — | P8 | **Verified** |
| 8.1b | Visual evidence | Text description only | — | — | Owner decision (OD-10) |
| 8.2 | Queues, severity order, underage first, backlog metrics | Priority per category; backlog on the overview and queue | `modules/moderation` | P8 "review and decisions" | **Verified** |
| 8.2a | Interim restriction for suspected underage users | Not automatic; staff can restrict by hand | — | — | Owner decision (OD-12) |
| 8.3 | Decisions, reason, enforcement, lifting, guest sanctions | Dismiss, escalate, warn, restrict, suspend, ban; lift; expiry sweep; a suspended or banned guest identity is ended | `modules/safety-policy`, `modules/moderation`, `roles/compose.ts` | P8; `phase6.test.ts` "enforcement"; E2E J12 | **Verified** |
| 8.4 | Guest session avoidance | Not adopted | — | — | Owner decision (OD-11) |
| 8.5 | Separate admin API and origin, staff sign-in, short sessions, re-authentication, RBAC | Own port and origin; password and TOTP; 15 minute idle, 8 hour limit; step-up for destructive actions; 20 permissions checked on the server | `modules/admin`, `http/admin-app.ts`, `roles/compose-admin.ts` | P8 "staff sign-in", "RBAC"; admin; E2E J12 | **Verified** |
| 8.6 | One-time audited founder bootstrap | `npm run admin:bootstrap`; refuses if any staff exists | `roles/admin-bootstrap.ts` | P8; E2E `beforeAll` runs the command | **Verified** |
| 8.6a | Creating the three named founder accounts | Not done: the operator runs the command with their own passwords | — | — | Owner action |
| 8.7 | Append-only audit, denied attempts, tamper evidence, action fails if the audit write fails | Database trigger and grants; hash chain; audit in the action's transaction | `modules/admin/audit.ts`, migration 0014 | P8 "audit"; E2E J12 | **Verified** |
| 8.8 | Versioned validated configuration, `config.changed`, rollback, audit | 7 keys; optimistic versions; applied by every role within 2 seconds | `modules/admin/config-store.ts`, `roles/runtime-config.ts` | P8 "configuration" | **Verified** |
| 8.9 | 11 modules, monitoring by metadata only | All 11 wired to `/admin/v1` | `apps/admin/src` | admin; E2E J12 (all modules, axe, 360 px) | **Verified** |
| 8.9a | Analytics beyond account and report counts | Not collected | — | — | Owner decision (OD-29) |
| 8.10 | Report control in call, chat panel and Recent Users | Dialog with categories, sending, sent and error states; warnings and announcements shown | `apps/web/src/features/safety` | web tests; E2E J9 | **Verified** |

## Acceptance criteria

| Criterion | Status |
|---|---|
| Guests and registered users can report in all 8 categories; identity resolved on the server | **Verified** |
| Sanctions take effect across sessions, queue, calls, requests and notifications | **Verified** |
| Every staff action, including denied attempts, is in the immutable audit log | **Verified** |
| RBAC enforced on the server; only the Super Admin manages staff | **Verified** |
| All 11 modules exist; monitoring shows metadata only | **Verified** |

## Manual checks still open

- The owner reviews the permission matrix in [admin-dashboard.md](../system-design/admin-dashboard.md).

## Test results

Run in a GitHub Codespace against real PostgreSQL and Valkey, on the final code unless stated.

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
