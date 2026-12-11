import { describe, expect, it } from 'vitest';
import { createRegistryClient, RegistryError } from './edgeflow-registry.mjs';

/** In-memory stand-in for EdgeFlow's /services API, enforcing the bearer token. */
function fakeEdgeFlow(token) {
  const instances = new Map();
  const calls = [];
  const fetchImpl = async (url, init) => {
    const { pathname } = new URL(url);
    calls.push({ method: init.method, pathname, auth: init.headers.authorization });
    const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
    if (init.headers.authorization !== `Bearer ${token}`) return json(401, { error: 'unauthorized' });
    const m = /^\/services\/api\/instances(?:\/([^/]+))?$/.exec(pathname);
    if (!m) return json(404, { error: 'not found' });
    const id = m[1];
    if (init.method === 'GET')
      return instances.size
        ? json(200, { instances: [...instances.values()] })
        : json(404, { error: 'unknown service' });
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      if (instances.has(body.instance_id)) return json(409, { error: 'duplicate' });
      instances.set(body.instance_id, { ...body, health_status: 'unknown', connection_count: 0 });
      return json(201, instances.get(body.instance_id));
    }
    if (init.method === 'PATCH') {
      if (!instances.has(id)) return json(404, { error: 'not found' });
      Object.assign(instances.get(id), JSON.parse(init.body));
      return json(200, instances.get(id));
    }
    if (init.method === 'DELETE') return instances.delete(id) ? json(204) : json(404, { error: 'not found' });
    return json(405, { error: 'method' });
  };
  return { fetchImpl, instances, calls };
}

describe('EdgeFlow registry tooling', () => {
  it('registers, drains, re-activates and deregisters an API instance with the token', async () => {
    const edge = fakeEdgeFlow('tok');
    const registry = createRegistryClient({ baseUrl: 'http://edge', token: 'tok', fetchImpl: edge.fetchImpl });
    await registry.register({ id: 'api-1', host: '127.0.0.1', port: 3000 });
    expect(edge.instances.get('api-1')).toMatchObject({ host: '127.0.0.1', port: 3000, status: 'active' });
    await registry.drain('api-1');
    expect(edge.instances.get('api-1').status).toBe('draining');
    await registry.activate('api-1');
    expect(edge.instances.get('api-1').status).toBe('active');
    expect(await registry.deregister('api-1')).toBe(true);
    expect(await registry.deregister('api-1')).toBe(false);
    expect(edge.calls.every((c) => c.auth === 'Bearer tok')).toBe(true);
  });

  it('surfaces a refused token as a 401 RegistryError without echoing the token', async () => {
    const edge = fakeEdgeFlow('right-token');
    const registry = createRegistryClient({ baseUrl: 'http://edge', token: 'wrong-token', fetchImpl: edge.fetchImpl });
    const error = await registry.register({ id: 'api-1', host: 'h', port: 1 }).catch((e) => e);
    expect(error).toBeInstanceOf(RegistryError);
    expect(error.status).toBe(401);
    expect(error.message).not.toContain('wrong-token');
  });

  it('prunes only unhealthy (stale) entries', async () => {
    const edge = fakeEdgeFlow('tok');
    const registry = createRegistryClient({ baseUrl: 'http://edge', token: 'tok', fetchImpl: edge.fetchImpl });
    await registry.register({ id: 'a', host: 'h', port: 1 });
    await registry.register({ id: 'b', host: 'h', port: 2 });
    edge.instances.get('b').health_status = 'unhealthy';
    expect(await registry.prune()).toEqual(['b']);
    expect([...edge.instances.keys()]).toEqual(['a']);
  });

  it('rejects unsafe instance ids before calling EdgeFlow', async () => {
    const edge = fakeEdgeFlow('tok');
    const registry = createRegistryClient({ baseUrl: 'http://edge', token: 'tok', fetchImpl: edge.fetchImpl });
    expect(() => registry.drain('../services')).toThrow(RegistryError);
    expect(edge.calls).toEqual([]);
  });
});
