/**
 * Phase 9.7 PostgreSQL backup, verification and restore. Provider-neutral: it needs only a PostgreSQL that `docker exec` can reach
 * (the disposable test containers) and, optionally, a key file. NOTHING here chooses a provider, a storage location or a key
 * service (OD-41, OD-42 are open); it proves the mechanism with synthetic data only.
 *
 *  - Method: `pg_dump --format=custom` (the tool's own, compressed, checksummed-per-block, selectively restorable format) of one
 *    database, with the data of the `matching` schema left out (live state only, DBD-57). Roles are NOT dumped: role passwords
 *    belong to infrastructure provisioning, never to a backup file.
 *  - Atomic: written to `<name>.part`, fsync'd, then renamed. Mode 0600 (directory 0700) where the platform supports it.
 *  - Metadata: `<id>.jmb.json` holds ids, UTC time, versions, sizes, SHA-256 of the stored and of the plaintext file, the schema
 *    (migration) version, aggregate row counts used for restore validation, and a source LABEL. No host, user, password or key.
 *  - Encryption (optional): AES-256-GCM with a 32-byte key from a key file the caller supplies, an unrelated random IV per
 *    backup, the authentication tag at the end of the file: any change to the file is detected before anything is restored.
 *  - Restore: refuses anything but a disposable target (label `jingle.restore-target=disposable`, loopback-only ports, database
 *    name `jingle_restore_*`, database must not exist), verifies the backup first, and never overwrites.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const TOOL_VERSION = 'jingle-backup/1';
const MAGIC = Buffer.from('JMBK1\0');
const IV_LEN = 12;
const TAG_LEN = 16;
const EXCLUDED_DATA = ['matching.*']; // live searches and calls: never part of a logical backup (DBD-57)

export class BackupError extends Error {
  name = 'BackupError';
}
const fail = (message) => {
  throw new BackupError(message);
};

const docker = (args, options = {}) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
const psql = (container, user, db, query) => docker(['exec', container, 'psql', '-U', user, '-d', db, '-tAc', query]);

export function inspectContainer(container) {
  try {
    return JSON.parse(docker(['inspect', container, '--format', '{{json .}}']));
  } catch {
    return fail(`container ${container} was not found`);
  }
}

// ---------------------------------------------------------------- keys and hashing
export function readKey(keyFile) {
  const raw = readFileSync(keyFile, 'utf8').trim();
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) fail('the key file must hold 32 random bytes, base64 encoded');
  return key;
}
export function generateKeyFile(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${randomBytes(32).toString('base64')}\n`, { mode: 0o600 });
  return path;
}
export async function sha256File(path, start = 0, end = undefined) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path, { start, ...(end === undefined ? {} : { end }) }), async function* (source) {
    for await (const chunk of source) hash.update(chunk);
    yield* [];
  });
  return hash.digest('hex');
}

// ---------------------------------------------------------------- encryption (AES-256-GCM, authenticated)
export async function encryptFile(plainPath, outPath, key) {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const out = createWriteStream(outPath, { mode: 0o600 });
  out.write(Buffer.concat([MAGIC, iv]));
  await pipeline(createReadStream(plainPath), cipher, out, { end: false });
  out.end(cipher.getAuthTag());
  await new Promise((resolveStream, reject) => out.once('finish', resolveStream).once('error', reject));
}
/** Decrypts to `outPath`; throws when the authentication tag does not match (a changed or truncated file). */
export async function decryptFile(encPath, outPath, key) {
  const size = statSync(encPath).size;
  if (size < MAGIC.length + IV_LEN + TAG_LEN) fail('the encrypted backup is truncated');
  const fd = openSync(encPath, 'r');
  const head = Buffer.alloc(MAGIC.length + IV_LEN);
  const tag = Buffer.alloc(TAG_LEN);
  try {
    execFileRead(fd, head, 0);
    execFileRead(fd, tag, size - TAG_LEN);
  } finally {
    closeSync(fd);
  }
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) fail('this is not an encrypted Jingle backup');
  const decipher = createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length));
  decipher.setAuthTag(tag);
  try {
    await pipeline(
      createReadStream(encPath, { start: head.length, end: size - TAG_LEN - 1 }),
      decipher,
      createWriteStream(outPath, { mode: 0o600 }),
    );
  } catch {
    rmSync(outPath, { force: true });
    fail('the backup failed authentication: it was changed, truncated or the key is wrong');
  }
}
import { readSync } from 'node:fs';
function execFileRead(fd, buffer, position) {
  const n = readSync(fd, buffer, 0, buffer.length, position);
  if (n !== buffer.length) fail('the backup file is truncated');
}

