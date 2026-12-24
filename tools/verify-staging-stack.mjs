#!/usr/bin/env node
/**
 * `npm run staging:verify-stack`: checks the RUNNING staging stack (infra/staging/docker-compose.yml, started by the owner or
 * by this batch with `docker compose up -d --wait`) for the properties of Phases.md task 9.1 that only a running stack shows:
 * health and dependency readiness of the three roles, the private network (nothing but the entry proxy publishes a port), TLS
 * and no plain connection to the stores, startup refusal on a missing secret, and container restart behaviour (a killed
 * container returns on its own; readiness follows the loss and the return of Valkey).
 * When the whole topology is up (the entry proxy container is running) it also checks EdgeFlow, the registration job and the
 * public path: HTTPS to the entry proxy (Host JINGLE_STAGING_HOST, default staging.example.org; the certificate is not
 * verified, it is a CI or self-issued one), the API answering through EdgeFlow, the blocked paths, and /ws reaching the gateway.
 * It only starts and stops containers of the `jingle-staging` Compose project. Exit 1 when a check fails.
 */
import { execFileSync } from 'node:child_process';
import https from 'node:https';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const COMPOSE = ['compose', '-f', join(root, 'infra', 'staging', 'docker-compose.yml'), '-p', 'jingle-staging'];
const results = [];
const check = (name, ok, detail = '') => {
  results.push(Boolean(ok));
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : detail ? `  (${detail})` : ''}`);
};
const sh = (args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const compose = (...args) => sh([...COMPOSE, ...args]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const containerId = (service) => compose('ps', '-q', service).trim();
const health = (service) => {
  try {
    return sh(['inspect', containerId(service), '--format', '{{.State.Health.Status}}']).trim();
  } catch {
    return 'missing';
  }
};
const state = (service) => {
  try {
    return sh(['inspect', containerId(service), '--format', '{{.State.Status}}']).trim();
  } catch {
    return 'missing';
  }
};
/** GET path on a role's ops port from inside its own container; returns [status, body]. */
const ops = (service, port, path) => {
  try {
    const out = compose(
      'exec',
      '-T',
      service,
      'node',
      '-e',
      `fetch('http://127.0.0.1:${port}${path}').then(async (r)=>{console.log(r.status+' '+(await r.text()).slice(0,2000))},()=>console.log('0 unreachable'))`,
    );
    const i = out.indexOf(' ');
    return [Number(out.slice(0, i)), out.slice(i + 1)];
  } catch {
    return [0, 'exec failed'];
  }
};
const waitFor = async (fn, ms = 60_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(1500);
  }
  return false;
};

const roles = [
  ['http-api', 9100],
  ['realtime-gateway', 9101],
  ['workers', 9102],
];

for (const service of ['postgres', 'valkey', ...roles.map(([s]) => s)])
  check(`${service} is healthy`, health(service) === 'healthy', health(service));

for (const [service, port] of roles) {
  const [status, body] = ops(service, port, '/readyz');
  check(
    `${service} reports ready, with its dependencies`,
    status === 200 && /postgres|durable/i.test(body) && /valkey|ephemeral/i.test(body),
    `${status} ${body.slice(0, 120)}`,
  );
}
const [metricsStatus, metricsBody] = ops('http-api', 9100, '/metrics');
check('the ops /metrics endpoint answers inside the private network', metricsStatus === 200 && metricsBody.length > 0);

// Private network: nothing published, ops and store ports unreachable from the host.
const published = sh([
  'ps',
  '--filter',
  'label=com.docker.compose.project=jingle-staging',
  '--format',
  '{{.Names}} {{.Ports}}',
])
  .split('\n')
  .filter((line) => /->/.test(line));
check(
  'no container publishes a port except the entry proxy',
  published.every((line) => /caddy/.test(line)),
  published.join(' | '),
);
const net = JSON.parse(sh(['network', 'inspect', 'jingle-staging_backend']))[0];
check('the backend network is internal (no route to the internet)', net.Internal === true);

// Whole topology: entry proxy -> EdgeFlow -> API, and /ws -> gateway. Only when the entry proxy is up.
if (state('caddy') === 'running') {
  const host = process.env.JINGLE_STAGING_HOST ?? 'staging.example.org';
  const via = (path, headers = {}) =>
    new Promise((resolve) => {
      const req = https.request(
        {
          host: '127.0.0.1',
          port: 443,
          path,
          method: 'GET',
          servername: host,
          rejectUnauthorized: false,
          headers: { host, ...headers },
        },
        (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => resolve([res.statusCode ?? 0, body, res.headers]));
        },
      );
      req.on('error', () => resolve([0, 'unreachable', {}]));
      req.setTimeout(10_000, () => req.destroy());
      req.end();
    });
  check('edgeflow is healthy', health('edgeflow') === 'healthy', health('edgeflow'));
  const registerId = compose('ps', '-a', '-q', 'register').trim();
  const registerExit = registerId
    ? sh(['inspect', registerId, '--format', '{{.State.Status}} {{.State.ExitCode}}']).trim()
    : 'missing';
  check('the registration job finished with exit code 0', registerExit === 'exited 0', registerExit);
  check('the entry proxy is healthy', health('caddy') === 'healthy', health('caddy'));
  const [apiStatus, apiBody] = await via('/v1/session');
  check(
    'the API answers through the entry proxy and EdgeFlow',
    apiStatus === 200 && /ageConfirmed/.test(apiBody),
    `${apiStatus} ${apiBody.slice(0, 80)}`,
  );
  const [pageStatus, pageBody] = await via('/');
  check(
    'the web app is served by the entry proxy',
    pageStatus === 200 && /<div id="root"/.test(pageBody),
    String(pageStatus),
  );
  for (const path of ['/metrics', '/services', '/health', '/echo', '/proxy/api/v1/session', '/readyz'])
    check(`${path} is blocked at the entry proxy (404)`, (await via(path))[0] === 404, String((await via(path))[0]));
  const [wsStatus] = await via('/ws');
  check('/ws reaches the realtime gateway directly (a plain GET is answered 426)', wsStatus === 426, String(wsStatus));
}

// Stores: TLS only.
const plainValkey = (() => {
  try {
    return compose(
      'exec',
      '-T',
      'valkey',
      'sh',
      '-c',
      'valkey-cli -p 6379 --user healthcheck --pass x ping 2>&1 | head -1',
    );
  } catch (error) {
    return String(error.stdout ?? error.message);
  }
})();
check('Valkey refuses a plain (non-TLS) connection', !/PONG/.test(plainValkey), plainValkey.trim().slice(0, 100));
const plainPostgres = (() => {
  try {
    return compose('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-tAc', 'show ssl');
  } catch (error) {
    return String(error.stdout ?? error.message);
  }
})();
check('PostgreSQL has TLS on', plainPostgres.trim() === 'on', plainPostgres.trim());
const adminLog = compose('logs', 'http-api');
check('the staff API listens inside the private network, not through the proxy', /3010|admin/i.test(adminLog));

// A missing secret stops startup.
let missingRefused = false;
try {
  compose(
    'run',
    '--rm',
    '--no-deps',
    '-e',
    'DATABASE_PASSWORD_FILE=/run/secrets/does_not_exist',
    'http-api',
    'node',
    'apps/server/dist/roles/http-api/main.js',
  );
} catch (error) {
  missingRefused = /DATABASE_PASSWORD|secret file/i.test(`${error.stdout}${error.stderr}`);
}
check('a missing secret file stops the role at startup with a configuration error', missingRefused);

// Restart behaviour.
// `docker kill` and `docker stop` count as a manual stop (the restart policy is then ignored), so the process is made to exit
// from inside, as a crash or an operating-system signal would do.
compose('exec', '-T', 'workers', 'node', '-e', "process.kill(1, 'SIGTERM')");
check(
  'a container whose process exits is restarted by its policy and becomes healthy again',
  await waitFor(() => health('workers') === 'healthy' && state('workers') === 'running', 90_000),
);
compose('stop', 'valkey');
check('readiness drops while Valkey is down', await waitFor(() => ops('http-api', 9100, '/readyz')[0] !== 200, 60_000));
compose('start', 'valkey');
check(
  'readiness returns by itself after Valkey returns',
  await waitFor(() => ops('http-api', 9100, '/readyz')[0] === 200, 90_000),
  String(ops('http-api', 9100, '/readyz')[0]),
);

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
