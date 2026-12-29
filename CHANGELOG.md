# Changelog

All notable changes to Jingle Mingle. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Nothing has been released.

## [Unreleased]

### UI corrections, round 1 (2026-12-29; from the founder's review, branch `ui-corrections-round-1`)

- **Changed (navigation):** the header has the logo at its top-left corner (a link to the home page), a prominent Log in button (Log out for a registered account) and a three-line menu at the top-right. Home, About, Find People and Settings left the header; the menu holds Home, Settings, Account and About (keyboard: Arrow keys, Home, End, Escape; closes on an outside click). Saved, Blocked, Requests and Recent were header links for registered people: they are now reached from the new **Account** page (a small hub, not a new feature).
- **Changed (theme switch):** a compact floating button at the bottom-right corner (top-right under the header on the call screen, so it never covers the controls).
- **Removed (Find People):** the Language and Geography sections. The search always goes out with no language or geography preference, even if an older one was saved with the account; the stored data model is unchanged.
- **Removed (call):** the 50/50, Picture-in-picture, Expand their video, Expand my video, Swap videos and Switch camera buttons. Camera and microphone on/off, fullscreen, filters, chat, report, Next and End are unchanged, and so is the media stream lifecycle.
- **Changed (call layout, automatic):** a call starts in 50/50; opening the chat switches to picture-in-picture (their video main, yours a small floating preview) and closing it returns to 50/50, with a short settle animation (none under reduced motion). The chat now starts closed on every screen size.
- **Added (home page):** two illustrative image cards (one boy, one girl) from five images each, each changing independently every 15 seconds (never the image just shown), with a cross-fade; rotation stops while the page is hidden or scrolled out of view. Labelled as illustrations, not real people or people online. Web-sized copies are in `apps/web/public/previews/`; the originals in `assests/` are untouched.

### UI redesign: dark default and bright theme, responsive layouts (2026-12-28; separate post-Phase-9 activity, in review, Phase 9 still open)

- **Changed (design):** a new design-token set (`packages/design-tokens/tokens.css`) from the owner's two reference PDFs: dark theme by default, optional bright theme, every colour a CSS variable per theme, mapped onto the existing Tailwind colour names so all screens follow the theme. Header, home (hero with an illustrative connection preview, three feature points), age gate, Find People (cards), call screen, chat, lists, settings, dialogs and the Admin Console were restyled. Existing wording, accessible names, permissions and flows are unchanged.
- **Added:** a theme switch (Web Client header and age gate, Admin Console) that changes the theme at once without a reload; `public/theme-init.js` applies the saved theme before the first paint (no flash; same-origin file because the CSP forbids inline script); the choice is stored in one `localStorage` key `jm-theme` only after the person chooses (**OD-UI-02, awaiting owner confirmation**; the AD-15 storage tests are unchanged and still pass).
- **Changed (layout):** the call screen is one CSS grid whose areas move with the space: stacked on phones with the chat as a real lower half that never covers the controls; stage and controls with a chat column from 1024 px; controls beside the video on a phone held sideways. Controls are SVG icons in a dock (Next is the primary action). The mounted `<video>` elements and stream lifecycle are untouched. Admin: sidebar from 768 px; on phones the module strip keeps the open module in view, the account row moves under the page, and tables become labelled cards (explicit ARIA table roles).
- **Fixed (accessibility):** the chat message list scrolls but was not keyboard-focusable (found by axe once the layout made it short); it is now focusable. Input borders reach 3:1 in both themes.
- **Tests:** `e2e/ui-redesign.spec.ts` (17 viewports x 2 themes x 2 flows, admin in both themes, theme switch and persistence, keyboard focus, 200% zoom, reduced motion; overflow, overlap, reachability and axe including contrast), `src/theme/theme.test.tsx`; results in `docs/ui-design/responsive-validation.md`. Two existing tests exposed regressions in this work (keyboard order on the age gate; a clipped Cancel button on a phone held sideways) and the code was fixed, not the tests.
- **Not done / not changed:** no new product behaviour ("Text chat only", swipe for Next, live text strip and Profile in the PDFs are not built; they need owner decisions); no web font is downloaded; real-device and screen-reader checks remain BLOCKED as in Phase 9.8. No backend, migration or EdgeFlow change. OD-41, OD-42 and Phase 9 stay open; Phase 10 has not started.

### Phase 9, tasks 9.10 and 9.11: final integration and acceptance audit (2026-12-28; implemented in PR #15, Phase 9 not closed)

