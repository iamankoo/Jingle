# Jingle Mingle — Work Summary

Append-only log of completed work. Newest entries go at the bottom. See [Phases.md](Phases.md) §5 for how this file is maintained.

---

## 2026-12-10 — Planning session 1 (no implementation)

**Starting point:** the local `Jingle/` folder was empty and not a git repository. The GitHub repository `iamankoo/Jingle` existed with no commits.

### 1. Architecture design and documentation
- Created [architecture.md](architecture.md), containing:
  - the requirements baseline (product requirements 3.1–3.13);
  - 24 finalized architectural decisions (AD-01 … AD-24);
  - 25 review findings (F-01 … F-25).
- Created 22 component documents in [system-design/](system-design/README.md). Each has the 14 required sections and is marked *Not implemented*.
- Created [system-design/open-decisions.md](system-design/open-decisions.md) with 33 open decisions (OD-01 … OD-33). None is resolved.
- Main decisions:
  - Modular monolith, run as three runtime roles: HTTP API, Realtime Gateway and Background Workers.
  - Layered modules with no circular dependencies.
  - Three-tier state: durable store, ephemeral store and client memory.
  - Transactional outbox for consistency between the two stores.
  - Every call is created through one atomic dual reservation.
  - ARIL IDs are internal only; clients get opaque references.
  - Call-scoped routing for signaling and chat.
  - No recording; media never touches the servers.
  - Invisible users are indistinguishable from offline users.
- Verification: all files present; section structure correct; internal links resolve; AD and OD references consistent; 32 Mermaid diagrams linted and reviewed by eye; no technology names in the architecture documents.

### 2. Development roadmap
- Created [Phases.md](Phases.md), a 10-phase roadmap. Every phase has an overview, prerequisites, tasks, tests, acceptance criteria, deliverables, a checklist and risks.
- Also includes: planning gates G0–G4, the 12-rule execution policy, a progress-tracking table, documentation maintenance rules, cross-phase rules X-1 … X-8, and a feature-to-phase coverage matrix.
- Status: Phase 1 is **Blocked** by gates G0–G3. Phases 2–10 are Not Started.

### 3. Technology stack (proposal)
- Created [techstack.md](techstack.md), with 22 sections, 12 weighted decision matrices and cost drivers (no prices quoted).
- It also records technology decisions TD-01 … TD-12 and reviews all 33 open decisions.
- Proposed stack:
  - **Language and runtime:** TypeScript on Node.js LTS.
  - **Frontend:** React + Vite.
  - **Backend:** Fastify; ws for WebSockets.
  - **Data:** PostgreSQL with Kysely; Valkey (single shard, Multi-AZ).
  - **Jobs:** pg-boss.
  - **Media relay:** coturn.
  - **Hosting:** AWS (ECS Fargate, RDS, ElastiCache, ALB, CloudFront, WAF, SES, S3).
  - **Monitoring:** OpenTelemetry with Grafana, and Sentry.
  - **Testing:** Playwright and k6.
- OD-28 (atomic reservation) and OD-31 (stack) are marked **proposed**, not closed.
- Updated [Phases.md](Phases.md): gate G2 is marked as proposed.

### Not done in this session (by design)
- No application code, packages, schemas, migrations, Docker or deployment configuration.
- No git repository was initialized, and nothing was committed or pushed.

---

## 2026-12-11 — Planning session 2: revised technology stack and email policy (documentation only)

### 1. Technology stack (revised proposal)
- The owner supplied `techstack_revised.md`. It was copied into the project root, and its content replaced [techstack.md](techstack.md) verbatim.
- Status: **revised proposal, pending owner approval**. G2 is not met, and OD-31 is still open.
- Main changes from the 2026-12-10 proposal:
  - AWS managed services are replaced by local Docker Compose plus one VPS for the initial deployment.
  - Valkey becomes optional.
  - The job framework is deferred until it is needed.
  - Grafana, Sentry and the full observability stack are deferred; the start is structured logs, health endpoints and host metrics.
  - A maintained authentication library must be compared with a custom session module before implementation.
  - No email provider is used.
- The single-shard Valkey reservation proposal for OD-28 is **withdrawn**. OD-28 is fully open again and needs a Valkey-versus-PostgreSQL comparison in G3.

### 2. Owner decision on email (AD-25)
- Email is syntax-checked, unique and stored as **unverified**. No verification or notification email is sent, and no email provider is used.
- Email-based password reset and account recovery are **disabled** while email is unverified. This means the 3.2 recovery item is not delivered in the initial release.
- Added OD-34 (account recovery while email is unverified). No alternative recovery method was invented.
- Updated OD-15, OD-19, OD-20, OD-21, OD-28, OD-30 and OD-31.

