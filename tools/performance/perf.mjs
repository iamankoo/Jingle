#!/usr/bin/env node
/**
 * Phase 9.5 performance and recovery measurements against the REAL application processes (HTTP API, two Realtime Gateways,
 * Background Workers), real PostgreSQL and real Valkey. Development environment only: run `npm run dev:deps` and
 * `npm run db:migrate` first; the script starts the roles itself, so nothing else may use ports 3000, 3001, 3011, 910x.
 *
 *   node tools/performance/perf.mjs api        # OD-27 API latency and 100 requests/second
 *   node tools/performance/perf.mjs realtime   # 1,000 connections, delivery latency, presence propagation
 *   node tools/performance/perf.mjs recovery   # process recovery and outbox drain
 *
 * Synthetic users only (`perf*` names, `@example.com`). Each mode has a hard time limit and writes a machine-readable
 * result to test-reports/performance/<mode>.json. The exit code is 1 when a target of the owner-approved provisional
 * objectives (OD-27) is missed or a correctness check fails; the numbers describe THIS host and are not a capacity claim.
 *
 * Variables: PERF_USERS (default per mode), PERF_RATE (100), PERF_HOLD_S (60), JINGLE_POSTGRES_CONTAINER,
 * JINGLE_VALKEY_CONTAINER, DATABASE_POOL_MAX.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { loadLocalEnv, repoRoot } from '../lib/env.mjs';

const MODE = process.argv[2] ?? 'api';
const ORIGIN = 'http://127.0.0.1:4173';
const API = 'http://127.0.0.1:3000';
const POSTGRES = process.env.JINGLE_POSTGRES_CONTAINER ?? 'jingle-local-postgres-1';
const VALKEY = process.env.JINGLE_VALKEY_CONTAINER ?? 'jingle-local-valkey-1';
const PASSWORD = `perf-password-${randomUUID()}`;
/** The owner-approved provisional objectives (OD-27). */
const OD27 = {
  p50: 100,
  p95: 250,
  p99: 500,
  rps: 100,
  connections: 1000,
  deliveryP95: 200,
  presenceS: 2,
  recoveryS: 60,
  drainS: 300,
};
const HARD_LIMIT_MS = { api: 6 * 60_000, realtime: 25 * 60_000, recovery: 12 * 60_000 }[MODE] ?? 600_000;

const { env } = loadLocalEnv();
Object.assign(env, {
  APP_ENV: 'development',
  PUBLIC_ORIGINS: ORIGIN,
  LOG_LEVEL: 'warn',
  LIMIT_AGE_PER_SOURCE_10MIN: '10000',
  LIMIT_GUEST_PER_SOURCE_HOUR: '10000',
  LIMIT_REGISTER_PER_SOURCE_HOUR: '10000',
  DATABASE_POOL_MAX: process.env.DATABASE_POOL_MAX ?? '10',
});

const logs = [];
const failures = [];
const report = { mode: MODE, startedAt: new Date().toISOString(), targets: OD27, results: {}, checks: [] };
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  report.checks.push({ name, ok, detail });
  if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeoutMs, stepMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() > deadline) return false;
    await sleep(stepMs);
  }
}
const stats = (xs) => {
  if (xs.length === 0) return { n: 0 };
  const s = [...xs].sort((a, b) => a - b);
  const at = (q) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))] * 10) / 10;
  return { n: s.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: Math.round(s.at(-1) * 10) / 10 };
};
async function pool(items, size, fn) {
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}
const sql = (query) =>
  execFileSync(
    'docker',
    ['exec', POSTGRES, 'psql', '-U', 'postgres', '-d', env.DATABASE_NAME ?? 'jingle', '-tAc', query],
    {
      encoding: 'utf8',
    },
  ).trim();

