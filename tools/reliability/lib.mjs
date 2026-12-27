/**
 * Phase 9.6 fault-injection support. Deliberately small and closed: it can stop, start, restart, pause and unpause exactly two
 * containers (the PostgreSQL and Valkey of the disposable test environment), start and kill the application's own role processes,
 * and read the test database. It is NOT a general chaos tool: any other target is refused.
 *
 * Safety (checked before anything is touched, see `assertIsolated`): APP_ENV is development, the database host is loopback, the
 * database is the disposable development database, and both containers carry a Docker Compose project label that starts with
 * `jingle-` and run the PostgreSQL and Valkey images. Every fault is undone in `finally` blocks (`restoreDependencies`).
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { loadLocalEnv, repoRoot } from '../lib/env.mjs';

export const POSTGRES = process.env.JINGLE_POSTGRES_CONTAINER ?? 'jingle-local-postgres-1';
export const VALKEY = process.env.JINGLE_VALKEY_CONTAINER ?? 'jingle-local-valkey-1';
export const ORIGIN = 'http://127.0.0.1:4173';
export const API = 'http://127.0.0.1:3000';
export const OPS = { api: 9100, 'gw-a': 9101, workers: 9102, 'workers-2': 9112 };
export const PASSWORD = `rel-password-${randomUUID()}`;

const { env } = loadLocalEnv();
Object.assign(env, {
  APP_ENV: 'development',
  PUBLIC_ORIGINS: ORIGIN,
  LOG_LEVEL: 'warn',
  LIMIT_AGE_PER_SOURCE_10MIN: '10000',
  LIMIT_GUEST_PER_SOURCE_HOUR: '10000',
  LIMIT_REGISTER_PER_SOURCE_HOUR: '10000',
  DATABASE_POOL_MAX: '5',
});
export { env };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, timeoutMs, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() > deadline) return false;
    await sleep(stepMs);
  }
}
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// ---------------------------------------------------------------- isolation guard and the closed set of faults
export function assertIsolated() {
  const problems = [];
  if (env.APP_ENV !== 'development') problems.push('APP_ENV is not development');
  if (!['127.0.0.1', 'localhost', '::1'].includes(env.DATABASE_HOST ?? ''))
    problems.push('the database host is not loopback');
  if (!['jingle', 'jingle_test'].includes(env.DATABASE_NAME ?? 'jingle'))
    problems.push('the database is not a disposable one');
  for (const [name, image] of [
    [POSTGRES, /postgres/],
    [VALKEY, /valkey/],
  ]) {
    try {
      const info = JSON.parse(docker('inspect', name, '--format', '{{json .}}'));
      const project = info.Config?.Labels?.['com.docker.compose.project'] ?? '';
      if (!project.startsWith('jingle-')) problems.push(`container ${name} is not part of a jingle-* Compose project`);
      if (!image.test(info.Config?.Image ?? '')) problems.push(`container ${name} does not run the expected image`);
    } catch {
      problems.push(`container ${name} was not found`);
    }
  }
  if (problems.length) throw new Error(`refusing to inject faults: ${problems.join('; ')}`);
}
/** The roles bind fixed ports: an older process still holding them would answer for the new one and falsify every timing. */
export async function assertPortsFree() {
  const busy = [];
  for (const port of [...Object.values(OPS), 3000, 3001]) {
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
      busy.push(port);
    } catch (error) {
      if (error?.cause?.code !== 'ECONNREFUSED') busy.push(port);
    }
  }
  if (busy.length) throw new Error(`ports already in use (another role process is running?): ${busy.join(', ')}`);
}
const ACTIONS = new Set(['stop', 'start', 'restart', 'pause', 'unpause']);
const TARGETS = new Set([POSTGRES, VALKEY]);
export function fault(action, container) {
  if (!ACTIONS.has(action) || !TARGETS.has(container)) throw new Error(`fault ${action} ${container} is not allowed`);
  docker(action, container);
}
const state = (container) => {
  try {
    return JSON.parse(docker('inspect', container, '--format', '{{json .State}}'));
  } catch {
    return {};
  }
};
export async function restoreDependencies() {
  for (const c of [POSTGRES, VALKEY]) {
    const s = state(c);
    if (s.Paused) fault('unpause', c);
    if (!s.Running) fault('start', c);
  }
  await until(async () => {
    try {
      docker('exec', POSTGRES, 'pg_isready', '-U', 'postgres', '-d', env.DATABASE_NAME ?? 'jingle');
      return true;
    } catch {
      return false;
    }
  }, 60_000);
  await until(async () => state(VALKEY).Running === true && state(VALKEY).Health?.Status !== 'starting', 60_000);
}
export const sql = (query) =>
  docker('exec', POSTGRES, 'psql', '-U', 'postgres', '-d', env.DATABASE_NAME ?? 'jingle', '-tAc', query);

