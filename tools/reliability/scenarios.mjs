#!/usr/bin/env node
/**
 * Phase 9.6 failure-injection scenarios against the REAL role processes, real PostgreSQL and real Valkey (containers).
 *
 *   node tools/reliability/scenarios.mjs [all | id,id,...]
 *
 * Prerequisites: PostgreSQL and Valkey from infra/local/docker-compose.yml are up and migrated (npm run dev:deps, npm run db:migrate).
 * Synthetic users only (`rel*`, @example.com). Every scenario restores the dependencies it touched, also when it fails, and the
 * run refuses to start unless the isolation guard in lib.mjs is satisfied. Results: test-reports/reliability/scenarios.json.
 * What is measured is the application PROCESS: the harness does the detection (it polls) and the restart (it spawns at once).
 * Container or orchestrator scheduling is not part of any number here.
 */
import {
  OPS,
  POSTGRES,
  User,
  assertIsolated,
  assertPortsFree,
  fault,
  isReady,
  kill,
  makeReporter,
  procs,
  readyz,
  sleep,
  sql,
  startRole,
  until,
  waitReady,
  VALKEY,
} from './lib.mjs';

assertIsolated();
await assertPortsFree();
const want = (process.argv[2] ?? 'all').split(',');
const { scenario, finish, report } = makeReporter('phase-9-6-scenarios');
// Windows has no SIGTERM: Node's kill() ends the process at once, so a graceful-shutdown scenario would measure nothing.
const NEEDS_POSIX_SIGNALS = new Set(['SD-1', 'SD-2']);
const run = (id, title, fn) => {
  if (!(want.includes('all') || want.includes(id))) return Promise.resolve();
  if (process.platform === 'win32' && NEEDS_POSIX_SIGNALS.has(id)) {
    console.log(`== ${id} SKIPPED: SIGTERM does not exist on Windows; this scenario runs on Linux (CI)`);
    report.scenarios.push({ id, title, status: 'SKIPPED', checks: [], measurements: {}, notes: ['not run on win32'] });
    return Promise.resolve();
  }
  return scenario(id, title, fn);
};
const t = () => Date.now();
const secs = (from, to = t()) => Math.round((to - from) / 100) / 10;

