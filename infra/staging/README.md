# Staging topology (Phases.md task 9.1)

A reproducible, production-like, **non-production** definition of Jingle Mingle: production configuration semantics (the
placeholder online counter is off, relay-only calls, TLS to the stores, secure cookies, https origins), **synthetic data only**,
and a restricted admin surface. Nothing here is deployed to any cloud.

## Status of each element (read this before trusting anything)

| Element | Status |
|---|---|
| Entry proxy rules ([Caddyfile](Caddyfile)): TLS, `/v1` rewrite to EdgeFlow, `/ws` straight to the gateway, blocked internal paths, forwarded-address handling, per-source limits, proxy reload with open WebSockets | **Locally tested** with real TLS, HTTP and WebSocket traffic against fake upstreams: `npm run staging:build-edge && npm run staging:verify-edge` (22 checks, including the pinned Caddy version and the module in the binary). CI jobs `staging-edge` and `staging-arm64` are written but have **not run yet** (nothing pushed). Not tested on real arm64 or in front of Cloudflare |
| The same files as written (routes, no published ports except the proxy, private network, secrets from files, hardening, digests, EdgeFlow settings, runtime configuration accepted or refused) | **Unit-tested** (`apps/server/test/unit/staging-config.test.ts`, in CI) |
| `docker compose config` of [docker-compose.yml](docker-compose.yml) | **Statically validated**: a missing deployment value stops it; only the proxy publishes ports |
| Server image ([Dockerfile.server](Dockerfile.server)) | **Built and run locally** (amd64, Docker Desktop on Windows). **Never built or run on arm64** |
| PostgreSQL (TLS), Valkey (TLS only, ACL), the migration job and the three roles (HTTP API, Realtime Gateway, Background Workers) started from the Compose file with `APP_ENV=staging` | **Locally verified** (2026-12-23): all 16 migrations applied, all three roles healthy and ready, TLS to both stores, the private network internal, no published port, a missing secret stops a role, a process that exits is restarted, readiness follows the loss and return of Valkey: `npm run staging:verify-stack` (18 checks) on a running stack on Windows. The CI job `staging-stack` extends it to the whole topology on Linux; it is written but has **not run yet** |
| EdgeFlow image built from the pinned commit, the `register` job, the entry-proxy container with the web build, and the whole topology up together | **Not verified.** The EdgeFlow build and the web-build image build did not complete on this machine: GitHub and npm downloads stalled (network). The proxy rules themselves were verified against fake upstreams (first row) |
| TURN service (`--profile turn`) | Defined, **never started**; needs its own host, a certificate and port 443 (OD-30) |
| Cloudflare (DNS, TLS, proxy) | **Not provisioned.** Direction approved (OD-41); no account created |
| Oracle Cloud Always Free host | **Not provisioned.** Capacity, arm64 compatibility and the free limits are unverified |
| Backups and restore | **Do not exist** (OD-42) |

## Topology

```
internet -> [Cloudflare, optional] -> caddy :443 -+-> edgeflow :8080 -> http-api :3000        (HTTP API only)
                                                  +-> realtime-gateway :3001                  (/ws; bypasses EdgeFlow)
workers          not routed, not registered
postgres, valkey private network only, TLS on, no published port
turn             profile `turn`, its own host, TLS on 443; media and TURN never pass through caddy or edgeflow
```

- Only `caddy` publishes ports (80 and 443). The `backend` network is `internal`: no service on it has a route to the internet.
- The staff API (`ADMIN_API_PORT`) listens inside the private network and is **not** routed by the proxy. Reach it by an SSH
  tunnel or another access-controlled path; the production staff access mechanism is gate G-10 and is not designed.
- `/services`, `/metrics`, `/health`, `/echo`, `/proxy`, `/api`, `/livez` and `/readyz` answer 404 at the proxy.
- EdgeFlow is built from the public repository at the pinned commit and is never modified. Only the HTTP API is registered
  with it (`register` service); workers and the gateway are never registered.

## Use (on a Linux host you control; never with real personal data)

