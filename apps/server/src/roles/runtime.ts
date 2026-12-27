/**
 * Shared runtime for the three roles (task 1.3): configuration, logging,
 * metrics, Layer-0 adapters, readiness, the internal ops server and graceful
 * shutdown. Each role's main.ts loads only the modules it needs.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  LIVENESS_PATH,
  READINESS_PATH,
  type DependencyStatus,
  type ReadinessReport,
  type RuntimeRole,
} from '@jingle/contracts';
import { ConfigError, loadConfig, type AppConfig } from '../config/config.js';
import { createEventBus, type EventBus } from '../infra/bus/event-bus.js';
import { createDurableStore, type DurableStore } from '../infra/durable/durable-store.js';
import { createEphemeralStore, type EphemeralStore } from '../infra/ephemeral/ephemeral-store.js';
import { errorClass } from '../infra/outbox/outbox-dispatcher.js';
import { createLogger, type Logger } from '../observability/logger.js';
import { createMetrics, type Metrics } from '../observability/metrics.js';

export interface Dependencies {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly metrics: Metrics;
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly bus: EventBus;
}

export const poolSettings = (config: AppConfig, applicationName: string) => ({
  host: config.DATABASE_HOST,
  port: config.DATABASE_PORT,
  database: config.DATABASE_NAME,
  user: config.DATABASE_USER,
  password: config.secrets.DATABASE_PASSWORD,
  ssl: config.DATABASE_SSL,
  poolMax: config.DATABASE_POOL_MAX,
  statementTimeoutMs: config.DATABASE_STATEMENT_TIMEOUT_MS,
  lockTimeoutMs: config.DATABASE_LOCK_TIMEOUT_MS,
  idleInTransactionTimeoutMs: config.DATABASE_IDLE_IN_TX_TIMEOUT_MS,
  applicationName,
});

export function createDependencies(role: RuntimeRole, config: AppConfig): Dependencies {
  const logger = createLogger({ level: config.LOG_LEVEL, role, instanceId: config.INSTANCE_ID });
  const durable = createDurableStore(poolSettings(config, `jingle-${role}`));
  const ephemeral = createEphemeralStore({
    host: config.VALKEY_HOST,
    port: config.VALKEY_PORT,
    username: config.VALKEY_USERNAME,
    password: config.secrets.VALKEY_PASSWORD,
    tls: config.VALKEY_TLS,
    connectionName: `jingle-${role}-${config.INSTANCE_ID}`,
  });
  return { config, logger, metrics: createMetrics(role), durable, ephemeral, bus: createEventBus(ephemeral.client) };
}

/** A dependency that does not answer a probe within this time is reported as failed (a black-holed connection must not hang /readyz). */
export const READINESS_CHECK_TIMEOUT_MS = 2_000;

class ProbeTimeoutError extends Error {
  override readonly name = 'ProbeTimeout';
}

async function check(name: string, fn: () => Promise<void>): Promise<DependencyStatus> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProbeTimeoutError('probe timed out')), READINESS_CHECK_TIMEOUT_MS);
      }),
    ]);
    return { name, ok: true };
  } catch (error) {
    return { name, ok: false, error: errorClass(error) };
  } finally {
    clearTimeout(timer);
  }
}

export class Readiness {
  private draining = false;
  /** When each dependency was first seen failing (while it is failing). */
  private readonly downSince = new Map<string, number>();
  constructor(
    private readonly role: RuntimeRole,
    private readonly deps: Pick<Dependencies, 'durable' | 'ephemeral'> & { readonly metrics?: Metrics },
  ) {}

  /** Phase 9.6: availability and recovery of each dependency, as seen by the probes (labels are dependency names only). */
  private observe(checks: readonly DependencyStatus[]): void {
    const metrics = this.deps.metrics;
    const now = Date.now();
    for (const c of checks) {
      metrics?.dependencyUp.set({ dependency: c.name }, c.ok ? 1 : 0);
      if (!c.ok) {
        if (!this.downSince.has(c.name)) this.downSince.set(c.name, now);
      } else if (this.downSince.has(c.name)) {
        metrics?.dependencyRecoveries.inc({ dependency: c.name });
        metrics?.dependencyOutageSeconds.observe(
          { dependency: c.name },
          (now - (this.downSince.get(c.name) ?? now)) / 1000,
        );
        this.downSince.delete(c.name);
      }
    }
  }

  startDraining(): void {
    this.draining = true;
  }

  get isDraining(): boolean {
    return this.draining;
  }

  async report(): Promise<ReadinessReport> {
    const checks = await Promise.all([
      check('postgresql', () => this.deps.durable.ping()),
      check('valkey', () => this.deps.ephemeral.ping()),
    ]);
    this.observe(checks);
    const status = this.draining ? 'draining' : checks.every((c) => c.ok) ? 'ready' : 'not_ready';
    return { role: this.role, status, checks };
  }
}

/** Internal ops server: /livez, /readyz, /metrics. Bound to OPS_HOST only. */
export function startOpsServer(host: string, port: number, readiness: Readiness, metrics: Metrics): Promise<Server> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const path = (req.url ?? '/').split('?')[0];
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' }).end();
      } else if (path === LIVENESS_PATH) {
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"alive"}');
      } else if (path === READINESS_PATH) {
        const report = await readiness.report();
        res
          .writeHead(report.status === 'ready' ? 200 : 503, { 'content-type': 'application/json' })
          .end(JSON.stringify(report));
      } else if (path === '/metrics') {
        res.writeHead(200, { 'content-type': metrics.registry.contentType }).end(await metrics.registry.metrics());
      } else {
        res.writeHead(404).end();
      }
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

export const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.close(() => resolve());
    server.closeIdleConnections();
  });

export interface RoleHandle {
  /** Stops accepting work, drains, and releases resources. */
  stop(): Promise<void>;
}

/** Loads config, starts the role, and wires SIGTERM/SIGINT to a bounded graceful shutdown. */
export async function runRole(role: RuntimeRole, start: (deps: Dependencies) => Promise<RoleHandle>): Promise<void> {
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (error) {
    // Refuse to start; the message names keys and rules only, never values.
    console.error(error instanceof ConfigError ? error.message : 'configuration failed');
    process.exit(78); // EX_CONFIG
  }
  const deps = createDependencies(role, config);
  let handle: RoleHandle;
  try {
    handle = await start(deps);
  } catch (error) {
    deps.logger.fatal({ error: errorClass(error) }, 'role failed to start');
    process.exit(1);
  }
  deps.logger.info({ env: config.APP_ENV }, `${role} started`);

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    deps.logger.info({ signal }, `${role} shutting down`);
    const hardStop = setTimeout(() => {
      deps.logger.error('graceful shutdown timed out');
      process.exit(1);
    }, config.SHUTDOWN_GRACE_MS + 5_000);
    hardStop.unref();
    handle
      .stop()
      .then(async () => {
        await deps.bus.close();
        await deps.ephemeral.close();
        await deps.durable.close();
        deps.logger.info(`${role} stopped`);
        process.exit(0);
      })
      .catch((error: unknown) => {
        deps.logger.error({ error: errorClass(error) }, 'shutdown failed');
        process.exit(1);
      });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
