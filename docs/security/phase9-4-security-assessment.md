# Phase 9.4 security assessment

Status: implemented and verified in CI (Linux). The one finding that needed an owner decision (the EdgeFlow image, section 3) was fixed with an owner-approved derived image and is closed. Phase 9 is not closed.
Evidence: GitHub Actions run of PR #12, artifacts `staging-stack-image-scans`, `npm-audit-report`, `integration-and-journey-reports`.
Scanner: Trivy 0.77.0 (checksum-verified binary), vulnerability database `UpdatedAt 2026-12-27 01:17 UTC`, downloaded fresh in the job (the gate fails on a stale or missing database).

Legend: **PASS**, **FAIL**, **BLOCKED**, **N/T** (not tested). Verification level is named on each row: Linux CI, containerized, local only.

## 1. Component inventory and scan results

Every row is scanned by the `staging-stack` job in `.github/workflows/ci.yml` with `tools/check-image-scan.mjs` (fails on any CRITICAL or HIGH finding that has no unexpired exception).

| Component | Version / reference | Scan method | CRITICAL / HIGH / MEDIUM / LOW | Result | Limits |
|---|---|---|---|---|---|
| Server image (API, Gateway and Workers share it) | `infra/staging/Dockerfile.server`: `node:24-alpine@sha256:deb5d667…`, Alpine 3.25.1, `apk upgrade`, no npm/corepack/yarn | Trivy image, OS packages (19) and node packages (113) | 0 / 0 / 0 / 0 | **PASS** | Gateway and Workers are the same image with another entry point; they are covered by this row. |
| PostgreSQL | `infra/staging/Dockerfile.postgres`: `postgres@sha256:84962f84…` (17, Alpine 3.25.1) + `apk upgrade`, gosu rebuilt from source (tag 1.20) with the current Go toolchain | Trivy image, OS (45) + Go binary gosu | 0 / 0 / 0 / 1 (fixable LOW) | **PASS** | gosu is built in CI from a git tag, not from a digest-pinned release artifact. |
| Valkey | `valkey/valkey@sha256:082126f4…` (8.1.13, Alpine 3.25.1) | Trivy image (23 OS packages) | 0 / 0 / 0 / 0 | **PASS** | |
| TURN (coturn) | `infra/staging/Dockerfile.turn`: `coturn/coturn@sha256:974824bd…` (Alpine 3.24.4) + `apk upgrade`, user `nobody` | Trivy image (57 OS packages) | 0 / 0 / 0 / 0 | **PASS** for the scan | The relay configuration was NOT re-tested against the new coturn version: no TURN host is provisioned. |
| Entry proxy (Caddy + web build) | `jingle-staging/edge:local`, Alpine 3.24.4, Caddy built by xcaddy | Trivy image, OS (32) + Go binary `usr/bin/caddy` (150 modules; coverage of the binary is asserted) | 0 / 1 / 3 fixable + 2 unfixed / 0 | **PASS with the single approved exception** | See section 2. |
| EdgeFlow (source unmodified, pinned commit `169b4c8`) | `jingle-staging/edgeflow:169b4c8-hardened` = the unmodified pinned build (`edgeflow-base`) + Ubuntu 24.04 security update (`infra/staging/Dockerfile.edgeflow`) | Trivy image, OS (101) | 0 / 0 / 0 fixable + 35 unfixed / 0 fixable + 5 unfixed | **PASS** | Section 3. The 40 remaining findings are MEDIUM/LOW with no fix published (dash, gcc-14, glibc, gnutls). |
| npm dependency tree (all workspaces, production and development) | `package-lock.json` | `npm audit` (`npm run audit:deps` gates at `moderate` and above; the full JSON is kept as an artifact) | 0 vulnerabilities in total | **PASS** | `npm audit` reports advisories only for packages the registry knows; it is not a reachability analysis. |
| Secrets | whole repository | gitleaks (CI job `secret-scan`), plus `staging-config.test.ts` ("builds one server image… bakes in no secret", "reads every secret from a file, keeps none in the file") | none found | **PASS** | |

