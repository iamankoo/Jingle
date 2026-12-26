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

## Free-tier notes (₹0 target; unverified)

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
| Caddy | `v2.11.9` (`ARG CADDY_VERSION` in [Dockerfile.edge](Dockerfile.edge)); raised from v2.10.0 because the image scan found fixable HIGH vulnerabilities in it |
| xcaddy | v0.4.7, fixed by the builder image `caddy:2.11.9-builder@sha256:409a9e51…` |
| Rate-limit module | commit `5625512f24f6f59d6f64fb3aafe5eecff0b286db` (`ARG RATELIMIT_COMMIT`; the repository's only tag, v0.1.0, is older than the current code) |
| Runtime base | `caddy:2.11.9-alpine@sha256:003a9780…`, then `apk upgrade` at build time (operating-system fixes newer than the pinned base are included, so the image is not bit-for-bit reproducible) |
| Go module overrides | `golang.org/x/net v0.64.0`, `github.com/klauspost/compress v1.20.2` (`--replace` in the build; remove when Caddy's own pin reaches them) |
| Licence | Apache-2.0 (module and Caddy) |

Checks: the image build fails if `http.handlers.rate_limit` is missing from the binary; `npm run staging:verify-edge` checks the
Caddy version and the module in the built image, then the routes, limits and security behaviour; the unit test checks that every pin is
present; the CI jobs `staging-edge`, `staging-stack` and `staging-arm64` run them on Linux. Dependency check: the module and the Go
modules it pulls in are resolved at build time from the Go module proxy; review the resolved list with
`docker run --rm --entrypoint caddy jingle-staging/caddy:test build-info`; the image scan below covers the same list.

Upgrade procedure: (1) read the module's commit log and release notes since the pinned commit; (2) change `RATELIMIT_COMMIT` (and
`CADDY_VERSION` plus both image digests together if Caddy changes); (3) `npm run staging:build-edge && npm run staging:verify-edge`;
(4) review the `build-info` output for new dependencies; (5) update this table and the CHANGELOG; (6) CI must pass on Linux and arm64.

## Continuous integration

`.github/workflows/ci.yml` has three staging jobs besides the existing ones (which are unchanged): `staging-edge` (build the entry
proxy, `npm run staging:verify-edge`), `staging-stack` (generate synthetic throw-away secrets on the runner, build every image,
run the full Compose topology, `npm run staging:verify-stack`) and `staging-arm64` (build the entry proxy and the server image for
arm64 under QEMU emulation and run a smoke check; it proves buildability and startup, not performance or capacity). They run on
pull requests and on pushes to `main`. No repository secret is used.

## Image vulnerability scan

CI job `staging-edge` scans the built entry proxy image (`jingle-staging/caddy:test`, the `caddy` target) with
[Trivy](https://github.com/aquasecurity/trivy) **0.77.0** (Apache-2.0, free; downloaded from its GitHub release and verified against a
pinned SHA-256; `actions/upload-artifact` is pinned by commit SHA).

- **What is scanned:** the complete image: Alpine operating-system packages and the Go modules embedded in `usr/bin/caddy`
  (Trivy reads the Go build information, including Caddy itself and the rate-limit module). Coverage is **verified, not assumed**:
  the gate fails unless the scan listed OS packages, the `usr/bin/caddy` binary, `github.com/caddyserver/caddy/v2` at the pinned
  version and `github.com/mholt/caddy-ratelimit`.
- **Database:** downloaded fresh in every run (`trivy image --download-db-only`, up to 3 attempts); if it cannot be retrieved the job
  fails with "the image was NOT scanned". The gate also fails when the database is older than 3 days. The scans then use
  `--skip-db-update`, so every scan in the job uses the database whose timestamp is recorded in `scan/db-metadata.json`.
- **Gate:** `tools/check-image-scan.mjs` fails on any unresolved CRITICAL or HIGH finding, fixable or not. The report counts
  fixable and unfixed findings separately for every severity. Nothing is suppressed except by an entry in
  [image-scan-exceptions.json](image-scan-exceptions.json), which needs the identifier, the package, a reason, a named owner approval
  and an expiry date; every exception is printed in the report.
- **Test fixture:** `tools/fixtures/vulnerable-go` builds a tiny image whose Go binary embeds a deliberately old
  `golang.org/x/crypto`. CI scans it and requires CRITICAL or HIGH findings in that module, which proves the scanner detects
  embedded Go module vulnerabilities. The fixture is never part of the staging image or the Compose build.
- **Artifact:** `staging-edge-image-scan` (90 days): `caddy-image.json` (machine-readable), `caddy-image.txt` (table), `summary.md`,
  `fixture.json`, `db-metadata.json`, `image-id.txt`, `trivy-version.txt`. The summary is also shown in the job summary.
- **Upgrade procedure:** (1) pick the new Trivy release and copy the SHA-256 of `trivy_<version>_Linux-64bit.tar.gz` from its
  `checksums.txt`; (2) change the version, URL and checksum in `ci.yml`, and the `--expect-package` pins if Caddy changed; (3) run the
  job; (4) review new findings before touching exceptions.
- **Known limitations:**
  - It detects *known* vulnerabilities in package metadata (CVE and GHSA databases); it does not prove reachability and finds no
    unknown flaws. Findings in code that Caddy never calls still count.
  - Only the `caddy` target is scanned. The full `edge` image adds only static web files (`/srv/jingle`); the web build's npm
    dependencies are covered by `npm audit` in the `quality` job, not by this scan. The server image and the data-store images
    (PostgreSQL, Valkey, EdgeFlow) are **not** scanned yet.
  - The database is only as current as upstream; a vulnerability published after the scan is not seen until the next run.
  - The image is scanned on amd64 only. The scan is not scheduled, so an image can age until the next push or pull request.
  - `apk upgrade` makes builds depend on the package repository at build time.

### Dependency review: `go-jose/v3` (CVE-2026-116587), status: time-limited exception approved by the owner (2026-12-26), expires 2027-01-25

The gate fails on one HIGH finding with no fix available: `github.com/go-jose/go-jose/v3 v3.0.5`, denial of service through crafted RSA
parameters in a JWK (fixed only in the separate `go-jose/v4` module). Review of 2026-12-26 (evidence, not a decision):

- **How it gets in:** Caddy v2.11.9 → `modules/caddypki` → `smallstep/certificates` and `go.step.sm/crypto/jose` → `go-jose/v3`
  (`go mod why`). No newer v3 release exists, and v4 is a different import path that those libraries do not use.
- **Where it can be called:** `govulncheck` in source mode on the same build (Caddy standard modules, the rate-limit module and the
  two overrides) reports the go-jose findings (GO-2026-6810 to 6813) as reachable. All 7 example traces start at
  `caddypki/acmeserver.Handler.Provision` (Caddy's built-in ACME server and local CA); the attacker-input paths run through
  `smallstep/certificates/acme/api` (`parseJWS`, `validateJWS`, `extractJWK`), which only serves requests when an `acme_server`
  handler exists. The traces were not found through the reverse proxy, TLS, rate-limit or file-server handlers.
- **The deployed configuration:** `caddy adapt` on [Caddyfile](Caddyfile) gives only the `http` and `tls` apps. The `tls` app only
  loads the given certificate files: no `pki` app, no ACME issuer, no `internal` issuer, no on-demand TLS, no `acme_server`.
  Automatic certificate management is skipped (the logs say so). A unit test fails if any of these is added to the Caddyfile.
- **Can attacker-controlled RSA or JWK input reach it?** In this configuration no listener parses a JWK or JWS: `/ws`, `/v1/*` and
  the static site do not, and the admin endpoint is a unix socket inside the container. A party who could change the
  configuration (the admin socket or the file) could enable `acme_server`, but that party already controls the proxy.
- **Mitigations available:** keep the features above off (enforced by the test); do not publish the admin endpoint; wait for a Caddy or `smallstep` release that uses go-jose v4; run `govulncheck` against the built binary in CI as a second opinion.
- **Limits of this review:** `govulncheck` here ran on source with the same module versions, not on the CI-built binary; its traces
  are examples from a static call graph; it does not prove that no other path exists, and the library code is still in the binary.
- **Decision (2026-12-26):** the owner approved a time-limited exception, recorded in [image-scan-exceptions.json](image-scan-exceptions.json) and printed in every scan report. It expires on **2027-01-25**, after which the gate fails again unless the review is repeated and the exception renewed by the owner. It covers this one finding only; any other CRITICAL or HIGH finding still fails the gate.

**Removing `caddypki` from the build was investigated (2026-12-26) and is not possible without forking Caddy.** A custom `main` that
imports only `caddyhttp` and `caddytls` (the minimum for HTTPS routing with certificate files) still pulls in `caddypki`:
`go mod why` shows `caddytls` imports it directly (`internalissuer.go`, `capools.go`) and `caddyhttp` imports `caddytls`; `go list -deps`
on both packages lists `smallstep/certificates` and `go-jose/v3`. xcaddy can only add modules, not remove Caddy's own imports, and
`go-jose/v3` cannot be replaced by v4 (a different module path). The only ways to make the finding disappear are a maintained patch
or fork of Caddy that drops those imports (not recommended: it has to be re-verified at every Caddy upgrade) or an upstream change.
So the finding stays open as an unfixed upstream issue, and the owner chose the documented, time-limited exception above rather than a fork.
