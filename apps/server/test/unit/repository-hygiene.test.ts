/**
 * Repository hygiene (Phase 1 security tests): environment files and secrets
 * cannot be staged, the example file names secrets only, and the migrations
 * respect the G3 rules that can be checked statically.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECRET_NAMES } from '../../src/config/config.js';
import { readMigrations } from '../../src/infra/durable/migrate.js';

const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
const migrationsDir = join(repoRoot, 'apps', 'server', 'migrations');

function isIgnored(path: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: repoRoot, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('ignore rules', () => {
  it.each([
    '.env',
    '.env.local',
    '.env.production',
    '.env.development.local',
    'apps/server/.env',
    'infra/local/.env.test',
    'prod.env',
    'secrets/db_password',
    'infra/local/secrets/valkey_password.txt',
    'server.key',
    'cert.pem',
    '.data/aril-ledger.jsonl',
    'CLAUDE.md',
    'node_modules/x/index.js',
    'apps/server/dist/main.js',
  ])('ignores %s', (path) => {
    expect(isIgnored(path)).toBe(true);
  });

  it.each(['.env.example', 'apps/server/src/config/config.ts', 'apps/server/migrations/0001_schemas_and_roles.sql'])(
    'does not ignore %s',
    (path) => {
      expect(isIgnored(path)).toBe(false);
    },
  );
});

describe('.env.example', () => {
  const example = readFileSync(join(repoRoot, '.env.example'), 'utf8');
  const assignments = example
    .split('\n')
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => l.split('=') as [string, string]);

  it('names every application secret as a *_FILE path, with no value inline', () => {
    for (const name of SECRET_NAMES) {
      expect(example).toContain(`${name}_FILE=`);
      const inline = assignments.find(([k]) => k === name);
      expect(inline === undefined || inline[1] === '').toBe(true);
    }
  });

  it('contains no value that looks like a secret', () => {
    for (const [key, value] of assignments) {
      if (/PASSWORD|TOKEN|SECRET/.test(key) && !key.endsWith('_FILE')) expect(value, key).toBe('');
    }
  });

  it('lists every configuration key the server reads', () => {
    const configSource = readFileSync(join(repoRoot, 'apps', 'server', 'src', 'config', 'config.ts'), 'utf8');
    const schemaBlock = configSource.slice(
      configSource.indexOf('const EnvSchema'),
      configSource.indexOf('export type EnvValues'),
    );
    const keys = [...schemaBlock.matchAll(/^ {2}([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1] as string);
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) expect(example, key).toMatch(new RegExp(`^#? ?${key}=`, 'm'));
  });
});

describe('migrations (static G3 checks)', () => {
  const migrations = readMigrations(migrationsDir);
  const all = migrations.map((m) => m.sql).join('\n');

  it('are numbered without gaps', () => {
    expect(migrations.map((m) => m.version)).toEqual(migrations.map((_, i) => i + 1));
  });

  it('use no UNLOGGED table, no LISTEN/NOTIFY and no session advisory lock (DBD-51, DBD-57)', () => {
    expect(all).not.toMatch(/\bUNLOGGED\b/i);
    expect(all).not.toMatch(/\b(LISTEN|NOTIFY)\b/);
    expect(all).not.toMatch(/pg_advisory_lock\b/);
  });

  it('create the seven approved schemas and no other', () => {
    const schemas = [...all.matchAll(/CREATE SCHEMA (\w+)/g)].map((m) => m[1]);
    expect(schemas).toEqual(['identity', 'profiles', 'social', 'matching', 'moderation', 'administration', 'platform']);
  });

  it('create only the tables of the phases implemented so far (no product table before its phase)', () => {
    const tables = [...all.matchAll(/CREATE TABLE (\w+\.\w+)/g)].map((m) => m[1]);
    expect(tables).toEqual([
      // Phase 1
      'platform.outbox_events',
      'platform.consumed_events',
      'identity.aril_reserved_ids',
      'identity.aril_allocation_ceiling',
      // Phase 3
      'identity.users',
      'identity.credentials',
      'identity.sessions',
      'identity.guest_sessions',
      'profiles.user_profiles',
      // Phase 4 (social.block_set_versions is a Phase 4 addition: DBD-77, awaiting owner acknowledgement)
      'social.saved_users',
      'social.blocked_users',
      'social.block_set_versions',
      'profiles.matchmaking_preferences',
      'profiles.user_keywords',
      'moderation.user_sanctions',
      // Phase 6 (migration 0011)
      'matching.match_searches',
      'matching.matches',
      'matching.match_reservations',
      'matching.match_events',
      'social.connection_requests',
      'social.connection_request_events',
      'administration.admin_users',
      'administration.admin_permissions',
      'administration.admin_audit_logs',
      'administration.configuration_versions',
      'moderation.user_reports',
      'moderation.report_reviews',
      'moderation.moderation_events',
      // Phase 8 owner decisions (migration 0015)
      'administration.metrics_hourly',
      // Phase 8 owner decisions of 2026-12-22 (migration 0016)
      'administration.departments',
      'administration.staff_departments',
    ]);
    // profiles.user_attributes is NOT created: OD-04 and OD-05 are decided as "not collected" (DBD-74).
    expect(all).not.toMatch(/CREATE TABLE profiles\.user_attributes/);
  });

  it('give users, credentials, sessions and profiles the constraint names of postgresql-schema.md (Phase 3)', () => {
    const doc = readFileSync(join(repoRoot, 'postgresql-schema.md'), 'utf8');
    const section = (from: string, to: string) => doc.slice(doc.indexOf(from), doc.indexOf(to));
    const sections = [section('### 2.2 ', '### 2.6 '), section('### 3.1 ', '### 3.2 ')].join('\n');
    const names = new Set([...sections.matchAll(/`((?:pk|fk|uq|ck|ix|trg)_[a-z_]+)`/g)].map((m) => m[1] as string));
    expect(names.size).toBeGreaterThan(30);
    for (const name of names) expect(all, name).toContain(name);
  });

  it('give the Phase 4 tables the constraint names of postgresql-schema.md', () => {
    const doc = readFileSync(join(repoRoot, 'postgresql-schema.md'), 'utf8');
    const section = (from: string, to: string) => doc.slice(doc.indexOf(from), doc.indexOf(to));
    const sections = [section('### 3.3 ', '## 4. Schema'), section('### 4.1 ', '### 4.3 ')].join('\n');
    const names = new Set([...sections.matchAll(/`((?:pk|fk|uq|ck|ix)_[a-z_]+)`/g)].map((m) => m[1] as string));
    expect(names.size).toBeGreaterThan(20);
    for (const name of names) expect(all, name).toContain(name);
  });

  it('give the application role no DELETE on the sanctions history and no access for the read-only role to nothing it should not see', () => {
    expect(all).not.toMatch(/GRANT[^;]*DELETE[^;]*ON moderation\.user_sanctions\b/);
  });

  it('give no application role DELETE on identity.users, and no read-only access to credentials or sessions', () => {
    expect(all).not.toMatch(/GRANT[^;]*DELETE[^;]*ON identity\.users\b/);
    expect(all).not.toMatch(/GRANT[^;]*ON[^;]*identity\.(credentials|sessions|guest_sessions)[^;]*TO jingle_readonly/);
  });

  it('reserve ARIL00000001 ... ARIL00000010 and start ordinary allocation at 11 (DBD-68)', () => {
    expect(all).toMatch(/CREATE SEQUENCE identity\.aril_counter[^;]*START WITH 11[^;]*MINVALUE 11[^;]*NO CYCLE/);
    const reserved = [...all.matchAll(/\((\d+),\s+'(ARIL\d{8})', '(\w+)'/g)].map((m) => [Number(m[1]), m[2], m[3]]);
    expect(reserved).toEqual([
      [1, 'ARIL00000001', 'founder'],
      [2, 'ARIL00000002', 'co_founder'],
      [3, 'ARIL00000003', 'co_founder'],
      [4, 'ARIL00000004', 'platform'],
      ...[5, 6, 7, 8, 9, 10].map((n) => [n, `ARIL${String(n).padStart(8, '0')}`, 'future']),
    ]);
    expect(all).toMatch(/VALUES \(1, 10, 0, 1000\)/); // ceiling created at the reserved floor
    expect(all).not.toMatch(/GRANT[^;]*(INSERT|UPDATE|DELETE)[^;]*ON identity\.aril_reserved_ids/);
  });

  it('use every constraint and index name postgresql-schema.md gives these objects', () => {
    const doc = readFileSync(join(repoRoot, 'postgresql-schema.md'), 'utf8');
    const sections = [
      doc.slice(doc.indexOf('### 2.6 '), doc.indexOf('## 3. ')),
      doc.slice(doc.indexOf('### 8.1 '), doc.indexOf('## 9. ')),
    ].join('\n');
    const names = new Set([...sections.matchAll(/`((?:pk|fk|uq|ck|ix)_[a-z_]+)`/g)].map((m) => m[1] as string));
    expect(names.size).toBeGreaterThan(15);
    for (const name of names) expect(all, name).toContain(name);
  });

  it('never grant DELETE on the tombstone and reservation tables (users, ARIL register and ceiling)', () => {
    // Sessions, guest sessions and credentials ARE deleted by design (expiry, purge); the identity rows never are.
    expect(all).not.toMatch(/GRANT[^;]*DELETE[^;]*ON identity\.(users|aril_reserved_ids|aril_allocation_ceiling)\b/);
  });
});

it('no tracked-to-be source file contains a private key block', () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'dist', '.git', '.data'].includes(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|mjs|js|json|sql|ya?ml|sh|md)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(readFileSync(full, 'utf8'))) offenders.push(full);
      }
    }
  };
  walk(repoRoot);
  expect(offenders).toEqual([]);
});