// ---------------------------------------------------------------- processes and host
const processes = {};
function start(name, role, over = {}) {
  const child = spawn(process.execPath, ['--import', 'tsx', `apps/server/src/roles/${role}/main.ts`], {
    cwd: repoRoot,
    env: { ...env, INSTANCE_ID: name, ...over },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  processes[name] = child;
  return child;
}
const OPS = { api: 9100, 'gw-a': 9101, 'gw-b': 9111, workers: 9102 };
const ready = (port) =>
  until(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${port}/readyz`)).ok;
      } catch {
        return false;
      }
    },
    90_000,
    50,
  );
async function startAll({ second = true } = {}) {
  start('api', 'http-api');
  start('gw-a', 'realtime-gateway');
  if (second) start('gw-b', 'realtime-gateway', { REALTIME_GATEWAY_PORT: '3011', REALTIME_GATEWAY_OPS_PORT: '9111' });
  start('workers', 'workers');
  const ok = await Promise.all(
    Object.entries(OPS)
      .filter(([n]) => processes[n])
      .map(([, p]) => ready(p)),
  );
  check('all roles become ready', ok.every(Boolean));
}
function usage(name) {
  const pid = processes[name]?.pid;
  try {
    const rss = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) / 1024;
    const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    return { rssMiB: Math.round(rss), cpuS: (Number(f[11]) + Number(f[12])) / 100 };
  } catch {
    return null; // not Linux: process figures are unavailable and are reported as such
  }
}
const sample = () => ({
  processes: Object.fromEntries(Object.keys(processes).map((n) => [n, usage(n)])),
  dbConnections: Number(sql('SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()')),
});
function containerStats() {
  try {
    return execFileSync(
      'docker',
      ['stats', '--no-stream', '--format', '{{.Name}} cpu={{.CPUPerc}} mem={{.MemUsage}}', POSTGRES, VALKEY],
      {
        encoding: 'utf8',
      },
    )
      .trim()
      .split('\n');
  } catch {
    return null;
  }
}
function hostInfo() {
  const info = {
    os: `${os.type()} ${os.release()}`,
    node: process.version,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model,
    memoryGiB: Math.round(os.totalmem() / 2 ** 30),
    databasePoolMax: env.DATABASE_POOL_MAX,
  };
  try {
    info.postgres = sql('SHOW server_version');
    info.postgresMaxConnections = sql('SHOW max_connections');
  } catch {
    /* docker unavailable */
  }
  return info;
}

// ---------------------------------------------------------------- a synthetic user
class User {
  jar = new Map();
  events = [];
  closeCodes = [];
  page = randomUUID();
  ws = null;
  beat = null;
  port = 3001;
  async http(method, path, body, { expect } = {}) {
    const headers = { origin: ORIGIN, 'x-page-session': this.page };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf) headers['x-csrf-token'] = this.csrf;
    const res = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      this.jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    const data = await res.json().catch(() => ({}));
    if (data.csrfToken) this.csrf = data.csrfToken;
    if (!res.ok && expect !== 'any') throw new Error(`${method} ${path} -> ${res.status}`);
    return { status: res.status, data };
  }
  async register(i) {
    await this.http('POST', '/v1/session/age', { adult: true });
    this.username = `perf${i}x${Date.now() % 100000}`;
    this.email = `perf-${i}-${randomUUID()}@example.com`;
    await this.http('POST', '/v1/account/register', {
      username: this.username,
      email: this.email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
  }
  connect(port = this.port) {
    this.port = port;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ps=${this.page}`, {
        origin: ORIGIN,
        headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      });
      const timer = setTimeout(() => reject(new Error('connect timeout')), 30_000);
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        const at = performance.now();
        if (m.event === 'heartbeat.ack') return;
        this.events.push({ ...m, at });
        if (m.event === 'chat.message')
          this.send('chat.delivered', { callId: this.callId, clientMsgId: m.data.clientMsgId });
        if (m.event === 'match.found') {
          this.callId = m.data.callId;
          this.send('call.connected', { callId: this.callId, key: randomUUID() });
        }
        if (m.event === 'session.ready') {
          clearTimeout(timer);
          resolve();
        }
      });
      ws.on('close', (code) => {
        this.closeCodes.push(code);
        clearInterval(this.beat);
      });
      ws.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      this.ws = ws;
      this.beat = setInterval(() => this.send('heartbeat'), 15_000);
    });
  }
  send(event, data) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data ? { event, data } : { event }));
  }
  of(event) {
    return this.events.filter((e) => e.event === event);
  }
  async close() {
    clearInterval(this.beat);
    if (this.ws && this.ws.readyState !== WebSocket.CLOSED) {
      const closed = new Promise((r) => this.ws.once('close', r));
      this.ws.close();
      await closed;
    }
  }
}
async function registerUsers(n) {
  const users = Array.from({ length: n }, () => new User());
  const t = performance.now();
  await pool(users, 16, (u, i) => u.register(i));
  report.registrationsPerSecond = Math.round(n / ((performance.now() - t) / 1000));
  return users;
}