// ---------------------------------------------------------------- create
/**
 * @param {{container: string, user?: string, database: string, outDir: string, keyFile?: string, environmentLabel: string,
 *   now?: () => Date}} o
 */
export async function createBackup(o) {
  const { container, database, outDir, environmentLabel } = o;
  const user = o.user ?? 'postgres';
  if (!/^[a-z0-9_]{1,40}$/.test(database)) fail('invalid database name');
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(environmentLabel)) fail('the environment label must be a short plain label');
  const info = inspectContainer(container);
  if (!info.State?.Running) fail(`${container} is not running`);
  const started = Date.now();
  const createdAt = (o.now ?? (() => new Date()))();
  const id = `jmb-${createdAt.toISOString().replace(/[-:]/g, '').replace(/\..*/, 'Z')}-${randomBytes(4).toString('hex')}`;
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(outDir, 0o700);
  } catch {
    /* not supported on this platform */
  }
  const base = join(resolve(outDir), id);
  const dump = `${base}.dump.part`;
  const finalPath = `${base}.jmb${o.keyFile ? '.enc' : ''}`;

  const serverVersion = psql(container, user, database, 'SHOW server_version');
  const schema = psql(
    container,
    user,
    database,
    "SELECT coalesce(max(version), 0) || ':' || count(*) FROM jingle_migrations.applied",
  );
  const [schemaVersion, migrationCount] = schema.split(':').map(Number);
  const counts = JSON.parse(
    psql(
      container,
      user,
      database,
      `SELECT json_build_object(
         'identity.users', (SELECT count(*) FROM identity.users),
         'identity.users.purged', (SELECT count(*) FROM identity.users WHERE account_status = 'purged'),
         'identity.credentials', (SELECT count(*) FROM identity.credentials),
         'profiles.user_profiles', (SELECT count(*) FROM profiles.user_profiles),
         'social.saved_users', (SELECT count(*) FROM social.saved_users),
         'social.blocked_users', (SELECT count(*) FROM social.blocked_users),
         'moderation.user_reports', (SELECT count(*) FROM moderation.user_reports),
         'administration.admin_audit_logs', (SELECT count(*) FROM administration.admin_audit_logs),
         'platform.outbox_events', (SELECT count(*) FROM platform.outbox_events),
         'platform.outbox_events.pending', (SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'),
         'max_aril_user_id', (SELECT coalesce(max(user_id), 0) FROM identity.users),
         'last_committed_transaction_at', (SELECT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       )`,
    ),
  );
  const toolVersion = docker(['exec', container, 'pg_dump', '--version']);

  // pg_dump runs INSIDE the database container; its stdout is streamed to the part file (nothing is staged in the container).
  const args = [
    'exec',
    container,
    'pg_dump',
    '-U',
    user,
    '-d',
    database,
    '--format=custom',
    '--no-password',
    '--serializable-deferrable',
  ];
  for (const t of EXCLUDED_DATA) args.push(`--exclude-table-data=${t}`);
  const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += String(d)));
  const closed = new Promise((res) => child.once('close', res));
  await pipeline(child.stdout, createWriteStream(dump, { mode: 0o600 }));
  const code = await closed;
  if (code !== 0) {
    rmSync(dump, { force: true });
    fail(`pg_dump failed (exit ${code}): ${stderr.split('\n')[0]?.slice(0, 160) ?? ''}`);
  }
  const fd = openSync(dump, 'r+');
  fsyncSync(fd);
  closeSync(fd);
  const plainSha = await sha256File(dump);
  const plainSize = statSync(dump).size;
  if (plainSize < 1024) {
    rmSync(dump, { force: true });
    fail('the dump is implausibly small; refusing to keep it');
  }
  let storedPath = dump;
  if (o.keyFile) {
    storedPath = `${base}.enc.part`;
    await encryptFile(dump, storedPath, readKey(o.keyFile));
    rmSync(dump, { force: true }); // the plaintext never stays on disk next to the encrypted copy
  }
  renameSync(storedPath, finalPath);
  const meta = {
    backupId: id,
    tool: TOOL_VERSION,
    createdAtUtc: createdAt.toISOString(),
    format: 'pg_dump custom (--format=custom), data of schema matching excluded',
    postgresServerVersion: serverVersion,
    pgDump: toolVersion,
    database,
    sourceEnvironment: environmentLabel,
    schemaVersion,
    migrationCount,
    encrypted: Boolean(o.keyFile),
    cipher: o.keyFile ? 'AES-256-GCM' : null,
    file: basename(finalPath),
    sizeBytes: statSync(finalPath).size,
    sha256: await sha256File(finalPath),
    plaintextSizeBytes: plainSize,
    plaintextSha256: plainSha,
    rowCounts: counts,
    durationSeconds: Math.round((Date.now() - started) / 100) / 10,
  };
  const metaPath = `${finalPath}.json`;
  writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
  return { meta, path: finalPath, metaPath };
}

