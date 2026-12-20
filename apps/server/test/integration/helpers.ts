/**
 * Integration-test environment. Runs only in GitHub Codespaces or CI, against
 * the real services of infra/local/docker-compose.yml (or CI service
 * containers). A missing service or secret FAILS the run: nothing is skipped.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createEventBus, type EventBus } from '../../src/infra/bus/event-bus.js';
import { createDurableStore, type DurableStore } from '../../src/infra/durable/durable-store.js';
import { migrate, readMigrations } from '../../src/infra/durable/migrate.js';
import { createEphemeralStore, type EphemeralStore } from '../../src/infra/ephemeral/ephemeral-store.js';
import { createMemoryEphemeral } from '../support/memory-ephemeral.js';

export const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
export const migrationsDir = join(repoRoot, 'apps', 'server', 'migrations');

function localEnv(): Record<string, string> {
  const file = [join(repoRoot, '.env'), join(repoRoot, '.env.example')].find((f) => existsSync(f)) as string;
  const fromFile: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) fromFile[m[1] as string] = (m[2] as string).trim();
  }
  return { ...fromFile, ...(process.env as Record<string, string>) };
}

export const env = localEnv();

export function secret(name: string): string {
  const direct = process.env[name];
  if (direct) return direct;
  const path = env[`${name}_FILE`];
  if (!path) throw new Error(`integration environment: ${name}_FILE is not set`);
  const full = isAbsolute(path) ? path : join(repoRoot, path);
  if (!existsSync(full))
    throw new Error(
      `integration environment: ${name}_FILE missing; run npm run dev:secrets and npm run dev:deps in Codespaces`,
    );
  return readFileSync(full, 'utf8').trim();
}

export const TEST_DATABASE = env.INTEGRATION_DATABASE_NAME ?? 'jingle_test';

function store(user: string, password: string, poolMax = 10): DurableStore {
  return createDurableStore({
    host: env.DATABASE_HOST ?? '127.0.0.1',
    port: Number(env.DATABASE_PORT ?? 5432),
    database: TEST_DATABASE,
    user,
    password,
    ssl: 'disable',
    poolMax,
    statementTimeoutMs: 10_000,
    lockTimeoutMs: 5_000,
    idleInTransactionTimeoutMs: 30_000,
    applicationName: 'jingle-integration',
  });
}

export const ownerStore = (): DurableStore =>
  store(env.DATABASE_MIGRATION_USER ?? 'jingle_owner', secret('DATABASE_MIGRATION_PASSWORD'), 2);
export const appStore = (poolMax = 10): DurableStore =>
  store(env.DATABASE_USER ?? 'jingle_app', secret('DATABASE_PASSWORD'), poolMax);

/** Drops every Jingle schema in the TEST database and applies all migrations. */
export async function resetDatabase(): Promise<void> {
  if (TEST_DATABASE === 'jingle') throw new Error('refusing to reset the development database in tests');
  const owner = ownerStore();
  try {
    await owner.query(
      'DROP SCHEMA IF EXISTS identity, profiles, social, matching, moderation, administration, platform, jingle_migrations CASCADE',
    );
    await migrate(owner, readMigrations(migrationsDir));
  } finally {
    await owner.close();
  }
  await clearIdentityKeyedState();
}

/**
 * Internal ids restart with every database reset, so Valkey keys named by an id (block cache, presence, notifications,
 * connections) left by an earlier run would be inherited by a new user. SCAN, never KEYS (the ACL denies it).
 */
async function clearIdentityKeyedState(): Promise<void> {
  const store = valkey('reset-keys');
  try {
    await store.ping(); // connected before the first command (the client never queues offline)
    for (const match of ['social:*', 'presence:*', 'notification:*', 'connection:*']) {
      for await (const keys of store.client.scanStream({ match, count: 200 }) as AsyncIterable<string[]>) {
        if (keys.length > 0) await store.del(...keys);
      }
    }
  } finally {
    await store.close();
  }
}

export function valkey(name = 'integration'): EphemeralStore {
  return createEphemeralStore({
    host: env.VALKEY_HOST ?? '127.0.0.1',
    port: Number(env.VALKEY_PORT ?? 6379),
    username: env.VALKEY_USERNAME ?? 'jingle_app',
    password: secret('VALKEY_PASSWORD'),
    tls: false,
    connectionName: name,
  });
}

/**
 * The ephemeral store for tests of the identity module: real Valkey, always, in CI.
 * JINGLE_TEST_EPHEMERAL=memory selects an in-memory double and exists ONLY so a developer without a
 * Valkey server can run the identity tests locally. It refuses to run when CI is set, so the CI
 * job can never pass against the double.
 */
export function ephemeralForTests(name = 'identity'): EphemeralStore {
  if (process.env.JINGLE_TEST_EPHEMERAL === 'memory') {
    if (process.env.CI) throw new Error('JINGLE_TEST_EPHEMERAL=memory is for local runs only; CI must use Valkey');
    return createMemoryEphemeral();
  }
  return valkey(name);
}

export function bus(store: EphemeralStore): EventBus {
  return createEventBus(store.client);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function eventually<T>(fn: () => Promise<T>, accept: (v: T) => boolean, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T = await fn();
  while (!accept(last)) {
    if (Date.now() > deadline)
      throw new Error(`condition not met in ${timeoutMs} ms (last value: ${JSON.stringify(last)})`);
    await sleep(100);
    last = await fn();
  }
  return last;
}
