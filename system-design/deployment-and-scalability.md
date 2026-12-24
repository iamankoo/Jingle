# Deployment and Scalability

> **Implementation status: Not implemented.** No hosting, product or deployment tooling is approved: a revised proposal in [../techstack.md](../techstack.md) awaits owner approval (OD-31). No deployment scripts or infrastructure exist.

## 1. Overview and Purpose

This document describes **deployment responsibilities** (which units are deployed, where state lives, and how environments are separated) and the **scalability strategy**, all in generic terms. It also lists the selection criteria the technology-stack execution must satisfy.

## 2. Responsibilities

- Define the deployable units and their scaling dimensions.
- Define environment separation.
- Define how capacity grows from launch scale to large scale without re-architecture (AD-01).
- Identify the bottlenecks and the cost drivers.

## 3. Main Components

### 3.1 Deployable units

```mermaid
flowchart TB
    subgraph EdgeLayer["Edge Gateway, two layers, AD-26"]
        CDN["Content delivery for static assets"]
        EG["Entry proxy: TLS, per-source limits, WebSocket routing"]
        AGW["HTTP API gateway: one instance, HTTP API only"]
    end
    subgraph AppLayer["Application"]
        API["HTTP API instances"]
        RTG["Realtime Gateway instances"]
        BW["Background Worker instances"]
        ADMAPI["Admin API surface"]
    end
    subgraph DataLayer["Data"]
        DS[("Durable Store: primary plus replica, backups")]
        ES[("Ephemeral State Store: highly available")]
        BUS[["Event Bus"]]
    end
    subgraph MediaLayer["Media"]
        TURN["STUN / TURN fleet, regional"]
    end
    subgraph External["External services"]
        MAIL["Email delivery: not in the initial release, AD-25"]
        OBS["Observability backend"]
        SEC["Secrets management"]
    end
    CDN --> EG
    EG -->|"HTTP API"| AGW
    AGW --> API
    AGW -.->|"registry"| DS
    EG -->|"WebSocket, bypasses API gateway"| RTG
    EG -->|"restricted route"| ADMAPI
    API --> DS
    API --> ES
    RTG --> ES
    RTG --> BUS
    BW --> DS
    BW --> ES
    BW --> BUS
    BW -.-> MAIL
    ADMAPI --> DS
```

| Unit | Scales on | Notes |
|---|---|---|
| Web Client and Admin Console static bundles | The content delivery layer | Separate origins (AD-20) |
| Edge Gateway: entry proxy | Requests and connections | TLS termination, certificate renewal, WebSocket routing to the Realtime Gateway, per-source rate and connection limits. Overwrites `X-Forwarded-For`. Blocks the API gateway's internal paths. Product open (OD-35) |
| Edge Gateway: HTTP API gateway | Request rate | **One instance from launch** (owner direction, AD-26; EdgeFlow per [../techstack.md](../techstack.md) §5A). HTTP API traffic only. Registry in its own database on the durable-store server. No public port. Single point of failure for HTTP API traffic, but not for live WebSocket sessions |
| HTTP API | Request rate | Stateless |
| Admin API surface | Low traffic | The same codebase deployed as a separate surface; network-restricted |
| Realtime Gateway | Concurrent connections | Long-lived connections need connection draining on deploys |
| Background Workers | Queue depth, outbox lag, job backlog | Lease-based work claiming |
| Durable Store | Write rate, storage | Primary with a replica; point-in-time recovery |
| Ephemeral State Store | Operations per second, memory | High availability; partitioning per OD-28 |
| Event Bus | Message rate | Delivery topics plus domain-event topics |
| STUN/TURN fleet | Relay bandwidth | Regional placement (OD-30); the dominant cost |

### 3.2 Environments

| Environment | Purpose | Rules |
|---|---|---|
| Development | Local and feature work | The online-count placeholder (100) is allowed. Synthetic data only. |
| Staging | Pre-release verification | Production-like configuration, no production data, placeholder disabled |
| Production | Live service | The placeholder flag is rejected at startup (AD-22). Admin surface network-restricted. |

Separate staging is recommended from launch (OD-30).

## 4. Inputs and Outputs

- **Inputs:** build artifacts (once technology is selected), configuration, secrets.
- **Outputs:** running services with health endpoints and telemetry.