async function startCore(names = ['api', 'workers', 'gw-a']) {
  for (const n of names) startRole(n);
  const ok = await Promise.all(names.map((n) => waitReady(n)));
  return ok.every(Boolean);
}
const count = (q) => Number(sql(q));
const pgReady = () => {
  try {
    sql('SELECT 1');
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------- PostgreSQL
await run(
  'PG-1',
  'PostgreSQL unavailable at API start: the process stays up but NOT ready, and becomes ready by itself once PostgreSQL is back',
  async (c) => {
    fault('stop', POSTGRES);
    const t0 = t();
    const api = startRole('api');
    const live = async () => {
      try {
        return (await fetch('http://127.0.0.1:9100/livez')).status === 200;
      } catch {
        return false;
      }
    };
    c.check('the process is listening (liveness answers)', await until(live, 30_000, 100), `${secs(t0)} s`);
    await sleep(3000);
    const r = await readyz(OPS.api);
    c.check(
      'readiness is 503 and names PostgreSQL as the failed dependency',
      r.status === 503 && r.body?.checks?.some((k) => k.name === 'postgresql' && !k.ok),
      JSON.stringify(r.body?.checks ?? []),
    );
    c.note(
      `the process did not exit (exit=${JSON.stringify(api.exit)}): an orchestrator that restarts only on liveness failure keeps it, and one that gates traffic on /readyz does not route to it`,
    );
    fault('start', POSTGRES);
    await until(async () => pgReady(), 60_000);
    const t1 = t();
    c.check(
      'the same process becomes ready after PostgreSQL returns, without a restart',
      (await waitReady('api', 60_000)) && api.exit === null,
    );
    c.measure('PostgreSQL accepting connections to API ready, seconds', secs(t1));
  },
);

await run(
  'PG-2',
  'PostgreSQL stops while the roles run: readiness, bounded failure, recovery without a restart, no lost or revived state',
  async (c) => {
    c.check('API, Workers and Gateway ready', await startCore());
    const live = await new User().register('live');
    const loggedOut = await new User().register('out');
    const outReplay = loggedOut.replay();
    await loggedOut.http('POST', '/v1/account/logout', {});
    const deleted = await new User().register('del');
    const delReplay = deleted.replay();
    const delRes = await deleted.http('POST', '/v1/account/delete', { password: (await import('./lib.mjs')).PASSWORD });
    const migrations = count('SELECT count(*) FROM jingle_migrations.applied');
    const arils = count('SELECT count(*) FROM identity.users');
    c.check('a profile read works before the outage', (await live.http('GET', '/v1/profile')).status === 200);
    c.check('the deletion request was accepted', delRes.status < 300, `status ${delRes.status}`);

    const tStop = t();
    fault('stop', POSTGRES);
    const detected = await until(async () => (await readyz(OPS.api)).status === 503, 30_000, 100);
    const tDetect = t();
    c.check('API readiness turns 503 while PostgreSQL is down', detected, `${secs(tStop, tDetect)} s`);
    c.measure('API detection seconds (readyz 503)', secs(tStop, tDetect));
    c.check(
      'Workers readiness turns 503',
      await until(async () => (await readyz(OPS.workers)).status === 503, 30_000, 100),
    );
    const tReq = t();
    const during = await live.tryStatus('GET', '/v1/profile', undefined, 20_000);
    c.check(
      'a request during the outage fails fast and cleanly (no 200, no hang)',
      during !== 200 && t() - tReq < 15_000,
      `status ${during} in ${secs(tReq)} s`,
    );
    const writes = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        live.tryStatus('PUT', '/v1/profile/visibility', { mode: i % 2 ? 'online' : 'invisible' }, 15_000),
      ),
    );
    c.check(
      'no write succeeded while PostgreSQL was down',
      writes.every((s) => s !== 200),
      JSON.stringify(writes),
    );

    const tUp = t();
    fault('start', POSTGRES);
    await until(async () => pgReady(), 60_000);
    const tPg = t();
    const apiBack = await until(() => isReady('api'), 60_000, 50);
    const tReady = t();
    c.check(
      'the SAME API process becomes ready again, without a restart',
      apiBack && procs.api.exit === null,
      `${secs(tPg, tReady)} s after PostgreSQL accepted connections`,
    );
    c.measure('PostgreSQL start command to accepting connections, seconds', secs(tUp, tPg));
    c.measure('API ready after PostgreSQL accepts connections, seconds', secs(tPg, tReady));
    let first = 0;
    await until(async () => (first = await live.tryStatus('GET', '/v1/profile', undefined, 5000)) === 200, 30_000, 100);
    c.check(
      'the first real request succeeds with the old session',
      first === 200,
      `${secs(tPg)} s after PostgreSQL accepted connections`,
    );
    c.measure('first successful real request, seconds after PostgreSQL accepted connections', secs(tPg));
    c.check(
      'Workers ready again (no restart)',
      (await until(() => isReady('workers'), 60_000)) && procs.workers.exit === null,
    );
    c.check(
      'a write succeeds after recovery',
      (await live.tryStatus('PUT', '/v1/profile/visibility', { mode: 'online' })) === 200,
    );
    c.check('migration history intact', count('SELECT count(*) FROM jingle_migrations.applied') === migrations);
    c.check('no identity row was added or lost by the outage', count('SELECT count(*) FROM identity.users') === arils);
    c.check('the logged-out session is still refused', (await outReplay.tryStatus('GET', '/v1/profile')) !== 200);
    c.check('the deleted account is not revived', (await delReplay.tryStatus('GET', '/v1/profile')) !== 200);
  },
);

