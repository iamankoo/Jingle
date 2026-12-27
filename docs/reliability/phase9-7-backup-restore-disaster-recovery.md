# Phase 9.7: backup, restore and disaster recovery

**What this document is.** The backup and restore mechanism that now exists in the repository, how it was verified, what it does **not** prove, and the operator procedure. It is implementation evidence on disposable local containers with synthetic data. It is **not** a production backup, **not** a production RPO or RTO, and it chooses no provider, no storage location and no key service. Those are owner decisions and stay open:

- **OD-41** hosting provider: open.
- **OD-42** backup method and location: the *policy* is approved (daily, encrypted, outside the database provider's failure domain, 30 days, restricted access, restore test before launch); the *method and location* are not chosen. Nothing here configures a schedule or an external store.

Keep three things apart when reading the numbers: **implementation evidence** (the code does what it says, tested), **local drill measurements** (a laptop or a CI runner, one machine, Docker), and **production acceptance** (a real host, real storage, a real schedule). Only the first two exist.

## 1. What a backup is

| Item | Decision |
|---|---|
| Method | `pg_dump --format=custom` of the one database, run inside the PostgreSQL container, streamed to a file. Logical dump, so it is portable between hosts and PostgreSQL minor versions. |
| Included | Schemas `identity`, `profiles`, `social`, `moderation`, `administration`, `platform`, `jingle_migrations`: accounts, credentials (password hashes), sessions, ARIL rows and permanent tombstones, profiles, social graph, saved users and blocks, reports and moderation, staff audit log, outbox and consumed-event tables, migration history. |
| Excluded | Data of the `matching` schema (live searches and calls, DBD-57): its table definitions are in the dump, its rows are not. Valkey is never backed up. Roles and their passwords are never dumped (they belong to provisioning, `infra/*/postgres-init`). The **external ARIL ledger** is a separate file or store, not part of the dump (DBD-62). |
| Never present | Chat, signaling, call and media content: the application has no table for them; the verifier also checks the dump's contents list for such names. |
| Name and place | `jmb-<UTC time>-<8 hex>.jmb` (or `.jmb.enc`) plus `<name>.json`. The output directory is created `0700` and files `0600` (POSIX; Windows has no such modes and the check is skipped there). |
| Atomic | Written to `*.part`, `fsync`ed, then renamed. A crash leaves a `.part` file, never a half-written backup under the final name. |
| Metadata (`.json`) | backup id, UTC creation time, format, PostgreSQL server version, `pg_dump` version, database name, source-environment **label**, schema version (highest applied migration) and migration count, encrypted flag and cipher, file name, size, SHA-256 of the stored file, size and SHA-256 of the plaintext dump, aggregate row counts for restore validation, duration, tool version. **No host, user, password, key or connection string.** |

## 2. Verification (a backup is not good until it is verified)

`verifyBackup` is run by `backup verify` and again, unconditionally, at the start of every restore. It checks: file exists; metadata exists; size equals metadata; SHA-256 equals metadata; for an encrypted backup, authentication of the whole file with the key (a changed, truncated or wrongly keyed file is refused before any plaintext is written); the plaintext checksum; that `pg_restore --list` reads the table of contents **and** that a second full pass (`pg_restore --file=/dev/null`) reads every data block; that migration history is present; that no `matching` data and no chat/signaling/media-looking table is present; and, when the caller says what to expect, the environment label, database name and schema version.

A real defect found by the tests: `pg_restore --list` alone accepted a custom-format dump whose data had been cut off, because its table of contents is at the front. The full-read pass was added for that reason (test: "rejects a truncated file even when the metadata was rewritten to match it").

Tests (`backup-lib.test.mjs` and `backup.docker.itest.mjs`): flipped bit, truncation at several points, empty file, missing file, mismatching metadata, wrong key, missing key, encrypted-body tampering, other environment, other schema version, unsafe database names and labels.

## 3. Encryption (optional in the tool, required by the approved policy)

AES-256-GCM through Node's `crypto` (a standard, audited primitive; no custom cipher). The key is 32 random bytes in a base64 key file **supplied by the operator**: the tool never generates a key it keeps, never takes a key on the command line, never logs it, and never reuses an application password. The file layout is `magic | 12-byte random IV | ciphertext | 16-byte tag`; any change or truncation fails authentication. Plaintext of an encrypted backup is deleted as soon as the encrypted copy exists, and any temporary decrypted file used for verification or restore is deleted in `finally`. Keys used in tests are generated per run in a temporary directory and removed; `*.key` is git-ignored.

**Not decided here:** where the production key lives, who holds it, rotation, and what happens if it is lost (policy: key loss makes the backup unusable, so key custody is part of the restore test). That is OD-42 work.

## 4. Restore (never over anything that exists)

The restore tool is deliberately unable to touch a real database:

1. The backup is verified first (section 2).
2. The target container must carry the label `jingle.restore-target=disposable`, be a PostgreSQL image, and publish ports on loopback only.
3. The target database name must match `jingle_restore_<name>`; `jingle`, `jingle_test`, `edgeflow`, `postgres`, `template0`, `template1` and the source database name are refused.
4. The target database must **not exist**; it is created fresh. A restore never overwrites.
5. `pg_restore --exit-on-error --single-transaction`: either all of it applies or none; on failure the empty database is dropped.
6. The connection rules of provisioning are re-applied (`CONNECT` revoked from `PUBLIC`, granted to the application group roles); object ownership goes to `jingle_owner`.

Negative tests cover: protected and injected names, an unlabelled container (the real source container is one), a container that does not exist, an existing database, a corrupt backup (target untouched), and a container publishing beyond loopback.

## 5. Operator procedure after a loss (runbook; extends data-lifecycle.md §6.7)

Everything below is exercised end to end by `node tools/backup/dr-drill.mjs` on disposable containers.

1. **Stop all runtime roles.**
2. **Provision an empty PostgreSQL** with the roles of the provisioning script (infrastructure; not done by the backup tool).
3. **Verify and restore** the chosen backup into a new database (`restoreBackup`).
4. **ARIL high-water mark:** `npm run db:restore-aril` (needs the external ARIL ledger path, `RESTORE_BACKUP_ID`). It verifies the ledger's hash chain, the reserved range (10) and the reserved IDs, takes `H = max(restored counter, restored max user id, restored committed ceiling, ledger ceiling, 10)`, sets the counter and committed ceiling to `H`, writes the audit entry `aril.high_water_mark_restored`, and verifies the staff audit hash chain end to end. It stops with exit 1, changing nothing, when the ledger cannot be read or verified or the reservation check fails: no estimate is substituted. **This is the only step that makes "ARIL IDs are never reused" survive a restore, and it depends on the ledger being outside the backed-up failure domain (OD-42 open).**
5. **Revoke every session in the restored database** (drill step; see the hazard below). Users sign in again.
6. **`npm run db:migrate`** must apply nothing.
7. **Flush Valkey** (restart it empty). Caches, presence and queues are rebuilt (section 7).
8. **Start the Workers first**: the purge sweep re-purges accounts whose 30-day recovery period ended after the backup, and the outbox backlog is replayed (idempotent).
9. **Start the API and Gateway.** Check `/readyz`, then a real sign-in.
10. **Record** the incident: backup id, backup age, the lost interval, the audit entry. Decide, as owner, how people affected by the lost interval are told (OD-26/OD-27).

### What a restore from an OLD backup can undo (hazard, tested, not hidden)
| Event after the backup | Effect after restore | Mitigation |
|---|---|---|
| Account purged after the backup | Returns as `deletion_pending` with its original schedule; its 30-day window has already ended, so restoration by the person is refused and the sweep purges it again (drill: u7). | Run Workers; verified. |
| Deletion **request** made after the backup | **Undone**: the account is active. | Cannot be recovered from the backup. The runbook already requires telling affected people. **No external deletion ledger exists**; building one would be new architecture and is left to the owner (gap G-1). |
| Session revoked or logged out after the backup | Would be valid again. | Step 5 revokes all sessions (drill: u4). |
| Sanction, block or report made after the backup | Lost. A person sanctioned after the backup may be unsanctioned. | Lost interval is bounded by backup age; owner decision on re-application. |
| New registrations after the backup | Lost; their IDs are **not** reissued thanks to the ledger (drill: next id 1011 > highest issued 18). | Step 4. |
| Live calls and searches | Not restored (`matching` data excluded). Clients resync. | By design. |

## 6. Backup retention versus application retention

Application retention is unchanged (sessions 30 days after ending, resolved requests 90 days, reports/reviews 1 year after resolution, sanctions 1 year after end, staff audit 2 years, outbox 7 days, metrics 12 months, tombstones permanent). **Backup and log retention is 30 days, policy only**: no code deletes old backups, because nothing stores them yet. A person purged today can remain in a backup for up to 30 further days (documented in `docs/backup-and-restore-policy.md`). The restore tooling's job is to ensure such data does not return to *service*: purged accounts return only as `deletion_pending` and are purged again before anyone can restore them. Backup ageing, deletion enforcement and a "backup too old" alert **do not exist** (open, OD-42).

## 7. Valkey recovery policy
Valkey is never backed up and is expected to be empty after any restart. After it returns: sessions are revalidated from PostgreSQL (a revoked or logged-out session stays refused; verified in VK-2 and DR-1); the 30 s presence rebuild guard and the 30 s notification quiet window apply; subscriptions are re-established by the clients of the bus; queues and live matching restart empty and clients resync; the outbox is polled from PostgreSQL, so lost wake-ups only delay.

## 8. Backup security checks
Backups, metadata and keys are git-ignored (`backups/`, `*.jmb*`, `*.key`, `*.part`). CI uploads only reports and logs, and a final step fails if a backup archive, key or drill container remains. Output of the tools and the drill contains no credentials (checked by the metadata test: no `password`, `secret`, host, user or key text). Unsafe names are rejected before any command is built (database names are matched against `^[a-z0-9_]+$`, labels against a plain-label pattern; arguments go to `docker` as an argument vector, never through a shell).

## 9. Commands
```
node tools/backup/dr-drill.mjs               # the disaster-recovery drill (synthetic, disposable containers)
node tools/backup/dr-drill.mjs --combined    # the combined 9.6 + 9.7 drill
npm run test:backup                          # real pg_dump/pg_restore tests (needs the local PostgreSQL and Docker)
npx vitest run --project unit tools/backup/backup-lib.test.mjs
npm run db:restore-aril                      # runbook step 4, on a restored database, before any role starts
node tools/reliability/scenarios.mjs all     # the 9.6 failure-injection scenarios
```
Operator command line: `node tools/backup/backup.mjs create|verify|restore` (flags in the file header; `backup-lib.mjs` exports `createBackup`, `verifyBackup`, `restoreBackup`). It stores nothing anywhere by itself: where files go, how often it runs and who holds the key are OD-42, so no schedule or upload is shipped.

## 10. Remaining gaps (not claimed)
- **G-1** No external deletion ledger: a deletion request made inside the lost interval is undone (owner decision).
- **G-2** No backup schedule, ageing, deletion or "backup missing" alert; no external, off-site, access-controlled store; no key custody (OD-41, OD-42).
- **G-3** Production RPO/RTO unmeasured: **BLOCKED** (no provider, no real infrastructure).
- **G-4** Point-in-time recovery is not provided by a logical dump; the achievable RPO equals the interval between backups. The OD-27 objective of 15 minutes would need continuous archiving (WAL) or a provider feature: a method decision under OD-42.
- **G-5** The restore target in the drill is a container on the same machine; a restore from an external location over a network, DNS/TLS and orchestrator recovery are untested.
