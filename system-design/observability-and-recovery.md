# Observability, Failure Recovery and Disaster Recovery

> **Implementation status: this is a design document; what is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

This document defines how Jingle Mingle is monitored (metrics, logs, traces, alerts), how each component recovers from failure, and how the platform recovers from a disaster. It also ties operational telemetry to the read-only monitoring modules in the Admin Console.

## 2. Responsibilities

- Emit consistent, privacy-safe telemetry from every runtime role and from the client.
- Detect failures and degradation quickly, with actionable alerts.
- Define recovery behaviour for each failure mode.
- Define backup, restore and disaster-recovery procedures against RPO and RTO targets (OD-27).

## 3. Main Components

| Component | Responsibility |
|---|---|
| Metrics | Counters, gauges and histograms per role and module |
| Structured logs | Event logs with correlation IDs. Never chat text, passwords, tokens, SDP or ICE payloads. |
| Traces | Request and event traces across HTTP API, Realtime Gateway, modules and workers |
| Client telemetry | Anonymous call-quality and enhancement-tier statistics (OD-29) |
| Alerting | Threshold and anomaly alerts routed to on-call staff |
| Dashboards | Operations dashboards, plus aggregate views for the Admin Console monitoring modules |
| Reconciliation jobs | Detect and repair state drift (orphan calls, stale queue entries, leases of non-active accounts) |

### 3.1 Key metrics

| Area | Metrics |
|---|---|
| Matchmaking | Queue depth, time-to-match percentiles, relaxation rate, reservation conflict rate, achieved compared with target gender shares, cancellations |
| Calls | Reservations per minute, connect success rate, `connect_timeout` rate, active calls, duration distribution, end reasons |
| Media | ICE success, relay share, time to connect, round-trip time and loss percentiles, TURN bandwidth and utilization |
| Real-time | Connections, connect and disconnect rates, reconnects within grace, delivery latency, bus lag |
| Chat | Messages per minute, rate-limit rejections, acknowledgement latency |
| Presence | Live leases, online count, notification volume, suppressed duplicates |
| Safety | Reports by category, queue backlog, time to decision, sanctions applied, blocks per day |
| Security | Failed logins, registration attempts, signaling and chat authorization failures, rate-limit hits |
| Identity | Allocations per hour, remaining ARIL capacity per range ([identity-and-aril-id.md](identity-and-aril-id.md)) |
| Platform | Error rates, latency, saturation per role; outbox lag; job backlog |

## 4. Inputs and Outputs

- **Inputs:** telemetry from all roles and clients.
- **Outputs:** dashboards, alerts, admin aggregates, incident records.

## 5. Interactions with Other Components

- Every module emits metrics and logs.
- The Admin Console reads **aggregates** only ([admin-dashboard.md](admin-dashboard.md)).
- Reconciliation jobs run in Background Workers and correct state through module interfaces.

## 6. Data Flow

Runtime roles and clients send telemetry to the observability pipeline. From there it goes to storage, dashboards and alerts. Admin aggregates are derived from the same metrics. Correlation IDs flow from the client request, through the gateway and modules, to the events.

## 7. API / Event Boundaries

- Internal health and readiness endpoints per role.
- A client telemetry channel (anonymous, rate-limited, OD-29).

## 8. Authentication and Authorization

Operational telemetry is accessible to authorized operators only. Logs containing internal identifiers are access-controlled and their access is audited.

## 9. Security and Privacy Considerations

- **Privacy-safe logging:** no message text, credentials, tokens, reset links, signaling payloads or media. ARIL IDs may appear in server logs, which are internal and access-controlled, but never in client-visible output.
- Telemetry retention follows OD-20. Analytics privacy follows OD-29.
- Security anomaly alerts: authorization-failure spikes, credential-stuffing patterns, TURN usage anomalies.

## 10. Failure Handling

### 10.1 Failure-mode catalogue

| Failure | Detection | Recovery |
|---|---|---|
| HTTP API instance crash | Health checks | Restart; the load balancer removes the instance; requests are stateless |
| Realtime Gateway instance crash | Health checks, connection drop spike | Clients reconnect to other instances within the grace period; leases and registry entries expire by TTL |
| Background Worker crash | Lease expiry, backlog growth | Other workers claim the expired leases |
| Matchmaking stall | Queue depth up, matches down | Alert; restart workers; atomic reservation prevents corruption |
| Orphaned call (participant vanished) | Call timers swept by workers | End the call with `peer_disconnected`; return the remaining participant to `IDLE` |
| Ephemeral store failover with data loss | Epoch or reset marker change | Gateways send `session.resync`; clients re-fetch state, rejoin the queue with saved preferences, and active calls are treated as ended; notification suppression window ([presence-and-notifications.md](presence-and-notifications.md)) |
| Durable store primary failure | Health, replication lag | Fail over to the replica. Real-time features keep running on cached data, but writes (blocks, reports, registration) fail until recovery. Safety checks fail closed on cache misses. |
| Event Bus outage | Publish failures, lag | Outbox accumulates durably; deliveries resume on recovery; clients resync |
| TURN outage in a region | Relay failure rate, health | Clients get several TURN endpoints; traffic shifts to other regions; alert |
| Email provider outage | — | Not applicable in the initial release: there is no email provider (AD-25) |
| Outbox dispatcher lag | Outbox lag metric | Scale dispatchers; enforcement is also applied synchronously where critical (AD-16) |

