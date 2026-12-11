# EdgeFlow: local HTTP API gateway (Phase 1, task 1.11)

EdgeFlow is the HTTP API gateway and load balancer (AD-26, [techstack.md](../../techstack.md) §5A). It carries **HTTP API traffic only**. It does not carry WebSocket, STUN, TURN or media, has no TLS, and is neither a message bus nor a security boundary.

## Source and pinning

- **Source:** the public repository `github.com/iamankoo/EdgeFlow`, commit `169b4c885787514b56558f54f8cdfb35b87f1933`. Jingle never modifies that repository; the Compose file builds from it read-only.
- **EdgeFlow's own test suite** runs inside its image build (its Dockerfile runs the tests). Per EdgeFlow's README, the build-time run without PostgreSQL and Redis passes 703 tests and skips 125.
- **Image identity:** built locally from the pinned commit, so there is no registry digest, and the image ID changes with each build. The base image is pinned: `ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391`. The build in CI ran EdgeFlow's suite: 828 tests, 100% passed (PostgreSQL- and Redis-dependent tests skip in that build).

## Configuration

[config.yaml](config.yaml) is version-controlled and holds **no secret**. A unit test (`apps/server/test/unit/edgeflow-config.test.ts`) asserts the mandatory settings:

| Setting | Value |
|---|---|
| Routing | `round_robin` |
| Connection counting | `never` (no per-request registry writes) |
| Reliability | on, default retryable methods (`GET`, `HEAD`, `OPTIONS`) |
| Circuit breaker | on |
| Response cache | **off** |
| Per-IP rate limiting | **off** (every client has the entry proxy's address) |
| Redis | **off** |
| Metrics | on, internal only |
| Health checks | `type: http` against `/readyz` |
| `admin.token_env` | `EDGEFLOW_ADMIN_TOKEN` (registry API needs a bearer token) |
| Bind | `127.0.0.1:8080`: no port beyond loopback |

## Registry database and credentials

- The registry lives in its **own database** (`edgeflow`), owned by its own least-privilege user (`edgeflow`), created by `infra/local/postgres-init`.
- The `edgeflow` user cannot connect to the Jingle databases (`REVOKE CONNECT … FROM PUBLIC`).
- The registry password and the admin token are random files in `.data/secrets` (`npm run dev:secrets`).
- The Compose entrypoint loads them into the environment variables EdgeFlow reads by name. No value is in Git, in the configuration or in logs.

## Registration tooling

`npm run edgeflow:registry -- <command>` ([tools/edgeflow-registry.mjs](../../tools/edgeflow-registry.mjs)):

- **Commands:** `register`, `drain` (sets `draining`: no new requests), `activate`, `deregister`, `prune` (removes unhealthy entries) and `list`.
- **Services:** only the HTTP API is registered, as service `api`. Background Workers and the Realtime Gateway are never registered.
- **Local routing:** `http://127.0.0.1:8080/proxy/api/<route>` reaches the API, with the `/proxy/api` prefix stripped. Caddy, the entry proxy, comes in Phases 9 and 10. Until then, local requests reach EdgeFlow directly on loopback.

## Not exposed

The EdgeFlow paths `/services`, `/metrics`, `/health` and `/echo` must never be public. Locally they are bound to loopback. The entry proxy blocks them once it exists (Phases 9 and 10).
