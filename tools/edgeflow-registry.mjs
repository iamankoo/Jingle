#!/usr/bin/env node
/**
 * EdgeFlow registry deploy tooling (Phase 1, task 1.11; AD-26; techstack.md §5A).
 * Only this tool holds the registry admin token. Background Workers and the
 * Realtime Gateway are never registered; the only service is `api`.
 *
 *   npm run edgeflow:registry -- list
 *   npm run edgeflow:registry -- register   --id api-1 --host 127.0.0.1 --port 3000 [--version x]
 *   npm run edgeflow:registry -- drain      --id api-1
 *   npm run edgeflow:registry -- activate   --id api-1
 *   npm run edgeflow:registry -- deregister --id api-1
 *   npm run edgeflow:registry -- prune      (removes entries whose health is unhealthy)
 *
 * The token is read from EDGEFLOW_ADMIN_TOKEN_FILE and never printed.
 */
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { loadLocalEnv, readSecret } from './lib/env.mjs';

export const API_SERVICE = 'api';
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export class RegistryError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'RegistryError';
    this.status = status;
  }
}

export function createRegistryClient({ baseUrl, token, fetchImpl = fetch, service = API_SERVICE }) {
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) throw new RegistryError(`${method} ${path} -> ${res.status} ${json?.error ?? ''}`.trim(), res.status);
    return json;
  };
  const checkId = (id) => {
    if (!ID_RE.test(id ?? '')) throw new RegistryError('instance id must be 1-64 characters of [A-Za-z0-9._-]', 400);
  };
  if (!ID_RE.test(service)) throw new RegistryError('invalid service name', 400);
  const base = `/services/${service}/instances`;
  return {
    async list() {
      try {
        return (await call('GET', base)).instances;
      } catch (error) {
        if (error.status === 404) return [];
        throw error;
      }
    },
    register({ id, host, port, version }) {
      checkId(id);
      return call('POST', base, {
        instance_id: id,
        host,
        port: Number(port),
        ...(version ? { version } : {}),
        status: 'active',
      });
    },
    drain(id) {
      checkId(id);
      return call('PATCH', `${base}/${id}`, { status: 'draining' });
    },
    activate(id) {
      checkId(id);
      return call('PATCH', `${base}/${id}`, { status: 'active' });
    },
    async deregister(id) {
      checkId(id);
      try {
        await call('DELETE', `${base}/${id}`);
        return true;
      } catch (error) {
        if (error.status === 404) return false;
        throw error;
      }
    },
    /** Removes stale entries: instances whose last known health is unhealthy. */
    async prune() {
      const removed = [];
      for (const instance of await this.list()) {
        if (instance.health_status === 'unhealthy') {
          if (await this.deregister(instance.instance_id)) removed.push(instance.instance_id);
        }
      }
      return removed;
    },
  };
}

export function registryFromEnv(env) {
  return createRegistryClient({
    baseUrl: env.EDGEFLOW_URL ?? 'http://127.0.0.1:8080',
    token: readSecret(env, 'EDGEFLOW_ADMIN_TOKEN'),
  });
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const key = rest[i];
    if (key?.startsWith('--')) {
      const next = rest[i + 1];
      if (next === undefined || next.startsWith('--')) opts[key.slice(2)] = true;
      else {
        opts[key.slice(2)] = next;
        i += 1;
      }
    }
  }
  return { command, opts };
}

async function main() {
  const { env } = loadLocalEnv();
  const registry = registryFromEnv(env);
  const { command, opts } = parseArgs(process.argv.slice(2));
  switch (command) {
    case 'list':
      for (const i of await registry.list())
        console.log(
          `${i.instance_id}\t${i.host}:${i.port}\t${i.status}\t${i.health_status}\tconnections=${i.connection_count}`,
        );
      break;
    case 'register':
      await registry.register({
        id: opts.id,
        host: opts.host ?? '127.0.0.1',
        port: opts.port ?? 3000,
        version: opts.version,
      });
      console.log(`registered ${opts.id}`);
      break;
    case 'drain':
      await registry.drain(opts.id);
      console.log(`draining ${opts.id}`);
      break;
    case 'activate':
      await registry.activate(opts.id);
      console.log(`active ${opts.id}`);
      break;
    case 'deregister':
      console.log((await registry.deregister(opts.id)) ? `deregistered ${opts.id}` : `${opts.id} was not registered`);
      break;
    case 'prune':
      console.log(`removed: [${(await registry.prune()).join(', ')}]`);
      break;
    default:
      console.error(
        'usage: edgeflow-registry list|register|drain|activate|deregister|prune [--id ID --host HOST --port PORT]',
      );
      process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof RegistryError ? error.message : `failed: ${error.name}`);
    process.exit(1);
  });
}
