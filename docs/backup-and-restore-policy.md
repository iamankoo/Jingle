# Backup and restore policy (OD-42)

**Status of each statement:** *Approved* = the owner decided it on 2026-12-22. *Not configured* = nothing exists yet. This document describes a **policy**. **No backup is configured, no backup has been tested, and no restore drill has run.** Do not tell anyone the platform is backed up.

## Approved policy (owner, 2026-12-22)

| Requirement | Approved | Operationally in place |
|---|---|---|
| PostgreSQL is backed up **daily** | Yes | **No** |
| Backups are **encrypted** | Yes | **No** |
| Storage is **outside the primary database provider's failure domain** | Yes | **No** (no provider chosen) |
| Retention is **30 days** | Yes | **No** |
| Access is limited to **designated administrators** | Yes | **No** |
| A **restore test** passes before public launch | Yes | **No test has run** |
| Restore tests repeat **periodically** after launch | Yes | **No** |
| **RPO and RTO** are defined once the provider and its capabilities are known | Yes (deferred by the owner) | **Not defined** |
| **Valkey is not backed up** as durable data | Yes | Nothing in the code backs it up |

The owner has not chosen a hosting or backup provider, and nothing was bought or selected. Deployment of this policy depends on provider choice, capability and cost review (OD-41).

## What is backed up, and what is not

- **Backed up:** the PostgreSQL schemas `identity`, `profiles`, `social`, `moderation`, `administration` and `platform`. **Not backed up:** Valkey (sessions, queues, presence, counters, chat counters). It holds no durable truth: after a restore it is flushed and the clients resync.
- **Live matching state:** the `matching` schema holds only live searches and calls. A logical dump can leave it out; a provider snapshot cannot. If the chosen method is a snapshot, live matching rows stay in the snapshot until it expires (30 days). Decide that when the method is chosen.
- **The external ARIL ledger** is not a database backup; it is an append-only file or store kept outside the database so that a restore never reissues an identity number. Its location is still open and **must be chosen before the first production account** (see [data-lifecycle.md section 6.7](../system-design/data-lifecycle.md#67-backup-and-restoration)). It must keep `reserved_through = 10`.

## How purged personal data leaves the backups

A purge removes a person's data from the live database at once (30 days after a deletion request). **A backup taken before the purge still holds that data until it expires**: at most **30 days** after the purge, because backups are kept 30 days. So a person's data can remain in a backup for up to **30 + 30 days** after they asked for deletion (30 days of recovery period, then up to 30 days in backups). This is a property of the 30-day retention, not a defect, and it is the figure to give counsel (OD-26). Rules that keep it true:

1. Backups are never kept longer than 30 days, and no copy is made outside the expiry schedule.
2. **A restore must be followed by the purge sweep** (restore step 5 in [data-lifecycle.md](../system-design/data-lifecycle.md)), so accounts purged after the restore point are purged again. Reports and blocks follow the same rule (OD-19: blocks deleted, the reporter anonymized, retention per OD-20).
3. A deletion request made after the restore point is lost by the restore; the user must be told (owner decision, OD-26/OD-27).
4. Nothing may copy a backup to a laptop or to an unmanaged store.

## Encryption, access and verification (requirements for the chosen method)

- **Encryption:** encrypted before it leaves the database host or by the provider with customer-held or provider-managed keys; the key is not stored in the same place as the backup. Key loss makes the backup unusable, so the key custody is part of the restore test.
- **Access:** named designated administrators only (the owner names them); every access is recorded by the storage or by the operator's log; no shared account.
- **Verification:** each daily backup records its size and checksum; a failed or missing backup raises an alert (Phase 9 monitoring); the restore test below is the only proof that a backup is usable.

## Restore test (required before public launch)

On a **separate, empty** database (never over the live one):

1. Restore the newest backup. 2. Run the ARIL high-water-mark steps and the reservation check. 3. Flush Valkey. 4. Run `npm run db:migrate` (nothing should apply) and the purge sweep. 5. Start the runtime roles against it and run the integration suite against the restored copy. 6. Check that a person purged after the backup stays purged. 7. Record the date, the backup used, the elapsed time (this becomes the first measured RTO) and the amount of data lost (the first measured RPO), with the result.

Repeat on a schedule the owner sets after launch (suggested: at least every quarter and after any change of provider, key or method).

## Not decided

The provider and storage (OD-41), the backup method and location (OD-42), the ARIL ledger location, the snapshot-or-dump choice, who the designated administrators are.

RPO and RTO were provisionally approved under OD-27 on 2026-12-23 ([phase-9-od27-decision.md](phase-9-od27-decision.md)). Approval is not capability:

| Item | Status |
|---|---|
| RPO objective (≤ 15 minutes) | Provisionally approved 2026-12-23 |
| RTO objective (≤ 4 hours) | Provisionally approved 2026-12-23 |
| Hosting provider | Open (OD-41) |
| Backup method and location | Open (OD-42) |
| Actual backup capability | Not implemented, not verified |
| Restore drill | Pending (Phase 9, task 9.7) |
| RPO/RTO achievement | Not yet demonstrated |
