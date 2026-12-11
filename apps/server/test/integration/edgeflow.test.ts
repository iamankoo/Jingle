/**
 * EdgeFlow HTTP API gateway, local (Phase 1 §D, task 1.11). Needs the EdgeFlow
 * container of infra/local/docker-compose.yml on 127.0.0.1:8080 (Codespaces).
 * Two in-process HTTP API instances are registered under the test service
 * `api-test`, so a running `npm run dev` instance is not disturbed.
 */
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRegistryClient, type RegistryClient } from '../../../../tools/edgeflow-registry.mjs';
import { buildHttpApi } from '../../src/http/app.js';
import { env, eventually, secret } from './helpers.js';

const EDGE = env.EDGEFLOW_URL ?? 'http://127.0.0.1:8080';
const SERVICE = 'api-test';
const ORIGIN = 'https://jingle.example';
const PORTS = { a: 3201, b: 3202 } as const;
type Name = keyof typeof PORTS;

let registry: RegistryClient;
const servers = new Map<Name, Awaited<ReturnType<typeof buildHttpApi>>>();

async function startInstance(name: Name) {
  const api = await buildHttpApi({
    config: { PUBLIC_ORIGINS: [ORIGIN], CLIENT_IP_XFF_POSITION: 0 },
    logger: pino({ level: 'silent' }),
    readiness: { report: async () => ({ role: 'http-api', status: 'ready', checks: [] }) },
  });
  api.get('/v1/whoami', async (request) => ({ instance: name, clientIp: request.clientIp }));
  api.post('/test/write', async () => ({ ok: true }));
  await api.listen({ host: '127.0.0.1', port: PORTS[name] });
  servers.set(name, api);
}

async function stopInstance(name: Name) {
  await servers.get(name)?.close();
  servers.delete(name);
}

const routable = async () => {
  const res = await fetch(`${EDGE}/services/${SERVICE}/routable`, {
    headers: { authorization: `Bearer ${secret('EDGEFLOW_ADMIN_TOKEN')}` },
  });
  if (!res.ok) return [];
  return ((await res.json()) as { instances: { instance_id: string }[] }).instances.map((i) => i.instance_id).sort();
};

const whoami = async (headers: Record<string, string> = {}) => {
  const res = await fetch(`${EDGE}/proxy/${SERVICE}/v1/whoami`, { headers });
  return {
    status: res.status,
    body: (await res.json()) as { instance: Name; clientIp: string | null },
    headers: res.headers,
  };
};

beforeAll(async () => {
  const health = await fetch(`${EDGE}/health`).catch(() => undefined);
  if (!health?.ok)
    throw new Error(`EdgeFlow is not reachable at ${EDGE}; start it with npm run dev:deps in Codespaces`);
  registry = createRegistryClient({ baseUrl: EDGE, token: secret('EDGEFLOW_ADMIN_TOKEN'), service: SERVICE });
  for (const instance of await registry.list()) await registry.deregister(instance.instance_id);
  await startInstance('a');
  await startInstance('b');
  await registry.register({ id: 'a', host: '127.0.0.1', port: PORTS.a });
  await registry.register({ id: 'b', host: '127.0.0.1', port: PORTS.b });
  await eventually(routable, (ids) => ids.join() === 'a,b', 20_000);
});

afterAll(async () => {
  for (const id of ['a', 'b']) await registry?.deregister(id).catch(() => undefined);
  await Promise.all((['a', 'b'] as const).map(stopInstance));
});

describe('EdgeFlow in front of the HTTP API', () => {
  it('routes API requests through /proxy/{service}/... with X-Request-Id preserved', async () => {
    const res = await whoami({ 'x-request-id': 'edgeflow-itest-0001' });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe('edgeflow-itest-0001');
  });

  it('balances round robin over both healthy instances', async () => {
    const seen = new Set<Name>();
    for (let i = 0; i < 6; i += 1) seen.add((await whoami()).body.instance);
    expect([...seen].sort()).toEqual(['a', 'b']);
  });

  it('refuses registry calls without the admin token, or with a wrong one (401)', async () => {
    expect((await fetch(`${EDGE}/services`)).status).toBe(401);
    expect((await fetch(`${EDGE}/services`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    const noToken = createRegistryClient({ baseUrl: EDGE, token: undefined, service: SERVICE });
    await expect(noToken.register({ id: 'x', host: '127.0.0.1', port: 1 })).rejects.toMatchObject({ status: 401 });
  });

  it('sends no new request to a draining instance', async () => {
    await registry.drain('a');
    await eventually(routable, (ids) => ids.join() === 'b');
    for (let i = 0; i < 6; i += 1) expect((await whoami()).body.instance).toBe('b');
    await registry.activate('a');
    await eventually(routable, (ids) => ids.join() === 'a,b');
  });

  it('makes a stopped instance unroutable after the failure threshold, and routes to it again after recovery', async () => {
    await stopInstance('a');
    await eventually(routable, (ids) => ids.join() === 'b', 20_000);
    for (let i = 0; i < 6; i += 1) expect((await whoami()).status).toBe(200);
    await startInstance('a');
    await eventually(routable, (ids) => ids.join() === 'a,b', 20_000);
  });

  it('the API ignores forged Host and X-Forwarded-Proto for security decisions', async () => {
    const forged = await fetch(`${EDGE}/proxy/${SERVICE}/test/write`, {
      method: 'POST',
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'jingle.example', origin: 'https://evil.example' },
    });
    expect(forged.status).toBe(403);
    const good = await fetch(`${EDGE}/proxy/${SERVICE}/test/write`, { method: 'POST', headers: { origin: ORIGIN } });
    expect(good.status).toBe(200);
  });

  it('reads the client address from the fixed X-Forwarded-For position, ignoring a forged chain', async () => {
    // Locally EdgeFlow appends the caller (loopback); position 0 is EdgeFlow's own entry.
    const res = await whoami({ 'x-forwarded-for': '6.6.6.6' });
    expect(res.body.clientIp).toBe('127.0.0.1');
  });

  it('writes nothing to the registry per request (connection counting off)', async () => {
    for (let i = 0; i < 30; i += 1) await whoami();
    const instances = await registry.list();
    expect(instances.map((i) => i.connection_count)).toEqual([0, 0]);
  });

  it('does not route the Realtime Gateway or Background Workers', async () => {
    const services = (await (
      await fetch(`${EDGE}/services`, { headers: { authorization: `Bearer ${secret('EDGEFLOW_ADMIN_TOKEN')}` } })
    ).json()) as {
      services: string[];
    };
    expect(services.services.filter((s) => /gateway|worker|realtime/i.test(s))).toEqual([]);
  });
});