// ================================================================ API: latency and throughput
const MIX = [
  [0.4, 'GET', '/v1/session', 'session read'],
  [0.25, 'GET', '/v1/profile', 'profile read'],
  [0.1, 'GET', '/v1/saved', 'saved list'],
  [0.1, 'GET', '/v1/blocked', 'blocked list'],
  [0.12, 'PUT', '/v1/profile/visibility', 'profile write (visibility)'],
  [0.03, 'POST', '/v1/account/login', 'login (argon2id)'],
];
function pick() {
  let r = Math.random();
  for (const m of MIX) if ((r -= m[0]) < 0) return m;
  return MIX[0];
}
/** Open-loop load: requests are issued on schedule whatever the server does, latency is measured from the scheduled time. */
async function runPhase(users, name, fromRps, toRps, seconds) {
  const lat = [];
  const byOp = {};
  const statuses = {};
  let errors = 0;
  let sent = 0;
  const inflight = new Set();
  const t0 = performance.now();
  let issued = 0;
  while (performance.now() - t0 < seconds * 1000) {
    const elapsed = (performance.now() - t0) / 1000;
    const rps = fromRps + ((toRps - fromRps) * elapsed) / seconds;
    const due = Math.floor(elapsed * ((fromRps + rps) / 2));
    while (issued < due) {
      issued += 1;
      // request k is due at k / rate: counting from k - 1 would add one whole interval (100 ms at 10 req/s) to every latency
      const scheduled = t0 + (issued * 1000) / Math.max(1, (fromRps + rps) / 2);
      const [, method, path, label] = pick();
      const user = users[Math.floor(Math.random() * users.length)];
      const body =
        path === '/v1/profile/visibility'
          ? { mode: Math.random() < 0.5 ? 'online' : 'invisible' }
          : path === '/v1/account/login'
            ? { email: user.email, password: PASSWORD }
            : undefined;
      sent += 1;
      const p = (async () => {
        try {
          const r = await user.http(method, path, body, { expect: 'any' });
          const ms = performance.now() - Math.min(scheduled, performance.now());
          lat.push(ms);
          (byOp[label] ??= []).push(ms);
          statuses[r.status] = (statuses[r.status] ?? 0) + 1;
          if (r.status >= 400) errors += 1;
        } catch {
          errors += 1;
          statuses.timeout = (statuses.timeout ?? 0) + 1;
        }
      })();
      inflight.add(p);
      p.finally(() => inflight.delete(p));
    }
    await sleep(5);
  }
  await Promise.all(inflight);
  const seconds2 = (performance.now() - t0) / 1000;
  return {
    phase: name,
    seconds: Math.round(seconds2),
    sent,
    achievedRps: Math.round((sent / seconds2) * 10) / 10,
    errors,
    errorRate: Math.round((errors / Math.max(1, sent)) * 10000) / 100,
    statuses,
    latencyMs: stats(lat),
    byOperationMs: Object.fromEntries(Object.entries(byOp).map(([k, v]) => [k, stats(v)])),
  };
}
async function apiMode() {
  await startAll({ second: false });
  const users = await registerUsers(Number(process.env.PERF_USERS ?? 100));
  const rate = Number(process.env.PERF_RATE ?? OD27.rps);
  const hold = Number(process.env.PERF_HOLD_S ?? 60);
  report.results.before = sample();
  const phases = [];
  await runPhase(users, 'warm-up', 5, 20, 8); // not reported: JIT and connection pools
  phases.push(await runPhase(users, 'baseline', 10, 10, 15));
  phases.push(await runPhase(users, 'ramp-up', 10, rate, 20));
  report.results.duringRampEnd = sample();
  const sustained = await runPhase(users, 'sustained', rate, rate, hold);
  report.results.afterSustained = sample();
  report.results.containers = containerStats();
  phases.push(sustained);
  phases.push(await runPhase(users, 'burst', rate * 2, rate * 2, 10));
  phases.push(await runPhase(users, 'recovery', 10, 10, 15));
  report.results.phases = phases;
  const s = sustained.latencyMs;
  check(`sustained ${rate} req/s achieved (>= 98%)`, sustained.achievedRps >= rate * 0.98, `${sustained.achievedRps}`);
  check(`sustained error rate is 0%`, sustained.errors === 0, `${sustained.errors} errors`);
  check(`API p50 <= ${OD27.p50} ms`, s.p50 <= OD27.p50, `${s.p50}`);
  check(`API p95 <= ${OD27.p95} ms`, s.p95 <= OD27.p95, `${s.p95}`);
  check(`API p99 <= ${OD27.p99} ms`, s.p99 <= OD27.p99, `${s.p99}`);
  const rec = phases.at(-1);
  check(
    'after the burst the latency returns to the baseline (p95 within 2x of baseline)',
    rec.latencyMs.p95 <= Math.max(50, phases[0].latencyMs.p95 * 2),
    `${rec.latencyMs.p95} vs ${phases[0].latencyMs.p95}`,
  );
  const burst = phases.at(-2);
  report.results.burstNote = `burst at ${rate * 2} req/s for 10 s: achieved ${burst.achievedRps}, errors ${burst.errors}, p99 ${burst.latencyMs.p99} ms (informational, not an OD-27 target)`;
}