await run(
  'PG-3',
  'PostgreSQL restart (docker restart): pool reconnects, in-flight retries do not duplicate durable effects',
  async (c) => {
    c.check('roles ready', await startCore());
    const u = await new User().register('rs');
    const before = count(`SELECT count(*) FROM profiles.user_profiles WHERE username = '${u.username}'`);
    const t0 = t();
    fault('restart', POSTGRES);
    const results = [];
    for (let i = 0; i < 15; i += 1) {
      results.push(await u.tryStatus('PUT', '/v1/profile/visibility', { mode: i % 2 ? 'online' : 'invisible' }, 5000));
      await sleep(500);
    }
    c.note(`statuses during and after the restart: ${results.join(',')}`);
    c.check(
      'the pool recovered: late writes succeed',
      results.slice(-3).every((s) => s === 200),
      results.slice(-3).join(','),
    );
    c.measure(
      'restart command to first successful write, seconds',
      secs(t0, t0 + 500 * (results.findIndex((s) => s === 200) + 1)),
    );
    c.check(
      'retrying the same write is idempotent (still exactly one profile row)',
      count(`SELECT count(*) FROM profiles.user_profiles WHERE username = '${u.username}'`) === before,
    );
    c.check('readiness is ready', await waitReady('api', 30_000));
  },
);

await run(
  'PG-4',
  'PostgreSQL unreachable without a refusal (docker pause): timeouts are bounded, readiness reflects it, recovery follows',
  async (c) => {
    c.check('roles ready', await startCore(['api', 'workers']));
    const u = await new User().register('hang');
    fault('pause', POSTGRES);
    const t0 = t();
    const status = await u.tryStatus('GET', '/v1/profile', undefined, 60_000);
    const took = t() - t0;
    c.check(
      'a request against a black-holed database ends within 30 s with a failure',
      status !== 200 && took < 30_000,
      `status ${status} after ${secs(t0)} s`,
    );
    c.measure('request failure seconds', secs(t0));
    c.check(
      'readiness reports not ready',
      await until(async () => (await readyz(OPS.api)).status === 503, 30_000, 200),
    );
    fault('unpause', POSTGRES);
    const tBack = t();
    c.check(
      'the API becomes ready again without a restart',
      (await until(() => isReady('api'), 60_000)) && procs.api.exit === null,
    );
    c.measure('ready seconds after unpause', secs(tBack));
    c.check('requests work again', (await u.tryStatus('GET', '/v1/profile')) === 200);
  },
);

// ---------------------------------------------------------------- Valkey
await run('VK-1', 'Valkey unavailable at API start', async (c) => {
  fault('stop', VALKEY);
  const t0 = t();
  const api = startRole('api');
  const exit = await Promise.race([api.exited, sleep(45_000).then(() => null)]);
  const ready = await isReady('api');
  c.note(exit ? `the process exited with code ${exit.code} after ${secs(t0)} s` : 'the process kept running');
  c.check('the API is NOT reported ready while Valkey is missing', !ready, exit ? 'exited' : 'running, readiness 503');
  fault('start', VALKEY);
  await until(async () => (await isReady('api')) || procs.api.exit !== null, 60_000);
  if (procs.api.exit !== null) startRole('api');
  const t1 = t();
  c.check('the API is ready once Valkey is back', await waitReady('api'));
  c.measure('seconds from Valkey start to a ready API', secs(t1));
});

