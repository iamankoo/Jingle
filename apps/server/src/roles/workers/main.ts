/**
 * Background Workers role (AD-01). Not registered with EdgeFlow and not behind
 * any gateway. Phase 1 loops:
 *  - the outbox dispatcher (AD-16), with no handlers yet: modules register theirs
 *    in their phases, and events of types without handlers are marked dispatched;
 *  - the ARIL ceiling extension (DBD-62), with the development file ledger;
 *  - the Valkey store-epoch reset detector (valkey-design.md §9);
 *  - guest-session expiry and ended-session cleanup (Phase 3; postgresql-schema.md §2.4, §2.5);
 *  - the account purge job and the block-cache repair consumers (Phase 4; data-lifecycle.md §6.3).
 * Correctness never depends on worker exclusivity (AD-23): every loop is safe to
 * run on several instances at once.
 */
import {
  checkReservedIds,
  createArgon2Hasher,
  createKeyedHash,
  extendCeilingIfNeeded,
  policyFromConfig,
  readCeilingState,
  remainingNumericCapacity,
} from '../../modules/identity-access/index.js';
import { createFileLedger } from '../../infra/aril-ledger/file-ledger.js';
import { errorClass, OutboxDispatcher } from '../../infra/outbox/outbox-dispatcher.js';
import { purgeExpiredAudit } from '../../modules/admin/index.js';
import { composeServices, iceSettingsOf } from '../compose.js';
import { startConfigSync } from '../runtime-config.js';
import { matchingOutboxHandlers } from '../realtime/matching-handlers.js';
import { realtimeOutboxHandlers } from '../realtime/outbox-handlers.js';
import { CHANNELS } from '../../infra/bus/event-bus.js';
import { closeServer, Readiness, runRole, startOpsServer } from '../runtime.js';
import { tunablesOf } from '../tunables.js';
import { releaseGoneUsers } from './gone-users.js';
import { createRebuildGuard } from './rebuild-guard.js';

const ARIL_CHECK_INTERVAL_MS = 5_000;
const EPOCH_CHECK_INTERVAL_MS = 10_000;
const GUEST_SWEEP_INTERVAL_MS = 30_000;
const SESSION_SWEEP_INTERVAL_MS = 600_000;
const PURGE_SWEEP_INTERVAL_MS = 60_000;
const PURGE_BATCH = 50;
/** Retention (OD-20, approved 2026-12-22): hourly, in bounded batches, a few batches per run. */
const RETENTION_INTERVAL_MS = 3_600_000;
const RETENTION_BATCH = 500;
const RETENTION_MAX_BATCHES = 20;
const REQUEST_RETENTION_DAYS = 90;
/** Aggregate metrics (OD-29): copy the live counters to the durable table, and sample the online peak. */
const METRICS_ROLLUP_INTERVAL_MS = 300_000;
/** Counter broadcast and presence cleanup (task 5.5, valkey-design.md §4.11): provisional. */
const COUNT_BROADCAST_INTERVAL_MS = 5_000;
const PRESENCE_SWEEP_INTERVAL_MS = 15_000;
/** Phase 6 loops (provisional, OD-06): the matching pass and its cleanups. */
const MATCH_PASS_INTERVAL_MS = 1_000;
const RELAX_INTERVAL_MS = 2_000;
const MATCH_SWEEP_INTERVAL_MS = 5_000;
const REQUEST_EXPIRY_INTERVAL_MS = 10_000;
const QUEUE_RECONCILE_INTERVAL_MS = 30_000;

function every(intervalMs: number, task: () => Promise<void>): { stop(): Promise<void> } {
  let running = true;
  let current: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  const tick = () => {
    if (!running) return;
    current = task().finally(() => {
      if (running) timer = setTimeout(tick, intervalMs);
    });
  };
  tick();
  return {
    async stop() {
      running = false;
      if (timer) clearTimeout(timer);
      await current;
    },
  };
}