/** The gateways' own event-loop lag (a prom-client default metric), the largest of the two, in ms: tells a busy server from a busy load generator. */
async function gatewayLoopLagMs() {
  let worst = 0;
  for (const port of [9101, 9111]) {
    const text = await fetch(`http://127.0.0.1:${port}/metrics`)
      .then((r) => r.text())
      .catch(() => '');
    const v = /^nodejs_eventloop_lag_p99_seconds(?:\{[^}]*\})? ([0-9.eE+-]+)/m.exec(text)?.[1];
    if (v !== undefined) worst = Math.max(worst, Number(v) * 1000);
  }
  return Math.round(worst * 10) / 10;
}
/** Cumulative buckets of the gateways' publish-to-socket histogram (server boundary), summed over both gateways. */
async function scrapeDelivery() {
  const buckets = new Map();
  for (const port of [9101, 9111]) {
    const text = await fetch(`http://127.0.0.1:${port}/metrics`)
      .then((r) => r.text())
      .catch(() => '');
    for (const m of text.matchAll(/jingle_ws_delivery_latency_seconds_bucket\{([^}]*)\} (\d+)/g)) {
      const le = /le="([^"]+)"/.exec(m[1])?.[1];
      if (le) buckets.set(le, (buckets.get(le) ?? 0) + Number(m[2]));
    }
  }
  return buckets;
}
/** The smallest bucket bound (ms) that holds at least `q` of the observations between two scrapes: an upper bound of the percentile. */
function upperBound(before, after, q) {
  const rows = [...after.entries()]
    .map(([le, n]) => [le === '+Inf' ? Infinity : Number(le) * 1000, n - (before.get(le) ?? 0)])
    .sort((a, b) => a[0] - b[0]);
  const total = rows.at(-1)?.[1] ?? 0;
  if (total === 0) return { n: 0 };
  const hit = rows.find(([, n]) => n >= total * q);
  return hit?.[0];
}
const boundary = (before, after) => ({
  n:
    [...after.entries()].find(([le]) => le === '+Inf')?.[1] -
    ([...before.entries()].find(([le]) => le === '+Inf')?.[1] ?? 0),
  p50UpperMs: upperBound(before, after, 0.5),
  p95UpperMs: upperBound(before, after, 0.95),
  p99UpperMs: upperBound(before, after, 0.99),
});