### 3. Consistency updates
- [architecture.md](architecture.md): status line, component table, diagram, AD-25, an owner-decision note under the requirements baseline, and F-11.
- [system-design/](system-design/README.md):
  - authentication (reset disabled; new §6.3 email policy);
  - backend architecture, overview (J4);
  - data lifecycle (restoration), user profile, security, observability;
  - frontend, admin dashboard;
  - deployment and scalability (the single-VPS gap is recorded and the requirements kept);
  - README;
  - open decisions.
- [Phases.md](Phases.md):
  - still exactly 10 phases;
  - gate rows G2 and G3 updated;
  - Phase 1: no email adapter;
  - Phase 2: recovery notice instead of reset forms;
  - Phase 3: task 3.7 is now "password recovery disabled";
  - Phase 4: restoration constraint;
  - Phase 9: email outage removed;
  - Phase 10: OD-34 and the single-VPS availability decision added before launch;
  - the coverage matrix and the verification record.
- [memory.md](memory.md) was rewritten for the new state.

### Not done in this session (by design)
- No gate was approved (G0, G1, G2 and G3 are all unmet), and Phase 1 is still **Blocked**.
- No application code, packages, schemas, migrations, Docker or deployment configuration.
- No git repository was initialized, and nothing was committed or pushed.

## 2026-12-11 — Planning session 3: EdgeFlow assessment and owner decision (documentation only)