await run(
  'VK-2',
  'Valkey stops and restarts while running: fail closed, empty-Valkey recovery, resubscription, no duplicate notification',
  async (c) => {
    c.check('roles ready', await startCore());
    const live = await new User().register('vlive');
    const out = await new User().register('vout');
    const outReplay = out.replay();
    await out.http('POST', '/v1/account/logout', {});
    const watcher = await new User().register('vw');
    const target = await new User().register('vt');
    await watcher.connect(3001);
    await target.http('PUT', '/v1/profile/visibility', { mode: 'invisible' });
    sql(`INSERT INTO social.saved_users (owner_user_id, saved_user_id, notify_online)
       SELECT o.user_id, s.user_id, true FROM profiles.user_profiles o, profiles.user_profiles s
        WHERE o.username = '${watcher.username}' AND s.username = '${target.username}'`);
    await watcher.http('PUT', '/v1/profile/notifications', { savedUserOnline: true }); // per-person opt-in
    await target.connect(3001); // presence needs a live connection
    await sleep(33_000); // a freshly started store keeps notifications quiet for 30 s
    await target.http('PUT', '/v1/profile/visibility', { mode: 'online' });
    c.check(
      'control: before the outage the watcher is told that the saved user came online',
      await until(() => watcher.of('notification.saved_user_online').length > 0, 20_000, 100),
    );
    await target.http('PUT', '/v1/profile/visibility', { mode: 'invisible' });
    await sleep(1000);
    const profileBefore = count('SELECT count(*) FROM profiles.user_profiles');

    const t0 = t();
    fault('stop', VALKEY);
    c.check(
      'API readiness turns 503',
      await until(async () => (await readyz(OPS.api)).status === 503, 30_000, 100),
      `${secs(t0)} s`,
    );
    c.check(
      'the Gateway readiness turns 503',
      await until(async () => (await readyz(OPS['gw-a'])).status === 503, 30_000, 100),
    );
    const during = await live.tryStatus('GET', '/v1/profile', undefined, 15_000);
    c.check(
      'during the outage the revoked session is refused (never 200)',
      (await outReplay.tryStatus('GET', '/v1/profile', undefined, 15_000)) !== 200,
    );
    c.note(
      `a live session during the outage answered ${during} (fail-closed or served from PostgreSQL, never a bypass)`,
    );
    fault('start', VALKEY);
    const tUp = t();
    c.check(
      'API ready again without a restart',
      (await until(() => isReady('api'), 60_000)) && procs.api.exit === null,
    );
    c.measure('API ready seconds after Valkey start', secs(tUp));
    c.check(
      'Gateway ready again without a restart',
      (await until(() => isReady('gw-a'), 60_000)) && procs['gw-a'].exit === null,
    );
    c.check(
      'Workers ready again without a restart',
      (await until(() => isReady('workers'), 60_000)) && procs.workers.exit === null,
    );
    c.check(
      'the revoked session is still refused after the restart (Valkey came back EMPTY)',
      (await outReplay.tryStatus('GET', '/v1/profile')) !== 200,
    );
    c.check(
      'the live registered session still works (rebuilt from PostgreSQL)',
      await until(async () => (await live.tryStatus('GET', '/v1/profile')) === 200, 30_000, 200),
    );
    c.check(
      'no profile row appeared or vanished',
      count('SELECT count(*) FROM profiles.user_profiles') === profileBefore,
    );
    // The gateway must have resubscribed and the watcher must still be connected or able to reconnect.
    if (watcher.ws?.readyState !== 1) await watcher.connect(3001).catch(() => undefined);
    const noticesBefore = watcher.of('notification.saved_user_online').length;
    // Design (notifications service, recovery window): after a Valkey reset every lease is new, so nothing is announced for 30 s.
    // FINDING (recorded, not hidden): the window opens when the Gateway's housekeeping round (every 5 s) or the Workers' epoch
    // check (every 10 s) DETECTS the reset, not at the reset itself. A presence change inside that detection lag is not
    // suppressed. The window is therefore asserted from the first housekeeping round after recovery (design constant 5 s).
    await sleep(5_500);
    await target.http('PUT', '/v1/profile/visibility', { mode: 'invisible' });
    await target.http('PUT', '/v1/profile/visibility', { mode: 'online' });
    await sleep(4000);
    c.check(
      'during the recovery window after the reset NO notification is sent (no flood of false "is online")',
      watcher.of('notification.saved_user_online').length === noticesBefore,
    );
    await sleep(Math.max(0, 37_000 - (t() - tUp))); // up to 5 s detection lag plus the 30 s window
    let told = false;
    for (let i = 0; i < 6 && !told; i += 1) {
      await target.http('PUT', '/v1/profile/visibility', { mode: 'invisible' });
      await sleep(500);
      await target.http('PUT', '/v1/profile/visibility', { mode: 'online' });
      told = await until(() => watcher.of('notification.saved_user_online').length > noticesBefore, 4_000, 100);
    }
    c.check('after the window a presence change reaches the watcher through the re-established subscription', told);
    await sleep(3000);
    c.check(
      'and exactly once (no duplicate notification)',
      watcher.of('notification.saved_user_online').length === noticesBefore + 1,
      `${watcher.of('notification.saved_user_online').length - noticesBefore}`,
    );
    await watcher.close();
    await target.close();
  },
);