Previous baseline (before this batch), for the record: server image 1 CRITICAL + 34 HIGH (Debian base and npm's bundled `tar`/promzard); PostgreSQL 3 CRITICAL + 81 HIGH; Valkey 3 HIGH; coturn 8 CRITICAL + 137 HIGH. All were fixable by a newer digest or `apk upgrade` and were fixed, not suppressed. The Debian-based candidates (`node:24-trixie-slim`, `coturn/coturn:latest`) were rejected because they still carried unfixed HIGH or CRITICAL findings.

## 2. The Caddy exception (unchanged, not extended)

| Field | Value |
|---|---|
| Finding | `CVE-2026-116587`, `github.com/go-jose/go-jose/v3` v3.0.5 inside the Caddy binary, HIGH |
| Approved by | Aniket Raj (Founder / Super Admin), 26 Dec 2026 |
| Expires | 25 Jan 2027 |
| Scope (new in this batch) | the finding in the entry-proxy images only (`jingle-staging/caddy:test`, `jingle-staging/edge:local`); the same package in any other image is not excused |
| Upstream fix | none usable: the fix exists only in `go-jose/v4`, a different module path that Caddy's dependency chain cannot use. Re-check before expiry. |
| Reachability | the code is compiled in through `caddytls → caddypki → smallstep`; ACME, PKI, the internal issuer and on-demand TLS are disabled in the staging Caddyfile, and unit tests prove each of them stays disabled. |

Proof that the gate cannot be bypassed by time or by scope (`apps/server/test/unit/image-scan-gate.test.ts`, 6 tests, deterministic, synthetic scan reports): a clean image passes; any unexcepted HIGH or CRITICAL, fixable or not, fails; the excepted finding passes only in the named image and before expiry; **an exception dated yesterday fails the gate**; another image, another package or another CVE fails; an incomplete exception, a stale database and a scan with no OS packages fail; the recorded file holds exactly one exception, with id, package, expiry 2027-01-25 and the two images.

## 3. EdgeFlow image: finding fixed by a derived image (owner-approved 2026-12-27)

One CVE affecting two packages of one source package (shadow), not two vulnerabilities:

| CVE | Package | Before | Fixed in | Severity | After |
|---|---|---|---|---|---|
| CVE-2026-150246 | `login`, `passwd` | 1:4.13+dfsg1-4ubuntu3.2 | 1:4.13+dfsg1-4ubuntu3.4 | HIGH | 1:4.13+dfsg1-4ubuntu3.4 (both), gone from the fresh scan |

Exploitability and reachability: local tooling in the Ubuntu base layer; no EdgeFlow code path uses it over the network.

How it was done (owner conditions 1-8 of the approval):
1. EdgeFlow is untouched: Compose service `edgeflow-base` builds the public repository at the unchanged pinned commit (`169b4c885787514b56558f54f8cdfb35b87f1933`, zero replicas, never run); `edgeflow` is `FROM base` plus one `RUN` layer.
2. The layer runs `apt-get upgrade` and the build **fails** unless `login` and `passwd` are at least `1:4.13+dfsg1-4ubuntu3.4` (checked with `dpkg --compare-versions`).
3. Auditable: the image carries `/etc/jingle-build-info` (the base commit, build date, versions of login, passwd, libc6, libc-bin); the scan job records the image id (this run: `sha256:70442fda…`). The upstream base is a commit, not a registry digest, because EdgeFlow publishes no image; it is rebuilt from that commit each time, and the tag is `…:169b4c8-hardened`, not a mutable `latest`.
4. Runtime behaviour: the derived image's user (`edgeflow:edgeflow`), entrypoint, exposed port 8080, health check and environment were compared with the base and are identical (checked with `docker image inspect` on both).
5. A fresh Trivy 0.77.0 scan of the derived image (database 2026-12-27) shows 0 CRITICAL and 0 HIGH; the CVE was neither suppressed nor excepted.
6. Regression: the full `staging-stack` CI job (build of every image, topology start, the staging verification checks as the job runs it) **passed** on the derived image, as did the unit test `staging-config.test.ts` (which now also asserts that the derived Dockerfile adds nothing but the upgrade).
7. No exception was added; the Caddy exception is unchanged and separate.

## 4. Authentication and authorization audit

Method: the existing suites were read and extended; negative tests were added in `apps/server/test/integration/phase9-security.test.ts` (real PostgreSQL and Valkey, real HTTP API). Existing coverage that was reviewed and relied on: `identity.test.ts`, `phase8.test.ts`, `gateway` tests, `phase9-lifecycle.test.ts`, browser specs.

| Requirement | Evidence | Result |
|---|---|---|
| Every registered-only endpoint refuses no-session, anonymous and guest callers (8 endpoints × 3 callers) | `phase9-security.test.ts` "authorization: who may call what" (Linux CI) | **PASS** |
| Logged-out, deletion-pending and database-expired sessions are refused, also when replayed with the old cookie and CSRF token, and with the session cache dropped | same file; `identity.test.ts` "refuses a registered session that expired or was revoked" | **PASS** |
| Client-sent `role`, `isStaff`, `permissions`, `accountStatus` have no effect, at registration and on profile update; no `admin_users` row is created | same file | **PASS** |
| Malformed, oversized and unknown-route requests answer without a stack, query, driver message or `node_modules` path | same file; `identity.test.ts` "no error reveals a stack, a query or a driver message" | **PASS** |
| Guest limits, session expiry, CSRF and Origin checks, cross-account references (another viewer's reference answers like an unknown one) | `identity.test.ts`, `app.test.ts`, `phase5-7` suites (existing, re-run in CI) | **PASS** |
| Staff permissions, step-up, audit events, founder rules (Admins cannot disable or demote the Super Admin, `staff.manage` is bootstrap-only, no Moderator role) | `phase8.test.ts` (existing, re-run in CI): "never lets an Admin disable the Super Admin, grant staff.manage…", "keeps privileged operations from ordinary staff who hold every permission that can be granted", "refuses every operation to staff who hold only the overview permission" | **PASS** (existing evidence, not new tests) |
| Gap | A new, separate cross-account negative matrix over every endpoint was not written; the existing tests cover the sensitive ones by reference semantics. | **Partial** |

## 5. WebSocket security

Existing gateway tests (Linux CI) cover: a handshake without a session or with a foreign Origin is refused, a revoked cookie cannot open a connection, a session revoked on another gateway closes the connection wherever it is (`session.revoked`), re-validation closes an expired session, rate limits per message type, and an Invisible user is indistinguishable from an offline one. **PASS** (existing). The performance run additionally opened 1,000 authenticated sockets across two gateways without error. Not tested here: oversized-frame fuzzing beyond the existing size-limit tests, and cross-user channel access by crafted frames (the gateway never lets a client name a channel; covered by design review only) — **Partial**.

## 6. PostgreSQL and Valkey security audit

| Check | Result | Evidence |
|---|---|---|
| Only the entry proxy publishes ports; the backend network is internal | **PASS** | `staging-config.test.ts` "publishes ports from the entry proxy only", "keeps the backend network internal…" (Linux CI) and the `staging-stack` topology job |
| Images pinned by digest, non-root where the image supports it, minimal capabilities, no secret in layers | **PASS** | `staging-config.test.ts`, rebuilt images |
| Least privilege of the application database role | **Partial**: asserted for the department tables (`upgrade-0016.test.ts`); a full privilege matrix over every table was not written in this batch | |
| Valkey is ephemeral and holds nothing that PostgreSQL does not own | **PASS** by the outage test below | |
| Valkey authentication / TLS inside the Compose network | **N/T**: the staging Valkey is on the internal network without TLS; that is the existing design, no change made. | |

## 7. Real Valkey outage injection (carry-forward from 9.2/9.3)

Method: the integration test `phase9-security.test.ts` > "Valkey outage injection" runs `docker stop` and `docker start` on the **real Valkey container** (name from `JINGLE_VALKEY_CONTAINER`, set in the CI integration step; without it the test is reported as skipped, never as passed). It always restarts the container, also on failure. Integration files run one after another, so nothing else is disturbed.

Sequence: seven accounts in different states (active, logged-out, expired in PostgreSQL, deletion-pending with presence and a matchmaking search left behind, already purged, due for purge) → stop Valkey → while it is down: replays of the logged-out, expired, deletion-pending and anonymous sessions are not served (never 200), a purged account cannot log in, the lifecycle reconciler either fails or reports failures and **changes no account**, a purge due during the outage is attempted from PostgreSQL → start Valkey → wait for it to answer → the same replays are still refused, a live account logs in again, the reconciler repairs the drift (presence lease and search of the deletion-pending account removed), a second run changes nothing, no ARIL ID was renumbered, the purge due during the outage completes **exactly once** (one `account.purged` event, credentials gone), presence is rebuilt on the next connection, and logs contain no ARIL ID or e-mail.

| Property | Result |
|---|---|
| No authorization bypass while Valkey is down | **PASS** (Linux CI, containerized, real stop/start) |
| No resurrection of deleted, purged or revoked state | **PASS** |
| PostgreSQL stays authoritative; recovery and reconciliation after restore | **PASS** |
| Duration of the Valkey-down window and the behaviour of the browser client during it | **N/T** (not part of this test) |

## 8. Secrets, HTTP, CORS, headers, proxy trust, rate limits

Covered by the existing suites and re-run in CI: no response echoes a password; logs never contain passwords, tokens, CSRF tokens or e-mail addresses; Origin and CSRF are required on state-changing requests; forged `Host` and `X-Forwarded-Proto` are ignored for the origin decision; the entry proxy has module, route, limit and security tests (CI job `staging-entry-proxy`: 0 failures); per-source rate limits. **PASS** (existing). Not re-audited line by line in this batch; **N/T**: a dedicated header-by-header review of the staging Caddyfile response headers beyond the existing tests.

## 9. CI enforcement

`staging-stack` builds all six images (the TURN image through its Compose profile) and scans each with the pinned scanner, then gates. A scanner failure on one image no longer hides the others. `dependency audit` gates at `moderate`. New CRITICAL or HIGH findings therefore fail CI unless they carry an unexpired, scoped, owner-approved exception.

## 10. Requirement summary

| Requirement | Status |
|---|---|
| 0 open CRITICAL | **PASS** (all six images) |
| 0 open HIGH except the single approved Caddy exception | **PASS** (all six images, in the CI scan) |
| Caddy exception unchanged, expiring, gate fails after expiry | **PASS** |
| ACME, PKI, internal issuer, on-demand TLS disabled | **PASS** (existing tests kept) |
| Authn/authz negative tests | **PASS** (new + existing), one gap noted |
| WebSocket audit | **PASS** (existing) with the gaps in section 5 |
| PostgreSQL and Valkey audit | **PASS** with the N/T row |
| Real Valkey outage test | **PASS** |
| Security regression tests in CI | **PASS** |

## 11. Not tested and not claimed

Real cloud staging, TLS and DNS at a real host, a provisioned TURN relay, the new coturn version under real relay traffic, backup and restore (RPO 15 min and RTO 4 h are **not testable** without backup infrastructure and are not marked tested), penetration testing by a third party, WebRTC media security on the Internet.