// ================================================================ realtime
async function realtimeMode() {
  await startAll();
  const N = Number(process.env.PERF_USERS ?? OD27.connections);
  const users = await registerUsers(N);
  report.results.idle = sample();
  // ---- connections
  const times = [];
  let failed = 0;
  const t = performance.now();
  await pool(users, 50, async (u, i) => {
    const s = performance.now();
    try {
      await u.connect(i % 2 === 0 ? 3001 : 3011);
      times.push(performance.now() - s);
    } catch {
      failed += 1;
    }
  });
  const connected = users.filter((u) => u.ws?.readyState === WebSocket.OPEN).length;
  report.results.connections = {
    requested: N,
    connected,
    failed,
    seconds: Math.round((performance.now() - t) / 100) / 10,
    connectMs: stats(times),
    usage: sample(),
    containers: containerStats(),
  };
  check(`${N} concurrent WebSocket connections established and open`, connected === N, `${connected}/${N}`);
  // The counter shows identities that appear online. The first users form watcher/target pairs; the targets stay Invisible until
  // the propagation test and everybody else appears online now.
  const PAIRED = Math.min(200, N - 100);
  const pairs = users.slice(0, PAIRED).reduce((acc, u, i, a) => (i % 2 === 0 ? [...acc, [u, a[i + 1]]] : acc), []);
  const targets = new Set(pairs.map(([, t]) => t));
  await pool(
    users.filter((u) => !targets.has(u)),
    24,
    (u) => u.http('PUT', '/v1/profile/visibility', { mode: 'online' }),
  );
  const counted = () => users[0].of('presence.count').at(-1)?.data?.count;
  const visibleNow = N - targets.size;
  check(
    'the online counter reaches the number of identities that appear online',
    await until(() => counted() === visibleNow, 40_000),
    `${counted()}/${visibleNow}`,
  );
  // ---- presence propagation: a saved user becomes visible
  for (const [w] of pairs) await w.http('PUT', '/v1/profile/notifications', { savedUserOnline: true });
  for (const [w, tg] of pairs) {
    sql(
      `INSERT INTO social.saved_users (owner_user_id, saved_user_id, notify_online) SELECT o.user_id, s.user_id, true FROM profiles.user_profiles o, profiles.user_profiles s WHERE o.username = '${w.username}' AND s.username = '${tg.username}' ON CONFLICT DO NOTHING`,
    );
  }
  await sleep(35_000); // a fresh store keeps notifications quiet for 30 s
  const sentAt = new Map();
  const ackedAt = new Map();
  await pool(pairs, 10, async ([, tg]) => {
    sentAt.set(tg, performance.now());
    await tg.http('PUT', '/v1/profile/visibility', { mode: 'online' });
    ackedAt.set(tg, performance.now()); // the change is committed when the API answers
  });
  await until(() => pairs.every(([w]) => w.of('notification.saved_user_online').length > 0), 20_000);
  const prop = pairs.flatMap(([w, tg]) => w.of('notification.saved_user_online').map((n) => n.at - sentAt.get(tg)));
  const afterAck = pairs.flatMap(([w, tg]) =>
    w.of('notification.saved_user_online').map((n) => n.at - ackedAt.get(tg)),
  );
  report.results.presenceVisible = {
    watchers: pairs.length,
    received: prop.length,
    fromRequestStartMs: stats(prop),
    fromCommittedChangeMs: stats(afterAck),
    note: 'from the API answer (the change is committed) to the watcher receiving the notification; the second figure also includes the HTTP request',
  };
  check(
    'presence: every watcher is told once when a saved user becomes visible',
    pairs.every(([w]) => w.of('notification.saved_user_online').length === 1),
    `${prop.length}/${pairs.length}`,
  );
  check(
    `presence: propagation p95 <= ${OD27.presenceS * 1000} ms (from the committed change)`,
    stats(afterAck).p95 <= OD27.presenceS * 1000,
    `${stats(afterAck).p95} ms (${stats(prop).p95} ms including the request)`,
  );
  // ---- presence propagation: connection loss is visible in the online counter
  const dropped = users.slice(-100);
  await until(() => counted() === N, 30_000);
  const before = counted();
  const lost = performance.now();
  for (const u of dropped) u.ws.terminate(); // no goodbye: an unexpected loss
  const seen = await until(() => counted() <= before - 100, 90_000, 100);
  report.results.presenceLoss = {
    dropped: 100,
    secondsUntilCounterFell: seen ? Math.round((performance.now() - lost) / 100) / 10 : null,
    counterBefore: before,
  };
  await pool(dropped, 25, (u, i) => u.connect(i % 2 === 0 ? 3001 : 3011));
  check(
    'presence: the counter recovers after the dropped clients reconnect',
    await until(() => counted() === N, 60_000),
    `${counted()}/${N}`,
  );
  // ---- matching, then delivery latency under rising volume
  for (const u of users) u.send('match.join', {});
  const matched = await until(() => users.every((u) => u.of('match.found').length > 0), 120_000, 250);
  check('every queued user is matched', matched);
  const byCall = new Map();
  for (const u of users) {
    const f = u.of('match.found')[0];
    if (f) byCall.set(f.data.callId, [...(byCall.get(f.data.callId) ?? []), u]);
  }
  const calls = [...byCall.values()].filter((p) => p.length === 2);
  await until(() => calls.every((p) => p.every((u) => u.of('call.active').length > 0)), 60_000, 250);
  report.results.calls = calls.length;
  const levels = [
    { name: '1 sender per call every 2 s', both: false, gap: 2000, rounds: 5 },
    { name: '1 sender per call every 1 s', both: false, gap: 1000, rounds: 8 },
    { name: 'both senders every 1.2 s', both: true, gap: 1200, rounds: 8 },
  ];
  report.results.delivery = [];
  for (const [li, level] of levels.entries()) {
    const sent = new Map();
    const histBefore = await scrapeDelivery();
    const cpuBefore = sample().processes;
    const generatorLag = monitorEventLoopDelay({ resolution: 10 });
    generatorLag.enable();
    const slow = li === 1 ? calls.slice(0, 10).map((p) => p[1]) : []; // consumers that stop reading for a while
    for (const u of slow) u.ws._socket.pause();
    const lat = [];
    for (let r = 0; r < level.rounds; r += 1) {
      for (const [a, b] of calls) {
        for (const from of level.both ? [a, b] : [a]) {
          const id = randomUUID();
          sent.set(id, performance.now());
          from.send('chat.send', { callId: from.callId, clientMsgId: id, text: `perf ${li} ${r}` });
        }
      }
      await sleep(level.gap);
    }
    for (const u of slow) u.ws._socket.resume();
    // Wait for the stragglers (a message that arrives late is slow, not lost) and record how long that took.
    const received = new Set();
    const scan = () => {
      for (const u of users)
        for (const e of u.events)
          if (e.event === 'chat.message' && sent.has(e.data.clientMsgId)) received.add(e.data.clientMsgId);
      return received.size;
    };
    const drainStart = performance.now();
    const complete = await until(() => scan() === sent.size, 30_000, 250);
    const drainSeconds = Math.round((performance.now() - drainStart) / 100) / 10;
    const slowSet = new Set(slow);
    for (const [a, b] of calls)
      for (const to of level.both ? [a, b] : [b])
        for (const e of to.of('chat.message')) {
          const s = sent.get(e.data.clientMsgId);
          if (s !== undefined && !slowSet.has(to)) lat.push(e.at - s);
        }
    generatorLag.disable();
    const cpuAfter = sample().processes;
    const cpuSeconds = Object.fromEntries(
      Object.keys(cpuAfter).map((n) => [
        n,
        cpuAfter[n] && cpuBefore[n] ? Math.round((cpuAfter[n].cpuS - cpuBefore[n].cpuS) * 10) / 10 : null,
      ]),
    );
    const server = boundary(histBefore, await scrapeDelivery());
    const total = sent.size;
    const got = received.size;
    report.results.delivery.push({
      level: level.name,
      messages: total,
      delivered: got,
      secondsToDeliverStragglers: drainSeconds,
      perSecond: Math.round(total / ((level.rounds * level.gap) / 1000)),
      serverBoundary: server,
      cpuSecondsDuringLevel: cpuSeconds,
      loadGeneratorEventLoopLagP99Ms: Math.round(generatorLag.percentile(99) / 1e4) / 100,
      gatewayEventLoopLagP99Ms: await gatewayLoopLagMs(),
      clientObservedOneWayMs: stats(lat),
      pausedConsumers: slow.length,
      pausedStillOpen: slow.filter((u) => u.ws.readyState === WebSocket.OPEN).length,
    });
    check(
      `delivery at "${level.name}": server-boundary p95 <= ${OD27.deliveryP95} ms (publish to socket write, bucket upper bound)`,
      server.n > 0 && server.p95UpperMs <= OD27.deliveryP95,
      `p95 <= ${server.p95UpperMs} ms over ${server.n} deliveries; client-observed one-way p95 ${stats(lat).p95} ms (includes the load generator's event loop)`,
    );
    check(
      `delivery at "${level.name}": every message reaches its receiver`,
      complete,
      `${got}/${total}, stragglers after ${drainSeconds} s`,
    );
  }
  check(
    'all connections are still open after the load',
    users.filter((u) => u.ws.readyState === WebSocket.OPEN).length >= N - 0,
    `${users.filter((u) => u.ws.readyState === WebSocket.OPEN).length}/${N}`,
  );
  report.results.afterLoad = sample();
  report.results.containersAfter = containerStats();
  // ---- disconnect cleanup
  await Promise.all(users.map((u) => u.close()));
  const cleaned = await until(async () => (await (await fetch('http://127.0.0.1:9101/readyz')).text(), true), 5000);
  report.results.afterClose = { cleaned, sample: sample() };
  const errs = logs
    .join('')
    .split('\n')
    .filter((l) => /"level":(50|60)/.test(l)).length;
  report.results.errorLogLines = errs;
}

