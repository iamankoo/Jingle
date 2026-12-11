/**
 * Background Workers role (AD-01). Not registered with EdgeFlow and not behind
 * any gateway. Phase 1 loops:
 *  - the outbox dispatcher (AD-16), with no handlers yet: modules register theirs
 *    in their phases, and events of types without handlers are marked dispatched;
 *  - the ARIL ceiling extension (DBD-62), with the development file ledger;
 *  - the Valkey store-epoch reset detector (valkey-design.md §9).
 * Correctness never depends on worker exclusivity (AD-23): every loop is safe to
 * run on several instances at once.
 */
import { checkReservedIds, extendCeilingIfNeeded, readCeilingState } from '../../modules/identity-access/index.js';
import { createFileLedger } from '../../infra/aril-ledger/file-ledger.js';
import { errorClass, OutboxDispatcher } from '../../infra/outbox/outbox-dispatcher.js';
import { closeServer, Readiness, runRole, startOpsServer } from '../runtime.js';

const ARIL_CHECK_INTERVAL_MS = 5_000;
const EPOCH_CHECK_INTERVAL_MS = 10_000;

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
    [],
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
    } catch (error) {
      // Alert condition: allocation continues inside the headroom, then refuses (fail closed).
      logger.error({ error: errorClass(error) }, 'ARIL ceiling extension failed');
    }
  });

  let knownEpoch: string | undefined;
  const epoch = every(EPOCH_CHECK_INTERVAL_MS, async () => {
    try {
      const current = await ephemeral.storeEpoch();
      if (knownEpoch !== undefined && (current.reset || current.epoch !== knownEpoch)) {
        logger.warn('Valkey store reset detected');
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
      await Promise.all([dispatcher.stop(), aril.stop(), epoch.stop()]);
      await closeServer(ops);
    },
  };
});
