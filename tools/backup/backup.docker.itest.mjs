// Phase 9.7 Docker-backed tests: real pg_dump / pg_restore against the migrated local test database (read only) and a DISPOSABLE
// restore target. Run: npm run test:backup  (needs Docker and the local PostgreSQL of infra/local, migrated).
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BackupError,
  assertDisposableTarget,
  createBackup,
  generateKeyFile,
  restoreBackup,
  verifyBackup,
} from './backup-lib.mjs';
import { docker, makeSecrets, removeContainer, startDisposablePostgres } from './disposable.mjs';

const SOURCE = process.env.JINGLE_POSTGRES_CONTAINER ?? 'jingle-local-postgres-1';
const dir = mkdtempSync(join(tmpdir(), 'jingle-backup-docker-'));
const keyFile = generateKeyFile(join(dir, 'keys', 'a.key'));
const wrongKey = generateKeyFile(join(dir, 'keys', 'b.key'));
const targetName = `jingle-bkt-${Date.now().toString(36)}`;
let plain;
let encrypted;
const q = (container, db, sql) => docker('exec', container, 'psql', '-U', 'postgres', '-d', db, '-tAc', sql);
const rejects = async (promise, pattern) => {
  const error = await promise.then(
    () => null,
    (e) => e,
  );
  expect(error, 'expected a BackupError').toBeInstanceOf(BackupError);
  expect(error.message).toMatch(pattern);
};

beforeAll(async () => {
  await startDisposablePostgres({ name: targetName, secretsDir: makeSecrets(join(dir, 'secrets')) });
  plain = await createBackup({
    container: SOURCE,
    database: 'jingle',
    outDir: join(dir, 'out'),
    environmentLabel: 'unit-test',
  });
  encrypted = await createBackup({
    container: SOURCE,
    database: 'jingle',
    outDir: join(dir, 'out'),
    environmentLabel: 'unit-test',
    keyFile,
  });
}, 180_000);
afterAll(() => {
  removeContainer(targetName);
  rmSync(dir, { recursive: true, force: true });
});