### 1. Assessment
- Created [edgeflow-integration-assessment.md](edgeflow-integration-assessment.md). It assesses EdgeFlow (the owner's C++20 gateway, commit `169b4c8`) as Jingle's HTTP API gateway and load balancer, and recommends Option C. The EdgeFlow repository was not modified.

### 2. Owner decision: adopt EdgeFlow from the initial launch
- One EdgeFlow instance carries HTTP API traffic only, even with one API instance.
- WebSocket, STUN, TURN and media bypass it, and Background Workers are not registered.
- The owner called this "Option B". The described topology is the assessment's **Option C**, and the docs record that mismatch.
- Mandatory settings:
  - round robin;
  - connection counting off;
  - cache off;
  - per-IP rate limiting off;
  - admin token mandatory;
  - metrics internal only;
  - `/services`, `/metrics`, `/health` and `/echo` blocked publicly;
  - no Redis for EdgeFlow.
- Recorded as owner-approved **direction**. G2 is still pending.

### 3. Documentation updates
- [architecture.md](architecture.md): AD-26 (a two-layer Edge Gateway: entry proxy plus HTTP API gateway); Edge Gateway row; counts.
- [techstack.md](techstack.md): new §5A; §2, §3, §5, §9, §12, §13, §15 and §16 updated.
- [system-design/open-decisions.md](system-design/open-decisions.md): new OD-35 (Caddy or Nginx), OD-36 (trusted proxy), OD-37 (WebSocket in EdgeFlow) and OD-38 (EdgeFlow maintenance); OD-30 and OD-31 notes.
- [system-design/](system-design/README.md): deployment and scalability, backend architecture, security and README updated.
- [Phases.md](Phases.md):
  - still exactly 10 phases;
  - new tasks 1.11 (local EdgeFlow integration), 5.9 (WebSocket edge path bypassing EdgeFlow) and 9.11 (EdgeFlow integration, load and failure tests);
  - EdgeFlow work in 10.1–10.4;
  - the coverage matrix and the verification record.

### Not done in this session (by design)
- No gate was approved (G0, G1, G2 and G3 are all unmet), and Phase 1 is still **Blocked**.
- Still open: OD-35, OD-36, OD-37, OD-38, OD-27 and OD-30.
- No code, packages, configuration files or database design. No git repository was initialized, and nothing was committed or pushed.
- **Owner approval (2026-12-11):** the owner approved these documentation changes and confirmed that "Option B" means the single-instance topology (the assessment's Option C). No gate was approved by this.

## 2026-12-11 — Planning session 4: full G2 technology-stack reconciliation (documentation only)

- [techstack.md](techstack.md) was reviewed section by section against the current architecture, system design, roadmap and EdgeFlow assessment.
- **Starting point:** the file was already the revised VPS proposal, not the AWS design. The AWS design survives only as a historical note here and in the deferred list.
- **Added:**
  - a topology diagram and a resource budget;
  - PostgreSQL-only versus Valkey, including the Event Bus consequences (OD-28 stays open);
  - secrets, WAL-archiving point-in-time recovery, and monitoring and alerts;
  - a cost model with a TURN bandwidth example;
  - per-component evaluations (Appendix A);
  - an AD, OD and phase cross-reference (Appendix B).
- **Corrected:**
  - "approved architecture" became pending G0;
  - third-party static hosting became entry-proxy serving;
  - the restoration rule (current password only) is explicit;
  - the G2 review list grew from five to ten items.
- **Cross-references updated:**
  - [system-design/deployment-and-scalability.md](system-design/deployment-and-scalability.md) §11.3;
  - [system-design/open-decisions.md](system-design/open-decisions.md) OD-31;
  - [Phases.md](Phases.md): G2 row, Phase 1 gate wording, verification note;
  - [memory.md](memory.md).
- No gate approved; still 10 phases; `database.md` not started; no code, packages or configuration; no git.

## 2026-12-11 — Planning session 5: G2 approval recorded; G3 database design produced (documentation only)

- **Owner input:** G2 approved (stack, PostgreSQL + Valkey, in-house auth, Caddy, zero-cost-first hosting, EdgeFlow limits) and the G3 database-design review decisions.
- **Created (G3 proposal, pending final owner approval):** `database-design.md`, `postgresql-schema.md`, `valkey-design.md`, `database-decisions.md`; rewrote `system-design/data-lifecycle.md`. These replace the planned single `database.md`.
- **Design:** one database; six owner schemas plus a proposed `platform` schema; 23 owner tables + 3 proposed = 26; 42 foreign keys; nine Valkey key groups; PostgreSQL authoritative for reservations (participation lock on `identity.users`, unique reservation per user, deferred mutual-peer key); transient matching tables deleted at call end and proposed `UNLOGGED`; no communication schema, chat history or evidence.
- **Decisions register:** DBD-01 … DBD-54 (owner G2, owner G3, derived, and 20 proposals needing approval).
- **Open decisions:** added OD-39 (profile pictures), OD-40 (connection pooling), OD-41 (hosting providers under ₹0), OD-42 (backups). OD-31 and OD-35 marked decided by G2; OD-09, OD-21, OD-28, OD-30 annotated. None closed by G3.
- **Updated:** `architecture.md` (status, Edge Gateway row, OD count), `techstack.md` (G2 approval record, superseded sections, §16), `Phases.md` (gates, document table, blocking lists, `database.md` references, §9 note), `system-design/README.md`, `system-design/authentication.md`, `memory.md`.
- **Not changed:** component documents that still describe the earlier store split (listed as conflicts C-3 … C-9 in `database-decisions.md`), the body of `techstack.md`, `deployment-and-scalability.md`, the EdgeFlow assessment, `techstack_revised.md`, the EdgeFlow repository.
- **Validation:** links and anchors pass; 42 foreign keys and 51 named indexes consistent; ER diagrams match all 26 tables and 42 foreign keys; no call or chat tables; ARIL rollover unresolved; no email verification or reset; OD-01 … OD-42 and AD-01 … AD-26 consistent; 10 phases; no non-Markdown files; no git.
- **Gates:** G0 pending; G1 pending; **G2 approved**; G3 proposal pending final owner approval. Phase 1 blocked.

## 2026-12-11 — Planning session 6: G3 approved with mandatory corrections; gate check (documentation only)

- **Owner input:** G2 approval restated; G3 approved subject to mandatory technical corrections; guest promotion keeps the same ARIL ID; outbox plus Valkey Pub/Sub confirmed; instruction to start Phase 1 only if G0–G3 are all formally approved.
- **Corrections incorporated (DBD-56 … DBD-67):** exactly-two-participant invariant (ordered pair on `matches`, composite and deferred mutual keys); matching tables logged instead of `UNLOGGED`, with deadline-based crash recovery and `matching` data excluded from logical backups; stale call and chat keys bounded by TTL plus a reconciliation sweep; outbox limited to 15 durable domain event types with payload allow-lists; outbox consumer idempotency, retries, per-aggregate ordering, dead events and crash recovery; presence and set-member TTL exceptions with cleanup jobs; ARIL high-water-mark ceiling with an external hash-chained ledger and an audited restore procedure (new table `identity.aril_allocation_ceiling`); guest-session invariants; single guest-promotion path; same-user session replacement chains; moderation-event parent relationships; fail-closed rate limiting while Valkey is unavailable.
- **Register restructured:** owner decisions, derived decisions, corrections, approved proposals, rejected or replaced proposals (DBD-12, DBD-31, DBD-44), open decisions. OD-02 decided by the owner; OD-28 design approved (closes after Phase 6 tests); OD-21 narrowed; OD-42 now covers the ARIL ledger location and snapshot exclusion of matching data.
- **Updated:** the five G3 documents, `Phases.md` (G3 status, Phase 1 gate text, update note), `architecture.md`, `techstack.md` (status lines), `system-design/open-decisions.md`, `system-design/README.md`, `system-design/identity-and-aril-id.md`, `memory.md`. **Created:** `gate-approval-package.md`.
- **Gate check (from the repository):** G0 not approved; G1 not approved (`PRD.md` missing); G2 approved; G3 approved. **Phase 1 not authorized and not started.**
- **Validation:** see `database-decisions.md` §9.

## 2026-12-11 — Session 7: G0 and G1 approved; Phase 1 started

- **Owner input:**
  - G0 approved (architecture baseline, subject to the recorded open decisions).
  - G1 approved: the requirements baseline in `architecture.md` is the official product requirements; no `PRD.md`.
  - Requirement 3.2 must state the email policy.
  - Phase 1 authorized.
  - Git init authorized (no commit, no push).
  - Interim development setting for OD-40.
  - All container work only in GitHub Codespaces.
- **Approvals recorded:**
  - `architecture.md` (status line, owner approval record, requirement 3.2 rewritten with the owner's email-policy wording);
  - `Phases.md` (G0 and G1 rows, `PRD.md` row, Phase 1 gates);
  - `gate-approval-package.md` (resolved);
  - `database-design.md`, `database-decisions.md`, `techstack.md` (status lines).
- **Gates re-verified from the repository:** G0, G1, G2 and G3 approved.
- **Phase 1 implemented locally:**
  - npm workspaces (server, web, admin, contracts);
  - 13 module shells and an automated boundary check;
  - three runtime roles with ops endpoints and graceful shutdown;
  - PostgreSQL, Valkey and event-bus adapters with typed errors;
  - migrations 0001–0003;
  - transactional outbox and dispatcher;
  - ARIL ceiling extension with a development file ledger;
  - layered configuration with production guards;
  - logging with redaction, correlation IDs, metrics;
  - EdgeFlow configuration, Compose stack and registry tooling;
  - CI workflow; dev container;
  - README, CONTRIBUTING, CHANGELOG.
- **Executed (passing):**
  - format check, lint, type checks, boundary check;
  - 158 unit tests;
  - build of all four packages;
  - `npm audit` (0 vulnerabilities);
  - a no-store smoke test of the three roles.
- **Not executed:** integration suites, EdgeFlow tests, gitleaks, the CI workflow and SIGTERM shutdown. They need Codespaces or CI, and a Codespace needs the code pushed to GitHub, which is not authorized.
- **Status:** Phase 1 **In Progress**, 45% (5 of 11 tasks), Not Verified. Exactly 10 phases.

## 2026-12-11 — Session 7 (continued): reserved ARIL IDs

- **Owner input:** `ARIL00000001` … `ARIL00000004` reserved for the founder, the two co-founders and the platform identity; `ARIL00000005` … `ARIL00000010` reserved for future owner-authorized use; ordinary allocation from `ARIL00000011`. No account is created by reserving.
- **Changed:**
  - migration 0003 (never applied anywhere): sequence start and minimum 11, new register `identity.aril_reserved_ids` with permanence triggers, ceiling created at 10;
  - ledger entries carry `reserved_through`; the ceiling worker checks the reservations; a restore helper never sets the counter below 11;
  - documents: `architecture.md` (3.3), `identity-and-aril-id.md`, `open-decisions.md` (OD-01 note, OD-42 note, new OD-43), `postgresql-schema.md` (§2.1, §2.2 trigger, §2.6, new §2.7, summaries), `database-design.md` (28 tables, ER diagram), `database-decisions.md` (DBD-68), `data-lifecycle.md` (§6.7 restore), `Phases.md`, `CHANGELOG.md`.
- **Executed (passing):** full local CI (format, lint, types, boundaries, 172 unit tests, build); document checks (28 tables, 45 foreign keys, 43 ODs, 10 phases). The new integration tests for the reservations are written but not run (Codespaces).

## 2026-12-11 — Session 7 (continued): Phase 1 completed and verified in CI

- **Owner input:** the Codespace was ready; run the integration tests and finish Phase 1. The owner authorized commits and pushes of the Phase 1 fixes to `main` (identity `iamankoo`, no AI attribution, no force-push).
- **Codespace:** not reachable from the CLI under the `iamankoo` login, so verification ran in GitHub Actions (allowed by the owner's rule: Codespaces or CI).
- **Pushed:** `971f5f0` (first commit) and fix commits through `597d914`.
- **Defects found by the first real runs and fixed:** container secrets unreadable (0600); transactions rewrapped the caller's errors; the reserved-ID check sorted text; two stale test expectations.
- **Added:** an integration test for the three runtime roles (readiness, API, metrics, ARIL extension, gateway 1003 and 1012, SIGTERM exit 0); CI steps for `dev:reset` and `npm run dev` end to end.
- **Result (run 48839252227):** quality, gitleaks and integration jobs green; 172 unit tests; 52 integration tests; EdgeFlow's own 828 tests; ephemeral-store baseline 8,412 ops/s sequential and 28,761 ops/s with 8 clients.
- **Status:** Phase 1 **Completed** and **Verified (CI)**; all tasks and acceptance criteria ticked in `Phases.md`. Phase 2 not started. Still exactly 10 phases.

## 2026-12-12 — Session 8: Phase 2 completed and verified in CI

Phase 2 (Frontend Foundation and User Interface) was started on the owner's instruction and completed in task order, 2.1 to 2.9, with mock data only. The owner then authorized the commit and push. Commit `79236da` was pushed to `main`; its CI run failed only in the new UI job, on three timing races in the tests (fixed in `ac7d7da`, application code unchanged). CI run 48854295325 on `ac7d7da` is green: quality, secret scan (Gitleaks 8.30.1 also run locally on the staged diff, tree and history), UI tests and integration. Phase 3 has not been started.

### Final state and CI

- Commits: `79236da` (Phase 2), `ac7d7da` (UI test timing fix: the first CI run failed only in the new UI job, on three timing races in the tests, with no application change) and `f9f4224` (docs recording Phase 2 completion and CI). Branch `main`; Phase 1 history preserved; no force push or amend.
- CI on `f9f4224`: all four jobs passed: quality (format, lint, types, boundaries, unit tests, build, dependency audit), secret scan (Gitleaks), UI tests (Playwright, axe, responsive) and integration (PostgreSQL, Valkey, EdgeFlow).
- Phases 1 and 2 are both complete and verified in CI. **Phase 3 has not started.** The owner stopped development for the day.
- A mistake to remember: a commit made before the owner's pre-commit checklist arrived was undone locally (nothing had been pushed) and redone after the Gitleaks run and diff review.

### Verification (run locally)

- `format:check`, `lint` (0 warnings), `typecheck`, `check:boundaries`, `build` (web and admin), `audit:deps` (0 vulnerabilities): pass.
- `test:unit`: 238 tests pass, 66 of them new (domain validation, Layout Manager, component flows, chat states, markup inertness, no storage writes, no `getUserMedia` call, production counter rule, axe).
- `test:e2e`: 23 Playwright tests pass against the production builds: journey, under-18 path, storage and CSP checks, keyboard walkthrough, axe with colour contrast, six viewports with overflow and layout-geometry assertions, and the Admin Console.

### Screenshots (docs/screenshots/phase-2/)

| Breakpoint | Files |
|---|---|
| phone | `docs/screenshots/phase-2/phone-1-age-gate.png` … `phone-7-settings.png` |
| phone-landscape | `docs/screenshots/phase-2/phone-landscape-1-age-gate.png` … `phone-landscape-7-settings.png` |
| tablet-portrait | `docs/screenshots/phase-2/tablet-portrait-1-age-gate.png` … `tablet-portrait-7-settings.png` |
| tablet-landscape | `docs/screenshots/phase-2/tablet-landscape-1-age-gate.png` … `tablet-landscape-7-settings.png` |
| laptop | `docs/screenshots/phase-2/laptop-1-age-gate.png` … `laptop-7-settings.png` |
| desktop | `docs/screenshots/phase-2/desktop-1-age-gate.png` … `desktop-7-settings.png` |
| admin | `admin-390.png`, `admin-1920.png` |

Details, defects found and fixed, and outstanding items: [Phases.md](Phases.md) Phase 2, section I.

### Outstanding

The original logo file is not in the repository (the mark is a vector redraw of the owner's artwork); open decisions OD-03, 07, 09, 12, 21, 22, 23, 25, 32, 33 are provisional in the UI.

### End-of-day housekeeping (2026-12-12)

Updated `summary.md`, `memory.md` and `CHANGELOG.md` (already recorded Phase 2). These edits are uncommitted and wait for the owner's permission. Next step: review Phase 3 and its decisions (OD-02, OD-03, OD-21, plus OD-01 and OD-43 as the owner asked), then wait for the owner.

---

## 2026-12-18 — Phase 5–7 closure audit: handoff

**State:** Phases 5, 6 and 7 are **Implementation Complete, closure pending**. Not formally closed. Phase 8 has not started and must not start until Phases 5–7 are formally closed on `main`.

### Pull request
- PR #1: https://github.com/iamankoo/Jingle/pull/1 (branch `phase5-7-closure-audit` into `main`).
- Commit `adb5640`, authored and committed as `iamankoo`, no AI attribution. It includes the Phase 4–7 commits (`main` is still at Phase 3).
- Do not merge until CI passes and the review is complete. At the last check: UI tests, format/lint/types/build/audit and the secret scan passed; the integration job was still running.

### What the audit fixed
- Client reconnects its realtime socket right after login, register, logout and guest creation (a pre-login socket stayed anonymous up to 30 s; likely cause of the intermittent Phase 5 toast test; an inference, not proven).
- A call ends (`peer_left`) if the page holding the media closes and does not return within the presence grace period.
- `identity.test.ts` password scan false positive (`pg_` inside random tokens) removed.
- Enhancer context-loss comments corrected. New tests: ICE restart under UDP blackhole, TURN stopped, reload mid-call, canvas context loss, J6 relaxation, session change; capacity baseline (160 users) and opt-in enhancement budget test.
- Verified in the Codespace (real PostgreSQL 16 and Valkey): `npm run ci` exit 0, integration 283/283, real-backend Playwright 34 passed and 1 skipped, forced relay 7 passed and 4 skipped by design, mock Playwright 23/23. Full report: [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md).

### Owner decisions (approved 2026-12-18)
1. **OD-17:** the tab that starts the search owns the call; other tabs show "You are in a call in another tab" and receive no call-scoped signaling. **Decided, not built.**
2. **Recent Users:** references bind to the page session, not only to user and generation counter. **Decided, not built.**

### Closure conditions
GitHub Actions passes; both decisions recorded in the documentation (done in the audit report §7); provisional parameters (OD-06, OD-07, OD-09, OD-16, OD-23, OD-25, OD-33) documented as provisional; cross-device testing and production TURN validation stay explicitly deferred and unverified; merge only after review and passing checks; formally close Phases 5–7 after the merge.

### Preserved, uncommitted and not in the PR
`memory.md`, `summary.md`, the regenerated Phase 2 screenshots, `apps/server/src/roles/realtime/outbox-handlers.ts`, `apps/web/e2e-real/phase5.spec.ts`, and the "Phase 5 toast test investigation" notes in `CHANGELOG.md` and `Phases.md`. The audit report §7 edit above is also uncommitted.

### Housekeeping
Codespace `jingle-phase4` is shut down. Local branch `phase5-7-closure-audit`. No further commit or push without approval.

---

## 2026-12-20 — Phases 1–7 closed on `main`; Phase 8 authorized

- PR #1 (branch `phase5-7-closure-audit`) was merged into `main` with a merge commit: `4938a66b2c3fff7a5ef89b4f355c60bf4a4392ad`. The closure documentation commit is `8f61359`.
- Commit identity: the closure commit is authored and committed as `iamankoo <aniketraj00384@gmail.com>`; the merge commit was created by GitHub from the owner's account (author `Aniket Raj <Aniketraj00384@gmail.com>`). Neither has AI attribution.
- All four CI checks passed on the merge commit and on the closure commit.
- Phases 1–7 are formally accepted and closed by owner approval. Phases 5–7 are closed with documented exceptions to the completion rule (`Phases.md` section 4.3, rule 6; [closure audit](docs/closure-audit-phases-5-7.md) section 12).
- Still outstanding: most physical-device validation (one Android phone was partly tested; no iPhone, tablet, Windows or Safari); production hosting (not approved, OD-31) and a production TURN server with a trusted certificate; production secrets, backup and restore testing, alerting and deployment assets.
- EdgeFlow is unchanged. Nothing has been deployed publicly.
- **Phase 8 (Safety, Moderation and Administration) is authorized by the owner and beginning.** Phases 9 and 10 are not started.

---

## 2026-12-21 — Phase 8 implemented and verified (not closed)

- **Built:** report intake, review queue, decisions, sanctions and lifting; staff sign-in (password and authenticator code), RBAC, audit log with hash chain, versioned configuration, the 11 Admin Console modules, the report dialog, warnings and announcements in the web app, migration 0014, `npm run admin:bootstrap`. Details and evidence: [docs/phase-8-checklist.md](docs/phase-8-checklist.md); roadmap: `Phases.md` Phase 8 section I.
- **Verified in a Codespace:** `npm run ci` exit 0 (562 passed, 1 skipped); integration 339 of 339 (including a Phase 7 to Phase 8 upgrade test); audit 0 vulnerabilities; no secrets in history or tree; mock Playwright 24 passed; real-backend Chromium 40 and 38 passed, Firefox 40 passed; J9 and J12 pass in Chromium, Firefox and WebKit.
- **Not verified on the final code:** the full WebKit and forced-relay runs. The Codespace stopped and could not be restarted (GitHub billing block, HTTP 402); the earlier runs of the same day passed (WebKit 38, relay 9).
- **Found and fixed by the runs:** a stale staff id in a Phase 4 test, a reused password confirmation in a test, an old placeholder-shell responsive test, tables that keyboards could not scroll.
- **Owner decisions needed:** OD-10, OD-11, OD-12, OD-18 (this build uses authenticator-app codes as the staff second factor, and keeps contact details, permanent deletion, safety settings, the emergency pause, the keyword list and staff management for the Super Admin), OD-20, OD-29, OD-32. The owner should review the permission matrix and create the three founder accounts.
- **Commit and CI:** `09fbd9d` (author and committer `iamankoo`, no AI attribution) pushed directly to `main` (no branch protection). GitHub Actions run 51063292862: all four jobs passed (quality 58 s, secret scan, UI tests 7 min, integration 12.5 min).
- EdgeFlow is unchanged. Nothing was deployed. Phases 9 and 10 are not started.

---

## 2026-12-22 — The owner's six decisions applied to Phase 8 (built and tested in CI; Phase 8 still not closed)

- **Decided by the owner, all option A:** OD-10 (category and description only), OD-11 (guest sanctions on the original identity, no linkage, evasion accepted), OD-12 (18+ self-attestation kept; a credible finding is needed for a suspension or ban on a suspected-underage report; third-party age assurance deferred), OD-20 (retention schedule), OD-29 (privacy-first aggregate analytics), OD-32 (keyword rules). Recorded in `system-design/open-decisions.md` and `database-decisions.md` (DBD-80), with the older text kept.
- **Built:** keyword rules on the server and the web client with a rate limit; the underage finding (migration 0015); the retention schedule with database-enforced limits and hourly bounded cleanup; hourly aggregate metrics, the analytics endpoint and page, and the small-group threshold of 5. Nothing historical was deleted by hand.
- **Verified on GitHub Actions (pull request 2, run 51074014911; not a Codespace):** format, lint, types, boundaries, unit and web 576 passed, 1 skipped; integration 359 of 359; real-backend Chromium 38 passed, 3 skipped; mock UI 24 passed; secret scan passed.
- **Not verified:** the Codespace suites (it cannot be started: HTTP 402), the full WebKit and forced-relay runs on this code, manual tests, a real founder bootstrap (no founder accounts were created). Operational-log and backup retention are policy only.
- **Still open:** OD-09, OD-18, OD-19, OD-26, OD-42, the permission-matrix review, and the third-party age-assurance review.
- **Phase 8 is not formally closed.** Phases 9 and 10 are not started. EdgeFlow is unchanged.

## 2026-12-22 — Closure review of pull request 2

- Reviewed the permission matrix route by route, retention (migration 0015, triggers, functions, grants), keyword rules, analytics privacy, underage decisions, report intake and guest protections. Fixed: the sanctions-in-effect count is now withheld below 5; documents and a migration comment no longer claim the audit log is immune to the table owner (the hash chain detects it). Added tests: every route refused to staff with only `overview.view`, Super-Admin-only operations refused to an Admin, and a deleted audit entry shown by the chain check.
- CI on `ab1c454` (run 51080277068): unit and web 576 passed, 1 skipped; integration 362 of 362; real-backend Chromium 38 passed, 3 skipped; mock UI 24 passed; secret scan passed. Not a Codespace run.
- The Codespace still returns HTTP 402 (billing); it was not bypassed. No WebKit, Firefox or relay runs and no manual device checks happened on this code.
- Founder accounts do not exist. Instructions for the owner: [docs/founder-bootstrap.md](docs/founder-bootstrap.md).
- **Merged:** pull request 2 into `main` as merge commit `b503b80` (2026-12-22), after all four CI jobs passed on `0c77a8f` (the merge commit's author line shows the GitHub profile name, with the same e-mail). Pull request 2's own commits are all `iamankoo`.
- **2026-12-23: the owner formally closed Phase 8** (exceptions carried forward: founder bootstrap, Linux browser runs, manual device checks, pre-launch gates; none verified). Phase 9 has not started.
- **Second set of owner decisions, same day (OD-09, 12, 18, 19, 26, 42):** all three founders now hold every permission and departments set a default dashboard focus only (migration 0016); a purge anonymizes the reporter of reports the purged account filed; chat uses a sliding window; backup, jurisdiction and age assurance are recorded as policy and pre-launch gates, **nothing deployed**. Local Docker: integration 363 passed, 2 failed (also fail on the earlier commit), 9 skipped; unit and web 586 passed; mock UI 24 passed; audit clean. **Phase 8 is not formally closed**: [docs/phase-8-closure-assessment.md](docs/phase-8-closure-assessment.md).
- **Closure attempt, later the same day:** Docker Desktop was started (owner-allowed substitute for Codespaces). The pinned images could not be pulled, so PostgreSQL 16 and Valkey 8 from local images ran on alternate ports; EdgeFlow and TURN could not run. Integration: 351 passed, 2 failed, 9 skipped, `edgeflow.test.ts` unable to start; the two failures (capacity test, SIGTERM close code on Windows) fail the same way on `67ca42a`. Real-backend browsers, WebKit, Firefox and relay: not run. Prepared: `docs/permission-matrix.md`, `docs/phase-8-owner-decisions-brief.md`, `docs/manual-test-checklist.md`. The bootstrap command was exercised on a throwaway database with test identities only.
- **Phase 8 was formally closed by the owner on 2026-12-23 (exceptions carried forward).** Owner actions: create the founder accounts; sign off the permission matrix (OD-18); decide OD-09, OD-19, OD-26, OD-42; restore Codespace billing and run the full WebKit, Firefox and forced-relay suites plus manual device checks; the third-party age-assurance review.

---

## 2026-12-23 — Phase 9 baseline audit completed; OD-27 provisional objectives approved (documentation only)

- **Project state:** Phases 1–8 are formally closed. **Phase 9 is active (In Progress).** The Phase 9 baseline audit (a read-only requirements cross-check and current-state review) was completed. **No Phase 9 implementation has started.** Phase 10 is not started.
- **OD-27 approved by the owner (2026-12-23), exactly as drafted, as provisional Phase 9 acceptance objectives:** API latency p50 ≤ 100 ms, p95 ≤ 250 ms, p99 ≤ 500 ms; realtime delivery latency p95 ≤ 200 ms; presence propagation ≤ 2 seconds; 1,000 concurrent connected users; 100 requests/second sustained API throughput; process recovery 30–60 seconds; outbox backlog drainage after recovery ≤ 5 minutes; RPO ≤ 15 minutes; RTO ≤ 4 hours; 0 open critical and 0 open high security findings at acceptance. Record: [docs/phase-9-od27-decision.md](docs/phase-9-od27-decision.md).
- **These are objectives, not results.** Validation is pending; nothing is claimed as met. Approving RPO and RTO does not mean backups, restore procedures or disaster-recovery capability exist.
- **Still unspecified:** service availability, time to match and call setup success have no approved target, and none was inferred. OD-27 is partially decided, not closed.
- **Still open:** OD-41 (hosting providers) and OD-42 (backup method and location). OD-28 and OD-38 remain related dependencies and keep their status.
- **Edited (documentation only):** `system-design/open-decisions.md`, `Phases.md`, `system-design/observability-and-recovery.md` (new section 10.3), `CHANGELOG.md`, `summary.md`, `memory.md`, and the new `docs/phase-9-od27-decision.md`. No code, schema, migration, dependency, infrastructure or EdgeFlow change. Nothing was committed or pushed.

---

## 2026-12-23 — Phase 9, task 9.1 started: staging definition (not deployed, not complete)

- **Owner direction recorded in OD-41 (not a closure):** Cloudflare Free and Oracle Cloud Always Free (preferred, conditional on provisioning and capacity), ₹0 a month, no paid service without approval. No account created, nothing provisioned.
- **Built in `infra/staging/`:** Compose topology on an internal network (only the entry proxy publishes ports), staging Caddyfile (TLS, `/v1` rewrite to EdgeFlow, WebSocket straight to the gateway, internal paths blocked, forwarded-address control, per-source rate limits), EdgeFlow staging configuration, server and edge Dockerfiles, one-shot EdgeFlow registration, secrets and internal-TLS tooling; README with a status table separating implemented, locally tested, cloud-provisioned and unverified.
- **Evidence (local, Windows Docker Desktop, amd64):** unit and web 610 passed, 1 skipped; format, lint, typecheck and boundaries clean; entry proxy 20 of 20 against fake upstreams; stack (PostgreSQL, Valkey, migrations 1 to 16, three roles) 18 of 18. One defect found and fixed: Valkey needs SETUID and SETGID under `cap_drop: ALL`.
- **Not verified:** EdgeFlow and the `register` job in the stack, the proxy container with the web build, TURN, arm64, Linux, Oracle, Cloudflare, CI. The EdgeFlow and web-build image builds stalled on network downloads and were stopped.
- **Remaining:** OD-41 (verify the free limits and arm64) and OD-42 (backups) stay open. Phase 9 is In Progress; **9.2 has not started**, Phase 10 has not started. No application code, schema, migration, dependency or EdgeFlow change. Nothing committed or pushed.

## 2026-12-26 — Phase 9, tasks 9.2 and 9.3 (implemented, not closed)

- Added the deletion and lifecycle reconciliation job and lifecycle job metrics to the Workers; 13 new integration tests; real-backend journey specs for J2 (guests), J7 and J10, J11 (purge after an accelerated 30 days) and J13; a J1 to J13 traceability matrix and a per-class retention audit under `docs/testing/`.
- Operational-log and backup retention are policy only (OD-41, OD-42). Nothing was verified on a real staging environment. No acceptance box was ticked.
