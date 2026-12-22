# Linux verification: the commands that remain to be run

Everything here needs a **Linux** machine (an Ubuntu 24.04 host, VM or the CI runner), because EdgeFlow and coturn use host networking and WebKit needs Linux libraries. Nothing here has been run for the final code. Every command is derived from `package.json`, `apps/web/package.json`, `.github/workflows/ci.yml` and `apps/web/playwright*.config.ts`. **No paid service is needed.** GitHub Codespaces is blocked by billing (HTTP 402) and must not be worked around.

Run from a fresh clone of the commit under test, with Node from `.nvmrc`, Docker and Docker Compose.

```bash
# 0. install and build the shared package
npm ci
npm run build --workspace @jingle/contracts
export APP_ENV=development
```

## A. Quality, unit and dependency audit (no services)

```bash
npm run ci                # format:check, lint, typecheck, check:boundaries, test:unit, build
npm run audit:deps        # npm audit --audit-level=moderate (needs the npm registry)
```

## B. Services and integration

```bash
npm run dev:deps          # creates .data/secrets, builds EdgeFlow at its pinned commit and runs its tests, starts PostgreSQL, Valkey, EdgeFlow, coturn
npm run db:migrate        # migrations 1 to 16
npm run test:integration  # needs EdgeFlow; expect every file to run, none to fail to start
```

To check the **upgrade path**, first check out the previous `main` (`b9697a7`), run `npm run db:migrate`, then check out the new commit and run `npm run db:migrate` again: only migration 16 must apply.

## C. Mock UI: accessibility and responsive layout (Chromium)

```bash
npx playwright install --with-deps chromium
npm run test:e2e          # apps/web/playwright.config.ts: journey and responsive specs, axe
```

The responsive spec now writes its screenshots to `apps/web/test-results/screenshots` (git-ignored) so the 13 reference images in `docs/screenshots/phase-2` are not touched. Only to regenerate the reference set on purpose: `JINGLE_SHOTS_DIR=../../docs/screenshots/phase-2 npm run test:e2e`. After a run, `git status` must show no change under `docs/screenshots`.

## D. Real backend, Chromium

```bash
npm run dev:reset
export PUBLIC_ORIGINS=http://127.0.0.1:4173 LIMIT_REGISTER_PER_SOURCE_HOUR=500 LIMIT_GUEST_PER_SOURCE_HOUR=500 LIMIT_AGE_PER_SOURCE_10MIN=500
npm run dev > dev-real.log 2>&1 &
until curl -fsS http://127.0.0.1:8080/proxy/api/v1/session | grep -q ageConfirmed; do sleep 2; done
npm run test:e2e:real     # apps/web/playwright.real.config.ts, specs in apps/web/e2e-real
```

Stop `npm run dev` afterwards with `kill -INT <its pid>`.

## E. Real backend, Firefox and WebKit

With the stack from D still running:

```bash
npx playwright install --with-deps firefox webkit chromium
npx playwright test -c apps/web/playwright.browsers.config.ts
```

(`playwright.browsers.config.ts` extends the real-backend config with `chromium`, `firefox` and `webkit` projects; add `--project=firefox` or `--project=webkit` to run one engine.) Playwright's WebKit is not Safari and its Firefox is a patched build; the result says nothing about Safari on an iPhone.

## F. Forced relay (WebRTC through TURN)

Stop the stack from D, then restart it with relay only and the host address coturn listens on:

```bash
export ICE_RELAY_ONLY=true JINGLE_E2E_RELAY=true
npm run dev > dev-relay.log 2>&1 &
# wait until the session URL answers as in D, then:
npm run test:e2e:real
```

The `coturn` service uses `TURN_HOST_IP` and `TURN_DEV_ALLOWED_PEER_IP` (see `infra/local/docker-compose.yml`); on a machine with one address, set both to it before `npm run dev:deps`. Expected from an earlier run: some tests skip by design (the TURN-stopped test among them). **Record the counts, and do not count a skip as a pass.**

## G. Secret scan

```bash
./gitleaks git --redact --exit-code 1 --verbose .
./gitleaks dir --redact --exit-code 1 .
```

(gitleaks 8.30.1, as in the CI job.)

## What to record

For each step: the command, the exit code, passed, failed and skipped counts, the commit, the date, the browser versions and the machine. Failures are reproduced and written down before anyone calls them environmental.
