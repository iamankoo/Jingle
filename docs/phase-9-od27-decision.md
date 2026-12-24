# OD-27 decision record: provisional performance, recovery and security objectives for Phase 9

| Item | Value |
|---|---|
| Decision ID | OD-27 (Availability, latency and recovery targets), see [system-design/open-decisions.md](../system-design/open-decisions.md) |
| Decision date | 2026-12-23 |
| Decision owner | Product Owner / Founder |
| Status | **Partially decided.** Provisional targets approved; availability, time-to-match and call-setup-success targets remain unspecified; validation pending |
| Applicable phase | Phase 9, tasks 9.5, 9.6, 9.7 and the security acceptance criterion ([Phases.md](../Phases.md)) |
| Implementation | None. This record is documentation only |

## 1. What is approved

These are **objectives to validate in Phase 9**. They are not measurements, not claims about how the system performs today, and not production guarantees.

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

## 2. Measurement conditions

1. **API latency (p50, p95, p99)** is measured under a documented workload: request mix, session cookies, data volume, duration and host.
2. **Realtime delivery latency** is measured at the server boundary (event accepted by the Realtime Gateway until it is written to the recipient's connection). It excludes the client's internet latency and WebRTC media latency.
3. **Presence propagation** is measured from the originating change (connect, disconnect, Invisible switch) until it is visible to an eligible subscriber.
4. **Concurrent users and throughput** (1,000 users; 100 requests/second) count only with a documented test configuration: infrastructure, instance counts, duration, error rate and resource utilization.
5. **Process recovery (30–60 seconds)** is measured separately for the HTTP API, the Realtime Gateway and the Background Workers, from the failure to the process serving traffic or work again.
6. **Outbox drainage (≤ 5 minutes)** is measured from the moment the affected services have recovered until the backlog is empty.
7. **RPO (≤ 15 minutes)** is the maximum acceptable loss of committed durable data.
8. **RTO (≤ 4 hours)** is the maximum acceptable time to restore service.
9. **Security acceptance** requires zero unresolved critical and zero unresolved high findings.

## 3. Explicitly unspecified

The original OD-27 question also asks for the following. **The owner approved no numerical target for any of them.** None is inferred from the targets above, and none may be invented.

- **Service availability:** unspecified.
- **Time to match:** unspecified.
- **Call setup success rate:** unspecified.

OD-27 is therefore **not closed**.

## 4. Dependencies and limitations

- Approving RPO and RTO as objectives does **not** mean backups, a restore procedure or disaster-recovery capability exist. None is built. The policy is in [backup-and-restore-policy.md](backup-and-restore-policy.md) (OD-42), and nothing is deployed.
- **OD-42** (backup method and location, including the external ARIL ledger) stays open and blocks the disaster-recovery drill (task 9.7).
- **OD-41** (hosting providers) stays open and blocks the staging environment.
- **OD-28** (ephemeral-state durability under failover) and **OD-38** (EdgeFlow maintenance owner) remain related dependencies and keep their existing status.
- No measured result exists. No objective may be described as achieved without recorded test evidence.

## 5. Validation and deviation rules

- Phase 9 acceptance criterion: performance meets the OD-27 targets, or the owner approves each deviation ([Phases.md](../Phases.md) Phase 9, section E).
- Every validation records the workload, infrastructure, duration, percentiles, throughput, errors and resource utilization, so a result can be repeated.
- A missed target is reported with its measurement. It is not silently relaxed, and a target changes only by a new owner decision recorded in OD-27.
- The unspecified objectives in section 3 may be measured and reported for information, but they are not acceptance criteria until the owner sets them.
- Numbers from the development host are not capacity claims. Acceptance numbers come from the staging environment.

## 6. Approval record

On 2026-12-23 the owner approved this decision record exactly as drafted. This file records that approval. It records no measured result and no infrastructure capability, and the decisions listed in section 4 remain outstanding.

See also: [system-design/observability-and-recovery.md](../system-design/observability-and-recovery.md) (section 10.3), [pre-launch-gates.md](pre-launch-gates.md) (gate G-6).
