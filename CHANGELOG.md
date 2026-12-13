# Changelog

All notable changes to Jingle Mingle. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Nothing has been released.

## [Unreleased]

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
