# Jingle Mingle — Session Memory

Resume notes for the next working session. Never put secrets here. Updated at the end of every session (see [Phases.md](Phases.md) §5).

**Last updated:** 2026-12-12 (session 8: Phase 2 completed and verified locally, uncommitted; Phase 3 not started)

## Where we are

- **Stage:** Phase 1 is **Completed** and **Verified (CI)**. Phase 2 (Frontend Foundation and User Interface) is **Completed** and **verified locally**, 9 of 9 tasks, but **uncommitted and unpushed**, so CI has not run it. **Phase 3 has not started** and starts only on the owner's instruction.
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

## Phase 2 result (details: [Phases.md](Phases.md) Phase 2, section I)

- Web Client: React 19, Vite, Tailwind 4, Radix, React Router, Zustand (no persistence). Admin Console: a separate build on port 5174 with 11 empty modules. Shared tokens only: `packages/design-tokens`.
- All services are mocks behind interfaces in `apps/web/src/services/` (`createMockServices`). Layout rule: side by side from 1024px wide. Both `<video>` elements stay mounted; layouts only change CSS placement.
- Local evidence: format, lint, typecheck, boundaries, build and audit pass; 238 unit tests; 23 Playwright tests (production builds, axe, six viewports, storage and CSP checks). Screenshots: `docs/screenshots/phase-2/`. Run UI tests with `npm run test:e2e`.
- A `ui-tests` CI job was added and has **not run**. The CSP allows one Radix `<style>` by hash (`RADIX_SCROLL_LOCK_STYLE_HASH` in `security/csp.ts`); if a dependency upgrade breaks the "no CSP violation" test, recompute it.
- The logo is a vector redraw of the artwork the owner pasted (`components/Logo.tsx`); the original file is not in the repo.
- Placeholders and provisional limits are marked in the UI: OD-25 data, OD-03/09/32 limits, OD-12 wording, OD-21 password rules.

## Next steps

1. The owner reviews the Phase 2 report, decides whether to commit and push it (CI then verifies it), and decides whether to start Phase 3. Do not start Phase 3 automatically.
2. Before Phase 3: raise the conflict between requirement 3.3's ARIL continuation (`ARIL0A…`) and OD-01 (rollover unresolved).
3. Component documents that still describe the earlier store split (C-3, C-4, C-5, C-9 in [database-decisions.md §8](database-decisions.md#8-conflicts-found-and-how-they-were-reconciled)) are corrected in the phase that implements them.

## Waiting on the owner

- Authorization to commit and push Phase 2 (and then to start Phase 3); review of the logo and branding.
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