- **Added:** an application error boundary (`ErrorBoundary.tsx`): a render exception shows an accessible alert with one retry and a home link instead of a blank page, logs only the error class, component name, route and time, and shows nothing from the error. Eight unit tests.
- **Added (9.11):** `staging:verify-edgeflow` now also checks an open WebSocket surviving an EdgeFlow outage and an API outage, a hung (paused) API ending at the 5 s upstream timeout, a PostgreSQL outage with recovery and no restart, and the latency EdgeFlow adds against the direct path.
- **Changed (test):** the identity leak scan searches for a real ARIL ID exactly (`ARIL` and eight digits) and for the bare word with random 22-plus-character tokens removed. It failed once in CI, probably by a chance match inside a random token (unproven).
- **Documentation:** `docs/acceptance/phase9-10-evidence-reconciliation.md` and `docs/acceptance/phase9-final-acceptance-matrix.md`; the traceability matrix shows the latest run.
- **Added (PR #15 follow-up):** a browser test of the error boundary (`e2e/error-boundary.spec.ts`, Chromium, Firefox, WebKit; axe including colour contrast; no message, stack or typed value on the page or in the log; one retry; route change recovers) using a test-only route `/__test/render-error` that exists only where the mock panel does (`e2e-real/error-boundary-probe.spec.ts` proves a real-mode build has no such route); an identifier-leak scanner (`test/support/identifier-scan.ts`, with positive and negative controls) run over every HTTP response, WebSocket frame and log line of the Phase 7 integration suite and over the frames and visible text of a real call; the hung-API 504 (10.1 s) is explained by `proxy.upstream_timeout_ms` 10000 inside `total_timeout_ms` 12000 and the verification counts API log lines to show one attempt; the AC-6 status-claim audit (`docs/acceptance/phase9-ac6-documentation-audit.md`) corrected nine stale or contradictory status statements in `README.md` and `system-design/`.
- **Result:** recommendation NOT READY to close Phase 9: AC-1, AC-4, AC-7 and several items are BLOCKED by OD-41 and OD-42, the device and screen-reader checks are BLOCKED, three targets are unapproved, and the system-design documentation audit is not done. No migration, no EdgeFlow change.

### Phase 9, tasks 9.8 and 9.9: device and accessibility testing, observability and EdgeFlow integration verification (2026-12-28; implemented in PR #14, not closed)

- **Added (9.8):** `apps/web/e2e/phase9-8-matrix.spec.ts` and `playwright.matrix.config.ts` (9 viewports, every page and dialog state, Chromium, Firefox and WebKit: overflow, axe, landmarks, headings, target size, keyboard and focus, reduced motion, zoom, permissions denied, Admin Console), `.github/workflows/device-matrix.yml`, the report `docs/testing/phase9-8-device-accessibility-report.md` and the manual checklist `docs/testing/phase9-8-manual-device-checklist.md`.
- **Fixed (9.8):** dialogs now return focus to the element that opened them; the sign-in gate and 404 pages have an `h1`; the enhancement slider meets the 24 px target size; the preferences page no longer scrolls sideways at 320 px in Firefox and WebKit; a browser without `MediaStream` no longer blanks the page.
- **Added (9.9):** `jingle_outbox_dead`, `jingle_outbox_blocked_events`, `jingle_outbox_blocked_aggregates` and `jingle_store_resets_detected_total` (read-only queries and one counter; no event is skipped or reordered); observability tests (metric names and label cardinality, log shape, correlation-id validation, a source scan for sensitive log fields, outbox visibility against real PostgreSQL); `npm run staging:verify-edgeflow` (routing, internal-path privacy, correlation id, oversized bodies, and controlled EdgeFlow, API and Gateway outages with recovery) in the CI staging-stack job; reports `docs/operations/phase9-9-observability-report.md` and `docs/operations/phase9-9-edgeflow-integration-report.md`.
- **Found:** there is no error boundary and only one (light) theme; the originating request id does not reach the outbox event; there are no runtime backup metrics; the log base has no `environment` field; no dashboard or alert delivery exists (no collector, OD-41). All recorded, none changed.
- **Not done:** physical-device and screen-reader checks (every manual row is BLOCKED), real staging, real TURN and media, alerts firing in a simulated condition, availability, time-to-match and call-setup targets (not approved). No migration, no EdgeFlow change, the image-scan gate and the Caddy exception (expires 2027-01-25) are unchanged.

### Phase 9, tasks 9.6 and 9.7: failure recovery, backup, restore and disaster recovery (2026-12-27; implemented in PR #13, not closed)

- **Changed (behaviour):** `/readyz` probes now time out after 2 s (`READINESS_CHECK_TIMEOUT_MS`), so a black-holed dependency reports `not_ready` instead of hanging. New low-cardinality metrics `jingle_dependency_up`, `jingle_dependency_recoveries_total`, `jingle_dependency_outage_seconds` (labels: role, dependency).
- **Added (9.6):** `tools/reliability/` failure-injection harness (closed set of faults, refuses unidentified environments, always restores) and 13 scenarios: PostgreSQL, Valkey, API, Gateway, Workers, outbox, graceful shutdown. Inventory in `docs/reliability/phase9-6-failure-mode-inventory.md`.
- **Added (9.7):** `tools/backup/` (`pg_dump` custom-format backup with metadata, optional AES-256-GCM, verification including a full data read, restore that only accepts a disposable target), `npm run db:restore-aril` (runbook step 3 of data-lifecycle.md 6.7, with audit-chain verification), the disaster-recovery drill and the combined drill, `.github/workflows/recovery.yml`. Document: `docs/reliability/phase9-7-backup-restore-disaster-recovery.md`.
- **Found:** a truncated custom-format dump passed `pg_restore --list`; verification now reads every data block. The notification recovery window opens when the reset is detected (up to 5 s in the Gateway, 10 s in the Workers), not at the reset.
- **Not done:** no backup schedule, off-site storage, key custody or ageing (OD-41, OD-42 open); no production RPO/RTO (blocked); no external deletion ledger. No migration, no EdgeFlow change.

### Phase 9, tasks 9.4 and 9.5: security assessment and performance verification (2026-12-27; implemented in PR #12, not closed)

- **Security:** the server image is now Alpine (digest-pinned, no package manager); PostgreSQL and coturn are derived images with upgraded packages; PostgreSQL's gosu is rebuilt from source; Valkey is re-pinned. Before: 1 CRITICAL + 34 HIGH (server), 3 + 81 (PostgreSQL), 8 + 137 (coturn), 3 HIGH (Valkey). After: 0 CRITICAL, 0 HIGH. CI scans all six images and gates on CRITICAL and HIGH; the Caddy exception is unchanged and limited to the entry proxy images; its expiry and scope are tested by running the gate on synthetic reports. EdgeFlow now runs from a derived image (the unmodified pinned build plus the Ubuntu security update, owner-approved 2026-12-27), which removes HIGH `CVE-2026-150246` (`login`, `passwd`) without any exception.
- **Tests:** `phase9-security.test.ts` (authorization matrix, session replay, privilege-field injection, error leakage, and a real Valkey container stop/start outage test); `image-scan-gate.test.ts`.
- **Performance:** `tools/performance/perf.mjs` and `.github/workflows/performance.yml`; the event bus now stamps deliveries so the existing server-boundary delivery latency metric is actually observed (it never was); finer histogram buckets around 200 ms.
- **J13:** repeated-run workflow `j13-stability.yml`; 30/30 passes, twice, run alone; one failure in a full-suite run is unexplained (see the traceability matrix). A warning is now logged when a Recent Users entry cannot be issued for lack of names.
- **Not done:** real staging, TURN load, RPO/RTO, availability and call-setup targets (no approved objective). No migration, no EdgeFlow change.

### Phase 9, tasks 9.2 and 9.3: data lifecycle, reconciliation and journey tests (2026-12-26; implemented, not closed)

- **Added:** deletion and lifecycle reconciliation job in the Workers (every 5 minutes; bounded, idempotent, safe with several instances, fails closed, never touches an active account); metrics for every retention, purge and expiry job (runs, duration, items, backlog, last success), counts only in logs; `social.evictBlockCache`.
- **Tests:** `phase9-lifecycle.test.ts` (13 integration tests: 30-day session retention, guest expiry and non-reuse, no reset or chat/call storage, reconciliation, cross-module deletion audit with an accelerated 30-day purge); `phase9-journeys.spec.ts` (real-backend E2E: J2 guests, J7 and J10, J11 purge, J13); [J1 to J13 traceability matrix](docs/testing/j1-j13-traceability.md); [retention audit](docs/testing/data-lifecycle-audit-9-2.md).
- **CI:** JUnit reports for the integration and real-backend suites are kept as an artifact. Existing jobs unchanged.
- **Not done:** operational-log and backup retention (policy only, OD-41 and OD-42); nothing verified on a real staging environment. No schema, migration or EdgeFlow change.

### Phase 9, task 9.1: staging definition (2026-12-23; not deployed, task not complete)

- **OD-41 (owner direction, not a closure):** Cloudflare Free (domain, DNS, SSL, proxy, security) and Oracle Cloud Always Free as the preferred staging infrastructure, conditional on provisioning and free capacity; ₹0 a month; no paid service without approval. Nothing was provisioned and no account was created. Compatibility and free limits are unverified, so OD-41 stays open.
- **Security gate (2026-12-26):** the staging-edge CI job now scans the whole entry proxy image with Trivy 0.77.0 (OS packages and the Go modules inside the Caddy binary), with a fresh database, a gate on unresolved CRITICAL and HIGH findings, a machine-readable artifact and a deliberately vulnerable fixture that must be detected. The first scan found 104 CRITICAL or HIGH findings in the Caddy v2.10.0 image; Caddy was raised to v2.11.9, two Go modules were overridden and `apk upgrade` was added, leaving one HIGH finding with no fix available (go-jose v3, CVE-2026-116587) that needs an owner decision. The Caddy dependency security review is **not** complete.
- **Follow-up (2026-12-24, owner-approved):** CI jobs `staging-edge`, `staging-stack` and `staging-arm64` were written (existing jobs unchanged) and the entry proxy build is pinned (Caddy v2.10.0, xcaddy v0.4.4 via the builder image digest, rate-limit module commit 5625512f, runtime image digest); the build fails if the module is missing; `staging:verify-edge` now checks the version and module (22 checks) and `staging:verify-stack` checks the whole topology when it is up. **The CI jobs have not run (nothing pushed); the Caddy module is not accepted as production-ready until the dependency scan and the owner review are done.** Licence and upgrade procedure: [infra/staging/README.md](infra/staging/README.md).
- **Added (`infra/staging/`):** a Compose topology (entry proxy, EdgeFlow, HTTP API, Realtime Gateway, Background Workers, PostgreSQL and Valkey with TLS, a TURN profile) on an internal private network where only the proxy publishes ports; the staging Caddyfile (TLS from files, `/v1` rewrite to EdgeFlow, `/ws` straight to the gateway, `/services` `/metrics` `/health` `/echo` and other internal paths answer 404, client address set rather than appended, trusted proxies only by configuration, per-source rate limits); an EdgeFlow staging configuration; server and edge images (Caddy built with the rate-limit module); a one-shot EdgeFlow registration; `.dockerignore`.
- **Added tooling:** `npm run staging:secrets` (random secrets and internal TLS, git-ignored), `staging:build-edge`, `staging:verify-edge`, `staging:verify-stack`.
- **Tests:** unit and web 610 passed, 1 skipped (24 new in `staging-config.test.ts`); entry proxy against fake upstreams 20 of 20 (real TLS, HTTP and WebSocket, including a proxy reload with an open WebSocket); running stack 18 of 18 (PostgreSQL, Valkey, migrations, the three roles). The integration suite was not re-run: no application code changed.
- **Found by running it:** the Valkey container needs the SETUID and SETGID capabilities with all others dropped (fixed); `docker kill` disables the restart policy, so the restart test makes the process exit instead.
- **Not verified:** EdgeFlow built from its pinned commit inside the stack, the `register` job, the proxy container with the web build and the whole topology together (the EdgeFlow and web-build image builds did not complete here: network stalls); TURN; arm64; a Linux host; Oracle Cloud; Cloudflare. Not run in CI.
- No application code, schema, migration, dependency or EdgeFlow change.

### OD-27 provisional objectives approved for Phase 9 (2026-12-23; documentation only)

- The owner approved the OD-27 decision record as drafted: API latency p50 ≤ 100 ms, p95 ≤ 250 ms, p99 ≤ 500 ms; realtime delivery p95 ≤ 200 ms; presence propagation ≤ 2 seconds; 1,000 concurrent connected users; 100 requests/second sustained; process recovery 30–60 seconds; outbox drainage ≤ 5 minutes; RPO ≤ 15 minutes; RTO ≤ 4 hours; zero open critical and zero open high security findings. Record: [docs/phase-9-od27-decision.md](docs/phase-9-od27-decision.md).
- These are objectives to validate, not measurements. **Validation is pending.** No objective is claimed as met.
- **Still unspecified:** availability, time to match and call setup success have no approved target. OD-27 is partially decided, not closed. **OD-41 and OD-42 remain open**; approving RPO and RTO does not mean backups exist.
- Phase 9 is marked In Progress (baseline audit done, implementation not started).
- Changed: documentation only. No application code, schema, migration, dependency, infrastructure or EdgeFlow change.

### Phase 8 formally closed by the owner (2026-12-23)

- Closed on the owner's instruction after pull request 4 (`042faaa`). Exceptions carried forward and not verified: the founder bootstrap, real-backend Firefox, WebKit and relay runs on the final code, the 16 manual device checks and the pre-launch gates. No code changed.

### Owner decisions OD-09, 12, 18, 19, 26, 42 applied to Phase 8 (2026-12-22; built, Phase 8 still not closed)

- **Founders (OD-18):** the Super Admin and both co-founder Admins hold every permission; ordinary staff keep the least-privilege default. The bootstrap grants all 20 permissions to each person it creates and accepts an optional list of departments. `staff.manage` is recorded only by the bootstrap and survives edits to a founder's other permissions. No Moderator role.
- **Departments (OD-18):** `administration.departments` (ten seeded) and `staff_departments`: team and default dashboard focus only, never read by an authorization check. `GET/POST /admin/v1/departments`; staff creation and update accept `departments`; the console has a department switcher.
- **Purge (OD-19):** a report filed by a purged account keeps its content and timeline but no longer names the reporter; blocks are deleted in both directions (already built); reports follow the OD-20 schedule.
- **Chat (OD-09):** the send limit is a sliding window (a fixed window let twice the limit through at a window boundary).
- **Policy only, nothing deployed:** backups (OD-42, [docs/backup-and-restore-policy.md](docs/backup-and-restore-policy.md)), jurisdiction and legal review (OD-26) and age assurance (OD-12) are recorded as pre-launch gates ([docs/pre-launch-gates.md](docs/pre-launch-gates.md)).
- **Database:** migration 0016 (additive; upgrade path from 0015 tested).
- **Tooling:** the responsive Playwright suite no longer overwrites `docs/screenshots/phase-2` (output goes to `apps/web/test-results/screenshots`; `JINGLE_SHOTS_DIR` regenerates the reference set on purpose).
- **Docs:** permission matrix rewritten; Linux commands; closure assessment; manual checklist classified.
- **Tests (local Docker, PostgreSQL 16, Valkey 8, no EdgeFlow):** unit and web 586 passed, 1 skipped; integration 363 passed, 2 failed, 9 skipped (the two failures also fail on the commit before this work); mock UI 24 passed; dependency audit 0 vulnerabilities.
- **Not done:** the real founder accounts, owner sign-off of the matrix, real-backend browsers on the final code, manual device checks, any deployment.

### Owner decisions OD-10, 11, 12, 20, 29, 32 applied to Phase 8 (2026-12-22; built, tested in CI, Phase 8 still not closed)

- **Keywords (OD-32):** compared by NFC and case only (the compatibility folding of "ﬁ" is gone), control and invisible format characters refused, length counted in characters, the web client mirrors the server, and profile keyword updates are rate-limited (429 `rate_limited`; 20 per 10 minutes is provisional).
- **Underage (OD-12):** a suspension or ban on a suspected-underage report needs a credible finding and written reasons; the finding is stored with the review and shown in the Admin Console.
- **Retention (OD-20):** registered sessions kept 30 days (was 1 day); an hourly worker deletes resolved connection requests after 90 days, reports and reviews 1 year after resolution, sanction history 1 year after ending (never a sanction in effect), audit entries after 2 years (the trigger allows nothing else) and metrics after 12 months, in bounded batches. Logs and backups: policy only.
- **Analytics (OD-29):** hourly aggregate counters kept 12 months; `GET /admin/v1/analytics?period=day|week|month`; counts of people from 1 to 4 withheld; no per-user data. The analytics response changed shape.
- **Evidence and guests (OD-10, OD-11):** no code change was needed; tests now prove a report refuses evidence fields and guest rows hold no address.
- **Database:** migration 0015 (additive).
- **Not done:** Codespace-only verification, manual testing, founder accounts, OD-09, OD-18, OD-19, OD-26, OD-42.

### Phase 8: safety, moderation and administration (2026-12-21; implemented and verified, not closed)

- **Users:** report a person from the call screen, the chat panel, the ended-call screen or Recent Users in 8 categories with optional details (`POST /v1/reports`). Warnings must be confirmed before use of the site continues; an announcement banner shows system messages.
- **Staff:** separate API on its own port and origin (`/admin/v1`), password and authenticator-app sign-in, short sessions, password confirmation again for destructive actions, 20 permissions checked on the server, an append-only audit log with a hash chain, and versioned configuration with rollback. `npm run admin:bootstrap` creates the first accounts once.
- **Admin Console:** all 11 modules are real and read from the staff API; the old placeholder shell is gone.
- **Enforcement:** a suspension or ban ends the person's call, revokes their sessions and refuses sign-in; a restriction removes their search and cancels their requests; guests are ended the same way. Emergency matchmaking pause, keyword blocklist and rate limits change at runtime in every role.
- **Database:** migration 0014. Two columns were added to the designed `admin_users`, for the authenticator secret and its last used step.
- **Not built at the time (since decided and built, see above):** guest avoidance (OD-11), evidence attachments (OD-10), automatic underage restriction (OD-12), analytics beyond counts (OD-29), retention of reports and audit entries (OD-20).
- **Tests:** [docs/phase-8-checklist.md](docs/phase-8-checklist.md).

### Phases 1 to 7 closed (2026-12-20)

- Pull request 1 merged into `main` (`4938a66`). The owner formally closed Phases 1 to 7; open items are in the closure audit, section 12. Entries below that say "not yet on `main`" describe the state when they were written.

### Owner decisions of 2026-12-20

- A backgrounded participant shows to the partner as "Video paused" until they return.
- Camera off closes the camera and reopens it when switched on, with no renegotiation. The call-ended screen releases camera and microphone at once.
- Fixed during testing of the above: with the camera released, a partner who joined received no video frames at all; blank frames are now drawn.
- Recent Users offers Save only for a registered partner.
- Outbox: delivered and dead events are deleted after 7 days in bounded sweeps; pending events never (migration 0013).
- Fixed: on a phone held sideways the call controls were off screen.
- Launch policy: staging and production require relay-only media and a TURN address with TLS on port 443 on its own host. Added an example TURN configuration and the Caddy routing; nothing is provisioned, and production hosting is not approved.

### Android device testing and outbox retention (2026-12-19 and 20; not committed)

- Delivered outbox events are deleted after `OUTBOX_RETENTION_S` (default 7 days; dead events too, see above).
- Found on a real Android phone and fixed: switching cameras did nothing (the second camera cannot be opened while the first is held); closing the permission prompt was reported as "blocked in site settings"; prototype wording was shown with the real services; the online counter read "1 people online" (fixed after the phone session, not yet re-checked on it).
- Phone video went from 7 to about 20 frames per second: the frame tiers bound the longer side, and the camera is asked for 640×360 instead of 1280×720.
- Added tests: users with different or no keywords are all paired.
- Phone testing is partial: see `docs/device-test-plan.md`.

### Closure work (2026-12-18)

- Steps 8 to 10 (pull request 1, not yet on `main`): cleanup of calls and searches now waits for presence to be rebuilt after a Valkey restart; a call is reported connected when media arrives even if the browser's connection state lags (WebKit); added a load and recovery exercise, a starvation simulation, a cross-browser Playwright configuration and a physical-device test plan. Details: closure audit, section 9.
- Owner decisions D1 to D9 recorded (closure audit, section 8). Pull request 1 stays open until the remaining work is verified.
- Fixed two racy integration tests (outbox wake-up status; internal-id check on `match.found`). Pull-request CI (run 50219075490 on `4a05260`) passed; CI on `main` has not run these changes.
- Documentation status statements corrected.
- Steps 2 to 4 (pull request 1, not yet on `main`): recovery of a missed `match.found` or `call.ended` through `match.state` after a reconnect; one tab owns a search, call and connection request (OD-17, D2 to D4, migration 0012); Recent Users references are bound to the tab they were issued to. The page-session id is now sent as `x-page-session` on state-changing HTTP requests, and `call:page:*` is replaced by ownership columns in PostgreSQL and `call:ended:*`.
- Steps 5 to 7: calls end after 30 s of unrecoverable media (`media_failed`); chat messages are confirmed by the recipient (`chat.delivered`) and retransmitted through a reconnect; the raw camera is sent on canvas context loss; outbox wake-up and reservation-hint cleanup fixed; provisional launch values are configurable with validation (`.env.example`).
- OD-33 decided and built: camera and microphone are switched independently while searching and in calls; lost or revoked devices show as off and are reopened by their button; device errors are explained; a permission answered after leaving the call screen no longer leaves the camera on.

### Phase 5 toast test investigation (2026-12-17)

- The intermittent failure of the real-backend "saved user comes online" test could not be reproduced (many repeated, throttled and delayed runs); the root cause is unconfirmed. The test now waits for the watcher's `session.ready`, and the worker logs notification skip reasons (counts only) for a visibility switch. See Phases.md Phase 6 section I.

### Closure audit of Phases 5, 6 and 7 (2026-12-17 and 18; closure awaits the remaining work and owner approval)

Full report: [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md).

#### Fixed

- **A page reload during an active call left the partner in a dead call** (the reloaded page is the same identity, so nothing ended the call). The page that reports `call.connected` is now recorded (`call:page:<call>:<user>`); when it closes and does not return within the presence grace period the call ends (`left` / `peer_left`). Integration tests and a browser test (the partner was told after 12 s).
- **`identity.test.ts` "no response echoes a password..." flake** (failed in GitHub Actions on 2026-12-13 and once locally): the scan matched `pg_` inside random tokens (3.1% of simulated transcripts, 0% after the fix). Test-only change; real leaks are still caught.
- Enhancer context-loss comments said "passthrough"; it pauses frames. Corrected and tested.

- **A socket opened before login or registration stayed anonymous for up to 30 s** (until the gateway's periodic re-validation): no presence, notifications, requests or matching in that time. The client now reconnects at once after login, register, logout and a guest name. It may explain the intermittent Phase 5 toast test failure, but that is an inference: the test failure was never reproduced and **its root cause is unconfirmed**. Regression test `phase5-session-change.spec.ts`.

#### Verification of the audit fixes (Codespace `jingle-phase4`, real PostgreSQL 16 and Valkey, 2026-12-17 and 18)

- `npm run ci` exit 0 (format, lint, typecheck, boundaries, unit tests 446 passed and 1 skipped, build; the skipped one is the opt-in benchmark); format, lint, typecheck and build each exit 0 on their own; `npm audit` 0 vulnerabilities.
- Integration `npx vitest run --project integration`: 13 files, **283/283** (includes the reload tests, the OD-17 observation and the capacity baseline).
- Real-backend Playwright, direct media, all specs (including the UDP blackhole test): **34 passed, 1 skipped** (the TURN-stopped test, which needs relay), run four times; the last run on the final clean files, with no firewall rule left behind (0 `DROP` rules after each run). The first three runs used a copy of `phase6.spec.ts` with temporary logging added for diagnosis; no assertion differed.
- Forced relay (`ICE_RELAY_ONLY=true`, coturn on the host address) with the TURN-stopped test: **7 passed, 4 skipped by design**; coturn was running again afterwards.
- Mock Playwright **23/23**.
- Capacity baseline (one shared Codespace, not a capacity claim): 160 gateway connections held, simultaneous request round trip p50 about 104 ms and p95 about 202 ms, about 56 MiB process growth; 160 users matched exactly once each by three workers in about 10 s (8 matches per second), join to `match.found` p50 about 10.3 s.

#### Added

- Browser tests: ICE restart under a real UDP blackhole (media stopped, restart offer sent, media resumed, call never ended); TURN stopped with relay forced (`connect_timeout`, nobody stuck); reload during a call; canvas context loss and restore; J6 (different languages, matched after the 45-second relaxation, 48 s).
- `capacity-baseline.test.ts`: 160 gateway connections (request round trip p50 about 105 ms, p95 about 204 ms; about 55 MiB process growth) and 160 users matched exactly once by three workers in about 10 s. A baseline on one shared Codespace, not a capacity claim.
- `budget.test.ts` (run with `JINGLE_BENCH=true`): pixel-stage cost per tier, tier 3 about 15 to 18 ms at the 95th percentile against a 20 ms budget on the Codespace CPU.
- A test recording that a second tab of the same identity receives call-scoped signaling (OD-17, open at the time; decided 2026-12-18, not yet built).

### Phase 7: WebRTC, Camera Enhancements, Live Chat and Recent Users (implemented and Codespace verified 2026-12-17; Implementation Complete, closure pending; provisional parameters; committed on branch `phase7-implemented`; as of 2026-12-17 GitHub Actions had not run; on 2026-12-18 GitHub Actions run 50219075490 on commit `4a05260` passed for pull request 1; this is pull-request CI, not CI on `main`)

#### Added

- Server: signaling relay with participant and role authorization; per-call per-participant short-lived TURN credentials and STUN list in `match.found`, refresh over `call.ice_refresh`, relay-only capability (off); `call.connected` to `call.active`; `call.next`; `call.media_state`; `call.quality` (anonymous metrics); Recent Users references in `call.ended`; `modules/chat` (no storage); block from inside a call with the call-participant reference; Reference Service `revokeAll` on logout, login and register; metrics for signals, chat, call path and relay share, connect time, RTT, loss and enhancement tier; optional `STUN_URLS`, `TURN_URLS`, `TURN_CREDENTIAL_TTL_S`, `ICE_RELAY_ONLY`, `TURN_SHARED_SECRET`.
- Infrastructure: a pinned coturn in the local Compose stack with private ranges denied as relay peers.
- Web (real mode): media pipeline, peer connection manager, chat, call controller; on-device enhancement pipeline (lighting, white balance, skin smoothing, adaptive tiers, passthrough); peer camera and microphone state; device-lost notice; real Block in the chat panel.
- Tests: `phase7.test.ts` (20 integration tests), unit tests for credentials, chat validation, references, the enhancement pixels and controller (skin-tone preservation on seven reference tones), the peer manager, chat, call controller and media pipeline (25), and 7 real-browser tests (`phase7.spec.ts`).

#### Verification (Codespace, real PostgreSQL and Valkey, two real Chromium contexts)

- Integration 278/278 (`npx vitest run --project integration`); `npm run ci` exit 0 (format, lint, typecheck, boundaries, unit 445/445 in 35 files, build); `npm audit` 0 vulnerabilities; real-backend Playwright 29/29 with direct media (22 earlier tests plus 7 new), run four times in the final sessions, all passing; forced relay (`ICE_RELAY_ONLY=true`, coturn): the 6 relevant Phase 7 tests passed and 1 is skipped by design, with the selected candidate pair asserted to be `relay`; mock Playwright 23/23.
- One earlier full integration run showed one failure in `identity.test.ts` (a Phase 3 transcript scan); it passed alone (57/57) and in the next full run. Cause unconfirmed.

#### Not done or not verified

- Enhancement frame budgets on real devices and the cross-device and cross-browser matrix; ICE restart after a real network change and canvas-context loss in a browser; TURN throughput and a separate TURN host; reconnect resume of a call after a reload; server-side Recent Users references are bound to the user, not a page-session id. See Phases.md Phase 7 section I. The Phase 5 toast test issue stays open, root cause unconfirmed.

### Phase 6: Matchmaking, Call Reservation and Connection Requests (implemented, closure pending; Codespace verified 2026-12-17; interim parameters provisional; GitHub Actions passed later on pull request 1, not yet on `main`)

#### Added

- Migration `0011`: `matching.match_searches`, `matches`, `match_reservations`, `match_events` and `social.connection_requests`, `connection_request_events` (applies cleanly; a second run applies nothing).
- Call Orchestrator core: atomic dual reservation (participation locks, hard constraints re-read in PostgreSQL, unique reservation per user), call end that deletes its rows, connect-timeout and liveness sweeps, hint reconciliation.
- Matchmaking: `match.join` / `match.cancel` / `match.state`, Valkey candidate indexes, mutual scoring with keyword dominance, rolling gender window, 45 s relaxation announced once, rematch cooldown, oldest-first concurrent workers, reconciliation after a store reset.
- Connection Requests: send, respond, cancel, list, expiry job; uniform `unavailable` answers; `request.received` and `request.updated` deliveries.
- Enforcement consumers for `block.created`, `sanction.applied`, `account.deletion_requested` and `session.revoked`; account-purge hooks; metrics.
- Web: real call controller for matching (media stays mock until Phase 7), "Ask to connect", incoming-request toast, redirect to the call screen after an accepted request.
- Tests: 42 integration tests (`phase6.test.ts`), 15 scoring unit tests with a convergence simulation, 5 real-backend Playwright tests.

#### Verification (Codespace, real PostgreSQL and Valkey)

- Integration 258/258; unit 389/389; `npm audit` 0 vulnerabilities; mock Playwright 23/23; real-backend Playwright 22/22 in the final runs.
- One real-backend run out of six showed a failure in the existing Phase 5 saved-user toast test (21/22); it passed in every other run. Not diagnosed beyond that; recorded as a possible flake.

#### Decisions and known limits

- Provisional owner decisions OD-06, OD-16, OD-25, OD-33 and the DBD-74 revisit (DBD-78, DBD-79); gender and geography scoring is neutral while own attributes are not collected.
- No load measurement; reconnect resume of a reserved call and requeue after Next are Phase 7; see Phases.md Phase 6 section I.

### Phase 5: Real-Time Infrastructure, Presence and Notifications (implemented, closure pending; Codespace verified 2026-12-17: integration 215/215, real-backend Playwright 17/17 three times, mock Playwright 23/23, `npm run ci` and `npm audit` clean; GitHub Actions passed later on pull request 1, not yet on `main`)

#### Added

- Realtime Gateway: WebSocket handshake (session cookie, age flag, Origin, page session), connection registry, heartbeats, idle and session re-validation, grace period and resume, `session.ready`, `session.resync`, `session.revoked`, `presence.count`, `notification.*`, rate limits, cross-instance delivery over Valkey Pub/Sub, draining (1012).
- Presence module (leases, epochs, flap debounce, Visibility Filter, sweep, counter) using Valkey Lua scripts, and Notifications module (watcher lookup, de-duplication, cooldown, eligibility re-check, store-reset suppression).
- Worker loops for the counter broadcast and the presence sweep; outbox consumers for session revocation, visibility change and account deletion.
- `GET /v1/presence/count`; web Realtime Connection Manager, live counter and saved-user toasts; Vite `/ws` proxy for local use.
- Tests: 45 integration tests (`phase5.test.ts`), 20 gateway unit tests, web manager tests, 4 real-backend Playwright tests.
- No migration.

#### Changed

- The real counter replaces the placeholder in real mode; the toast area is a landmark only while it has content.
- Integration helpers clear id-keyed Valkey state on database reset (ids restart on every reset).

#### Decisions and known limits

- Owner decisions 2026-12-17: timings approved as provisional defaults (lease 45 s, grace 10 s, debounce 5 s, cooldown 60 s, reset window 30 s, heartbeat 15 s, 300 messages per minute); no `block.created` presence handler (it would leak the block), blocks enforced silently at dispatch in both directions and failing closed; OD-13: Invisible registered users are not counted (anonymous, guest and visible users are); OD-35 stays in Phase 9.
- Production Valkey ACLs must allow `~social:*` and `+@scripting`; documented in valkey-design.md and the deployment document, no production change made.
- Entry-proxy configuration for `/ws` is Phase 9 (OD-35). Notifications are best effort. No load test of connection capacity.

### Phase 4: User Profiles, Preferences, Social Graph and Account Lifecycle (completed, Codespace verified 2026-12-16, closed by the owner 2026-12-17: integration 170/170, real-backend Playwright 13/13, mock Playwright 23/23; as of 2026-12-17 GitHub Actions had not run; it passed on 2026-12-18 in pull request 1, not yet on `main`)

#### Added

- Migrations 0007 to 0010: saved users, blocks, block-set versions, matchmaking preferences, keywords, sanctions registry, 17-type outbox constraint.
- Modules `profile-preferences`, `social-graph`, `safety-policy` (sanctions core, login gate), `account-lifecycle`; account deletion with a 30-day recovery (restore by login with the current password), a purge job in the workers, versioned fail-closed block cache.
- Routes `/v1/profile`, `/v1/saved`, `/v1/blocked`, `/v1/account/delete`, `/v1/account/restore`.
- Web: Settings (visibility, notification opt-in, enhancements, deletion and restoration), Saved, Blocked and Recent screens wired to the real client, registration carries a guest's preferences over.
- Tests: 57 integration tests in `phase4.test.ts` (including `trg_users_transitions`), unit tests for validation, the public projection, lifecycle hooks, the block cache and sanction input, web tests and `e2e-real/phase4.spec.ts`.

#### Changed

- A new account's default visibility is `invisible`. Account deletion now revokes every session and leaves the browser anonymous.

#### Decisions (owner-approved 2026-12-16; DBD-76 with a legal-retention review condition for sanctions)

- DBD-74 to DBD-77: own gender, language and country are not collected (OD-04, OD-05); in-app opt-in notifications (OD-14, OD-15); deletion and purge rules (OD-19); public profile is the username only (OD-22).

#### Known limits

- Production Valkey ACLs must allow the key group `social:*`. No rate limits on the new write routes; sanction FKs to reports and admins wait for Phase 8; unblocking restores earlier saved entries.

### Phase 3: Authentication, Guest Sessions and ARIL Identity (completed and verified in CI, 2026-12-13; commit `beb8184`, Actions run `49135138151`)

#### Added

- Identity and sessions: server-enforced 18+ declaration, anonymous (Valkey only), guest (PostgreSQL plus cache) and registered sessions with rotation, revocation, CSRF and Origin checks; ARIL allocation with database triggers; registration with guest promotion (same ARIL ID), login with progressive backoff, logout; password recovery stays disabled.
- Migrations 0004 to 0006; `/v1/session` and `/v1/account` routes; guest-expiry and session-cleanup sweeps; web `HttpApiClient`.
- Dependencies: `argon2`, `@fastify/cookie`. New secret `KEYED_HASH_SECRET`.
- Tests: identity unit tests, 57 PostgreSQL and Valkey identity integration tests, a benchmark, and 7 real-backend Playwright tests (`npm run test:e2e:real`); a CI step for them.

#### Known limits and launch dependencies

- Provisional and not finalized: Argon2 profile, session, throttle and retention values, default visibility `invisible` (OD-14); measured only on a 4-core Codespace.
- ARIL ceiling grows 1,000 per block and is checked every 5 seconds: a burst above about 500 new identities in 5 seconds is refused (503) until extended. Tune before launch.
- EdgeFlow can exit if PostgreSQL restarts during its first initialisation (rerun `npm run dev:deps`).
- Per-account login backoff lets an attacker delay a victim's logins (no hard lockout).
- Owner-confirmed (DBD-73): a username must contain a letter or number. Trigger `trg_users_transitions` was added by the implementation (purpose and permitted/forbidden transitions in postgresql-schema.md §2.2): its owner confirmation is still requested and **direct integration tests of its forbidden transitions are outstanding**. Metric values are not asserted by tests (item 3.9 stays partial).

#### Fixed

- Dev container: the image tag did not exist (Codespaces fell back to a recovery container); added the `sshd` feature.

### Phase 2: Frontend Foundation and User Interface (completed and verified in CI, 2026-12-12)

#### Added

- Web Client: app shell, routing, design system (`@jingle/design-tokens`), 18+ self-declaration age gate and guard, homepage and About page, online counter (placeholder 100 outside production only), username prompt, Find People preferences, call screen with a Layout Manager and control bar, chat panel, Register, Login, saved/blocked/requests/recent lists, settings with account deletion and restoration. Mock data only.
- Eight client service interfaces with memory-only mock implementations.
- Admin Console shell: a separate build with 11 module pages and empty states.
- A strict Content Security Policy for the production build.
- Tests: 66 web and admin unit and component tests (including axe), and a Playwright suite (23 tests, six viewports, keyboard walkthrough, storage and CSP checks). Screenshots in `docs/screenshots/phase-2/`. A `ui-tests` CI job (green).

### Phase 1: Project Foundation and Infrastructure (completed and verified in CI, 2026-12-11)

#### Added

- Git repository initialized locally (no commit, no push): local identity `iamankoo`, remote `iamankoo/Jingle`, ignore rules for every environment-file variant, secrets, key material, local data and build output (tested).
- npm workspaces: `apps/server`, `apps/web`, `apps/admin`, `packages/contracts`. Strict TypeScript, ESLint, Prettier, Vitest.
- Thirteen module shells in five layers, a module and table-ownership catalogue, and an automated boundary check (`npm run check:boundaries`).
- Runtime roles: HTTP API (Fastify), Realtime Gateway (`ws`, development skeleton with drain), Background Workers. Each has internal `/livez`, `/readyz` and `/metrics`, and shuts down gracefully.
- Layer-0 adapters:
  - PostgreSQL: explicit parameterized SQL, transactions with `SET LOCAL` timeouts, typed errors;
  - Valkey: TTL keys, an atomic conditional multi-key update script, a store-epoch detector, fail-fast when Valkey is down;
  - event bus: Valkey Pub/Sub with a channel allow-list.
- Migrations `0001`–`0003`:
  - the seven schemas and the database group roles;
  - `platform.outbox_events` and `platform.consumed_events`;
  - the `identity.aril_counter` sequence and `identity.aril_allocation_ceiling`.
  
  The migration runner is forward-only and checksum-protected.
- Transactional outbox:
  - writer with the 15-type catalogue, the forbidden-field rule and per-type allow-lists;
  - dispatcher with leases, per-aggregate ordering, retries with backoff, dead events, and exactly-once PostgreSQL effects through `consumed_events`.
- ARIL ceiling extension (ledger first, then compare-and-set) with a hash-chained, append-only development file ledger.
- Permanently reserved ARIL IDs `ARIL00000001` … `ARIL00000010` (owner decision 2026-12-11, DBD-68):
  - register `identity.aril_reserved_ids` with permanent rows (no delete, truncate or renumbering, for any role);
  - the counter starts at, and can never go below, 11; the ceiling starts at the reserved floor, 10;
  - every ledger entry records the reserved range, and verification refuses a change;
  - the worker refuses to extend the ceiling if the reservations are not intact;
  - a restore helper that never sets the counter below 11.

  No account is created on a reserved ID (OD-43).
- Configuration: layered, validated at startup, secrets from files, production guards (including the AD-22 placeholder guard).
- Observability: structured JSON logs with deep redaction, correlation IDs from `X-Request-Id`, Prometheus metrics.
- HTTP API adaptations for EdgeFlow:
  - routes served without the gateway prefix;
  - client IP from a fixed `X-Forwarded-For` position;
  - Origin checks against configured public origins only (never `Host` or `X-Forwarded-Proto`);
  - `X-Request-Id` echoed and logged.
- EdgeFlow local integration:
  - configuration with the mandatory settings of techstack.md §5A;
  - Compose service built from the pinned EdgeFlow commit `169b4c8`;
  - separate registry database and user;
  - registry tooling (register, drain, activate, deregister, prune).
- Local stack for Codespaces (PostgreSQL 17.6 and Valkey 8.1 pinned by digest), dev container, one-command start, data reset.
- CI workflow (pinned actions):
  - quality gates;
  - gitleaks secret scan (checksum-verified binary);
  - dependency audit;
  - integration job.
- Documentation: developer README, CONTRIBUTING, this changelog.
- Tests:
  - 172 unit tests;
  - 52 integration tests against real PostgreSQL, Valkey and EdgeFlow (durable store, outbox, ephemeral store, ARIL ceiling and reserved IDs, EdgeFlow, runtime roles with SIGTERM shutdown);
  - all passing in CI.

#### Fixed

- Local secrets are readable by the container users (0644 files in a 0700 directory).
- Errors thrown by a transaction's caller keep their class instead of becoming `StoreQueryError`.
- The reserved-ID check sorts numerically.