## 5. Interactions with Other Components

- Every runtime role reports health and telemetry to the observability backend ([observability-and-recovery.md](observability-and-recovery.md)).
- Configuration changes reach running services through `config.changed` events ([admin-dashboard.md](admin-dashboard.md)).

## 6. Data Flow

Users reach the Edge Gateway (static assets through the content delivery layer). HTTP API traffic passes the entry proxy and then the HTTP API gateway. WebSocket traffic passes only the entry proxy and goes straight to the Realtime Gateway (AD-26). Media goes peer-to-peer or through the TURN fleet. Only the application roles access the data layer.

## 7. API / Event Boundaries

- Health and readiness endpoints for each role (internal only).
- Graceful-shutdown contract for the Realtime Gateway: stop accepting connections, send `session.resync` or a reconnect hint, then drain. The entry proxy must stop sending new connections to the instance first, because the HTTP API gateway is not on this path.
- HTTP API deploy contract with the API gateway:
  1. register the new instance;
  2. wait until it is routable;
  3. mark the old instance `draining`;
  4. wait for in-flight requests to finish;
  5. stop the old instance;
  6. deregister it.
  
  Registration uses the API gateway's registry API with the mandatory admin token, from deploy tooling only.
- The API gateway's registry, metrics, health and diagnostic endpoints (`/services`, `/metrics`, `/health`, `/echo` in EdgeFlow) are internal only. The entry proxy never forwards them.

## 8. Authentication and Authorization

- Infrastructure access is limited to authorized operators, with least-privilege credentials per role.
- Deployment pipelines use scoped credentials. Secrets come from secrets management at runtime.

## 9. Security and Privacy Considerations

- Network segmentation: the data layer is reachable only from the application layer. The admin surface is restricted. Only the entry proxy (and TURN) publish public ports. The API gateway and every runtime role are reachable only on private networks. The hops behind the entry proxy are plain HTTP, so they must never cross an untrusted network.
- Data residency and regional placement depend on OD-26.
- TURN servers refuse to relay into private ranges ([webrtc-and-media.md](webrtc-and-media.md)).

## 10. Failure Handling

- At least two instances per runtime role in production, across failure domains.
- Rolling deploys. Realtime Gateway deploys drain connections, and clients reconnect within the grace period, so calls survive because media is peer-to-peer.
- Data-layer failover is covered in [observability-and-recovery.md](observability-and-recovery.md).
- **Gap with the revised stack proposal (2026-12-11):** [../techstack.md](../techstack.md) section 3.2 proposes one VPS for the initial public deployment. That is a single point of failure: one instance per role, no durable-store replica, and no highly available ephemeral store. It does not meet the requirements above or the launch stage in §11.1. Those requirements are **unchanged**. Before launch the owner must either provision this shape or explicitly accept the reduced availability (OD-27, OD-30). Either way, a single-VPS deployment needs documented backups copied off-host, a tested restore, recovery steps, firewall rules, an update procedure, monitoring and resource limits.
- **HTTP API gateway (EdgeFlow, one instance):**
  - While it restarts or fails, all HTTP API calls fail. Live WebSocket sessions and media continue.
  - It is restarted automatically by the container runtime, and it is monitored and alerted.
  - Its circuit-breaker state is per process and is lost on restart.
  - If its registry database is unavailable, proxied requests get `503`.
  - Running several instances on one host would not provide host-level availability (OD-30).

## 11. Scalability Considerations

### 11.1 Growth path

| Stage | Shape |
|---|---|
| Launch | Modular monolith in three roles; one region; one durable primary with a replica; one highly available ephemeral store; TURN in the main user regions |
| Growth | Scale roles independently; partition the matchmaking queue by region bucket ([matchmaking.md](matchmaking.md)); add TURN regions; read replicas for read-heavy durable queries |
| Edge note | One HTTP API gateway instance from launch (AD-26). More instances only when HTTP API instances span more than one host, and only together with a redundant entry point (OD-30) |
| Large scale | Extract the Realtime Gateway, then Matchmaking, then Notifications/Presence into independent services along existing module boundaries; regional real-time cells; partitioned ephemeral store (OD-28) |

### 11.2 Bottlenecks and cost drivers