// ---------------------------------------------------------------- verify
/**
 * Everything that can be checked without restoring: files, size, checksum, authentication (encrypted), the dump's table of
 * contents and its header, and the metadata's consistency with both. Returns the report; throws BackupError on any failure.
 */
export async function verifyBackup(o) {
  const { path, container, expect = {} } = o;
  const started = Date.now();
  const metaPath = `${path}.json`;
  const problems = [];
  const checks = {};
  if (!existsSync(path)) fail('the backup file does not exist');
  if (!existsSync(metaPath)) fail('the metadata file does not exist');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  checks.size = statSync(path).size === meta.sizeBytes;
  if (!checks.size) problems.push('size differs from the metadata');
  checks.sha256 = (await sha256File(path)) === meta.sha256;
  if (!checks.sha256) problems.push('checksum differs from the metadata');
  let dumpPath = path;
  let temp;
  try {
    if (meta.encrypted) {
      if (!o.keyFile) fail('the backup is encrypted: a key file is required');
      temp = `${path}.verify.${randomBytes(4).toString('hex')}.tmp`;
      await decryptFile(path, temp, readKey(o.keyFile));
      dumpPath = temp;
      checks.authenticated = true;
    }
    checks.plaintextSha256 = (await sha256File(dumpPath)) === meta.plaintextSha256;
    if (!checks.plaintextSha256) problems.push('the decrypted dump differs from the recorded checksum');
    // A custom-format archive keeps its table of contents at the FRONT, so `--list` alone accepts a dump whose data was cut off.
    // The second pass (`-f /dev/null`, no database) reads every data block and fails on a truncated or damaged archive.
    const readWith = (extra) =>
      new Promise((resolveToc, reject) => {
        const child = spawn('docker', ['exec', '-i', container, 'pg_restore', ...extra], {
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += String(d)));
        child.stderr.on('data', (d) => (err += String(d)));
        child.stdin.on('error', () => undefined);
        createReadStream(dumpPath).pipe(child.stdin);
        child.once('close', (c) =>
          c === 0
            ? resolveToc(out)
            : reject(new BackupError(`the dump cannot be read by pg_restore: ${err.split('\n')[0]?.slice(0, 160)}`)),
        );
      });
    const toc = await readWith(['--list']);
    await readWith(['--file=/dev/null']);
    checks.readable = true;
    checks.dataComplete = true;
    checks.hasMigrationHistory = /jingle_migrations\s+applied/.test(toc);
    if (!checks.hasMigrationHistory) problems.push('the dump holds no migration history');
    checks.noMatchingData = !/TABLE DATA matching /.test(toc);
    if (!checks.noMatchingData) problems.push('the dump contains data of the matching schema');
    const forbidden = /(chat|signal|call_media|recording|transcript)/i;
    checks.noContentTables = !toc.split('\n').some((l) => /TABLE DATA/.test(l) && forbidden.test(l));
    if (!checks.noContentTables)
      problems.push('the dump contains a table that looks like chat, signaling or media content');
    checks.identity =
      meta.sourceEnvironment === (expect.environment ?? meta.sourceEnvironment) &&
      meta.database === (expect.database ?? meta.database);
    if (!checks.identity) problems.push('the backup was taken from a different environment or database than expected');
    checks.schemaVersion = expect.schemaVersion === undefined || meta.schemaVersion === expect.schemaVersion;
    if (!checks.schemaVersion)
      problems.push(`schema version ${meta.schemaVersion} differs from the expected ${expect.schemaVersion}`);
  } finally {
    if (temp) rmSync(temp, { force: true });
  }
  const report = {
    backupId: meta.backupId,
    ok: problems.length === 0,
    checks,
    problems,
    verifySeconds: Math.round((Date.now() - started) / 100) / 10,
  };
  if (!report.ok) fail(`backup verification failed: ${problems.join('; ')}`);
  return { meta, report };
}