### 10.2 Reconciliation jobs

- Participant state `RESERVED` or `IN_CALL` without a live call: reset to `IDLE`.
- Queue entries whose participant state is not `QUEUED`: remove.
- Presence leases or queue entries for accounts that are not `ACTIVE` or that are sanctioned: remove.
- Pending connection requests past expiry: expire.
- **Deletion and lifecycle drift (implemented in Phase 9.2, `roles/workers/lifecycle-reconciler.ts`, every 5 minutes):** for every `deletion_pending` account and every recently retired (`purged` or `expired`) identity, PostgreSQL is read again and then the presence lease, search, live call, pending requests, stale call hint and cached block set are removed. It never creates, restores or purges anything and never touches an `active` account; it is bounded, idempotent, safe with several instances, and fails closed when PostgreSQL cannot answer. Every retention, purge and reconciliation loop reports `jingle_lifecycle_job_*` metrics (runs by result, duration, items, backlog, last success).

### 10.3 Provisional objectives (OD-27, owner-approved 2026-12-23)

These are **objectives to validate in Phase 9, not measurements and not production guarantees.** OD-27 is **partially decided**: the targets below are approved; availability, time to match and call setup success have **no approved target** and none is inferred; validation is pending. Full record: [../docs/phase-9-od27-decision.md](../docs/phase-9-od27-decision.md).

| Metric | Approved target |
|---|---|
| API latency p50 | ≤ 100 ms |
| API latency p95 | ≤ 250 ms |
| API latency p99 | ≤ 500 ms |
| Realtime delivery latency p95 | ≤ 200 ms |
| Presence propagation | ≤ 2 seconds |
| Concurrent connected users | 1,000 |
| Sustained API throughput | 100 requests/second |
| Process recovery | 30–60 seconds |
| Outbox backlog drainage after recovery | ≤ 5 minutes |
| Recovery Point Objective (RPO) | ≤ 15 minutes |
| Recovery Time Objective (RTO) | ≤ 4 hours |
| Open critical security findings at acceptance | 0 |
| Open high security findings at acceptance | 0 |

Measurement definitions:

1. API percentiles are measured under a documented workload (request mix, data volume, duration, host).
2. Realtime delivery is measured at the server boundary, excluding client internet latency and WebRTC media latency.
3. Presence propagation is measured from the originating change to visibility for a subscriber.
4. The concurrent-user and throughput targets count only with a documented test configuration.
5. Process recovery is measured separately for the HTTP API, the Realtime Gateway and the Background Workers.
6. Outbox drainage is measured after the affected services recover.
7. RPO is the maximum acceptable loss of committed durable data.
8. RTO is the maximum acceptable time to restore service.
9. Security acceptance requires zero unresolved critical and high findings.

Approving RPO and RTO does not mean backup or disaster-recovery capability exists; the method and location are open under OD-42, and the hosting provider under OD-41.

## 11. Scalability Considerations

- Telemetry volume scales with traffic. High-volume metrics are sampled, and traces are sampled.
- Per-identity metrics are never used, because of cardinality and privacy. Aggregates only.

### 11.1 Disaster recovery

| Aspect | Design |
|---|---|
| Durable Store | Continuous backups with point-in-time recovery; periodic restore drills; backups encrypted and stored in a separate failure domain |
| Ephemeral State Store | Not backed up. Rebuilt from client resync by design. |
| Configuration and secrets | Versioned and backed up through secrets management and configuration history |
| Audit log | Backed up with integrity verification |
| Region loss | Launch: restore in another region from backups (RTO and RPO per OD-27). Later: multi-region active and standby per OD-30. |
| Runbooks | Failover, mass session revocation, key rotation, matchmaking pause (safety control), incident communication |

## 12. Architectural Decisions

AD-03, AD-14, AD-16. In addition:

- The ephemeral state is not backed up and is recovered through `session.resync`.
- Reconciliation jobs repair drift.
- Admin monitoring uses aggregates only.

## 13. Open Questions

OD-20 (telemetry retention), OD-27 (SLOs, RPO, RTO: partially decided on 2026-12-23, see section 10.3; availability, time-to-match and call-setup-success targets unspecified; validation pending), OD-28 (ephemeral durability), OD-29 (client telemetry and analytics), OD-30 (multi-region), OD-31 (tooling).

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.

**Audit note 2026-12-28 (Phase 9.10):** implemented and CI-verified: structured logs with correlation ids, the metrics set (including the Phase 9.9 outbox and store-reset gauges), health and readiness, recovery after Valkey reset and PostgreSQL outage, backup and restore tooling with a local restore drill. NOT done: a metrics collector, dashboards, alert delivery (OD-41), runtime backup metrics (OD-42), tested production RPO and RTO. Evidence: [docs/operations/phase9-9-observability-report.md](../docs/operations/phase9-9-observability-report.md) and [docs/acceptance/phase9-final-acceptance-matrix.md](../docs/acceptance/phase9-final-acceptance-matrix.md).
