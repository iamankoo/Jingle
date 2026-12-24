#!/usr/bin/env node
/**
 * `npm run staging:verify-edge`: runs the STAGING entry proxy (infra/staging/Caddyfile, built with
 * infra/staging/Dockerfile.edge --target caddy) in a container in front of two FAKE upstreams on this host and checks the
 * routing and security rules of Phases.md task 9.1 against real TLS, HTTP and WebSocket traffic:
 *   TLS; the API rewrite to EdgeFlow; the WebSocket going straight to the gateway and never to EdgeFlow; blocked internal paths
 *   (including case, double-slash and dot-segment variants); X-Forwarded-For overwrite and trusted-proxy handling; per-source
 *   rate limits; an open WebSocket surviving a proxy reload.
 * Needs Docker and openssl. Nothing is deployed and no external service is contacted. Exit 1 when a check fails.
 *
 *   docker build -f infra/staging/Dockerfile.edge --target caddy -t jingle-staging/caddy:test .
 *   node tools/verify-staging-edge.mjs            (image: JINGLE_EDGE_IMAGE, default jingle-staging/caddy:test)
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';

const IMAGE = process.env.JINGLE_EDGE_IMAGE ?? 'jingle-staging/caddy:test';
const NAME = `jingle-edge-verify-${process.pid}`;
const NAME_TRUSTED = `${NAME}-trusted`;
const PORT = 18443;
const PORT_TRUSTED = 18444;
const work = mkdtempSync(join(tmpdir(), 'jingle-edge-'));
const results = [];
const started = [];

const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : detail ? `  (${detail})` : ''}`);
};
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// --- fake upstreams -------------------------------------------------------------------------------------------------
const edgeflowHits = [];
const gatewayHits = [];
const edgeflow = http.createServer((req, res) => {
  edgeflowHits.push({ url: req.url, headers: req.headers });
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      url: req.url,
      xff: req.headers['x-forwarded-for'] ?? null,
      proto: req.headers['x-forwarded-proto'] ?? null,
      headers: req.headers,
    }),
  );
});
const gateway = http.createServer((req, res) => {
  gatewayHits.push({ url: req.url, upgrade: false });
  res.statusCode = 426;
  res.end('upgrade required');
});
const wss = new WebSocketServer({ server: gateway });
wss.on('connection', (socket, req) => {
  gatewayHits.push({ url: req.url, upgrade: true });
  socket.on('message', (data) => socket.send(`echo:${data}`));
});
const listen = (server) => new Promise((resolve) => server.listen(0, '0.0.0.0', () => resolve(server.address().port)));

// --- helpers --------------------------------------------------------------------------------------------------------
function request(port, path, { headers = {}, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: '127.0.0.1', port, path, method, headers: { host: 'localhost', ...headers }, rejectUnauthorized: false },
      (res) => {
        const tls = res.socket?.getProtocol?.();
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body, tls }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
const waitUp = async (port) => {
  for (let i = 0; i < 60; i += 1) {
    try {
      await request(port, '/');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`the entry proxy did not come up on ${port}`);
};
const runProxy = (name, port, trusted, upstreams) => {
  docker(
    'run',
    '-d',
    '--name',
    name,
    '--add-host=host.docker.internal:host-gateway',
    '-p',
    `127.0.0.1:${port}:443`,
    '-v',
    `${work}/tls:/etc/caddy/tls:ro`,
    '-v',
    `${work}/web:/srv/jingle:ro`,
    '-e',
    'JINGLE_SITE_ADDRESS=https://localhost',
    '-e',
    `JINGLE_TRUSTED_PROXIES=${trusted}`,
    '-e',
    `JINGLE_EDGEFLOW_UPSTREAM=host.docker.internal:${upstreams.edgeflow}`,
    '-e',
    `JINGLE_GATEWAY_UPSTREAMS=host.docker.internal:${upstreams.gateway}`,
    IMAGE,
  );
  started.push(name);
};

async function main() {
  mkdirSync(join(work, 'tls'));
  mkdirSync(join(work, 'web'));
  writeFileSync(join(work, 'web', 'index.html'), '<!doctype html><title>jingle staging test</title>');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(work, 'tls', 'origin.key'),
      '-out',
      join(work, 'tls', 'origin.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
    ],
    { stdio: 'ignore' },
  );
  for (const f of ['origin.key', 'origin.pem']) execFileSync('chmod', ['644', join(work, 'tls', f)]).toString();

  const upstreams = { edgeflow: await listen(edgeflow), gateway: await listen(gateway) };
  runProxy(NAME, PORT, '127.0.0.1/32', upstreams);
  runProxy(NAME_TRUSTED, PORT_TRUSTED, '0.0.0.0/0 ::/0', upstreams); // test only: trusts every peer, as Cloudflare would be trusted
  await Promise.all([waitUp(PORT), waitUp(PORT_TRUSTED)]);

  // 0. The binary: the pinned Caddy version and the rate-limit module are really in the image.
  const modules = docker('run', '--rm', '--entrypoint', 'caddy', IMAGE, 'list-modules', '--versions');
  const version = docker('run', '--rm', '--entrypoint', 'caddy', IMAGE, 'version');
  check('the Caddy binary is the pinned version (v2.10.0)', /^v2\.10\.0\b/.test(version.trim()), version.trim());
  check(
    'the rate-limit module (http.handlers.rate_limit) is compiled into the Caddy binary',
    /^http\.handlers\.rate_limit\b/m.test(modules),
    modules.split('\n').find((l) => l.includes('rate_limit')) ?? 'absent',
  );

  // 1. TLS and headers
  const home = await request(PORT, '/');
  check('TLS 1.2 or newer is negotiated', ['TLSv1.2', 'TLSv1.3'].includes(home.tls), home.tls);
  check(
    'HSTS and nosniff headers are sent, the Server header is not',
    home.headers['strict-transport-security'] &&
      home.headers['x-content-type-options'] === 'nosniff' &&
      !home.headers.server,
  );
  check(
    'the web app is served and unknown paths fall back to it',
    home.body.includes('jingle staging test') &&
      (await request(PORT, '/some/page')).body.includes('jingle staging test'),
  );

  // 2. API route and rewrite
  edgeflowHits.length = 0;
  const api = await request(PORT, '/v1/meta?x=1');
  const apiBody = JSON.parse(api.body || '{}');
  check(
    'HTTP API requests reach EdgeFlow rewritten to /proxy/api/v1/...',
    api.status === 200 && apiBody.url === '/proxy/api/v1/meta?x=1',
    apiBody.url,
  );
  check('the API request never reaches the Realtime Gateway', gatewayHits.length === 0);

  // 3. Forwarded headers
  const spoof = JSON.parse(
    (
      await request(PORT, '/v1/meta', {
        headers: {
          'x-forwarded-for': '1.2.3.4',
          forwarded: 'for=9.9.9.9',
          'x-real-ip': '8.8.8.8',
          'cf-connecting-ip': '5.6.7.8',
        },
      })
    ).body,
  );
  check(
    'a client-supplied X-Forwarded-For is discarded and replaced by one address',
    typeof spoof.xff === 'string' && !spoof.xff.includes('1.2.3.4') && !spoof.xff.includes(',') && spoof.xff !== '',
    spoof.xff,
  );
  check(
    'Forwarded, X-Real-IP and CF-Connecting-IP are not passed to EdgeFlow',
    !spoof.headers.forwarded && !spoof.headers['x-real-ip'] && !spoof.headers['cf-connecting-ip'],
  );
  check('an untrusted peer cannot choose its address through CF-Connecting-IP', !spoof.xff.includes('5.6.7.8'));
  check('X-Forwarded-Proto is https', spoof.proto === 'https', spoof.proto);
  const viaProxy = JSON.parse(
    (
      await request(PORT_TRUSTED, '/v1/meta', {
        headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' },
      })
    ).body,
  );
  check(
    'behind a trusted proxy the address from CF-Connecting-IP is SET as X-Forwarded-For',
    viaProxy.xff === '203.0.113.9',
    viaProxy.xff,
  );

  // 4. Blocked internal paths
  const blocked = [
    '/services',
    '/services/api/instances',
    '/metrics',
    '/metrics/x',
    '/health',
    '/echo',
    '/proxy/api/v1/meta',
    '/api/x',
    '/livez',
    '/readyz',
    '/Metrics',
    '/HEALTH',
    '//metrics',
    '/%6detrics',
  ];
  edgeflowHits.length = 0;
  const gatewayBefore = gatewayHits.length;
  const statuses = [];
  for (const path of blocked) statuses.push([path, (await request(PORT, path)).status]);
  check(
    '/services, /metrics, /health, /echo and the other internal paths answer 404 (also case variants)',
    statuses.every(([, s]) => s === 404),
    JSON.stringify(statuses.filter(([, s]) => s !== 404)),
  );
  check(
    'no blocked request reached EdgeFlow or the gateway',
    edgeflowHits.length === 0 && gatewayHits.length === gatewayBefore,
  );
  edgeflowHits.length = 0;
  await request(PORT, '/v1/../metrics');
  await request(PORT, '/v1/%2e%2e/metrics');
  check(
    'dot-segment paths cannot climb out of /v1 toward an internal path',
    edgeflowHits.every((h) => !h.url.includes('..') && !h.url.toLowerCase().includes('%2e')),
    JSON.stringify(edgeflowHits.map((h) => h.url)),
  );

  // 5. WebSocket goes straight to the gateway
  edgeflowHits.length = 0;
  const wsResult = await new Promise((resolve) => {
    const ws = new WebSocket(`wss://127.0.0.1:${PORT}/ws`, {
      rejectUnauthorized: false,
      servername: 'localhost',
      headers: { host: 'localhost' },
    });
    ws.on('open', () => ws.send('hello'));
    ws.on('message', (m) => {
      ws.close();
      resolve(String(m));
    });
    ws.on('error', (e) => resolve(`error:${e.message}`));
    setTimeout(() => resolve('timeout'), 8000);
  });
  check(
    'a WebSocket upgrades through the proxy and reaches the Realtime Gateway',
    wsResult === 'echo:hello' && gatewayHits.some((h) => h.upgrade && h.url === '/ws'),
    wsResult,
  );
  check('the WebSocket never touched EdgeFlow', edgeflowHits.length === 0);

  // 6. Proxy reload with an open WebSocket (task 9.11)
  const reload = await new Promise((resolve) => {
    const ws = new WebSocket(`wss://127.0.0.1:${PORT}/ws`, {
      rejectUnauthorized: false,
      servername: 'localhost',
      headers: { host: 'localhost' },
    });
    let closed = false;
    ws.on('close', () => (closed = true));
    ws.on('open', () => {
      try {
        docker(
          'exec',
          NAME,
          'caddy',
          'reload',
          '--config',
          '/etc/caddy/Caddyfile',
          '--adapter',
          'caddyfile',
          '--address',
          'unix//tmp/caddy-admin.sock',
        );
      } catch (error) {
        return resolve(`reload failed: ${String(error.stderr ?? error.message).slice(0, 160)}`);
      }
      setTimeout(() => {
        if (closed) return resolve('closed by the reload');
        ws.once('message', (m) => {
          ws.close();
          resolve(String(m));
        });
        ws.send('after-reload');
      }, 1500);
    });
    ws.on('error', (e) => resolve(`error:${e.message}`));
    setTimeout(() => resolve('timeout'), 20000);
  });
  check('an open WebSocket survives a proxy reload', reload === 'echo:after-reload', reload);

  // 7. Per-source rate limits (last: they consume the budget)
  const codes = [];
  for (let i = 0; i < 260; i += 1) codes.push((await request(PORT, '/v1/ping')).status);
  const limited = codes.filter((c) => c === 429).length;
  check(
    'API requests beyond 200 per 10 s per source are refused with 429',
    codes.slice(0, 150).every((c) => c === 200) && limited > 0,
    `429s: ${limited}`,
  );
  const limitedResponse = await request(PORT, '/v1/ping');
  check(
    'a limited response says when to retry',
    limitedResponse.status === 429 && Boolean(limitedResponse.headers['retry-after']),
    `${limitedResponse.status} ${limitedResponse.headers['retry-after']}`,
  );
  const wsCodes = [];
  for (let i = 0; i < 45; i += 1)
    wsCodes.push((await request(PORT_TRUSTED, '/ws', { headers: { 'cf-connecting-ip': '198.51.100.7' } })).status);
  check(
    'WebSocket connection attempts beyond 30 per minute per source are refused with 429',
    wsCodes.includes(429),
    JSON.stringify(wsCodes.slice(25, 35)),
  );
  const other = await request(PORT_TRUSTED, '/v1/ping', { headers: { 'cf-connecting-ip': '198.51.100.99' } });
  check('the limit is per source: another address is not affected', other.status === 200, String(other.status));
}

try {
  await main();
} catch (error) {
  check('the verification ran to the end', false, error.message);
} finally {
  for (const name of started) {
    try {
      docker('rm', '-f', name);
    } catch {
      /* already gone */
    }
  }
  edgeflow.close();
  gateway.close();
  rmSync(work, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length === 0 ? 0 : 1);
