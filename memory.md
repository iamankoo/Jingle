# Jingle Mingle — Session Memory

Resume notes for the next working session. Never put secrets here. Updated at the end of every session (see [Phases.md](Phases.md) §5).

**Last updated:** 2026-12-23 (Phases 1–8 closed; Phase 9 active, baseline audit done, implementation not started)

## Current state (2026-12-23) — authoritative; everything below this block is history

- **Phases 1–8 are formally closed** (Phase 8 on 2026-12-23, with exceptions carried forward and unverified: founder bootstrap, real-backend Firefox/WebKit/relay runs on the final code, the 16 manual device checks, the pre-launch gates in [docs/pre-launch-gates.md](docs/pre-launch-gates.md)).
- **Phase 9 is active.** The baseline audit is completed. 9.1 (staging definition) is merged but not closed; **9.2 and 9.3 are implemented on branch `phase9-2-9-3-lifecycle-journeys` (2026-12-26), in review, not closed, nothing verified on real staging**. Phase 10 is not started. `main` was `23f0f10` at the start of this work.
- **OD-27 (2026-12-23): provisional targets approved, validation pending**, recorded in [docs/phase-9-od27-decision.md](docs/phase-9-od27-decision.md): API p50 ≤ 100 ms, p95 ≤ 250 ms, p99 ≤ 500 ms; realtime delivery p95 ≤ 200 ms; presence ≤ 2 seconds; 1,000 concurrent users; 100 requests/second; process recovery 30–60 seconds; outbox drainage ≤ 5 minutes; RPO ≤ 15 minutes; RTO ≤ 4 hours; zero open critical and high security findings. These are objectives, not results. **Availability, time to match and call setup success have no approved target.** OD-27 is not closed.
- **Phase 9.1 (2026-12-23), first batch:** the staging definition is in `infra/staging/` (README has the honest status table). Hosting direction recorded in OD-41: Cloudflare Free plus Oracle Cloud Always Free (preferred, conditional), ₹0, nothing provisioned. Verified locally: entry proxy 20/20 (`npm run staging:verify-edge`), PostgreSQL/Valkey/migrations/three roles 18/18 (`npm run staging:verify-stack`). **Not verified:** EdgeFlow and the `register` job in the stack, the proxy container with the web build (image builds stalled on the network), TURN, arm64, Linux, Oracle, Cloudflare, CI. 9.2 not started; wait for owner review.
- **Local testing notes:** on Windows `docker compose` cannot build the EdgeFlow git-URL context (use Linux or CI); `docker kill` disables restart policies (make the process exit instead); stop only containers of the `jingle-staging` project (`docker compose -f infra/staging/docker-compose.yml -p jingle-staging down -v`).
- **Unchanged status:** OD-41 (hosting), OD-42 (backups, ARIL ledger location), OD-28 and OD-38 are open. No backup, staging or restore capability exists.
- **Next steps (Phase 9 sequence, on the owner's instruction only):** staging edge and its tests (9.1), retention and the missing deletion reconciliation job (9.2), journey suite and Linux browser runs (9.3, 9.8), security assessment (9.4), observability dashboards and alerts (9.9), load, chaos and EdgeFlow tests against the OD-27 targets (9.5, 9.6, 9.11), the restore drill once OD-42 gives a backup method (9.7), documentation reconciliation (9.10).

### Earlier current state (2026-12-20), kept as history; superseded by the block above

- At the start of the Phase 8 task, `main` HEAD was `8f61359`. PR #1 is merged (`4938a66`); CI passed on both commits.
- Phases 1–7 are formally closed by owner approval. Phases 5–7 carry documented exceptions ([closure audit](docs/closure-audit-phases-5-7.md), section 12).
- **Phase 8 is authorized and in progress.** Phases 9 and 10 are not started.
- Unresolved from Phases 1–7: physical-device validation beyond one Android phone; production hosting (OD-31, not approved); real TURN with a trusted certificate; production secrets, backups and restore test, alerting, deployment assets.
- Rules that still apply: identity `iamankoo <aniketraj00384@gmail.com>` with no AI attribution; never `git add -A`, force-push or rewrite history; EdgeFlow is never modified; containers only in Codespaces or CI; no paid services, no production provisioning, no public deployment; no external AI APIs.
- Owner's authorization for this task: update `memory.md` and `summary.md`, implement Phase 8, commit and push when verified (a pull request is not merged without approval).
- **Update 2026-12-22:** the owner decided OD-10, 11, 12, 20, 29 and 32 (all option A). They are built on branch `phase8-owner-decisions` (pull request 2), migration 0015, and passed GitHub Actions run 51074014911 (integration 359 of 359). The Codespace is still blocked (HTTP 402), so the full WebKit and forced-relay runs, manual tests and the founder bootstrap are outstanding; Phase 8 is not formally closed. Still open: OD-09, OD-18, OD-19, OD-26, OD-42. Policy only (not built): operational-log and backup retention. Closure review done on `ab1c454` (integration 362 of 362 in CI); PR 2 was merged into `main` on 2026-12-22 (merge commit `b503b80`, all four CI jobs green on `0c77a8f`). Founder accounts still do not exist ([docs/founder-bootstrap.md](docs/founder-bootstrap.md)). Phase 8 was formally closed by the owner on 2026-12-23 with exceptions (bootstrap, Linux browsers, manual checks, pre-launch gates). Owner decisions OD-09, 12, 18, 19, 26, 42 were applied on 2026-12-22 (all three founders unrestricted; departments are labels; purge anonymizes reporters; backups, jurisdiction and age assurance are policy and pre-launch gates only, see docs/pre-launch-gates.md and docs/phase-8-closure-assessment.md). Docker Desktop works locally (PostgreSQL and Valkey only; ports 5432 and 6379 are held by another project, so use 15432 and 16379 with `DATABASE_PORT` and `VALKEY_PORT`); EdgeFlow, TURN and the browser suites need Codespaces or CI. Briefs awaiting the owner: `docs/phase-8-owner-decisions-brief.md`, `docs/permission-matrix.md`. Details in [summary.md](summary.md).
- **Phase 8 status (2026-12-21):** implemented and verified, not closed. See [docs/phase-8-checklist.md](docs/phase-8-checklist.md). Staff API on port 3010, console on 5174, `npm run admin:bootstrap -- --file people.json` creates the first staff once. Full WebKit and forced-relay runs on the final code were not completed: the Codespace could not start (billing block, HTTP 402); resolve the billing issue and rerun before closing. Open owner decisions: OD-10, 11, 12, 18, 20, 29, 32; permission matrix review.

## Where we are

- **Stage:** Phase 1 is **Completed** and **Verified (CI)**. Phase 2 (Frontend Foundation and User Interface) is **Completed** and **Verified (CI)**, 9 of 9 tasks (commits `79236da`, `ac7d7da`; CI run 48854295325 green). **Phase 3 has not started** and starts only on the owner's instruction.
- **Gates:** G0, G1, G2 and G3 are all approved by the owner (2026-12-11). G1: the requirements baseline in [architecture.md](architecture.md) is the official product requirements; no `PRD.md`. Requirement 3.2 carries the email policy in the owner's words.
- **Git:** the code is on `main` of `github.com/iamankoo/Jingle` (first commit `971f5f0`, then fixes). Author and committer `iamankoo <aniketraj00384@gmail.com>`, no AI attribution. The owner authorized the first commit and the Phase 1 fix commits. **Any later commit or push needs the owner's explicit authorization.**
- **Development environment (owner instruction):** all Docker, Compose, PostgreSQL, Valkey and EdgeFlow work runs in GitHub Codespaces or CI, never on local Docker Desktop. The Codespace was not reachable from the CLI, so Phase 1 was verified in GitHub Actions. If Codespaces is not ready, report the blocker and wait.
- **Reserved ARIL IDs (owner, DBD-68):** `ARIL00000001` Founder: Aniket Raj; `ARIL00000002` Co-Founder: Lakshya Singh; `ARIL00000003` Co-Founder: Rishi Raj; `ARIL00000004` Platform identity: Jingle Mingle; `ARIL00000005` … `ARIL00000010` future owner-authorized use. Ordinary allocation starts at `ARIL00000011`. No account exists on them; **OD-43** (accounts and privileged roles on reserved IDs) is open. G3 has 28 tables.
- **OD-40:** interim development setting (pool max 5 per process); open for production.

## Phase 1 result (details: [Phases.md](Phases.md) Phase 1, section I)

- CI run 48839252227 (commit `597d914`): quality job, gitleaks and the integration job all green.
  - 172 unit tests; **52 integration tests** against real PostgreSQL 17.6, Valkey 8.1 and EdgeFlow `169b4c8`; EdgeFlow's own suite 828/828.
  - Roles ready and exit 0 on SIGTERM; `npm run dev` and `npm run dev:reset` executed; API served through EdgeFlow.
  - Throughput baseline for the ephemeral conditional update: 8,412 ops/s sequential, 28,761 ops/s with 8 clients (CI runner).
- Defects the integration run found and fixed: unreadable container secrets (now 0644 in a 0700 directory), transactions rewrapping the caller's errors, a text-ordering bug in the reserved-ID check, two stale test expectations.
- **To flag to the owner:**
  - the migration history lives in a tooling schema `jingle_migrations`, outside the seven schemas and the 28-table count;
  - explicit SQL with node-postgres; `iovalkey`; `@prometheus-io/client`; TypeScript 6.0;
  - no outbox payload allow-lists yet (fields were not guessed; each owning phase adds its types);
  - the Realtime Gateway refuses all upgrades outside development and test until authentication exists;
  - the EdgeFlow image has no registry digest (built from the pinned commit; base image pinned by digest).

## Repository state (end of session 8)

- Branch `main` on `github.com/iamankoo/Jingle`. Latest pushed commit `f9f4224` (docs: record Phase 2 completion and CI verification); before it `ac7d7da` (UI test timing fix) and `79236da` (Phase 2 feature commit). Phase 1 ended at `5e88700`.
- CI: run on `f9f4224` passed all four jobs (quality, secret scan, UI tests, integration). The earlier run on `79236da` failed only in the UI job, on test timing races.
- Approved development environment: **GitHub Codespaces** for anything that needs containers (Docker, Compose, PostgreSQL, Valkey, EdgeFlow), with GitHub Actions CI as verification. Never local Docker Desktop. Frontend work and Playwright run locally (Chromium download, not a container).
- Phases 1 and 2 are complete. **Phase 3 has not started.**
- The housekeeping edits made after `f9f4224` (end-of-day documentation updates) are **uncommitted**, awaiting the owner's separate permission to commit and push.

## Phase 2 result (details: [Phases.md](Phases.md) Phase 2, section I)

- Web Client: React 19, Vite, Tailwind 4, Radix, React Router, Zustand (no persistence). Admin Console: a separate build on port 5174 with 11 empty modules. Shared tokens only: `packages/design-tokens`.
- All services are mocks behind interfaces in `apps/web/src/services/` (`createMockServices`). Layout rule: side by side from 1024px wide. Both `<video>` elements stay mounted; layouts only change CSS placement.
- Local evidence: format, lint, typecheck, boundaries, build and audit pass; 238 unit tests; 23 Playwright tests (production builds, axe, six viewports, storage and CSP checks). Screenshots: `docs/screenshots/phase-2/`. Run UI tests with `npm run test:e2e`.
- The `ui-tests` CI job passed. The CSP allows one Radix `<style>` by hash (`RADIX_SCROLL_LOCK_STYLE_HASH` in `security/csp.ts`); if a dependency upgrade breaks the "no CSP violation" test, recompute it.
- The logo is a vector redraw of the artwork the owner pasted (`components/Logo.tsx`); the original file is not in the repo.
- Placeholders and provisional limits are marked in the UI: OD-25 data, OD-03/09/32 limits, OD-12 wording, OD-21 password rules.

## Next steps

1. **Next session: Phase 3 (Authentication, Guest Sessions and ARIL Identity), review first, no code yet.** Read [Phases.md](Phases.md) Phase 3, [authentication.md](system-design/authentication.md) and [identity-and-aril-id.md](system-design/identity-and-aril-id.md). Then bring the decisions below to the owner and wait for answers; do not invent any.
   - **Blocking per Phases.md Phase 3, section B:** OD-02 (guest ARIL allocation and promotion), OD-03 (username rules), OD-21 (the open parts: password policy, lockout, email normalization, duplicate-email message).
   - **Raised by the owner for review:** OD-01 (ARIL continuation after `ARIL99999999`). Phases.md lists it as non-blocking, because it only blocks allocation beyond the numeric range and the allocator must refuse rather than guess; the conflict with requirement 3.3 (`ARIL0A…`) still needs the owner's ruling. OD-43 (authorization, credentials and security requirements for accounts on reserved IDs `ARIL00000001` to `…10`) is also listed as non-blocking: until decided, Phase 3 creates no account on a reserved ID and the trigger `trg_users_reserved_ids` refuses them. Ask whether the owner wants either decided first.
   - Other non-blocking items to mention: OD-12 (retry after an under-18 declaration), OD-34 (account recovery; reset stays disabled).
2. Start Phase 3 only on the owner's explicit instruction, then update `Phases.md` status. Phase 3 replaces the Phase 2 mocks for the age gate, session, username prompt, registration, login and logout; keep the recovery-unavailable notice.
3. Component documents that still describe the earlier store split (C-3, C-4, C-5, C-9 in [database-decisions.md §8](database-decisions.md#8-conflicts-found-and-how-they-were-reconciled)) are corrected in the phase that implements them.

## Waiting on the owner

- A decision to start Phase 3; review of the logo and branding.
- Awareness or approval of the `jingle_migrations` tooling schema.
- OD-43 (reserved-ID accounts and roles) before any account exists on a reserved ID.
- OD-41 (hosting providers) and OD-40 for production; OD-42 (backups, ARIL ledger location) before the first production identity; OD-38 (EdgeFlow maintenance) and OD-34 (account recovery) before launch; OD-27 and OD-30 (free-tier availability).
- Other high-priority open decisions in [system-design/open-decisions.md](system-design/open-decisions.md): OD-01, OD-03, OD-04, OD-05, OD-07, OD-08, OD-12, OD-14, OD-19, OD-20, OD-21, OD-39.

## Standing rules

- One phase at a time. Never mark incomplete work as done. Do not start Phase 3 until the owner says so.
- No commit or push without explicit authorization. The identity is `iamankoo <aniketraj00384@gmail.com>`. **No AI or Claude co-author attribution.**
- No architecture, stack or database change without approval. No unnecessary dependencies. No paid or external AI APIs. Never invent product requirements or outbox payload fields.
- Containers only in Codespaces or CI. No local Docker Desktop.
- Never treat an unverified email as proof of ownership. No email verification, verification email, password-reset email or email-based recovery (requirement 3.2, AD-25).
- No permanent call, chat, signaling or evidence storage, including in the outbox and backups.
- Never commit environment files, secrets or `CLAUDE.md`. Keep `.env.example` in sync (a unit test enforces it). Do not modify the EdgeFlow repository.
- All project text files use LF line endings (`.gitattributes`, `.editorconfig`). On this Windows machine, edit files with Python using `encoding='utf-8'`.
