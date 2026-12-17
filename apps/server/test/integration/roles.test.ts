/**
 * The three runtime roles against the real PostgreSQL and Valkey (Phase 1, task
 * 1.3 acceptance: "roles healthy and graceful"). Spawns each role as its own
 * process, waits for /readyz, uses it, then sends SIGTERM and requires a clean
 * exit within the grace period. POSIX only (SIGTERM): runs in Codespaces and CI.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { env, repoRoot, resetDatabase } from './helpers.js';

const PORTS = { api: 4300, gateway: 4301, apiOps: 9300, gatewayOps: 9301, workersOps: 9302 };
const ORIGIN = 'http://localhost:5173';

interface Role {
  readonly name: string;
  readonly script: string;
  readonly ops: number;
  child?: ChildProcess;
  output: string;
  exit?: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

const roles: Role[] = [
  { name: 'http-api', script: 'src/roles/http-api/main.ts', ops: PORTS.apiOps, output: '' },
  { name: 'realtime-gateway', script: 'src/roles/realtime-gateway/main.ts', ops: PORTS.gatewayOps, output: '' },
  { name: 'workers', script: 'src/roles/workers/main.ts', ops: PORTS.workersOps, output: '' },
];

let dir: string;

async function get(port: number, path: string): Promise<{ status: number; body: string }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: response.status, body: await response.text() };
}

async function until<T>(what: string, fn: () => Promise<T | undefined>, timeoutMs = 45_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await fn();
      if (value !== undefined) return value;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

beforeAll(async () => {
  await resetDatabase();
  dir = await mkdtemp(join(tmpdir(), 'jingle-roles-'));
  const childEnv = {
    ...env,
    APP_ENV: 'test',
    LOG_LEVEL: 'info',
    HTTP_API_PORT: String(PORTS.api),
    REALTIME_GATEWAY_PORT: String(PORTS.gateway),
    HTTP_API_OPS_PORT: String(PORTS.apiOps),
    REALTIME_GATEWAY_OPS_PORT: String(PORTS.gatewayOps),
    WORKERS_OPS_PORT: String(PORTS.workersOps),
    PUBLIC_ORIGINS: ORIGIN,
    ARIL_LEDGER_PATH: join(dir, 'aril-ledger.jsonl'),
    SHUTDOWN_GRACE_MS: '10000',
  };
  for (const role of roles) {
    const child = spawn(process.execPath, ['--import', 'tsx', join(repoRoot, 'apps', 'server', role.script)], {
      cwd: repoRoot,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d: Buffer) => (role.output += d.toString()));
    child.stderr.on('data', (d: Buffer) => (role.output += d.toString()));
    role.child = child;
    role.exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  }
}, 60_000);

afterAll(async () => {
  for (const role of roles) if (role.child && role.child.exitCode === null) role.child.kill('SIGKILL');
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('runtime roles with real stores', () => {
  it('all three roles become ready: /livez 200 and /readyz 200 with both stores up', async () => {
    for (const role of roles) {
      await until(`${role.name} /readyz`, async () =>
        (await get(role.ops, '/readyz')).status === 200 ? true : undefined,
      );
      expect((await get(role.ops, '/livez')).status).toBe(200);
      const ready = JSON.parse((await get(role.ops, '/readyz')).body) as { status: string };
      expect(ready.status).toBe('ready');
    }
  });

  it('the HTTP API answers on its main port, including /readyz for EdgeFlow, and echoes X-Request-Id', async () => {
    expect((await get(PORTS.api, '/readyz')).status).toBe(200);
    const response = await fetch(`http://127.0.0.1:${PORTS.api}/v1/meta`, {
      headers: { 'x-request-id': 'roles-test-0001' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBe('roles-test-0001');
  });

  it('exports metrics on the ops port only, never on the API port', async () => {
    const ops = await get(PORTS.workersOps, '/metrics');
    expect(ops.status).toBe(200);
    expect(ops.body).toContain('jingle_outbox_pending');
    expect((await get(PORTS.api, '/metrics')).status).toBe(404);
  });

  it('Workers extend the ARIL ceiling from the reserved floor once the reservations check out', async () => {
    const metrics = await until('ceiling headroom', async () => {
      const body = (await get(PORTS.workersOps, '/metrics')).body;
      const m = /jingle_aril_ceiling_headroom\{[^}]*\} (\d+)/.exec(body);
      return m && Number(m[1]) > 0 ? Number(m[1]) : undefined;
    });
    expect(metrics).toBeGreaterThan(0);
  });

  it('Realtime Gateway: refuses an unauthenticated handshake, serves a real session, and drains with 1012 on SIGTERM; all roles exit 0', async () => {
    // No session: the handshake is refused before any WebSocket exists.
    const refused = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORTS.gateway}/ws?ps=roles-test-page`, {
        headers: { origin: ORIGIN },
      });
      socket.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      socket.once('open', () => reject(new Error('an unauthenticated connection was accepted')));
      socket.once('error', () => undefined);
    });
    expect(refused).toBe(401);

    // A real age-confirmed session from the HTTP API role.
    const age = await fetch(`http://127.0.0.1:${PORTS.api}/v1/session/age`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ adult: true }),
    });
    expect(age.status).toBe(200);
    const cookie = (age.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');

    const draining = new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${PORTS.gateway}/ws?ps=roles-test-page`, {
        headers: { origin: ORIGIN, cookie },
      });
      socket.on('message', (raw) => {
        if ((JSON.parse(raw.toString()) as { event: string }).event === 'session.ready') {
          roles.forEach((r) => r.child?.kill('SIGTERM'));
        }
      });
      socket.once('close', (code) => resolve(code));
      socket.once('error', reject);
    });
    expect(await draining).toBe(1012);

    const started = Date.now();
    const exits = await Promise.all(roles.map((r) => r.exit as NonNullable<Role['exit']>));
    expect(Date.now() - started).toBeLessThan(15_000);
    exits.forEach((e, i) => {
      expect({ role: roles[i]?.name, code: e.code }).toEqual({ role: roles[i]?.name, code: 0 });
    });
  });

  it('no role logged a secret, a connection string or an error after startup', () => {
    for (const role of roles) {
      expect(role.output, role.name).not.toMatch(/password|postgres:\/\/|redis:\/\/|BEGIN .*PRIVATE KEY/i);
      expect(role.output, role.name).not.toMatch(/"level":50/); // pino error level
    }
  });
});