// ---------------------------------------------------------------- the application's own processes
export const logs = [];
export const procs = {};
export function start(name, role, over = {}) {
  const child = spawn(process.execPath, ['--import', 'tsx', `apps/server/src/roles/${role}/main.ts`], {
    cwd: repoRoot,
    env: { ...env, INSTANCE_ID: name, ...over },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const entry = { child, exit: null, output: [] };
  const keep = (d) => {
    entry.output.push(String(d));
    logs.push(`[${name}] ${d}`);
    if (entry.output.length > 200) entry.output.shift();
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  entry.exited = new Promise((resolve) =>
    child.once('exit', (code, signal) => {
      entry.exit = { code, signal, at: Date.now() };
      resolve(entry.exit);
    }),
  );
  procs[name] = entry;
  return entry;
}
export const ROLE = { api: 'http-api', 'gw-a': 'realtime-gateway', workers: 'workers', 'workers-2': 'workers' };
export const EXTRA = { 'workers-2': { WORKERS_OPS_PORT: '9112' } };
export const startRole = (name) => start(name, ROLE[name], EXTRA[name] ?? {});
export const readyz = async (port) => {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/readyz`, { signal: AbortSignal.timeout(3000) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } catch {
    return { status: 0, body: {} };
  }
};
export const isReady = async (name) => (await readyz(OPS[name])).status === 200;
export const waitReady = (name, timeoutMs = 90_000) => until(() => isReady(name), timeoutMs);
export async function stopAll() {
  for (const [name, e] of Object.entries(procs)) {
    if (e.exit === null) {
      e.child.kill('SIGKILL');
      await e.exited;
    }
    Reflect.deleteProperty(procs, name);
  }
}
export function kill(name, signal = 'SIGKILL') {
  procs[name].child.kill(signal);
  return procs[name].exited;
}

// ---------------------------------------------------------------- a synthetic user
export class User {
  jar = new Map();
  events = [];
  closeCodes = [];
  page = randomUUID();
  ws = null;
  beat = null;
  async http(method, path, body, { timeoutMs = 10_000 } = {}) {
    const headers = { origin: ORIGIN, 'x-page-session': this.page };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.csrf) headers['x-csrf-token'] = this.csrf;
    const res = await fetch(`${API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      this.jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    const data = await res.json().catch(() => ({}));
    if (data.csrfToken) this.csrf = data.csrfToken;
    return { status: res.status, data };
  }
  /** Status only; a refused connection or a timeout is 0. */
  async tryStatus(method, path, body, timeoutMs) {
    try {
      return (await this.http(method, path, body, { timeoutMs })).status;
    } catch {
      return 0;
    }
  }
  async register(tag) {
    await this.http('POST', '/v1/session/age', { adult: true });
    this.username = `rel${tag}x${Date.now() % 100000}`.slice(0, 20);
    this.email = `rel-${tag}-${randomUUID()}@example.com`;
    const r = await this.http('POST', '/v1/account/register', {
      username: this.username,
      email: this.email,
      password: PASSWORD,
      confirmPassword: PASSWORD,
    });
    if (r.status !== 200 && r.status !== 201) throw new Error(`register failed: ${r.status}`);
    return this;
  }
  /** A copy of this browser state, to replay a session later. */
  replay() {
    const c = new User();
    for (const [k, v] of this.jar) c.jar.set(k, v);
    c.csrf = this.csrf;
    c.page = this.page;
    return c;
  }
  connect(port = 3001) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?ps=${this.page}`, {
        origin: ORIGIN,
        headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      });
      const timer = setTimeout(() => reject(new Error('connect timeout')), 15_000);
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.event === 'heartbeat.ack') return;
        this.events.push({ ...m, at: Date.now() });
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
        this.closeCodes.push({ code, at: Date.now() });
        clearInterval(this.beat);
      });
      ws.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      this.ws = ws;
      this.beat = setInterval(() => this.send('heartbeat'), 5_000);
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
      await Promise.race([closed, sleep(2000)]);
    }
  }
}

// ---------------------------------------------------------------- reporting
export function makeReporter(name) {
  const report = { suite: name, startedAt: new Date().toISOString(), scenarios: [] };
  return {
    report,
    async scenario(id, title, fn) {
      const entry = { id, title, status: 'PASS', checks: [], measurements: {}, notes: [] };
      const t0 = Date.now();
      const ctx = {
        check(label, ok, detail = '') {
          entry.checks.push({ label, ok: Boolean(ok), detail: String(detail) });
          console.log(`  ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` (${detail})` : ''}`);
          if (!ok) entry.status = 'FAIL';
        },
        measure(label, value) {
          entry.measurements[label] = value;
          console.log(`  measured ${label} = ${value}`);
        },
        note: (text) => entry.notes.push(text),
      };
      console.log(`== ${id} ${title}`);
      try {
        await fn(ctx);
      } catch (error) {
        entry.status = 'FAIL';
        entry.checks.push({
          label: 'scenario completed without an exception',
          ok: false,
          detail: String(error?.message ?? error).slice(0, 300),
        });
        console.log(`  FAIL exception: ${String(error?.message ?? error).slice(0, 300)}`);
      } finally {
        try {
          await stopAll();
          await restoreDependencies();
        } catch (error) {
          entry.status = 'FAIL';
          entry.notes.push(`cleanup failed: ${String(error?.message ?? error).slice(0, 200)}`);
        }
        entry.seconds = Math.round((Date.now() - t0) / 100) / 10;
        report.scenarios.push(entry);
      }
    },
    finish(file) {
      report.finishedAt = new Date().toISOString();
      report.failed = report.scenarios.filter((s) => s.status === 'FAIL').map((s) => s.id);
      const dir = join(repoRoot, 'test-reports', 'reliability');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), JSON.stringify(report, null, 2));
      writeFileSync(join(dir, `${file}.log`), logs.slice(-2000).join(''));
      const skipped = report.scenarios.filter((s) => s.status === 'SKIPPED').length;
      console.log(
        `${report.scenarios.length - report.failed.length - skipped}/${report.scenarios.length} scenarios passed, ${skipped} skipped`,
      );
      return report.failed.length === 0 ? 0 : 1;
    },
  };
}