// ---------------------------------------------------------------- processes
await run(
  'API-1',
  'API process killed (SIGKILL): detection, restart, readiness, first real request, session correctness',
  async (c) => {
    c.check('roles ready', await startCore(['api', 'workers']));
    const u = await new User().register('apik');
    const gone = await new User().register('apig');
    const goneReplay = gone.replay();
    await gone.http('POST', '/v1/account/logout', {});
    const tKill = t();
    await kill('api');
    const tDead = procs.api.exit.at;
    const detected = await until(async () => (await readyz(OPS.api)).status === 0, 10_000, 20);
    const tDetect = t();
    c.check('the health endpoint stops answering', detected);
    const tStart = t();
    startRole('api');
    c.check('the new process becomes ready', await waitReady('api'));
    const tReady = t();
    let first = 0;
    await until(async () => (first = await u.tryStatus('GET', '/v1/profile', undefined, 5000)) === 200, 30_000, 50);
    const tFirst = t();
    c.check('the first real request succeeds with the pre-crash session', first === 200);
    c.check('a revoked session stays refused', (await goneReplay.tryStatus('GET', '/v1/profile')) !== 200);
    c.measure('kill to process exit, ms', tDead - tKill);
    c.measure('kill to detected-down (harness poll), seconds', secs(tKill, tDetect));
    c.measure('restart initiated to ready, seconds', secs(tStart, tReady));
    c.measure('restart initiated to first real request, seconds', secs(tStart, tFirst));
    c.measure('kill to first real request (total), seconds', secs(tKill, tFirst));
    c.note('the harness restarts the process itself: orchestrator detection and scheduling are NOT included');
  },
);

await run(
  'GW-1',
  'Realtime Gateway killed during a call: clients lose the socket, reconnect, state and Recent Users are consistent',
  async (c) => {
    c.check('roles ready', await startCore());
    const a = await new User().register('ga');
    const b = await new User().register('gb');
    await a.http('PUT', '/v1/profile/visibility', { mode: 'online' });
    await b.http('PUT', '/v1/profile/visibility', { mode: 'online' });
    await a.connect(3001);
    await b.connect(3001);
    a.send('match.join', {});
    b.send('match.join', {});
    c.check(
      'both users are matched',
      await until(() => a.of('match.found').length > 0 && b.of('match.found').length > 0, 30_000, 100),
    );
    c.check(
      'the call is active',
      await until(() => a.of('call.active').length > 0 && b.of('call.active').length > 0, 20_000, 100),
    );
    const callsBefore = count('SELECT count(*) FROM matching.matches');
    const tKill = t();
    await kill('gw-a');
    c.check(
      'both clients observe the lost connection',
      await until(() => a.closeCodes.length > 0 && b.closeCodes.length > 0, 10_000, 50),
    );
    const tStart = t();
    startRole('gw-a');
    c.check('the Gateway becomes ready', await waitReady('gw-a'));
    const tReady = t();
    await Promise.all([a.connect(3001), b.connect(3001)]);
    const tBack = t();
    c.check('both clients reconnected with their old sessions', a.ws.readyState === 1 && b.ws.readyState === 1);
    c.measure('Gateway restart initiated to ready, seconds', secs(tStart, tReady));
    c.measure('kill to both clients reconnected, seconds', secs(tKill, tBack));
    a.send('match.state', { callId: a.callId });
    c.check(
      'the server still holds the call for the reconnected user',
      await until(() => a.of('match.state').some((e) => e.data?.state === 'in_call'), 15_000, 100),
      JSON.stringify(a.of('match.state').at(-1)?.data ?? {}),
    );
    c.check(
      'no call was created or lost by the Gateway failure',
      count('SELECT count(*) FROM matching.matches') === callsBefore,
    );
    // J13 carry-forward: the partner's page went through a reconnect, THEN the call ends: the Recent Users entry must still arrive.
    a.send('call.end');
    c.check(
      'after the reconnect, the partner still receives call.ended WITH a Recent Users entry',
      await until(() => b.of('call.ended').some((e) => e.data?.recent?.ref), 20_000, 100),
      JSON.stringify(b.of('call.ended').at(-1)?.data ?? {}),
    );
    await a.close();
    await b.close();
  },
);

