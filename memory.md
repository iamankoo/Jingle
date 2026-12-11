# Jingle Mingle — Session Memory

Resume notes for the next working session. Never put secrets here. Updated at the end of every session (see [Phases.md](Phases.md) §5).

**Last updated:** 2026-12-11 (session 7: G0 and G1 approved; all four gates approved; Phase 1 started and implemented locally; verification blocked on Codespaces)

## Where we are
- **Stage:** Phase 1 (Project Foundation and Infrastructure), **In Progress**, 45% (5 of 11 tasks). Phase 2 must not start until Phase 1 is completed, validated and reported.
- **Gates:** G0, G1, G2 and G3 are all approved by the owner (2026-12-11). G1: the requirements baseline in [architecture.md](architecture.md) is the official product requirements; no `PRD.md`. Requirement 3.2 now carries the email policy in the owner's words.
- **Git:** `git init` done with local identity `iamankoo <aniketraj00384@gmail.com>` and remote `https://github.com/iamankoo/Jingle.git`. **Nothing is staged, committed or pushed.** The owner authorized init only.
- **Development environment (owner instruction):** all Docker, Compose, PostgreSQL, Valkey and EdgeFlow work runs in **GitHub Codespaces** (or CI). Never on local Docker Desktop. Never configure local database services. If Codespaces is not ready, report the blocker and wait.
- **Reserved ARIL IDs (owner, 2026-12-11, DBD-68):** `ARIL00000001` Founder: Aniket Raj; `ARIL00000002` Co-Founder: Lakshya Singh; `ARIL00000003` Co-Founder: Rishi Raj; `ARIL00000004` Platform identity: Jingle Mingle; `ARIL00000005` … `ARIL00000010` future owner-authorized use. Ordinary allocation starts at `ARIL00000011`. Implemented in migration 0003 (sequence start and minimum 11, register `identity.aril_reserved_ids`, ceiling floor 10), the ledger (`reserved_through`) and the worker check. No account exists on them; OD-43 (accounts and privileged roles on reserved IDs) is open. G3 now has 28 tables.
- **OD-40:** the owner agreed an interim development setting: one client-side pool per process, `DATABASE_POOL_MAX` default 5. OD-40 stays open for production.

## Phase 1 state (details: [Phases.md](Phases.md) Phase 1, sections G and I)
- **Done and ticked:**
  - 1.1 repository and ignore rules;
  - 1.2 structure and boundary check;
  - 1.6 configuration and secrets;
  - 1.7 observability and redaction;
  - 1.9 documentation (README, CONTRIBUTING, CHANGELOG).
- **Acceptance criteria ticked:** placeholder guard; documentation present.
- **Implemented, not ticked:** their verification needs Codespaces or CI.
  - 1.3 role skeletons: SIGTERM shutdown and "healthy" with real stores not yet verified;
  - 1.4 adapters and migrations;
  - 1.5 outbox;
  - 1.8 CI: the workflow has never run;
  - 1.10 local dev environment;
  - 1.11 EdgeFlow.
- **Executed locally and passing:**
  - format, lint, type checks, boundary check (and its deliberate-violation check);
  - 158 unit tests in 13 files;
  - build of all four packages;
  - `npm audit` (0 vulnerabilities);
  - a no-store smoke test of all three roles and of the compiled HTTP API.
- **Written, never executed:**
  - `apps/server/test/integration/*` (PostgreSQL, Valkey, outbox, ARIL ceiling, EdgeFlow);
  - the gitleaks scan;
  - `.github/workflows/ci.yml`;
  - `infra/local/docker-compose.yml`;
  - `tools/dev.mjs` and `tools/dev-reset.mjs`.
- **Decisions taken inside Phase 1 (flag to the owner):**
  - migration history in a tooling schema `jingle_migrations`, outside the seven schemas and the 28-table count;
  - explicit SQL with node-postgres (techstack §6.2);
  - `iovalkey`;
  - `@prometheus-io/client` (prom-client is deprecated);
  - TypeScript 6.0 (typescript-eslint limit);
  - no outbox payload allow-lists until the owning phases (fields were not guessed);
  - Realtime Gateway refuses all upgrades outside development and test until authentication exists.
- **Pinned:**
  - postgres 17.6-alpine and valkey 8.1-alpine by digest;
  - EdgeFlow built from public commit `169b4c885787514b56558f54f8cdfb35b87f1933`, image digest to be recorded after the first build;
  - CI actions by SHA;
  - gitleaks 8.30.1 by checksum.

## Next steps (in order)
1. **Owner decision needed:** a Codespace needs the code on GitHub, and the repository `iamankoo/Jingle` is empty. Either:
   - the owner authorizes a first commit and push (identity `iamankoo`, no AI attribution); or
   - the owner chooses another way to get the code into a Codespace.
2. In the Codespace, in this order:
   - `npm ci`;
   - `npm run build -w @jingle/contracts`;
   - `npm run dev:deps` (builds EdgeFlow and runs its test suite);
   - `npm run test:integration`;
   - `npm run dev`, then manual checks of the health endpoints and of SIGTERM shutdown of each role;
   - `npm run dev:reset`.
   
   Record the EdgeFlow image digest in [infra/edgeflow/README.md](infra/edgeflow/README.md). Record the ephemeral-store performance baseline (`.data/perf-baseline-ephemeral.json`) in Phases.md.
3. Let CI run on GitHub (quality, gitleaks, integration). Fix any failure before ticking.
4. Tick the remaining tasks and acceptance criteria only with evidence. Set Verification. Then report Phase 1 to the owner. Do **not** start Phase 2 automatically.

## Waiting on the owner
- Authorization to commit and push (needed for Codespaces and CI).
- Awareness or approval of the `jingle_migrations` tooling schema.
- OD-41 (hosting providers) and OD-40 for production; OD-42 (backups, ARIL ledger location) before the first production identity; OD-38 (EdgeFlow maintenance) and OD-34 (account recovery) before launch; OD-27 and OD-30 (free-tier availability).
- Other high-priority open decisions in [system-design/open-decisions.md](system-design/open-decisions.md): OD-01, OD-03, OD-04, OD-05, OD-07, OD-08, OD-12, OD-14, OD-19, OD-20, OD-21, OD-39.
- Requirement 3.3 lists an ARIL continuation sequence (ARIL0A …), while OD-01 says rollover is unresolved. Not acted on; raise before Phase 3.

## Standing rules
- One phase at a time. Never mark incomplete work as done. Do not start Phase 2 until Phase 1 is completed, validated and reported.
- No commit or push without explicit authorization. The identity is `iamankoo <aniketraj00384@gmail.com>`. **No AI or Claude co-author attribution.**
- No architecture, stack or database change without approval. No unnecessary dependencies. No paid or external AI APIs. Never invent product requirements or outbox payload fields.
- Containers only in Codespaces or CI. No local Docker Desktop.
- Never treat an unverified email as proof of ownership. No email verification, verification email, password-reset email or email-based recovery (requirement 3.2, AD-25).
- No permanent call, chat, signaling or evidence storage, including in the outbox and backups.
- Never commit environment files, secrets or `CLAUDE.md`. Keep `.env.example` in sync (a unit test enforces it). Do not modify the EdgeFlow repository.
- All project text files use LF line endings (`.gitattributes`, `.editorconfig`). On this Windows machine, edit files with Python using `encoding='utf-8'`.
