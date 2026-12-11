/**
 * Durable Store adapter: PostgreSQL (task 1.4; AD-03; database-design.md §12).
 *
 * SQL access decision (techstack.md §6.2, made in Phase 1): explicit
 * parameterized SQL through node-postgres. No ORM and no query builder, so
 * transactions and row locks stay visible in the code.
 *
 * Transaction-pooling compatible (DBD-51): every multi-statement operation runs in
 * one explicit transaction, timeouts use SET LOCAL, there are no session advisory
 * locks, no LISTEN/NOTIFY, no temporary tables, and no named prepared statements.
 *
 * Pool size is the INTERIM development setting agreed by the owner on 2026-12-11
 * (DATABASE_POOL_MAX, default 5). OD-40 remains open for production.
 */
import pg from 'pg';
import { InfraError, mapPostgresError } from '../errors.js';

export interface Queryable {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<pg.QueryResult<R>>;
}

export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable';

export interface TransactionOptions {
  readonly isolation?: IsolationLevel;
  readonly statementTimeoutMs?: number;
  readonly lockTimeoutMs?: number;
}

export interface DurableStore extends Queryable {
  /** Runs fn inside BEGIN … COMMIT on one connection; ROLLBACK on any error. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>, options?: TransactionOptions): Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export interface DurableStoreSettings {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly ssl: 'disable' | 'require' | 'verify-full';
  readonly poolMax: number;
  readonly statementTimeoutMs: number;
  readonly lockTimeoutMs: number;
  readonly idleInTransactionTimeoutMs: number;
  readonly applicationName: string;
  readonly connectTimeoutMs?: number;
}

function sslOption(mode: DurableStoreSettings['ssl']): pg.PoolConfig['ssl'] {
  if (mode === 'disable') return false;
  // "require": encrypted, certificate not verified (provider without a CA bundle).
  // "verify-full": encrypted and verified against the system CA store.
  return mode === 'require' ? { rejectUnauthorized: false } : { rejectUnauthorized: true };
}

const intSetting = (n: number): string => String(Math.trunc(n));

export function createDurableStore(settings: DurableStoreSettings): DurableStore {
  const pool = new pg.Pool({
    host: settings.host,
    port: settings.port,
    database: settings.database,
    user: settings.user,
    password: settings.password,
    ssl: sslOption(settings.ssl),
    max: settings.poolMax,
    connectionTimeoutMillis: settings.connectTimeoutMs ?? 5_000,
    idleTimeoutMillis: 30_000,
    application_name: settings.applicationName,
    // Client-side bound for single statements outside a transaction.
    query_timeout: settings.statementTimeoutMs + 1_000,
  });
  // An idle client error must not crash the process; the next checkout reconnects.
  pool.on('error', () => undefined);

  const run = async <R extends pg.QueryResultRow>(q: Queryable, text: string, values?: readonly unknown[]) => {
    try {
      return await q.query<R>(text, values);
    } catch (error) {
      throw mapPostgresError(error);
    }
  };

  return {
    query: (text, values) => run(pool as unknown as Queryable, text, values),

    async transaction(fn, options = {}) {
      let client: pg.PoolClient;
      try {
        client = await pool.connect();
      } catch (error) {
        throw mapPostgresError(error);
      }
      const tx: Queryable = { query: (text, values) => run(client as unknown as Queryable, text, values) };
      let released = false;
      // An error thrown by the caller's own code is not a database error: it
      // keeps its class (an outbox handler's TypeError, a MigrationError).
      let callerError: { readonly value: unknown } | undefined;
      try {
        await tx.query(`BEGIN ISOLATION LEVEL ${(options.isolation ?? 'read committed').toUpperCase()}`);
        await tx.query(
          `SET LOCAL statement_timeout = ${intSetting(options.statementTimeoutMs ?? settings.statementTimeoutMs)}`,
        );
        await tx.query(`SET LOCAL lock_timeout = ${intSetting(options.lockTimeoutMs ?? settings.lockTimeoutMs)}`);
        await tx.query(
          `SET LOCAL idle_in_transaction_session_timeout = ${intSetting(settings.idleInTransactionTimeoutMs)}`,
        );
        const result = await fn(tx).catch((error: unknown) => {
          if (!(error instanceof InfraError)) callerError = { value: error };
          throw error;
        });
        await tx.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // The connection is broken: discard it instead of returning it to the pool.
          client.release(true);
          released = true;
        }
        if (callerError) throw callerError.value;
        throw mapPostgresError(error);
      } finally {
        if (!released) client.release();
      }
    },

    async ping() {
      await run(pool as unknown as Queryable, 'SELECT 1');
    },

    async close() {
      await pool.end();
    },
  };
}