// ---------------------------------------------------------------- Workers and the outbox
/** Writes `n` visibility changes spread over several users (events of one user are handled strictly in order, one per pass). */
async function makeUsers(k, tag) {
  return Promise.all(Array.from({ length: k }, (_, i) => new User().register(`${tag}${i}`)));
}
async function backlog(users, n) {
  const per = Math.ceil(n / users.length);
  await Promise.all(
    users.map(async (user) => {
      for (let i = 0; i < per; i += 1)
        await user.http('PUT', '/v1/profile/visibility', { mode: i % 2 ? 'online' : 'invisible' });
    }),
  );
}
/** Statistics are always relative to a mark taken before the scenario produced anything, so older runs cannot disturb them. */
const mark = () => count('SELECT coalesce(max(event_id), 0) FROM platform.outbox_events');
const pendingSince = (since) =>
  count(`SELECT count(*) FROM platform.outbox_events WHERE status = 'pending' AND event_id > ${since}`);
const stat = (since) => ({
  produced: count(`SELECT count(*) FROM platform.outbox_events WHERE event_id > ${since}`),
  dispatched: count(`SELECT count(*) FROM platform.outbox_events WHERE status = 'dispatched' AND event_id > ${since}`),
  pending: pendingSince(since),
  dead: count(`SELECT count(*) FROM platform.outbox_events WHERE status = 'dead' AND event_id > ${since}`),
  retried: count(`SELECT count(*) FROM platform.outbox_events WHERE attempts > 0 AND event_id > ${since}`),
});
const noDoubleEffects = () =>
  count(
    'SELECT count(*) FROM (SELECT consumer_name, event_id FROM platform.consumed_events GROUP BY 1,2 HAVING count(*) > 1) d',
  ) === 0;

await run(
  'WK-1',
  'Workers killed in the middle of draining a backlog: nothing lost, nothing taken twice, backlog drains after restart',
  async (c) => {
    c.check('API ready', await startCore(['api']));
    const users = await makeUsers(20, 'wk');
    const since = mark();
    await backlog(users, 400);
    const base = stat(since);
    c.check('a backlog exists while no Workers run', base.pending > 100, `${base.pending} pending`);
    startRole('workers');
    await waitReady('workers');
    await until(() => pendingSince(since) < base.pending, 30_000, 50);
    await kill('workers');
    const mid = stat(since);
    c.check(
      'the kill interrupted the drain (events remain pending)',
      mid.pending > 0 && mid.pending < base.pending,
      `${mid.pending} pending of ${base.pending}`,
    );
    const t0 = t();
    startRole('workers');
    c.check('restarted Workers become ready', await waitReady('workers'));
    c.check('the backlog drains', await until(() => pendingSince(since) === 0, 240_000, 250), `${secs(t0)} s`);
    c.measure('restart to drained, seconds', secs(t0));
    const end = stat(since);
    c.check('no event was lost (produced = dispatched)', end.produced === end.dispatched, JSON.stringify(end));
    c.check('no event died', end.dead === 0);
    c.check('no handler took effect twice', noDoubleEffects());
    c.note(`events that needed a retry: ${end.retried}`);
  },
);

await run('WK-2', 'Two Worker instances at once: every event is handled exactly once', async (c) => {
  c.check('API ready', await startCore(['api']));
  const users = await makeUsers(20, 'w2');
  const since = mark();
  await backlog(users, 300);
  startRole('workers');
  startRole('workers-2');
  c.check('both Worker instances ready', (await waitReady('workers')) && (await waitReady('workers-2')));
  c.check('the backlog drains', await until(() => pendingSince(since) === 0, 240_000, 250));
  const end = stat(since);
  c.check('produced = dispatched', end.produced === end.dispatched, JSON.stringify(end));
  c.check('no dead events', end.dead === 0);
  c.check('no (consumer, event) pair was recorded twice', noDoubleEffects());
});

