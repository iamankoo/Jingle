#!/usr/bin/env node
/**
 * Phase 9.7 disaster-recovery drill and the Phase 9.6/9.7 combined recovery drill, on DISPOSABLE containers with SYNTHETIC data.
 *
 *   node tools/backup/dr-drill.mjs            # the drill; exit code 1 when any invariant fails
 *
 * What it does: starts its own PostgreSQL container (never the development one), migrates it, runs the real roles against it,
 * creates synthetic accounts and records, takes and verifies an ENCRYPTED backup, keeps working for a while (the data that a
 * restore will lose), destroys the database container and flushes Valkey, creates a replacement database container, restores
 * into it, runs the runbook steps of data-lifecycle.md section 6.7 (ARIL high-water mark, Valkey flush, migrate check, session
 * revocation, purge sweep), starts the roles against the restored database and checks the invariants.
 *
 * It measures the LOCAL mechanism. It does not measure a provider, a network, an orchestrator, a real backup schedule or an
 * external storage location, and its timings are never to be quoted as the production RTO or RPO.
 *
 * Needs: Docker, the Valkey container of infra/local (JINGLE_VALKEY_CONTAINER), migrated nothing else. Writes only under .data/dr-drill/<id> and test-reports/reliability.
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createBackup, generateKeyFile, restoreBackup } from './backup-lib.mjs';
import {
  OPS,
  PASSWORD,
  User,
  VALKEY,
  env,
  fault,
  kill,
  makeReporter,
  readyz,
  sleep,
  startRole,
  stopAll,
  until,
  waitReady,
} from '../reliability/lib.mjs';
import { repoRoot } from '../lib/env.mjs';

const id = `dr${randomBytes(3).toString('hex')}`;
const work = join(repoRoot, '.data', 'dr-drill', id);
mkdirSync(work, { recursive: true });
const IMAGE = /image: (postgres@sha256:[0-9a-f]{64})/.exec(
  readFileSync(join(repoRoot, 'infra/local/docker-compose.yml'), 'utf8'),
)?.[1];
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const t = () => Date.now();
const secs = (a, b = t()) => Math.round((b - a) / 100) / 10;
const combined = process.argv.includes('--combined');
const { scenario, finish } = makeReporter(combined ? 'phase-9-6-9-7-combined-drill' : 'phase-9-7-dr-drill');
const containers = [];

async function freePort() {
  return new Promise((res, rej) => {
    const s = createServer()
      .once('error', rej)
      .listen(0, '127.0.0.1', () => {
        const { port } = s.address();
        s.close(() => res(port));
      });
  });
}
const secretsDir = join(work, 'secrets');
mkdirSync(secretsDir, { recursive: true });
for (const n of ['postgres_superuser_password', 'jingle_owner_password', 'jingle_app_password', 'edgeflow_db_password'])
  writeFileSync(join(secretsDir, n), randomBytes(18).toString('hex'), { mode: 0o644 }); // synthetic and disposable

async function startPostgres(suffix) {
  const name = `jingle-${id}-${suffix}`;
  const port = await freePort();
  docker(
    'run',
    '-d',
    '--name',
    name,
    '--label',
    'jingle.restore-target=disposable',
    '--label',
    `jingle.drill=${id}`,
    '-p',
    `127.0.0.1:${port}:5432`,
    '-e',
    'POSTGRES_PASSWORD_FILE=/run/secrets/postgres_superuser_password',
    '-v',
    `${secretsDir}:/run/secrets:ro`,
    '-v',
    `${join(repoRoot, 'infra/local/postgres-init')}:/docker-entrypoint-initdb.d:ro`,
    IMAGE,
  );
  containers.push(name);
  const ok = await until(
    async () => {
      try {
        docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'jingle');
        return true;
      } catch {
        return false;
      }
    },
    120_000,
    500,
  );
  if (!ok) throw new Error(`${name} did not become ready`);
  return { name, port };
}
const psql = (c, db, q) => docker('exec', c, 'psql', '-U', 'postgres', '-d', db, '-tAc', q);
const pw = (n) => join(secretsDir, n);

function tool(args, extra = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', ...args], {
      cwd: repoRoot,
      env: { ...env, ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.once('close', (code) => resolve({ code, out: out.trim() }));
  });
}
const pointRolesAt = ({ port, database }) => {
  Object.assign(env, {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: String(port),
    DATABASE_NAME: database,
    DATABASE_USER: 'jingle_app',
    DATABASE_PASSWORD_FILE: pw('jingle_app_password'),
    DATABASE_MIGRATION_USER: 'jingle_owner',
    DATABASE_MIGRATION_PASSWORD_FILE: pw('jingle_owner_password'),
    ARIL_LEDGER_PATH: join(work, 'aril-ledger.jsonl'), // the EXTERNAL ledger: it is not part of any database and survives the disaster
  });
  delete env.DATABASE_PASSWORD;
};
const migrate = () => tool(['apps/server/src/infra/durable/migrate-cli.ts']);

const state = {};
await scenario(
  combined ? 'DR-2' : 'DR-1',
  combined
    ? 'Combined 9.6 + 9.7 drill: pending outbox backlog, PostgreSQL outage with roles running, Valkey restart, role kill, loss of the database, restore, runbook, recovery'
    : 'Disaster-recovery drill: encrypted backup, loss of the database, restore into a replacement, runbook, application recovery',
  async (c) => {
    // Valkey: only the disposable test environment's container may be flushed.
    const info = JSON.parse(docker('inspect', VALKEY, '--format', '{{json .}}'));
    if (!(info.Config?.Labels?.['com.docker.compose.project'] ?? '').startsWith('jingle-'))
      throw new Error('refusing: Valkey is not part of a jingle-* test project');
    if (!IMAGE) throw new Error('could not read the PostgreSQL image from infra/local/docker-compose.yml');

    // ------------------------------------------------ A. source environment
    const src = await startPostgres('src');
    pointRolesAt({ port: src.port, database: 'jingle' });
    const m = await migrate();
    c.check('the source database is migrated', m.code === 0, m.out.slice(0, 120));
    const seeded = await tool(['tools/backup/seed-audit.ts', '6']);
    c.check(
      'six synthetic staff audit entries form a chain in the source',
      seeded.code === 0,
      seeded.out.slice(0, 120),
    );
    startRole('workers');
    startRole('api');
    startRole('gw-a');
    c.check(
      'workers, API and gateway ready on the source database',
      (await Promise.all(['workers', 'api', 'gw-a'].map((n) => waitReady(n)))).every(Boolean),
    );

    // ------------------------------------------------ B. synthetic data
    const mk = async (tag) => new User().register(tag);
    const [u1, u2, u3, u4, u5, u7] = await Promise.all(['one', 'two', 'thr', 'fou', 'fiv', 'sev'].map(mk));
    await u1.http('PUT', '/v1/profile/visibility', { mode: 'online' });
    await u2.http('PUT', '/v1/profile/visibility', { mode: 'online' });
    const idOf = (u) =>
      psql(src.name, 'jingle', `SELECT user_id FROM profiles.user_profiles WHERE username = '${u.username}'`);
    const ids = Object.fromEntries(
      [
        ['u1', u1],
        ['u2', u2],
        ['u3', u3],
        ['u4', u4],
        ['u5', u5],
        ['u7', u7],
      ].map(([k, u]) => [k, idOf(u)]),
    );
    psql(
      src.name,
      'jingle',
      `INSERT INTO social.saved_users (owner_user_id, saved_user_id) VALUES (${ids.u1}, ${ids.u2})`,
    );
    psql(
      src.name,
      'jingle',
      `INSERT INTO social.blocked_users (blocker_user_id, blocked_user_id) VALUES (${ids.u2}, ${ids.u3})`,
    );
    psql(
      src.name,
      'jingle',
      `INSERT INTO moderation.user_reports (reporter_user_id, reported_user_id, category, priority) VALUES (${ids.u1}, ${ids.u3}, 'harassment_bullying', 2)`,
    );
    // u3: logged out before the backup; u5: deleted and purged BEFORE the backup (a permanent tombstone); u7: deletion requested, purge not yet due.
    const u3Replay = u3.replay();
    await u3.http('POST', '/v1/account/logout', {});
    await u5.http('POST', '/v1/account/delete', { password: PASSWORD });
    psql(
      src.name,
      'jingle',
      `UPDATE identity.users SET deletion_requested_at = now() - interval '31 days', purge_after = now() - interval '1 minute' WHERE user_id = ${ids.u5}`,
    );
    await u7.http('POST', '/v1/account/delete', { password: PASSWORD });
    c.check(
      'the purge sweep turned u5 into a permanent tombstone before the backup',
      await until(
        () =>
          psql(src.name, 'jingle', `SELECT account_status FROM identity.users WHERE user_id = ${ids.u5}`) === 'purged',
        150_000,
        1000,
      ),
    );
    const u5Aril = psql(src.name, 'jingle', `SELECT aril_id FROM identity.users WHERE user_id = ${ids.u5}`);
    // u7: a deletion that became due only 60 s from now: the backup sees deletion_pending, the source purges it afterwards.
    psql(
      src.name,
      'jingle',
      `UPDATE identity.users SET deletion_requested_at = now() - interval '30 days', purge_after = now() + interval '60 seconds' WHERE user_id = ${ids.u7}`,
    );
    // a live call at backup time: matching data is excluded from the backup by design
    const a = u1;
    const b = u2;
    await a.connect(3001);
    await b.connect(3001);
    a.send('match.join', {});
    b.send('match.join', {});
    await until(() => a.of('call.active').length > 0 && b.of('call.active').length > 0, 40_000, 200);
    const liveCalls = Number(psql(src.name, 'jingle', 'SELECT count(*) FROM matching.matches'));
    c.check('a live call exists when the backup is taken (it must NOT come back)', liveCalls >= 1, `${liveCalls}`);
    await sleep(1500);

    if (combined) {
      // The Workers are down while accounts are created: their outbox events are PENDING when the backup is taken.
      await kill('workers');
      await Promise.all(Array.from({ length: 12 }, (_, i) => mk(`bk${i}`)));
      const backlogAtBackup = Number(
        psql(src.name, 'jingle', `SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'`),
      );
      c.check('an outbox backlog is pending when the backup is taken', backlogAtBackup >= 12, `${backlogAtBackup}`);
    }
    // ------------------------------------------------ C. backup and verification
    const keyFile = generateKeyFile(join(work, 'keys', 'backup.key')); // a disposable test key, outside the backup directory
    const tBackup = t();
    const backup = await createBackup({
      container: src.name,
      database: 'jingle',
      outDir: join(work, 'backups'),
      keyFile,
      environmentLabel: `drill-${id}`,
    });
    const backupSeconds = secs(tBackup);
    const { verifyBackup } = await import('./backup-lib.mjs');
    const tVerify = t();
    const verified = await verifyBackup({
      path: backup.path,
      container: src.name,
      keyFile,
      expect: { environment: `drill-${id}`, database: 'jingle' },
    });
    c.check(
      'the encrypted backup verifies (size, checksum, authentication, table of contents, identity)',
      verified.report.ok,
    );
    c.measure('backup seconds', backupSeconds);
    c.measure('verification seconds', secs(tVerify));
    c.measure('backup size bytes (encrypted)', backup.meta.sizeBytes);
    const backupAt = new Date(backup.meta.createdAtUtc).getTime();
    state.backup = backup;
    if (combined) startRole('workers'); // the source keeps working after the backup, as a real service would

    // ------------------------------------------------ D. work that continues after the backup (and will be lost)
    const post = await Promise.all(['pa', 'pb'].map(mk));
    const u4Replay = u4.replay();
    await u4.http('POST', '/v1/account/logout', {}); // revoked AFTER the backup: the backup still holds it as valid
    c.check(
      'u7 is purged after the backup in the source (the restore will bring it back to deletion_pending)',
      await until(
        () =>
          psql(src.name, 'jingle', `SELECT account_status FROM identity.users WHERE user_id = ${ids.u7}`) === 'purged',
        150_000,
        1000,
      ),
    );
    const maxUserSource = Number(psql(src.name, 'jingle', 'SELECT max(user_id) FROM identity.users'));
    const postIds = post.map((u) => idOf(u));
    await a.close();
    await b.close();
    const failureAt = t();
    c.measure('backup age at the moment of the failure, seconds', secs(backupAt, failureAt));

    // ------------------------------------------------ E. the disaster
    if (combined) {
      // PostgreSQL stops while the API and Gateway keep running, Valkey restarts at the same moment, then the roles are killed.
      const tDown = t();
      docker('stop', '-t', '2', src.name);
      fault('restart', VALKEY);
      const notReady = await until(async () => (await readyz(OPS.api)).status === 503, 30_000, 100);
      c.check('the API stays alive and reports not ready while PostgreSQL is down and Valkey restarted', notReady);
      c.check(
        'liveness keeps answering during the double outage',
        (await fetch(`http://127.0.0.1:${OPS.api}/livez`).then(
          (r) => r.status,
          () => 0,
        )) === 200,
      );
      c.measure('double outage detected by readiness, seconds', secs(tDown));
    }
    await stopAll();
    docker('rm', '-f', '-v', src.name);
    const tValkey = t();
    fault('restart', VALKEY); // the ephemeral store is lost too
    c.check(
      'the source database container is gone',
      !docker('ps', '-a', '--format', '{{.Names}}').split('\n').includes(src.name),
    );

    // ------------------------------------------------ F. recovery
    const tRecovery = t();
    const dst = await startPostgres('dst');
    const tProvisioned = t();
    c.measure('replacement database container ready, seconds', secs(tRecovery, tProvisioned));
    const target = { container: dst.name, database: 'jingle_restore_dr' };
    await restoreBackup({
      path: backup.path,
      target,
      keyFile,
      expect: { environment: `drill-${id}`, database: 'jingle' },
    });
    const tRestored = t();
    c.measure('restore (verify + create + pg_restore) seconds', secs(tProvisioned, tRestored));
    pointRolesAt({ port: dst.port, database: 'jingle_restore_dr' });
    const aril = await tool(['apps/server/src/roles/restore-aril-cli.ts'], { RESTORE_BACKUP_ID: backup.meta.backupId });
    c.check(
      'runbook step 3: the ARIL high-water mark is restored from the external ledger',
      aril.code === 0,
      aril.out.slice(0, 260),
    );
    const auditOut = aril.code === 0 ? JSON.parse(aril.out.split('\n').at(-1)) : {};
    c.check(
      'audit-log integrity: the restored staff audit chain verifies end to end (6 restored entries plus the restore entry)',
      auditOut.auditEntriesVerified === 7,
      `${auditOut.auditEntriesVerified}`,
    );
    const hwm = aril.code === 0 ? JSON.parse(aril.out.split('\n').at(-1)) : {};
    c.check(
      'the high-water mark covers every id issued after the backup (no reuse)',
      Number(hwm.highWaterMark) >= maxUserSource,
      `H=${hwm.highWaterMark}, highest issued=${maxUserSource}`,
    );
    const mig = await migrate();
    c.check(
      'runbook step 4: migrations apply nothing to the restored database',
      mig.code === 0 && /migrations applied: \[\]/.test(mig.out),
      mig.out.slice(0, 120),
    );
    // Safety step added by this batch: a backup holds sessions that were revoked later; none of them may live again.
    const revoked = Number(
      psql(
        dst.name,
        'jingle_restore_dr',
        `WITH r AS (UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'admin' WHERE revoked_at IS NULL RETURNING 1) SELECT count(*) FROM r`,
      ),
    );
    c.measure('sessions revoked after the restore (everyone signs in again)', revoked);
    // Snapshot of the restored database BEFORE any role starts: the purge sweep would otherwise change it under the checks.
    const q0 = (sql) => psql(dst.name, 'jingle_restore_dr', sql);
    const snap = {
      profiles: Number(q0('SELECT count(*) FROM profiles.user_profiles')),
      saved: Number(q0('SELECT count(*) FROM social.saved_users')),
      blocked: Number(q0('SELECT count(*) FROM social.blocked_users')),
      reports: Number(q0('SELECT count(*) FROM moderation.user_reports')),
      users: Number(q0('SELECT count(*) FROM identity.users')),
      u7: q0(`SELECT account_status FROM identity.users WHERE user_id = ${ids.u7}`),
    };
    const tSteps = t();

    startRole('workers');
    startRole('api');
    startRole('gw-a');
    c.check(
      'workers, API and gateway ready on the restored database',
      (await Promise.all(['workers', 'api', 'gw-a'].map((n) => waitReady(n, 120_000)))).every(Boolean),
    );
    const tReady = t();
    const probe = new User();
    await probe.http('POST', '/v1/session/age', { adult: true });
    const login = await probe.http('POST', '/v1/account/login', {
      email: u1.email,
      password: PASSWORD,
    });
    const tCritical = t();
    c.check(
      'a critical request succeeds: a restored account signs in with its password',
      login.status === 200,
      `status ${login.status}`,
    );
    c.measure('disaster to critical request on the restored service (local RTO), seconds', secs(failureAt, tCritical));
    c.measure('  of which: replacement database container', secs(tRecovery, tProvisioned));
    c.measure('  of which: verify + restore', secs(tProvisioned, tRestored));
    c.measure('  of which: runbook steps (ARIL, migrate check, revocation)', secs(tRestored, tSteps));
    c.measure('  of which: roles ready', secs(tSteps, tReady));
    c.measure('  of which: first critical request after ready', secs(tReady, tCritical));

    // ------------------------------------------------ G. invariants
    const q = (sql) => psql(dst.name, 'jingle_restore_dr', sql);
    const rc = backup.meta.rowCounts;
    c.check('identity rows match the backup', snap.users === rc['identity.users']);
    c.check(
      'profiles, saved users, blocks and reports match the backup',
      snap.profiles === rc['profiles.user_profiles'] &&
        snap.saved === rc['social.saved_users'] &&
        snap.blocked === rc['social.blocked_users'] &&
        snap.reports === rc['moderation.user_reports'],
      JSON.stringify(snap),
    );
    c.check(
      'the permanent tombstone u5 is still purged, with its ARIL id, and holds no credentials',
      q(`SELECT account_status FROM identity.users WHERE user_id = ${ids.u5}`) === 'purged' &&
        q(`SELECT aril_id FROM identity.users WHERE user_id = ${ids.u5}`) === u5Aril &&
        q(`SELECT count(*) FROM identity.credentials WHERE user_id = ${ids.u5}`) === '0',
    );
    c.check(
      'the ARIL id of the purged account is not reissued',
      new Set([u5Aril]).size === 1 &&
        Number(q(`SELECT count(*) FROM identity.users WHERE aril_id = '${u5Aril}'`)) === 1,
    );
    c.check(
      'data written after the backup is gone (the RPO window): the two later registrations are absent',
      postIds.every((x) => q(`SELECT count(*) FROM identity.users WHERE user_id = ${x}`) === '0'),
    );
    c.check(
      'the live call at backup time did NOT come back (matching data is not backed up)',
      q('SELECT count(*) FROM matching.matches') === '0' &&
        q('SELECT count(*) FROM matching.match_reservations') === '0',
    );
    c.check(
      'no chat, call, signaling or media content table exists in the restored database',
      q(
        `SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_name ~* '(chat|message|signal|media|recording|transcript)'`,
      ) === '0',
    );
    c.check(
      'a session that was valid in the backup but revoked afterwards (u4) is refused',
      (await u4Replay.tryStatus('GET', '/v1/profile')) !== 200,
    );
    c.check(
      'a session revoked before the backup (u3) stays refused',
      (await u3Replay.tryStatus('GET', '/v1/profile')) !== 200,
    );
    c.check(
      'the restore brought u7 back as deletion_pending (not active): a purge done after the backup is undone, as the runbook warns',
      snap.u7 === 'deletion_pending',
      snap.u7,
    );
    c.check(
      'runbook step 5: u7, purged in the source after the backup, is purged again by the sweep on the restored database',
      await until(
        () => q(`SELECT account_status FROM identity.users WHERE user_id = ${ids.u7}`) === 'purged',
        150_000,
        1000,
      ),
    );
    const fresh = await new User().register('after');
    const newId = Number(q(`SELECT user_id FROM profiles.user_profiles WHERE username = '${fresh.username}'`));
    c.check(
      'a new registration gets an id above everything ever issued (no reuse, including the lost ones)',
      newId > maxUserSource,
      `new ${newId} > ${maxUserSource}`,
    );
    c.check(
      'the audit trail records the restore (aril.high_water_mark_restored)',
      Number(
        q(`SELECT count(*) FROM administration.admin_audit_logs WHERE action = 'aril.high_water_mark_restored'`),
      ) === 1,
    );
    c.check(
      'outbox events from before the backup were processed without duplicates',
      Number(
        q(
          'SELECT count(*) FROM (SELECT consumer_name, event_id FROM platform.consumed_events GROUP BY 1,2 HAVING count(*) > 1) d',
        ),
      ) === 0,
    );
    c.check(
      'outbox backlog drains on the restored database',
      await until(
        () => q(`SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'`) === '0',
        120_000,
        500,
      ),
    );
    if (combined) {
      c.check(
        'the backlog that was pending at backup time was dispatched exactly once',
        Number(q(`SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'`)) === 0 &&
          Number(q(`SELECT count(*) FROM platform.outbox_events WHERE status = 'dead'`)) === 0,
      );
    }
    c.measure('data lost: registrations after the backup', post.length);
    c.measure('data lost window = backup age at failure, seconds', secs(backupAt, failureAt));
    state.localRecoverySeconds = secs(failureAt, tCritical);
    c.note(
      'Local mechanism only. RPO here equals the age of the last manual backup; there is no schedule. RTO here excludes provisioning a real host, DNS/TLS, orchestration and human decision time.',
    );
    void tValkey;
  },
);

// cleanup of the drill's own containers and files only
for (const n of containers) {
  try {
    docker('rm', '-f', '-v', n);
  } catch {
    /* already gone */
  }
}
if (!process.argv.includes('--keep')) rmSync(work, { recursive: true, force: true });
process.exitCode = finish(combined ? 'dr-drill-combined.json' : 'dr-drill.json');
