import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createDurableStore } from './durable/durable-store.js';
import { createEphemeralStore } from './ephemeral/ephemeral-store.js';
import {
  ConstraintViolationError,
  mapPostgresError,
  mapValkeyError,
  StoreQueryError,
  StoreTimeoutError,
  StoreUnavailableError,
  TransactionConflictError,
} from './errors.js';

/** A local port with nothing listening on it. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  await new Promise<void>((r) => server.close(() => r()));
  return port;
}

describe('typed error mapping', () => {
  it.each([
    [{ code: '23505', constraint: 'uq_x' }, ConstraintViolationError],
    [{ code: '23503' }, ConstraintViolationError],
    [{ code: '23514' }, ConstraintViolationError],
    [{ code: '40001' }, TransactionConflictError],
    [{ code: '40P01' }, TransactionConflictError],
    [{ code: '57014' }, StoreTimeoutError],
    [{ code: '55P03' }, StoreTimeoutError],
    [{ code: '57P01' }, StoreUnavailableError],
    [{ code: '53300' }, StoreUnavailableError],
    [{ code: 'ECONNREFUSED' }, StoreUnavailableError],
    [{ code: '42P01' }, StoreQueryError],
  ])('maps PostgreSQL %o', (error, cls) => {
    expect(mapPostgresError(error)).toBeInstanceOf(cls);
  });

  it('keeps the constraint name and never the query text', () => {
    const mapped = mapPostgresError({
      code: '23505',
      constraint: 'uq_outbox_events_uuid',
      message: 'duplicate key value person@example.com',
    });
    expect(mapped).toMatchObject({ constraint: 'uq_outbox_events_uuid', kind: 'unique' });
    expect(mapped.message).not.toContain('person@example.com');
  });

  it('maps Valkey errors', () => {
    expect(mapValkeyError(new Error("Stream isn't writeable and enableOfflineQueue options is false"))).toBeInstanceOf(
      StoreUnavailableError,
    );
    expect(mapValkeyError(new Error('Command timed out'))).toBeInstanceOf(StoreTimeoutError);
    expect(mapValkeyError(new Error('NOPERM this user has no permissions'))).toBeInstanceOf(StoreUnavailableError);
    expect(mapValkeyError(new Error('ERR syntax error'))).toBeInstanceOf(StoreQueryError);
  });
});

describe('store connection failure surfaces as a typed error (fail closed)', () => {
  it('PostgreSQL unreachable -> StoreUnavailableError', async () => {
    const store = createDurableStore({
      host: '127.0.0.1',
      port: await closedPort(),
      database: 'x',
      user: 'x',
      password: 'x',
      ssl: 'disable',
      poolMax: 1,
      statementTimeoutMs: 1000,
      lockTimeoutMs: 1000,
      idleInTransactionTimeoutMs: 1000,
      applicationName: 'test',
      connectTimeoutMs: 1000,
    });
    await expect(store.ping()).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(store.transaction(async () => 1)).rejects.toBeInstanceOf(StoreUnavailableError);
    await store.close();
  });

  it('Valkey unreachable -> StoreUnavailableError, and no TTL-less write is accepted', async () => {
    const store = createEphemeralStore(
      {
        host: '127.0.0.1',
        port: await closedPort(),
        username: 'x',
        password: 'x',
        tls: false,
        connectionName: 'test',
        connectTimeoutMs: 500,
      },
      { retryStrategy: () => null },
    );
    await expect(store.get('presence:lease:1')).rejects.toBeInstanceOf(StoreUnavailableError);
    await expect(store.setWithTtl('k', 'v', 0)).rejects.toThrow(/TTL/);
    await expect(store.conditionalUpdate([], 1000)).rejects.toThrow(/at least one key/);
    await store.close();
  });
});