```sh
npm run staging:secrets                                   # random secrets and internal TLS material in infra/staging/secrets (git-ignored)
cp infra/staging/staging.environment.example infra/staging/.env   # edit the values
# place the proxy certificate and key in infra/staging/tls/origin.pem and origin.key (for example a Cloudflare Origin CA certificate)
docker compose -f infra/staging/docker-compose.yml up -d --build --wait
```

Behind Cloudflare, set `JINGLE_TRUSTED_PROXIES` to Cloudflare's published address ranges (copied by the owner). With no proxy in front
leave it unset: no forwarding header is trusted.

## Free-tier notes (â‚¹0 target; unverified)

- Everything above runs on one host. Oracle Always Free Ampere A1 (arm64) is the preferred target **if** capacity can be
  provisioned; the images used are multi-architecture, but arm64 has not been built or run here.
- A TURN host with port 443 and relay bandwidth may not fit the free allowance; if it does not, the evidence goes to the owner before the approved direction changes (OD-41 rule).
- Not hosted on any expiring free database: PostgreSQL is a container with a volume on the host.
- The ARIL ledger is a file on a volume in staging (synthetic identities only). The production ledger location is OD-42.
- The Caddy rate-limit module is compiled in with xcaddy; see the next section for its pins, licence and upgrade procedure.

## Entry proxy build: pins, licence and upgrade procedure

Caddy has no built-in rate limiting, so the entry proxy is built with [`github.com/mholt/caddy-ratelimit`](https://github.com/mholt/caddy-ratelimit)
(per-client sliding-window limits). The owner accepted xcaddy plus this module on 2026-12-24 **with conditions**; it is **not** an
official Caddy project module and is not yet accepted as production-ready (OD-38 review still applies).

| Item | Pin |
|---|---|
| Caddy | `v2.10.0` (`ARG CADDY_VERSION` in [Dockerfile.edge](Dockerfile.edge)) |
| xcaddy | v0.4.4, fixed by the builder image `caddy:2.10.0-builder@sha256:fe8d0d6c…` |
| Rate-limit module | commit `5625512f24f6f59d6f64fb3aafe5eecff0b286db` (`ARG RATELIMIT_COMMIT`; the repository's only tag, v0.1.0, is older than the current code) |
| Runtime base | `caddy:2.10.0-alpine@sha256:ae445863…` |
| Licence | Apache-2.0 (module and Caddy) |

Checks: the image build fails if `http.handlers.rate_limit` is missing from the binary; `npm run staging:verify-edge` checks the
Caddy version and the module in the built image, then the routes, limits and security behaviour; the unit test checks that every pin is
present; the CI jobs `staging-edge`, `staging-stack` and `staging-arm64` run them on Linux. Dependency check: the module and the Go
modules it pulls in are resolved at build time from the Go module proxy; review the resolved list with
`docker run --rm --entrypoint caddy jingle-staging/caddy:test build-info` and scan it (for example with `govulncheck` against the
binary) before accepting the module as production-ready. **That scan has not been run yet.**

Upgrade procedure: (1) read the module's commit log and release notes since the pinned commit; (2) change `RATELIMIT_COMMIT` (and
`CADDY_VERSION` plus both image digests together if Caddy changes); (3) `npm run staging:build-edge && npm run staging:verify-edge`;
(4) review the `build-info` output for new dependencies; (5) update this table and the CHANGELOG; (6) CI must pass on Linux and arm64.

## Continuous integration

`.github/workflows/ci.yml` has three staging jobs besides the existing ones (which are unchanged): `staging-edge` (build the entry
proxy, `npm run staging:verify-edge`), `staging-stack` (generate synthetic throw-away secrets on the runner, build every image,
run the full Compose topology, `npm run staging:verify-stack`) and `staging-arm64` (build the entry proxy and the server image for
arm64 under QEMU emulation and run a smoke check; it proves buildability and startup, not performance or capacity). They run on
pull requests and on pushes to `main`. No repository secret is used.
