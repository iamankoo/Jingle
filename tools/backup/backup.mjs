#!/usr/bin/env node
/**
 * Operator command line for the provider-neutral PostgreSQL backup (Phase 9.7). It prints ids, paths, sizes and check results,
 * never a key, a password or a connection string.
 *
 *   node tools/backup/backup.mjs create  --container <name> --database <db> --out <dir> --label <environment> [--key-file <file>]
 *   node tools/backup/backup.mjs verify  --file <backup> --container <any postgres container with pg_restore> [--key-file <file>]
 *   node tools/backup/backup.mjs restore --file <backup> --container <DISPOSABLE target> --database jingle_restore_<name> [--key-file <file>]
 *
 * `restore` refuses every target that is not labelled `jingle.restore-target=disposable` (see docs/reliability/
 * phase9-7-backup-restore-disaster-recovery.md). Where backups are stored, how often, and who holds the key are OD-42.
 */
import { BackupError, createBackup, restoreBackup, verifyBackup } from './backup-lib.mjs';

const [command, ...rest] = process.argv.slice(2);
const flags = {};
for (let i = 0; i < rest.length; i += 2) {
  if (!rest[i]?.startsWith('--') || rest[i + 1] === undefined) {
    console.error(`unexpected argument: ${rest[i]}`);
    process.exit(2);
  }
  flags[rest[i].slice(2)] = rest[i + 1];
}
const need = (...names) => {
  const missing = names.filter((n) => !flags[n]);
  if (missing.length) {
    console.error(`missing: ${missing.map((n) => `--${n}`).join(' ')}`);
    process.exit(2);
  }
};

try {
  if (command === 'create') {
    need('container', 'database', 'out', 'label');
    const r = await createBackup({
      container: flags.container,
      database: flags.database,
      outDir: flags.out,
      environmentLabel: flags.label,
      keyFile: flags['key-file'],
    });
    const { meta } = r;
    console.log(
      JSON.stringify({
        created: meta.backupId,
        file: r.path,
        sizeBytes: meta.sizeBytes,
        sha256: meta.sha256,
        encrypted: meta.encrypted,
        schemaVersion: meta.schemaVersion,
      }),
    );
  } else if (command === 'verify') {
    need('file', 'container');
    const { report } = await verifyBackup({ path: flags.file, container: flags.container, keyFile: flags['key-file'] });
    console.log(JSON.stringify(report));
  } else if (command === 'restore') {
    need('file', 'container', 'database');
    const r = await restoreBackup({
      path: flags.file,
      keyFile: flags['key-file'],
      target: { container: flags.container, database: flags.database },
    });
    console.log(
      JSON.stringify({
        restored: r.meta.backupId,
        database: r.database,
        verifySeconds: r.verifySeconds,
        restoreSeconds: r.restoreSeconds,
        next: 'run npm run db:restore-aril, revoke sessions, migrate check, flush Valkey, start Workers',
      }),
    );
  } else {
    console.error('usage: backup.mjs create|verify|restore (see the header of this file)');
    process.exit(2);
  }
} catch (error) {
  console.error(error instanceof BackupError ? error.message : `backup tool failed: ${error?.name ?? 'Error'}`);
  process.exit(1);
}
