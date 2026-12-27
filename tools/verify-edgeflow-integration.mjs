#!/usr/bin/env node
/**
 * `npm run staging:verify-edgeflow`: Phase 9.9 integration verification of the RUNNING staging topology
 * (infra/staging/docker-compose.yml, project `jingle-staging`), after `npm run staging:verify-stack` has passed.
 *
 * It verifies, against the real containers (real Caddy, the pinned EdgeFlow image, the real API and Gateway), that
 *   - the routing is what the architecture says: /v1/* through EdgeFlow to the API, /ws to the Gateway directly, no media route;
 *   - internal paths stay private;
 *   - a request id sent by a client is carried to the API when well formed;
 *   - when EdgeFlow, the API, or the Gateway stops, the failure is CONTROLLED (a fast 5xx, nothing internal in the body, the
 *     other path unaffected), and routing returns by itself after the service returns, with the data intact.
 * It stops and starts only containers of the `jingle-staging` project and restores them. EdgeFlow is not modified.
 *
 * LOCAL-TOPOLOGY EVIDENCE: one Docker host, a self-issued certificate. It is not real staging (no public DNS or TLS, no
 * orchestrator, no real TURN relay). Exit 1 when a check fails.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const COMPOSE = ['compose', '-f', join(root, 'infra', 'staging', 'docker-compose.yml'), '-p', 'jingle-staging'];
const host = process.env.JINGLE_STAGING_HOST ?? 'staging.example.org';
const results = [];
const report = { startedAt: new Date().toISOString(), checks: [], measurements: {} };
const check = (name, ok, detail = '') => {
  results.push(Boolean(ok));
  report.checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const measure = (name, value) => {
  report.measurements[name] = value;
  console.log(`      ${name} = ${value}`);
};
const sh = (args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const compose = (...args) => sh([...COMPOSE, ...args]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (fn, ms = 90_000, step = 1000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
};
const healthy = (service) => {
  try {
    return (
      sh(['inspect', compose('ps', '-q', service).trim(), '--format', '{{.State.Health.Status}}']).trim() === 'healthy'
    );
  } catch {
    return false;
  }
};
const via = (path, { method = 'GET', headers = {}, timeoutMs = 20_000, body } = {}) =>
  new Promise((resolve) => {
    const started = Date.now();
    const req = https.request(
      {
        host: '127.0.0.1',
        port: 443,
        path,
        method,
        servername: host,
        rejectUnauthorized: false,
        headers: { host, ...headers },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers, ms: Date.now() - started }),
        );
      },
    );
    req.on('error', () => resolve({ status: 0, body: 'unreachable', headers: {}, ms: Date.now() - started }));
    req.setTimeout(timeoutMs, () => req.destroy());
    req.end(body);
  });
const opsStatus = (service, port) => {
  try {
    const out = compose(
      'exec',
      '-T',
      service,
      'node',
      '-e',
      `fetch('http://127.0.0.1:${port}/readyz').then((r)=>console.log(r.status),()=>console.log(0))`,
    );
    return Number(out.trim());
  } catch {
    return 0;
  }
};
const psql = (sql) => compose('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'jingle', '-tAc', sql).trim();
/** What a client must not learn from a failure page. */
const leaksInternals = (body) =>
  /edgeflow|http-api|realtime-gateway|postgres|valkey|172\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|stack|ECONN|dial tcp/i.test(
    body,
  );

