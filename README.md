# Jingle Mingle

**Meet Strangers. Make Connections.** An 18+ random video-chat platform.

> **Status: Phase 1 completed and verified in CI (2026-12-11). Phase 2 (Frontend Foundation and User Interface) completed and verified locally (2026-12-12; not yet pushed, so CI has not run it); Phase 3 has not started.** The screens exist with mock data only; no backend feature works yet. See [Phases.md](Phases.md) for the roadmap and progress, [architecture.md](architecture.md) for the approved architecture (G0) and requirements (G1), [techstack.md](techstack.md) (G2) and [database-design.md](database-design.md) (G3).

## Repository layout

| Path | What it is |
|---|---|
| `apps/server` | One backend codebase with three runtime roles (AD-01): `src/roles/http-api`, `src/roles/realtime-gateway`, `src/roles/workers` |
| `apps/server/src/modules` | The 13 modules in 5 layers (AD-02), as shells with public interfaces only. `modules.json` is the layer and table-ownership catalogue |
| `apps/server/src/infra` | Layer 0: durable store (PostgreSQL), ephemeral store (Valkey), event bus (Valkey Pub/Sub), transactional outbox, ARIL ledger |
| `apps/server/src/config`, `src/observability` | Layered configuration with startup validation; logging with redaction, correlation IDs, metrics |
| `apps/server/migrations` | Forward-only SQL migrations (reviewed, immutable once applied) |
| `apps/web`, `apps/admin` | Web Client and Admin Console shells (React + Vite); built out in Phases 2 and 8 |
| `packages/contracts` | Shared contracts: the durable event catalogue, health and readiness types |
| `infra/local` | Docker Compose for PostgreSQL, Valkey and EdgeFlow (**Codespaces only**) |
| `infra/edgeflow` | Version-controlled EdgeFlow configuration (no secrets) |
| `tools` | Module-boundary check, EdgeFlow registry tooling, local secrets, dev start and reset |
| `system-design/` and the root `*.md` files | Architecture and planning documents |

## Development environment

**All Docker, PostgreSQL, Valkey and EdgeFlow work runs in GitHub Codespaces** (owner decision, 2026-12-11). Do not run the container stack on local Docker Desktop. The unit tests, lint, type checks and builds need only Node.js and run anywhere.

Requirements: Node.js 24 (`.nvmrc`), npm 11.

```bash
npm ci
npm run build --workspace @jingle/contracts   # shared contracts are consumed as built output
npm run ci                                    # format check, lint, types, boundaries, unit tests, build
```

### In a Codespace

The dev container (`.devcontainer/devcontainer.json`) installs dependencies and creates local secrets.

```bash
npm run dev            # secrets, containers (PostgreSQL, Valkey, EdgeFlow), migrations, the three roles,
                       # and registration of the HTTP API with EdgeFlow
curl http://127.0.0.1:8080/proxy/api/v1/meta   # an API call through EdgeFlow
npm run test:integration                         # real PostgreSQL, Valkey and EdgeFlow
npm run dev:reset      # empty all data (development or test database), restart Valkey
npm run dev:deps:down  # stop the containers
```

Other commands:

| Command | Purpose |
|---|---|
| `npm run dev:secrets` | Create random local secrets in `.data/secrets` (git-ignored; the directory is mode 700 and the files 644 so the containers can read the bind-mounted secrets). Existing secrets are kept |
| `npm run dev:deps` | Start the containers only |
| `npm run db:migrate` | Apply migrations as the schema owner |
| `npm run edgeflow:registry -- list\|register\|drain\|activate\|deregister\|prune` | EdgeFlow registry tooling (holds the admin token) |
| `npm run check:boundaries` | Module-boundary check (fails on a same-layer or upward import, a deep import, or another module's table) |
| `npm run audit:deps` | Dependency vulnerability scan |

### Local endpoints

| Port (loopback) | Service |
|---|---|
| 3000 | HTTP API (behind EdgeFlow; `/readyz` is EdgeFlow's health check) |
| 3001 | Realtime Gateway (WebSocket; development skeleton only) |
| 9100, 9101, 9102 | Internal ops endpoints of the three roles: `/livez`, `/readyz`, `/metrics` |
| 8080 | EdgeFlow (`/proxy/api/...`); its `/services`, `/metrics`, `/health` are internal |
| 5432, 6379 | PostgreSQL, Valkey |

## Configuration and secrets

Configuration is layered: code defaults, then the profile of `APP_ENV` (`development`, `test`, `staging`, `production`), then environment variables, then secrets. Invalid configuration refuses to start (exit code 78) with messages that name keys, never values.

- Secrets are read from protected files named by `*_FILE` variables. In staging and production a secret in a plain environment variable refuses startup.
- [`.env.example`](.env.example) lists every variable, with secret **names** only, and a unit test keeps it in sync with the code. Copy it to `.env` for local use. `.env` and every variant are git-ignored.
- The development-only online-count placeholder (`DEV_ONLINE_COUNT_PLACEHOLDER`, value 100, AD-22) refuses startup in every profile except `development`.
- Database pool size: `DATABASE_POOL_MAX`, default 5. This is an **interim development setting**; OD-40 (production pooling) is still open.

## Engineering rules

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: one phase at a time; tests and documentation with every change; no unapproved architecture, stack or database change; no secrets or environment files in Git; no commit or push without the owner's authorization.
