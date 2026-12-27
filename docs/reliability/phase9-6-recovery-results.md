# Phase 9.6 and 9.7 recovery results

Evidence source: GitHub Actions workflow `recovery` (run 52140440691, Linux runner, head `7d142fc`), reports kept as the artifact `recovery-reports` (no backup archive or key is ever uploaded). Local Windows/Docker Desktop timings are not used as evidence. Everything is a **local mechanism measurement on one runner with synthetic data**. In particular, process restart times are the harness restarting a process at once: no orchestrator, scheduler, health-check interval, DNS or human detection time is included, so none of it is production recovery time.

## 1. Failure scenarios (9.6)
| Scenario | Method | Result | Recovery time (CI) | Status |
|---|---|---|---|---|
| PG-1 PostgreSQL down at API start | start roles with PostgreSQL stopped | process stays up, `/livez` 200, `/readyz` 503 naming postgresql, ready by itself when PostgreSQL returns | 0 s after accepting connections | PASS |
| PG-2 PostgreSQL stops while running | `docker stop`, then start | readiness 503 in 0.2 s; writes 503; same processes ready 0 s after PostgreSQL accepts connections (0.3 s start); logged-out and deleted sessions still refused; data intact | first real request 0 s after | PASS |
| PG-3 PostgreSQL restart | `docker restart` | pool reconnects; idempotent write retried, one row | first write 1 s after command | PASS |
| PG-4 PostgreSQL black hole | `docker pause` | request fails in 6 s with 503; readiness 503 (needed the new 2 s probe timeout); recovers | ready 0 s after unpause | PASS |
| VK-1 Valkey down at start | start roles without Valkey | stays up, not ready, ready without restart | 0 s | PASS |
| VK-2 Valkey stops and returns empty | `docker stop` / `start` while running | fail-closed during outage; revoked session never accepted; live session rebuilt from PostgreSQL; resubscription works; exactly one notification after the window | API ready 0.4 s | PASS (see finding F-2) |
| API-1 API SIGKILL | kill, restart | kill-to-exit 10 ms; restart to ready 0.6 s; first real request 0.6 s | 0.6 s (harness-immediate) | PASS |
| GW-1 Gateway SIGKILL during a call | kill, restart | both clients reconnect in 0.5 s; call still `in_call`; partner receives `call.ended` and the Recent entry | 0.5 s | PASS |
| WK-1 Workers SIGKILL mid drain | 380 events, kill, restart | 380 produced = 380 dispatched, 0 dead, 0 double effects | drained 48.7 s after restart (limit 5 min) | PASS |
| WK-2 two Worker instances | both drain one backlog | each event handled once | n/a | PASS |
| OB-1 Valkey stops while outbox drains | stop Valkey mid drain | none lost, none dead, retried; drains after recovery | 16.4 s after Valkey start | PASS |
| SD-1 graceful SIGTERM of each role | SIGTERM | exit 0 within grace; readiness `draining`; no event half-handled | API 3 s, Gateway 0 s, Workers 0 s | PASS |
| SD-2 Workers SIGTERM during drain | SIGTERM, restart | stops after current batch; rest finished next start | exit 0.1 s | PASS |
| DR-2 combined (see section 2) | PostgreSQL stop + Valkey restart + role kill + loss of DB + restore | all 33 checks | 5.7 s from disaster to first critical request (local, excludes provisioning a real host) | PASS |

Forced termination (SIGKILL) and graceful termination (SIGTERM) are both measured above (API-1, GW-1, WK-1 versus SD-1, SD-2). On Windows SIGTERM does not exist, so SD-1 and SD-2 are reported as SKIPPED locally and run on Linux only.

**Not tested, not claimed:** TURN outage (no relay is provisioned; the server only issues credentials), EdgeFlow upstream-unavailable behaviour in the staging stack, DNS failure, orchestrator restart and detection time, network partitions between hosts. The TURN and EdgeFlow items need the staging environment (OD-41).

