# Data lifecycle and retention audit (Phase 9, task 9.2)

Authority: [data-lifecycle.md](../../system-design/data-lifecycle.md) and OD-20 (decided 2026-12-22). No retention period was added or changed.

| Data class | Approved retention (OD-20) | Implementation | Test |
|---|---|---|---|
| Registered sessions, revoked or expired | 30 days after they ended | `sweepEndedSessions` every 10 minutes, `SESSION_RETENTION_S` default 2,592,000 | `phase9-lifecycle`: 30-day boundary, live sessions kept, idempotent; `config.test`: default |
| Guest and anonymous sessions | session lifetime (TTL) | anonymous: Valkey TTL only; guest: expiry sweep every 30 s, identity becomes `expired`, session and blocks deleted | `phase9-lifecycle`: guest tombstone, ARIL not reused, tombstone not deletable; anonymous key TTL |
| Resolved connection requests and events | 90 days after resolution; pending never | `requests.purgeResolved(90)` hourly | `phase8` |
| Reports and reviews | 1 year after resolution; open never | `moderation.purge_expired_moderation` hourly | `phase8` |
| Sanction history | 1 year after the sanction ends; active never | same function | `phase8` |
| Staff audit logs | 2 years; append-only except this mechanism | `administration.purge_expired_audit`; the trigger refuses earlier deletes | `phase8` |
| Dispatched and dead outbox events | 7 days; pending never | `purgeDispatched`, `purgeDead` every 10 minutes, `OUTBOX_RETENTION_S` default 604,800 | `outbox.test`; `config.test`: default |
| Aggregated metrics | 12 months | `aggregateMetrics.purgeExpired` hourly | `phase8` |
| Identity tombstones | permanent | no `DELETE` privilege for the application role; transition trigger forbids revival | `phase4`, `phase9-lifecycle` |
| Password reset tokens | not applicable (AD-25, reset disabled) | no table, column, key or route exists | `phase9-lifecycle`; `identity.spec` |
| Chat, signaling, media, recordings, call-quality history | never stored | no table or column for them; no such Valkey key | `phase9-lifecycle` (schema and key scan) |
| Operational logs | 30 days | **policy only**; no log shipper exists (OD-41/OD-42). Not claimed as enforced | none: provider dependent |
| Backups | 30 days | **policy only** ([backup-and-restore-policy.md](../backup-and-restore-policy.md)); no backup system exists (OD-42). The restore drill is 9.7 | none: provider dependent |

Account deletion (30-day recovery, purge, OD-19 handling of blocks, saved entries, reports and sanctions) was already implemented and tested (`phase4`, `phase8`); `phase9-lifecycle` adds the cross-module audit with an accelerated deadline.

## Reconciliation (new)

`apps/server/src/roles/workers/lifecycle-reconciler.ts`, run every 5 minutes by the Workers, in bounded keyset batches (100 accounts, 10 batches per run, resuming where the last run stopped). For every `deletion_pending` account, and every `purged` or `expired` identity retired in the last 3 days, it re-reads the account status and then removes: the presence lease, the search, any live call, pending requests, a stale call hint and the cached block set. It never creates, restores or purges anything and never touches an `active` account. If PostgreSQL cannot answer it throws before repairing anything; one failing account does not stop the others. Everything is idempotent, so two instances may overlap. Metrics: `jingle_lifecycle_job_runs_total{job,result}`, `_duration_seconds`, `_items_total{job,kind}`, `_last_success_timestamp_seconds`, `_backlog`, for every retention, purge and reconciliation job. Logs carry job names and counts only.