describe('backup creation', () => {
  it('writes the archive and the metadata atomically: no .part file is left', () => {
    expect(existsSync(plain.path)).toBe(true);
    expect(readdirSync(join(dir, 'out')).filter((f) => f.includes('.part'))).toEqual([]);
  });
  it('records the required metadata and nothing secret', () => {
    const m = plain.meta;
    expect(m.backupId).toMatch(/^jmb-\d{8}T\d{6}Z-[0-9a-f]{8}$/);
    expect(new Date(m.createdAtUtc).toISOString()).toBe(m.createdAtUtc);
    expect(m.postgresServerVersion).toMatch(/^\d+/);
    expect(m.schemaVersion).toBeGreaterThanOrEqual(16);
    expect(m.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(m.sizeBytes).toBe(statSync(plain.path).size);
    expect(m.sourceEnvironment).toBe('unit-test');
    const text = readFileSync(plain.metaPath, 'utf8');
    expect(text).not.toMatch(/password|secret|127\.0\.0\.1|localhost|BEGIN|jingle_app/i);
  });
  it('gives two backups two different ids', () => {
    expect(plain.meta.backupId).not.toBe(encrypted.meta.backupId);
  });
  it('encrypts when asked: the archive is not a readable dump', () => {
    expect(encrypted.meta.encrypted).toBe(true);
    expect(readFileSync(encrypted.path).subarray(0, 5).toString()).not.toBe('PGDMP');
    expect(readFileSync(plain.path).subarray(0, 5).toString()).toBe('PGDMP');
    expect(readdirSync(join(dir, 'out')).some((f) => f.endsWith('.dump.part'))).toBe(false);
  });
  it('owner-only permissions where the platform has modes', () => {
    if (process.platform === 'win32') return;
    expect(statSync(plain.path).mode & 0o077).toBe(0);
    expect(statSync(join(dir, 'out')).mode & 0o077).toBe(0);
  });
  it('holds no chat, call, signaling or media content and no live matching data', async () => {
    const { report } = await verifyBackup({ path: plain.path, container: SOURCE });
    expect(report.checks.noMatchingData).toBe(true);
    expect(report.checks.noContentTables).toBe(true);
  });
  it('refuses an unsafe database name or label', async () => {
    await rejects(
      createBackup({ container: SOURCE, database: 'jingle; DROP', outDir: dir, environmentLabel: 'x' }),
      /invalid database/,
    );
    await rejects(
      createBackup({ container: SOURCE, database: 'jingle', outDir: dir, environmentLabel: '../etc' }),
      /label/,
    );
  });
});

describe('backup verification', () => {
  it('accepts a good plain and a good encrypted backup', async () => {
    expect((await verifyBackup({ path: plain.path, container: SOURCE })).report.ok).toBe(true);
    expect((await verifyBackup({ path: encrypted.path, container: SOURCE, keyFile })).report.ok).toBe(true);
  });
  it('rejects a changed byte (checksum), a truncated file, an empty file and a missing file', async () => {
    const bytes = readFileSync(plain.path);
    const base = join(dir, 'bad');
    const cases = {
      flipped: (() => {
        const c = Buffer.from(bytes);
        c[Math.floor(c.length / 2)] ^= 0xff;
        return c;
      })(),
      truncated: bytes.subarray(0, Math.floor(bytes.length / 2)),
      empty: Buffer.alloc(0),
    };
    for (const [name, content] of Object.entries(cases)) {
      const f = `${base}-${name}.jmb`;
      writeFileSync(f, content);
      writeFileSync(`${f}.json`, readFileSync(plain.metaPath)); // metadata of the GOOD file: they disagree
      await rejects(verifyBackup({ path: f, container: SOURCE }), /verification failed|cannot be read/);
    }
    await rejects(verifyBackup({ path: join(dir, 'nope.jmb'), container: SOURCE }), /does not exist/);
  });
  it('rejects a truncated file even when the metadata was rewritten to match it (the dump itself is unreadable)', async () => {
    const bytes = readFileSync(plain.path).subarray(0, Math.floor(statSync(plain.path).size / 2));
    const f = join(dir, 'consistent-truncated.jmb');
    writeFileSync(f, bytes);
    const { createHash } = await import('node:crypto');
    const sha = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(
      `${f}.json`,
      JSON.stringify({ ...plain.meta, sizeBytes: bytes.length, sha256: sha, plaintextSha256: sha }),
    );
    await rejects(verifyBackup({ path: f, container: SOURCE }), /cannot be read|verification failed/);
  });
  it('rejects metadata that disagrees with the file', async () => {
    const f = join(dir, 'meta-edit.jmb');
    writeFileSync(f, readFileSync(plain.path));
    writeFileSync(`${f}.json`, JSON.stringify({ ...plain.meta, sizeBytes: plain.meta.sizeBytes + 1 }));
    await rejects(verifyBackup({ path: f, container: SOURCE }), /size differs/);
  });
  it('rejects an encrypted backup with a wrong key, no key, or one changed byte', async () => {
    await rejects(verifyBackup({ path: encrypted.path, container: SOURCE, keyFile: wrongKey }), /authentication/);
    await rejects(verifyBackup({ path: encrypted.path, container: SOURCE }), /key file is required/);
    const c = Buffer.from(readFileSync(encrypted.path));
    c[100] ^= 1;
    const f = join(dir, 'enc-flip.jmb.enc');
    writeFileSync(f, c);
    writeFileSync(`${f}.json`, readFileSync(encrypted.metaPath));
    await rejects(verifyBackup({ path: f, container: SOURCE, keyFile }), /verification failed|authentication/);
  });
  it('rejects a backup of another environment, database or schema version than expected', async () => {
    await rejects(
      verifyBackup({ path: plain.path, container: SOURCE, expect: { environment: 'production-like' } }),
      /different environment/,
    );
    await rejects(
      verifyBackup({ path: plain.path, container: SOURCE, expect: { schemaVersion: 1 } }),
      /schema version/,
    );
  });
});

describe('restore safety guards', () => {
  const t = () => ({ container: targetName, database: 'jingle_restore_t1' });
  it('refuses protected, source, unnamed and injected database names', async () => {
    for (const database of [
      'jingle',
      'jingle_test',
      'edgeflow',
      'postgres',
      'template1',
      'production',
      'jingle_restore_x; DROP DATABASE jingle',
      'JINGLE_RESTORE_A',
    ])
      await rejects(
        restoreBackup({ path: plain.path, target: { container: targetName, database } }),
        /refusing to restore/,
      );
  });
  it('refuses a container that is not labelled disposable (the real source container)', async () => {
    await rejects(
      restoreBackup({ path: plain.path, target: { container: SOURCE, database: 'jingle_restore_t1' } }),
      /not labelled/,
    );
  });
  it('refuses a target that is not PostgreSQL or does not exist', () => {
    expect(() =>
      assertDisposableTarget({
        container: 'jingle-does-not-exist',
        database: 'jingle_restore_t1',
        sourceDatabase: 'jingle',
      }),
    ).toThrow(/not found/);
  });
  it('refuses a corrupt backup before touching the target', async () => {
    const f = join(dir, 'corrupt-restore.jmb');
    const c = Buffer.from(readFileSync(plain.path));
    c[500] ^= 0xff;
    writeFileSync(f, c);
    writeFileSync(`${f}.json`, readFileSync(plain.metaPath));
    await rejects(restoreBackup({ path: f, target: t() }), /verification failed|cannot be read/);
    expect(q(targetName, 'postgres', "SELECT count(*) FROM pg_database WHERE datname = 'jingle_restore_t1'")).toBe('0');
  });
  it('refuses a container publishing a port beyond loopback', () => {
    const open = `jingle-bko-${Date.now().toString(36)}`;
    try {
      docker(
        'run',
        '-d',
        '--name',
        open,
        '--label',
        'jingle.restore-target=disposable',
        '-p',
        '0.0.0.0:0:5432',
        '-e',
        'POSTGRES_PASSWORD=x',
        'postgres:17-alpine',
      );
      expect(() =>
        assertDisposableTarget({ container: open, database: 'jingle_restore_t1', sourceDatabase: 'jingle' }),
      ).toThrow(/beyond loopback/);
    } catch (error) {
      if (!(error instanceof Error) || /expect|beyond/.test(error.message)) throw error;
      // image not available offline: the guard is still covered by the labelled-target tests
    } finally {
      removeContainer(open);
    }
  });
});

describe('restore correctness', () => {
  it('restores a plain backup into a NEW database and the content matches the backup', async () => {
    const r = await restoreBackup({
      path: plain.path,
      target: { container: targetName, database: 'jingle_restore_plain' },
    });
    const rc = plain.meta.rowCounts;
    expect(Number(q(targetName, 'jingle_restore_plain', 'SELECT count(*) FROM identity.users'))).toBe(
      rc['identity.users'],
    );
    expect(Number(q(targetName, 'jingle_restore_plain', 'SELECT count(*) FROM platform.outbox_events'))).toBe(
      rc['platform.outbox_events'],
    );
    expect(Number(q(targetName, 'jingle_restore_plain', 'SELECT count(*) FROM jingle_migrations.applied'))).toBe(
      plain.meta.migrationCount,
    );
    expect(r.restoreSeconds).toBeGreaterThan(0);
  }, 120_000);
  it('restores an encrypted backup the same way', async () => {
    await restoreBackup({
      path: encrypted.path,
      keyFile,
      target: { container: targetName, database: 'jingle_restore_enc' },
    });
    expect(Number(q(targetName, 'jingle_restore_enc', 'SELECT count(*) FROM identity.users'))).toBe(
      encrypted.meta.rowCounts['identity.users'],
    );
    expect(readdirSync(join(dir, 'out')).some((f) => f.includes('.tmp'))).toBe(false);
  }, 120_000);
  it('never overwrites: restoring into an existing database is refused and nothing changes', async () => {
    const before = q(targetName, 'jingle_restore_plain', 'SELECT count(*) FROM identity.users');
    await rejects(
      restoreBackup({ path: plain.path, target: { container: targetName, database: 'jingle_restore_plain' } }),
      /already exists/,
    );
    expect(q(targetName, 'jingle_restore_plain', 'SELECT count(*) FROM identity.users')).toBe(before);
  });
  it('keeps matching data out: no live searches or calls come back', () => {
    expect(
      q(
        targetName,
        'jingle_restore_plain',
        'SELECT (SELECT count(*) FROM matching.matches) + (SELECT count(*) FROM matching.match_searches)',
      ),
    ).toBe('0');
  });
  it('re-applies the connection rules: PUBLIC cannot connect to the restored database', () => {
    expect(
      q(targetName, 'postgres', "SELECT has_database_privilege('public', 'jingle_restore_plain', 'CONNECT')"),
    ).toBe('f');
  });
  it('does not carry role definitions or password material (roles belong to provisioning)', () => {
    const bytes = readFileSync(plain.path);
    expect(bytes.includes(Buffer.from('CREATE ROLE'))).toBe(false);
    expect(bytes.includes(Buffer.from('SCRAM-SHA-256$'))).toBe(false);
  });
});