| Resource | Driver | Mitigation |
|---|---|---|
| TURN bandwidth | Relay share × call minutes × bitrate | Regional placement, adaptive bitrate, the OD-08 decision |
| WebSocket connections | Concurrent page sessions | Horizontal gateways, efficient heartbeats |
| Matchmaking evaluation | Queue size × candidate set size | Indexed, bounded candidate sets; region partitioning |
| Reservation contention | Popular-candidate collisions | Bounded retry with the next candidate; conflict metrics |
| Presence writes | Connections ÷ heartbeat interval | Tuned intervals; lease TTLs |
| Watcher fan-out | Watchers per user | Batched fan-out in workers |
| ARIL counter | Identity creation rate | Block reservation if needed ([identity-and-aril-id.md](identity-and-aril-id.md)) |
| HTTP API gateway CPU | HTTP API request rate | Measure at Jingle's load on the target host. Round robin, no connection counting and a routing snapshot keep registry load low |

### 11.3 Technology selection criteria (input to OD-31)

The stack chosen in the next execution must provide:

1. a durable store with transactions, uniqueness constraints, atomic counters and point-in-time recovery;
2. an ephemeral store with TTLs and **atomic multi-key conditional updates** (or a documented two-phase alternative, OD-28);
3. publish/subscribe with per-key ordering for delivery and domain events;
4. a WebSocket-capable runtime able to hold large numbers of concurrent connections;
5. a TURN implementation that supports time-limited shared-secret credentials and denial of private ranges;
6. browser support for WebRTC, GPU-accelerated frame processing (WebGL or equivalent) and track replacement;
7. a secrets-management facility and an observability pipeline (metrics, logs, traces);
8. no dependency on external AI APIs.

The revised proposal in [../techstack.md](../techstack.md) is checked against these criteria at gate G2:
- **Items 2 and 3** are met either by PostgreSQL alone or by Valkey, as compared in its section 6.3. The PostgreSQL-only approach uses transactions with row locks, an outbox ordered by sequence, and `LISTEN/NOTIFY` wake-ups. The choice is OD-28, at G3.
- **Item 1:** the proposal gives point-in-time recovery through continuous WAL archiving to encrypted off-host storage (its section 11.3). It has no replica initially (OD-30).
- **Item 7** is proposed in a reduced initial form: file-based secrets on the host, and self-hosted Prometheus and Alertmanager, with tracing added incrementally. The owner must accept that at G2.

## 12. Architectural Decisions

AD-01, AD-22, AD-26. In addition:

- Environment separation with a production guard for the placeholder.
- Connection draining for gateway deploys.
- The growth path follows module boundaries.

## 13. Open Questions

OD-08, OD-26, OD-27, OD-28, OD-30, OD-31, OD-35 (entry proxy), OD-37 (WebSocket support in the API gateway), OD-38 (API gateway maintenance). Whether the Admin API surface is routed through the API gateway or by a separate restricted entry-proxy route is not yet decided ([../edgeflow-integration-assessment.md](../edgeflow-integration-assessment.md) §10, Q-1).

## 14. Implementation Status

**Not implemented as a deployment.** Phase 9, task 9.1 (2026-12-23) added a reproducible **staging definition** in [../infra/staging/](../infra/staging/README.md): Caddy entry proxy, EdgeFlow, the three runtime roles, PostgreSQL, Valkey and a TURN profile on a private network. Its README states, element by element, what is implemented, locally tested, cloud-provisioned and still unverified. Nothing is provisioned in any cloud (OD-41, OD-42 open), and the two-instance launch shape of section 10 is not met by it.


## Production Valkey ACL requirements (Phases 4 and 5)

The application ACL user in production must allow the key group **`~social:*`** (block cache, Phase 4) together with `~presence:* ~session:* ~connection:* ~match:* ~call:* ~chat:* ~rate_limit:* ~notification:*`, the channel pattern `&bus:*`, and the `+@scripting` category (Phase 5 presence scripts). Dangerous commands (`KEYS`, `CONFIG`, `FLUSH*`, `DEBUG`) stay denied. The full list is in [valkey-design.md](../valkey-design.md). The WebSocket path `/ws` must be routed from the entry proxy to the Realtime Gateway pool without passing EdgeFlow (OD-35, Phase 9).