// ---------------------------------------------------------------- restore
export function assertDisposableTarget({ container, database, sourceDatabase }) {
  const problems = [];
  if (!/^jingle_restore_[a-z0-9_]{1,30}$/.test(database))
    problems.push('the target database name must match jingle_restore_<name>');
  if (
    ['jingle', 'jingle_test', 'edgeflow', 'postgres', 'template0', 'template1'].includes(database) ||
    database === sourceDatabase
  )
    problems.push('the target database is a protected or source database');
  const info = inspectContainer(container);
  if (info.Config?.Labels?.['jingle.restore-target'] !== 'disposable')
    problems.push('the target container is not labelled jingle.restore-target=disposable');
  for (const bindings of Object.values(info.HostConfig?.PortBindings ?? {}))
    for (const b of bindings ?? [])
      if (!['127.0.0.1', '::1'].includes(b.HostIp))
        problems.push('the target container publishes a port beyond loopback');
  if (!/postgres/.test(info.Config?.Image ?? '')) problems.push('the target container is not a PostgreSQL image');
  if (problems.length) fail(`refusing to restore: ${problems.join('; ')}`);
  return info;
}

/**
 * Verifies the backup, checks the target, creates a NEW database and restores into it in one transaction. Returns timings.
 * `keyFile` is needed for an encrypted backup.
 */
export async function restoreBackup(o) {
  const { path, target } = o; // target: {container, database, user?}
  const user = target.user ?? 'postgres';
  const t0 = Date.now();
  const { meta, report } = await verifyBackup({
    path,
    container: target.container,
    keyFile: o.keyFile,
    expect: o.expect,
  });
  const tVerified = Date.now();
  assertDisposableTarget({ container: target.container, database: target.database, sourceDatabase: meta.database });
  const exists = psql(
    target.container,
    user,
    'postgres',
    `SELECT count(*) FROM pg_database WHERE datname = '${target.database}'`,
  );
  if (exists !== '0') fail('the target database already exists: a restore never overwrites');
  let dumpPath = path;
  let temp;
  if (meta.encrypted) {
    temp = `${path}.restore.${randomBytes(4).toString('hex')}.tmp`;
    await decryptFile(path, temp, readKey(o.keyFile));
    dumpPath = temp;
  }
  try {
    docker([
      'exec',
      target.container,
      'psql',
      '-U',
      user,
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `CREATE DATABASE ${target.database} OWNER jingle_owner`,
    ]);
    // The same connection rules as the provisioning script: nobody connects unless needed.
    docker([
      'exec',
      target.container,
      'psql',
      '-U',
      user,
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `REVOKE CONNECT, TEMPORARY ON DATABASE ${target.database} FROM PUBLIC; GRANT CONNECT ON DATABASE ${target.database} TO jingle_application, jingle_retention, jingle_readonly`,
    ]);
    const result = await new Promise((resolveRestore) => {
      const child = spawn(
        'docker',
        [
          'exec',
          '-i',
          target.container,
          'pg_restore',
          '-U',
          user,
          '-d',
          target.database,
          '--exit-on-error',
          '--single-transaction',
          '--no-password',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      let err = '';
      child.stderr.on('data', (d) => (err += String(d)));
      child.stdin.on('error', () => undefined);
      createReadStream(dumpPath).pipe(child.stdin);
      child.once('close', (code) => resolveRestore({ code, err }));
    });
    if (result.code !== 0) {
      docker([
        'exec',
        target.container,
        'psql',
        '-U',
        user,
        '-d',
        'postgres',
        '-c',
        `DROP DATABASE IF EXISTS ${target.database}`,
      ]);
      fail(`pg_restore failed and the partial database was removed: ${result.err.split('\n')[0]?.slice(0, 200)}`);
    }
  } finally {
    if (temp) rmSync(temp, { force: true });
  }
  const tDone = Date.now();
  return {
    meta,
    verification: report,
    database: target.database,
    verifySeconds: (tVerified - t0) / 1000,
    restoreSeconds: (tDone - tVerified) / 1000,
  };
}