await runRole('workers', async (deps) => {
  const { config, logger, metrics, durable, ephemeral, bus } = deps;
  const readiness = new Readiness('workers', deps);

  // The same composition as the HTTP API (login gate, hooks), so sweeps run the same code paths.
  const services = composeServices({
    tunables: tunablesOf(config),
    durable,
    ephemeral,
    bus,
    policy: policyFromConfig(config),
    hasher: createArgon2Hasher({ memoryKiB: 8, timeCost: 1, parallelism: 1, maxConcurrency: 1 }), // never used here
    keyedHash: createKeyedHash(config.secrets.KEYED_HASH_SECRET),
    ice: iceSettingsOf(config),
    logger,
    metrics,
  });
  const configSync = await startConfigSync(
    services.runtime,
    () => logger.warn('could not reload the runtime configuration'),
    bus,
  );
  const identity = services.identity;

  const dispatcher = new OutboxDispatcher(
    {
      instanceId: config.INSTANCE_ID,
      batchSize: config.OUTBOX_BATCH_SIZE,
      leaseMs: config.OUTBOX_CLAIM_LEASE_MS,
      pollIntervalMs: config.OUTBOX_POLL_INTERVAL_MS,
      backoffBaseMs: config.OUTBOX_BACKOFF_BASE_MS,
      backoffCapMs: config.OUTBOX_BACKOFF_CAP_MS,
      maxAttempts: config.OUTBOX_MAX_ATTEMPTS,
    },
    { store: durable, bus, logger, metrics },
    [
      ...services.social.outboxHandlers(),
      ...matchingOutboxHandlers({
        durable,
        orchestrator: services.orchestrator,
        matchmaking: services.matchmaking,
        requests: services.requests,
      }),
      ...realtimeOutboxHandlers({
        bus,
        presence: services.presence,
        notifications: services.notifications,
        logger,
      }),
    ],
  );
  await dispatcher.start();

  const ledger = createFileLedger(config.ARIL_LEDGER_PATH);
  const aril = every(ARIL_CHECK_INTERVAL_MS, async () => {
    try {
      // Never extend while the reserved IDs or the sequence floor are not intact (DBD-68).
      const reservedProblems = await checkReservedIds(durable);
      if (reservedProblems.length > 0) {
        logger.error({ problems: reservedProblems }, 'reserved ARIL IDs not intact; ceiling extension refused');
        return;
      }
      const outcome = await extendCeilingIfNeeded(durable, ledger);
      if (outcome.kind === 'extended')
        logger.info({ newCeiling: outcome.newCeiling, ledgerEntry: outcome.ledgerEntryNo }, 'ARIL ceiling extended');
      if (outcome.kind === 'exhausted') logger.error('ARIL counter range exhausted (OD-01)');
      const state = await readCeilingState(durable);
      metrics.arilHeadroom.set(state.committedCeiling - state.lastAllocated);
      metrics.arilRemaining.set({ range: 'numeric' }, remainingNumericCapacity(state.lastAllocated));
    } catch (error) {
      // Alert condition: allocation continues inside the headroom, then refuses (fail closed).
      logger.error({ error: errorClass(error) }, 'ARIL ceiling extension failed');
    }
  });

  const guests = every(GUEST_SWEEP_INTERVAL_MS, async () => {
    try {
      const result = await identity.sweepGuests();
      if (result.retired > 0) logger.info({ retired: result.retired }, 'expired guest identities retired');
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'guest expiry sweep failed');
    }
  });
  const endedSessions = every(SESSION_SWEEP_INTERVAL_MS, async () => {
    try {
      await identity.sweepSessions();
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'ended-session cleanup failed');
    }
  });

  // Delivered and dead outbox events hold internal user ids, including of accounts purged since: they are kept only briefly.
  const outboxRetention = every(SESSION_SWEEP_INTERVAL_MS, async () => {
    try {
      const deleted = await dispatcher.purgeDispatched(config.OUTBOX_RETENTION_S);
      if (deleted > 0) logger.info({ deleted }, 'delivered outbox events deleted');
      const dead = await dispatcher.purgeDead(config.OUTBOX_RETENTION_S);
      // Their effects never happened: say how many of which type, and nothing about whom.
      if (Object.keys(dead).length > 0) logger.warn({ deleted: dead }, 'expired dead outbox events deleted');
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'outbox retention failed');
    }
  });

  // Retention (OD-20). Each step deletes only what the schedule allows, in bounded batches, and logs counts only.
  // Active sanctions, open reports, pending requests and audit entries under two years old are never touched; the
  // database functions and the audit trigger enforce that, not only this code.
  const retention = every(RETENTION_INTERVAL_MS, async () => {
    const steps: readonly (readonly [string, () => Promise<number>])[] = [
      ['connection_requests', () => services.requests.purgeResolved(REQUEST_RETENTION_DAYS, RETENTION_BATCH)],
      ['moderation', () => services.moderation.purgeExpired(RETENTION_BATCH)],
      ['audit', () => purgeExpiredAudit(durable, RETENTION_BATCH)],
      ['metrics', () => services.aggregateMetrics.purgeExpired(RETENTION_BATCH)],
    ];
    for (const [name, step] of steps) {
      try {
        let deleted = 0;
        for (let i = 0; i < RETENTION_MAX_BATCHES; i += 1) {
          const n = await step();
          deleted += n;
          if (n < 1) break;
        }
        if (deleted > 0) logger.info({ deleted, kind: name }, 'expired records deleted by the retention schedule');
      } catch (error) {
        logger.error({ error: errorClass(error), kind: name }, 'retention step failed');
      }
    }
  });

  // Aggregate metrics (OD-29): closed hours of the live counters are copied to the durable table; the online count is
  // sampled as the peak of the hour. Counts only.
  const metricsRollup = every(METRICS_ROLLUP_INTERVAL_MS, async () => {
    try {
      await services.aggregateMetrics.rollup();
      await services.aggregateMetrics.samplePeak(await services.presence.recount());
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'metrics rollup failed');
    }
  });

  // The purge job (task 4.6): idempotent and resumable; each account is its own transaction.
  const purge = every(PURGE_SWEEP_INTERVAL_MS, async () => {
    try {
      const purged = await identity.purgeDueAccounts(PURGE_BATCH, services.lifecycleHooks);
      if (purged.length > 0) logger.info({ purged: purged.length }, 'accounts purged after the recovery period');
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'account purge sweep failed');
    }
  });

  // The Counter Aggregator (task 5.5): distinct identities with a live lease, cached and broadcast to every gateway.
  const counter = every(COUNT_BROADCAST_INTERVAL_MS, async () => {
    try {
      const count = await services.presence.recount();
      metrics.presenceLeases.set(count);
      await bus.publish(CHANNELS.broadcastCount, String(count));
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'online counter broadcast failed');
    }
  });
  // The presence cleanup job: removes leases that expired (a gateway that was killed leaves no other trace).
  const presenceSweep = every(PRESENCE_SWEEP_INTERVAL_MS, async () => {
    try {
      const removed = await services.presence.sweep();
      await releaseGoneUsers(services, removed); // the deadline sweeps are the backstop
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'presence cleanup failed');
    }
  });

  const isConnected = async (userId: number): Promise<boolean> => (await services.presence.readLease(userId)) !== null;
  const matchPass = every(MATCH_PASS_INTERVAL_MS, async () => {
    try {
      const out = await services.matchmaking.runPass();
      metrics.matchQueueSeekers.set(out.seekers);
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'matching pass failed'); // fail closed: nothing is reserved
    }
  });
  const relaxation = every(RELAX_INTERVAL_MS, async () => {
    try {
      await services.matchmaking.relaxDue();
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'relaxation pass failed');
    }
  });
  const presenceTrusted = createRebuildGuard(ephemeral);
  const matchSweeps = every(MATCH_SWEEP_INTERVAL_MS, async () => {
    try {
      await services.orchestrator.sweepConnectTimeouts();
      // Everything below treats a missing presence entry as "gone", which a just-restarted store cannot support.
      if (!(await presenceTrusted())) return;
      await services.orchestrator.sweepLiveness(isConnected);
      // A search lives only while the tab that owns it does (OD-17), even if the user has other tabs open.
      await services.matchmaking.sweepLiveness((userId, page) =>
        page === null ? isConnected(userId) : services.presence.pageIsLive(userId, page),
      );
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'matching cleanup failed');
    }
  });
  const requestExpiry = every(REQUEST_EXPIRY_INTERVAL_MS, async () => {
    try {
      await services.requests.expireDue();
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'request expiry failed');
    }
  });
  // Recovery: the candidate indexes are rebuilt from PostgreSQL after a Valkey reset or any drift (idempotent).
  const queueReconcile = every(QUEUE_RECONCILE_INTERVAL_MS, async () => {
    try {
      await services.matchmaking.reconcile();
    } catch (error) {
      logger.warn({ error: errorClass(error) }, 'queue reconciliation failed');
    }
  });

  // Restrictions end by time alone; this only records the end in the case timeline.
  const sanctionExpiry = every(SESSION_SWEEP_INTERVAL_MS, async () => {
    try {
      await services.moderation.sweepExpired();
    } catch (error) {
      logger.error({ error: errorClass(error) }, 'sanction expiry record failed');
    }
  });

  let knownEpoch: string | undefined;
  const epoch = every(EPOCH_CHECK_INTERVAL_MS, async () => {
    try {
      const current = await ephemeral.storeEpoch();
      if (knownEpoch !== undefined && (current.reset || current.epoch !== knownEpoch)) {
        logger.warn('Valkey store reset detected');
        // Every lease is new after a reset: no online notification burst while they are rebuilt (§10).
        await services.notifications.beginRecoveryWindow();
      }
      knownEpoch = current.epoch;
    } catch (error) {
      logger.warn({ error: errorClass(error) }, 'store-epoch check failed');
    }
  });

  const ops = await startOpsServer(config.OPS_HOST, config.WORKERS_OPS_PORT, readiness, metrics);
  return {
    async stop() {
      readiness.startDraining();
      await Promise.all([
        dispatcher.stop(),
        aril.stop(),
        epoch.stop(),
        guests.stop(),
        endedSessions.stop(),
        outboxRetention.stop(),
        purge.stop(),
        retention.stop(),
        metricsRollup.stop(),
        counter.stop(),
        presenceSweep.stop(),
        matchPass.stop(),
        relaxation.stop(),
        matchSweeps.stop(),
        requestExpiry.stop(),
        queueReconcile.stop(),
        sanctionExpiry.stop(),
        configSync.stop(),
      ]);
      await closeServer(ops);
    },
  };
});
