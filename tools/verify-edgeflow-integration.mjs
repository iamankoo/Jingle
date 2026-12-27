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
import { WebSocket } from 'ws';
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

/** Opens an anonymous browser-like session through the entry proxy and returns its cookie and CSRF token. */
const openSession = async () => {
  const response = await via('/v1/session/age', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: `https://${host}` },
    body: JSON.stringify({ adult: true }),
  });
  const cookies = [].concat(response.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]);
  return { status: response.status, cookie: cookies.join('; '), csrf: JSON.parse(response.body || '{}').csrfToken };
};
/** A WebSocket through the entry proxy to the Gateway (self-issued certificate, Host and SNI set to the staging name). */
const openSocket = (cookie, label) =>
  new Promise((resolve) => {
    const ws = new WebSocket(`wss://127.0.0.1:443/ws?ps=verify-${label}-${Date.now()}`, {
      rejectUnauthorized: false,
      servername: host,
      headers: { host, origin: `https://${host}`, cookie },
    });
    const state = { ws, closed: false, closeCode: undefined };
    ws.on('close', (code) => {
      state.closed = true;
      state.closeCode = code;
    });
    ws.on('error', () => undefined);
    ws.on('open', () => resolve(state));
    setTimeout(() => resolve(state), 10_000);
  });
const pingSocket = (state) =>
  new Promise((resolve) => {
    if (state.closed || state.ws.readyState !== WebSocket.OPEN) return resolve(false);
    const timer = setTimeout(() => resolve(false), 5000);
    state.ws.once('pong', () => {
      clearTimeout(timer);
      resolve(true);
    });
    state.ws.ping();
  });

const restore = ['edgeflow', 'http-api', 'realtime-gateway', 'postgres'];
let socket;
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

  // ------------------------------------------------------------------ 3b. a WebSocket through the proxy, kept open
  const session = await openSession();
  check(
    'an anonymous session can be opened through the entry proxy (age confirmation)',
    session.status === 200 && session.cookie.length > 0,
    String(session.status),
  );
  socket = await openSocket(session.cookie, 'a');
  check(
    'a WebSocket upgrades through the entry proxy to the Gateway and stays open',
    socket.ws.readyState === WebSocket.OPEN,
    `state ${socket.ws.readyState}`,
  );
  check('the open WebSocket answers a ping', await pingSocket(socket));

  // ------------------------------------------------------------------ 3c. what EdgeFlow adds
  const timing = compose(
    'exec',
    '-T',
    'http-api',
    'node',
    '-e',
    `(async()=>{const t=async(u,n)=>{const out=[];for(let i=0;i<n;i++){const s=performance.now();const r=await fetch(u);await r.text();if(r.status!==200)throw new Error(u+' '+r.status);out.push(performance.now()-s)}return out};const q=(a,p)=>a.slice().sort((x,y)=>x-y)[Math.floor(p/100*a.length)];await t('http://127.0.0.1:3000/v1/session',20);await t('http://edgeflow:8080/proxy/api/v1/session',20);const d=await t('http://127.0.0.1:3000/v1/session',300);const e=await t('http://edgeflow:8080/proxy/api/v1/session',300);console.log(JSON.stringify({d50:q(d,50),d95:q(d,95),e50:q(e,50),e95:q(e,95)}))})().catch((x)=>console.log(JSON.stringify({error:String(x)})))`,
  );
  const latency = JSON.parse(timing.trim().split('\n').pop());
  check(
    'the latency of the direct path and of the path through EdgeFlow was measured (300 sequential requests each)',
    latency.error === undefined,
    latency.error ?? '',
  );
  if (latency.error === undefined) {
    measure('direct API p50 / p95, ms', `${latency.d50.toFixed(2)} / ${latency.d95.toFixed(2)}`);
    measure('through EdgeFlow p50 / p95, ms', `${latency.e50.toFixed(2)} / ${latency.e95.toFixed(2)}`);
    measure(
      'EdgeFlow adds p50 / p95, ms',
      `${(latency.e50 - latency.d50).toFixed(2)} / ${(latency.e95 - latency.d95).toFixed(2)}`,
    );
    check(
      'EdgeFlow adds less than 25 ms at p95 on this host (an indicative guard, not an OD-27 objective)',
      latency.e95 - latency.d95 < 25,
      `${(latency.e95 - latency.d95).toFixed(2)} ms`,
    );
  }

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
  check(
    'EdgeFlow outage: the open WebSocket was not closed and still answers a ping',
    await pingSocket(socket),
    `closed=${socket.closed} code=${socket.closeCode}`,
  );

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
  check(
    'API outage: the open WebSocket was not closed and still answers a ping',
    await pingSocket(socket),
    `closed=${socket.closed} code=${socket.closeCode}`,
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

  // A hung (not stopped) API. EdgeFlow's upstream attempt is capped by proxy.upstream_timeout_ms (10000) and the whole
  // request by reliability.timeout.total_timeout_ms (12000); server.request_timeout_ms (5000) is the INBOUND read timeout and
  // does not apply to a request that was received completely. A retry would need to fit inside the 12 s total.
  await waitFor(okApi, 60_000);
  const hungId = `hung-${Date.now().toString(36)}-probe`;
  const baseId = `base-${Date.now().toString(36)}-probe`;
  await via('/v1/session', { headers: { 'x-request-id': baseId } });
  compose('pause', 'http-api');
  const hung = await via('/v1/session', { timeoutMs: 30_000, headers: { 'x-request-id': hungId } });
  compose('unpause', 'http-api');
  await sleep(3000);
  const attemptsOf = (id) => (compose('logs', '--since', '3m', 'http-api').match(new RegExp(id, 'g')) ?? []).length;
  const hungLines = attemptsOf(hungId);
  const baseLines = attemptsOf(baseId);
  measure('API log lines for one normal request', baseLines);
  measure('API log lines for the hung request after the API resumed', hungLines);
  check(
    'API hung: EdgeFlow sent the request once (no retry reached the API)',
    hungLines <= baseLines,
    `${hungLines} lines against ${baseLines} for a normal request`,
  );
  check(
    'API hung: the request ends as a controlled 5xx at the 10 s upstream timeout (inside the 12 s total), not a hang',
    hung.status >= 500 && hung.status < 600 && hung.ms < 12_000,
    `${hung.status} in ${hung.ms} ms`,
  );
  measure('hung API: failing request answered in ms', hung.ms);
  check(
    'API hung: the failure body reveals no internal name or address',
    !leaksInternals(hung.body),
    hung.body.slice(0, 80),
  );
  check('API hung: routing returns by itself after the API answers again', await waitFor(okApi, 60_000, 1000));

  // PostgreSQL (EdgeFlow's registry and the application's store share it here): a bounded failure, then recovery with no restart.
  socket.ws.close();
  compose('stop', 'postgres');
  const dbDown = await via('/v1/session', { timeoutMs: 30_000 });
  measure('PostgreSQL stopped: /v1/session answered with status', dbDown.status);
  measure('PostgreSQL stopped: answered in ms', dbDown.ms);
  check(
    'PostgreSQL stopped: the request ends in a bounded time without leaking internals',
    dbDown.ms < 15_000 && !leaksInternals(dbDown.body),
    `${dbDown.status} in ${dbDown.ms} ms`,
  );
  compose('start', 'postgres');
  check(
    'PostgreSQL returns: the API path recovers by itself, with no EdgeFlow or API restart',
    await waitFor(okApi, 180_000, 2000),
  );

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
  try {
    compose('unpause', 'http-api');
  } catch {
    /* not paused */
  }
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