// ================================================================ recovery
async function recoveryMode() {
  await startAll({ second: false });
  const users = await registerUsers(Number(process.env.PERF_USERS ?? 60));
  await pool(users, 20, (u) => u.connect(3001));
  const kill = async (name, role, probe, over = {}) => {
    const t0 = performance.now();
    processes[name].kill('SIGKILL');
    const down = await until(
      async () =>
        !(await fetch(`http://127.0.0.1:${OPS[name]}/readyz`)
          .then((r) => r.ok)
          .catch(() => false)),
      10_000,
      20,
    );
    start(name, role, over);
    const readyOk = await ready(OPS[name]);
    const readyS = (performance.now() - t0) / 1000;
    const work = await probe();
    const workS = (performance.now() - t0) / 1000;
    return {
      process: name,
      healthFailedAfterKill: down,
      secondsToReady: Math.round(readyS * 10) / 10,
      secondsToUsefulWork: Math.round(workS * 10) / 10,
      ready: readyOk,
      usefulWork: work,
    };
  };
  const rec = [];
  rec.push(
    await kill(
      'api',
      'http-api',
      async () => (await users[0].http('GET', '/v1/session', undefined, { expect: 'any' })).status === 200,
    ),
  );
  const probeGw = async () => {
    const u = users[1];
    await u.close().catch(() => undefined);
    try {
      await u.connect(3001);
      return true;
    } catch {
      return false;
    }
  };
  rec.push(await kill('gw-a', 'realtime-gateway', probeGw));
  const probeWorkers = async () => {
    await users[2].http('PUT', '/v1/profile/visibility', { mode: 'online' });
    return until(
      () => sql("SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'") === '0',
      60_000,
      100,
    );
  };
  rec.push(await kill('workers', 'workers', probeWorkers));
  report.results.recovery = rec;
  for (const r of rec) {
    check(
      `${r.process}: ready after a kill within ${OD27.recoveryS} s (this harness restarts at once)`,
      r.ready && r.secondsToReady <= OD27.recoveryS,
      `${r.secondsToReady} s`,
    );
    check(`${r.process}: does useful work again`, r.usefulWork === true, `${r.secondsToUsefulWork} s`);
  }
  // ---- outbox backlog drain after the workers recover
  processes.workers.kill('SIGKILL');
  await sleep(500);
  const target = Number(process.env.PERF_BACKLOG ?? 3000);
  const t0 = performance.now();
  let written = 0;
  await pool(Array.from({ length: target }), 24, async () => {
    const u = users[Math.floor(Math.random() * users.length)];
    const r = await u.http(
      'PUT',
      '/v1/profile/visibility',
      { mode: Math.random() < 0.5 ? 'online' : 'invisible' },
      { expect: 'any' },
    );
    if (r.status < 300) written += 1;
  });
  const produceS = (performance.now() - t0) / 1000;
  const pending = Number(sql("SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'"));
  const t1 = performance.now();
  start('workers', 'workers');
  await ready(OPS.workers);
  const readyAfter = (performance.now() - t1) / 1000;
  const drained = await until(
    () => sql("SELECT count(*) FROM platform.outbox_events WHERE status = 'pending'") === '0',
    OD27.drainS * 1000,
    250,
  );
  const drainS = (performance.now() - t1) / 1000;
  const dead = Number(sql("SELECT count(*) FROM platform.outbox_events WHERE status = 'dead'"));
  const dup = Number(
    sql(
      'SELECT count(*) FROM (SELECT consumer_name, event_id FROM platform.consumed_events GROUP BY 1, 2 HAVING count(*) > 1) d',
    ),
  );
  const failedAttempts = Number(
    sql('SELECT coalesce(sum(attempts), 0) - count(*) FROM platform.outbox_events WHERE attempts > 1'),
  );
  report.results.outbox = {
    writes: written,
    pendingBeforeRestart: pending,
    produceSeconds: Math.round(produceS),
    produceRatePerS: Math.round(written / produceS),
    workersReadySeconds: Math.round(readyAfter * 10) / 10,
    secondsToDrainAfterRecovery: Math.round(drainS * 10) / 10,
    drainRatePerS: Math.round(pending / Math.max(0.1, drainS)),
    dead,
    duplicateConsumptions: dup,
    extraAttempts: failedAttempts,
  };
  check('the outbox accumulated a backlog while the workers were down', pending >= target * 0.25, `${pending} pending`);
  check(`the backlog drains within ${OD27.drainS} s of recovery`, drained, `${Math.round(drainS)} s`);
  check('no event is dead', dead === 0, `${dead}`);
  check('no consumer took effect twice', dup === 0, `${dup}`);
  await Promise.all(users.map((u) => u.close()));
}