## 2. Backup, restore and drills (9.7)
| Test | Method | Result | Duration (CI) | Status |
|---|---|---|---|---|
| Backup creation | `pg_dump -Fc`, atomic, 0600, metadata | no `.part` left; metadata complete; no secrets | backup 0.4 s | PASS |
| Integrity and corruption | flipped bit, truncation (also with rewritten metadata), empty, missing, edited metadata | all rejected (the consistent-truncation case found a real gap, fixed) | 0.1 s verify | PASS |
| Encryption | AES-256-GCM: round trip, wrong key, no key, bit flip, truncation | all authenticated or rejected | n/a | PASS |
| Restore safety | protected names, injected names, unlabelled container, existing database, corrupt backup, non-loopback port | all refused, target untouched | n/a | PASS |
| Restore correctness | plain and encrypted into a new database | row counts equal the backup; no `matching` rows; PUBLIC cannot connect | 0.6 s | PASS |
| DR drill DR-1 | encrypted backup, loss of the DB container, replacement, restore, ARIL, revoke, migrate check, roles, invariants | 29/29 checks | 5.3 s disaster to first critical request; backup age at failure 118 s | PASS |
| Combined drill DR-2 | pending outbox backlog at backup, PostgreSQL down with roles running (readiness 0.5 s), Valkey restart, role kill, restore | 33/33 checks | 5.7 s; backup age 62 s | PASS |
| Lifecycle and tombstones | purged account stays a tombstone with its ARIL id; ARIL high-water mark above everything issued (next id 1011 above 18); account purged after the backup returns `deletion_pending` and is purged again; revoked sessions refused; no chat/call/media tables; matching rows not restored; audit chain of 7 entries verifies; outbox replays without duplicates | all hold | n/a | PASS |

## 3. RPO and RTO
| Objective | Target (provisional, OD-27) | Local result | Real staging result | Status |
|---|---|---|---|---|
| RPO | at most 15 min of committed data | A logical dump is a point in time, so loss equals the age of the last backup: 62 s and 118 s in the drills (the backups were taken by hand moments earlier). The application can restore to the backup point; it cannot restore to the minute of failure. | none | **BLOCKED**: no schedule, no provider, no WAL archiving. 15 min needs a method decision (OD-42). |
| RTO | at most 4 h | 5.3 s and 5.7 s from loss of the database container to a working sign-in on the replacement. Includes: container start, verify, restore, ARIL step, session revocation, migrate check, roles ready, first request. Excludes: detecting the incident, deciding, provisioning a real host, fetching the backup from external storage, DNS/TLS, orchestration. | none | **BLOCKED** for production. The local figure shows the mechanism is fast; it is not an RTO. |
| Process recovery | 30–60 s | 0.5 to 0.6 s harness restart; API 3 s graceful stop | none | Mechanism verified, orchestrator not included |
| Outbox drain | 5 min | 48.7 s for 380 events after a worker kill; 16.4 s after a Valkey outage | none | PASS locally on CI runner |

## 4. Findings from this batch
- **F-1 (fixed, root cause of the J13 flake):** when a user's presence vanished, the Workers ended the call as the neutral `ended`, which issues no Recent Users entry, while the page-gone handler in the Gateway ended it as `left`, which does. Which one ran first decided whether the partner got the entry. J13 failed in the full suite on the merge commit of PR #12 and in 4 of 30 repeated runs on this branch before the fix, and passed 30 of 30 after (run 52140473828). The change is in `endCallsOfGoneUsers` (`apps/server/src/modules/call-orchestrator/service.ts`): a vanished user now ends the call as `left` by that user. This is a small behaviour change: the partner of a user who vanishes from an active call now gets `peer_left` and a Recent entry instead of the neutral end. It does not apply to calls that never became active or to enforcement endings.
- **F-2 (open, small):** the notification quiet window after a Valkey reset opens when the reset is detected (Gateway every 5 s, Workers every 10 s), not at the reset. A presence change inside that lag can announce. Not changed; recorded for the owner.
- **F-3 (fixed):** `/readyz` could hang on a black-holed dependency; probes now time out in 2 s.
- **F-4 (fixed):** the dump verifier accepted a truncated custom-format dump when its metadata had been rewritten to match; verification now reads every data block.
- **F-5 (open):** a dead outbox event keeps blocking its aggregate; no automatic unblock exists.

## 5. Not done
Backup scheduling, ageing, deletion, off-site storage, key custody, restore from an external location, production RPO/RTO, TURN and EdgeFlow-upstream outage tests, DNS/TLS, cloud orchestration recovery, an external deletion ledger. OD-41 and OD-42 stay open.