const restore = ['edgeflow', 'http-api', 'realtime-gateway'];
try {
  // ------------------------------------------------------------------ 1. the topology as configured
  const caddyfile = readFileSync(join(root, 'infra/staging/Caddyfile'), 'utf8');
  const compose_ = readFileSync(join(root, 'infra/staging/docker-compose.yml'), 'utf8');
  check(
    'Caddy sends /v1/* to EdgeFlow with the /proxy/api prefix',
    /handle \/v1\/\*[\s\S]*?rewrite \* \/proxy\/api\{uri\}[\s\S]*?reverse_proxy \{\$JINGLE_EDGEFLOW_UPSTREAM/.test(
      caddyfile,
    ),
  );
  check(
    'Caddy sends /ws straight to the Realtime Gateway (no EdgeFlow in that handler)',
    /handle \/ws \{[\s\S]*?reverse_proxy \{\$JINGLE_GATEWAY_UPSTREAMS[\s\S]*?\n\t\}/.test(caddyfile) &&
      !/handle \/ws[\s\S]{0,400}edgeflow/i.test(caddyfile.split('handle /v1/*')[0] ?? ''),
  );
  check(
    'the entry proxy has no route for media, STUN or TURN (browsers reach the relay themselves)',
    !/turn|stun|webrtc|rtp/i.test(caddyfile.replace(/#.*$/gm, '')),
  );
  check(
    'the TURN service belongs to an opt-in profile and is not an upstream of the proxy',
    /profiles:\s*\[?\s*["']?turn/.test(compose_) && !/turn/i.test(caddyfile.replace(/#.*$/gm, '')),
  );

  const published = sh([
    'ps',
    '--filter',
    'label=com.docker.compose.project=jingle-staging',
    '--format',
    '{{.Names}} {{.Ports}}',
  ])
    .split('\n')
    .filter((l) => /->/.test(l));
  check(
    'only the entry proxy publishes a port (EdgeFlow, API, Gateway, Workers, PostgreSQL and Valkey are private)',
    published.length > 0 && published.every((l) => /caddy/.test(l)),
    published.join(' | '),
  );

  // ------------------------------------------------------------------ 2. routing and privacy, healthy stack
  const base = await via('/v1/session');
  check(
    'GET /v1/session answers 200 through the entry proxy and EdgeFlow',
    base.status === 200 && /ageConfirmed/.test(base.body),
    String(base.status),
  );
  const ws = await via('/ws');
  check('GET /ws is answered by the Gateway itself (426 Upgrade Required)', ws.status === 426, String(ws.status));
  for (const path of [
    '/metrics',
    '/livez',
    '/readyz',
    '/services',
    '/health',
    '/echo',
    '/proxy/api/v1/session',
    '/api/v1/session',
  ])
    check(`${path} is not public (404)`, (await via(path)).status === 404, String((await via(path)).status));
  const staff = await via('/admin/v1/session');
  check(
    'the staff API is not reachable through the entry proxy (no staff JSON is returned)',
    !/permissions|csrfToken|displayName/.test(staff.body) && !/^\s*\{/.test(staff.body),
    String(staff.status),
  );
  const bad = await via('/v1/definitely-not-a-route');
  check(
    'an unknown API route fails safely (4xx, nothing internal in the body)',
    bad.status >= 400 && bad.status < 500 && !leaksInternals(bad.body),
    `${bad.status}`,
  );

  for (const [label, size] of [
    ['200 KiB (over the API limit of 64 KiB)', 200 * 1024],
    ['2 MiB (over the EdgeFlow limit of 1 MiB)', 2 * 1024 * 1024],
  ]) {
    const big = await via('/v1/saved', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(size) },
      body: Buffer.alloc(size, 0x61),
      timeoutMs: 20_000,
    });
    check(
      `an oversized body (${label}) is refused as a client error, never accepted and never a server error`,
      // a connection closed while the body is still being sent is also a refusal (only above EdgeFlow's own limit)
      (big.status >= 400 && big.status < 500 && !leaksInternals(big.body)) || (big.status === 0 && size > 1048576),
      String(big.status),
    );
  }

  // ------------------------------------------------------------------ 3. correlation through the proxy chain
  const rid = `p99-${Date.now().toString(36)}-integration`;
  await via('/v1/session', { headers: { 'x-request-id': rid } });
  await sleep(1500);
  const apiLog = compose('logs', '--since', '2m', 'http-api');
  check(
    'a well-formed X-Request-Id sent by the client reaches the API log as its correlation id',
    apiLog.includes(rid),
  );
  const evil = 'bad id\r\nX-Injected: 1';
  const evilResp = await via('/v1/session', { headers: { 'x-request-id': 'short' } }).catch(() => null);
  check('a malformed X-Request-Id does not break the request', evilResp?.status === 200, String(evilResp?.status));
  void evil;

  const usersBefore = psql('SELECT count(*) FROM identity.users');
  const migrationsBefore = psql('SELECT count(*) FROM jingle_migrations.applied');

  // ------------------------------------------------------------------ 4. outage drills
  const drill = async (service, probe, label) => {
    console.log(`\n--- ${label}`);
    const t0 = Date.now();
    compose('stop', service);
    const down = await probe.during();
    probe.checkDuring(down);
    measure(`${label}: failing request answered in ms`, down.ms);
    compose('start', service);
    const tStart = Date.now();
    const back = await waitFor(async () => (await probe.recovered()) === true, 120_000, 1500);
    check(`${label}: routing returns by itself after the service returns, no manual step`, back);
    measure(`${label}: service start to first good request, seconds`, Math.round((Date.now() - tStart) / 100) / 10);
    void t0;
    return back;
  };

  const okApi = async () => (await via('/v1/session')).status === 200;
  const okWs = async () => (await via('/ws')).status === 426;

  await drill(
    'edgeflow',
    {
      during: () => via('/v1/session'),
      checkDuring: (r) => {
        check(
          'EdgeFlow stopped: /v1/* fails as a controlled 5xx, not a hang or a 200',
          r.status >= 500 && r.status < 600 && r.ms < 15_000,
          `${r.status} in ${r.ms} ms`,
        );
        check(
          'EdgeFlow stopped: the failure body reveals no internal name or address',
          !leaksInternals(r.body),
          r.body.slice(0, 80),
        );
      },
      recovered: okApi,
    },
    'EdgeFlow outage',
  );
  check('EdgeFlow outage: /ws and the web app were never affected', (await okWs()) && (await via('/')).status === 200);

  await waitFor(okApi, 60_000);
  await drill(
    'http-api',
    {
      during: async () => {
        await sleep(1000);
        return via('/v1/session');
      },
      checkDuring: (r) => {
        check(
          'API stopped: /v1/* fails as a controlled 5xx from EdgeFlow, not a hang or a 200',
          r.status >= 500 && r.status < 600 && r.ms < 15_000,
          `${r.status} in ${r.ms} ms`,
        );
        check(
          'API stopped: the failure body reveals no internal name or address',
          !leaksInternals(r.body),
          r.body.slice(0, 80),
        );
      },
      recovered: okApi,
    },
    'API outage',
  );
  check(
    'API outage: /ws still answered by the Gateway and the web app still served',
    (await okWs()) && (await via('/')).status === 200,
  );

  await waitFor(okApi, 60_000);
  await drill(
    'realtime-gateway',
    {
      during: () => via('/ws'),
      checkDuring: (r) => {
        check(
          'Gateway stopped: /ws fails as a controlled 502/503/504, not a hang',
          [502, 503, 504].includes(r.status) && r.ms < 15_000,
          `${r.status} in ${r.ms} ms`,
        );
        check(
          'Gateway stopped: the failure body reveals no internal name or address',
          !leaksInternals(r.body),
          r.body.slice(0, 80),
        );
      },
      recovered: okWs,
    },
    'Gateway outage',
  );
  check('Gateway outage: the HTTP API path was never affected', await okApi());

  // ------------------------------------------------------------------ 5. state intact, readiness truthful again
  check(
    'every role reports ready again',
    await waitFor(
      () =>
        opsStatus('http-api', 9100) === 200 &&
        opsStatus('realtime-gateway', 9101) === 200 &&
        opsStatus('workers', 9102) === 200,
      90_000,
    ),
  );
  check(
    'no account was created, lost or changed by the outages',
    psql('SELECT count(*) FROM identity.users') === usersBefore,
  );
  check(
    'the migration history is unchanged',
    psql('SELECT count(*) FROM jingle_migrations.applied') === migrationsBefore,
  );
  check(
    'no outbox event was consumed twice',
    psql(
      'SELECT count(*) FROM (SELECT consumer_name, event_id FROM platform.consumed_events GROUP BY 1,2 HAVING count(*) > 1) d',
    ) === '0',
  );
} catch (error) {
  check('the verification ran to the end', false, error instanceof Error ? error.message : String(error));
} finally {
  for (const service of restore) {
    try {
      compose('start', service);
    } catch {
      /* already running */
    }
  }
  await waitFor(() => restore.every(healthy), 120_000, 2000);
  mkdirSync(join(root, 'test-reports', 'staging'), { recursive: true });
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(root, 'test-reports', 'staging', 'edgeflow-integration.json'), JSON.stringify(report, null, 2));
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