await run(
  'OB-1',
  'Valkey stops while the outbox drains: events are retried with backoff, none is lost, drain completes after recovery',
  async (c) => {
    c.check('API ready', await startCore(['api']));
    const users = await makeUsers(20, 'ob');
    const since = mark();
    await backlog(users, 300);
    const base = stat(since);
    startRole('workers');
    await waitReady('workers');
    await until(() => pendingSince(since) < base.pending, 30_000, 50);
    fault('stop', VALKEY);
    await sleep(4000);
    const during = stat(since);
    c.check(
      'while Valkey is down no event is deleted and none dies',
      during.produced === base.produced && during.dead === 0,
      JSON.stringify(during),
    );
    const tUp = t();
    fault('start', VALKEY);
    c.check(
      'Workers ready again without a restart',
      (await until(() => isReady('workers'), 60_000)) && procs.workers.exit === null,
    );
    c.check(
      'the backlog drains after recovery',
      await until(() => pendingSince(since) === 0, 300_000, 250),
      `${secs(tUp)} s`,
    );
    c.measure('Valkey start to drained, seconds', secs(tUp));
    const end = stat(since);
    c.check('produced = dispatched, none dead', end.produced === end.dispatched && end.dead === 0, JSON.stringify(end));
    c.check('no handler took effect twice', noDoubleEffects());
    c.note(`events that needed a retry because of the outage: ${end.retried}`);
  },
);

// ---------------------------------------------------------------- shutdown
await run(
  'SD-1',
  'Graceful shutdown (SIGTERM) of every role: exit code 0 within the grace period; compared with SIGKILL',
  async (c) => {
    c.check('roles ready', await startCore());
    const u = await new User().register('sd');
    await u.connect(3001);
    const timings = {};
    for (const name of ['api', 'gw-a', 'workers']) {
      const t0 = t();
      procs[name].child.kill('SIGTERM');
      if (name === 'api')
        c.check(
          'while draining the API reports "draining" (not ready)',
          await until(
            async () => (await readyz(OPS.api)).body?.status === 'draining' || (await readyz(OPS.api)).status === 0,
            3000,
            25,
          ),
        );
      const exit = await Promise.race([procs[name].exited, sleep(40_000).then(() => null)]);
      timings[name] = secs(t0);
      c.check(
        `${name} exits with code 0 on SIGTERM`,
        exit?.code === 0,
        exit ? `code ${exit.code}, ${timings[name]} s` : 'did not exit within 40 s',
      );
      c.measure(`${name} SIGTERM to exit, seconds`, timings[name]);
    }
    c.check(
      'the connected client was told to reconnect (closed by the server)',
      await until(() => u.closeCodes.length > 0, 5000, 50),
      JSON.stringify(u.closeCodes.map((x) => x.code)),
    );
    c.check(
      'no outbox event was dispatched without being fully handled by the shutdown',
      count(`SELECT count(*) FROM platform.outbox_events WHERE status = 'dispatched' AND dispatched_at IS NULL`) === 0,
    );
    c.note(
      'forced termination (SIGKILL) is exercised by API-1, GW-1 and WK-1; in those the process gets no chance to drain, and the outcome is judged from durable state only',
    );
  },
);

await run(
  'SD-2',
  'Workers SIGTERM during a drain: stops after the current batch, the next start finishes the rest',
  async (c) => {
    c.check('API ready', await startCore(['api']));
    const users = await makeUsers(20, 'sd');
    const since = mark();
    await backlog(users, 300);
    const base = stat(since);
    startRole('workers');
    await waitReady('workers');
    await until(() => pendingSince(since) < base.pending, 30_000, 50);
    const t0 = t();
    procs.workers.child.kill('SIGTERM');
    const exit = await Promise.race([procs.workers.exited, sleep(40_000).then(() => null)]);
    c.check('Workers exit with code 0', exit?.code === 0, exit ? `${secs(t0)} s` : 'no exit');
    c.measure('SIGTERM to exit, seconds', secs(t0));
    const mid = stat(since);
    c.check(
      'what was not handled is still pending (nothing marked done early, nothing deleted)',
      mid.dispatched + mid.pending === mid.produced && mid.dead === 0,
      JSON.stringify(mid),
    );
    startRole('workers');
    c.check(
      'the next start drains the rest',
      (await waitReady('workers')) && (await until(() => pendingSince(since) === 0, 240_000, 250)),
    );
    const end = stat(since);
    c.check('produced = dispatched, none dead', end.produced === end.dispatched && end.dead === 0, JSON.stringify(end));
    c.check('no handler took effect twice', noDoubleEffects());
  },
);

process.exitCode = finish('scenarios.json');