// ================================================================ main
const watchdog = setTimeout(() => {
  failures.push(`the ${MODE} run exceeded its hard limit of ${HARD_LIMIT_MS / 1000} s`);
  finish();
}, HARD_LIMIT_MS);
let finishing = false;
function finish() {
  if (finishing) return;
  finishing = true;
  clearTimeout(watchdog);
  for (const child of Object.values(processes)) child.kill('SIGTERM');
  report.host = hostInfo();
  report.finishedAt = new Date().toISOString();
  report.failures = failures;
  const text = logs.join('');
  report.logChecks = {
    containsPassword: text.includes(PASSWORD),
    containsExampleEmail: text.includes('@example.com'),
    errorLogLines: text.split('\n').filter((l) => /"level":(50|60)/.test(l)).length,
  };
  if (report.logChecks.containsPassword || report.logChecks.containsExampleEmail)
    failures.push('logs contain a password or an e-mail address');
  mkdirSync(join(repoRoot, 'test-reports', 'performance'), { recursive: true });
  writeFileSync(join(repoRoot, 'test-reports', 'performance', `${MODE}.json`), JSON.stringify(report, null, 2));
  console.log(`REPORT ${JSON.stringify(report.results)}`);
  console.log(failures.length === 0 ? 'ALL CHECKS PASSED' : `FAILED: ${failures.join('; ')}`);
  setTimeout(() => process.exit(failures.length === 0 ? 0 : 1), 3000);
}
try {
  if (!['api', 'realtime', 'recovery'].includes(MODE)) throw new Error(`unknown mode ${MODE}`);
  await { api: apiMode, realtime: realtimeMode, recovery: recoveryMode }[MODE]();
} catch (error) {
  failures.push(`the run stopped: ${error.message}`);
  console.error(error);
  console.error(logs.join('').split('\n').slice(-30).join('\n'));
}
finish();
