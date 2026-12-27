/**
 * Realtime Gateway role (AD-01). Drain order on shutdown (techstack.md §5):
 * the entry proxy removes the instance from its upstreams (deploy tooling),
 * then the gateway sends a reconnect hint (close 1012) and closes.
 *
 * The gateway composes the same services as the HTTP API, so a session is validated by the same code
 * and a notification is dispatched by the same rules (compose.ts).
 */
import { createArgon2Hasher, createKeyedHash, policyFromConfig } from '../../modules/identity-access/index.js';
import { readVisibility } from '../../modules/profile-preferences/index.js';
import { sessionCookieName } from '../../http/identity-routes.js';
import { composeServices, iceSettingsOf } from '../compose.js';
import { startConfigSync } from '../runtime-config.js';
import { callHandlers } from './call-handlers.js';
import { matchHandlers } from './match-handlers.js';
import { closeServer, Readiness, runRole, startOpsServer } from '../runtime.js';
import { DEFAULT_GATEWAY_TIMING, startGateway } from './gateway.js';
import { tunablesOf } from '../tunables.js';

await runRole('realtime-gateway', async (deps) => {
  const { config, logger, metrics, durable, ephemeral, bus } = deps;
  const readiness = new Readiness('realtime-gateway', deps);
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
  const gateway = await startGateway(
    {
      host: config.REALTIME_GATEWAY_HOST,
      port: config.REALTIME_GATEWAY_PORT,
      appEnv: config.APP_ENV,
      publicOrigins: config.PUBLIC_ORIGINS,
      instanceId: config.INSTANCE_ID,
      cookieName: sessionCookieName(config.SESSION_COOKIE_SECURE),
      ...DEFAULT_GATEWAY_TIMING,
      onConnectionCountChange: (count) => metrics.wsConnections.set(count),
    },
    {
      resolveSession: (cookie) => services.identity.resolve(cookie),
      presence: services.presence,
      notifications: services.notifications,
      visibilityOf: (userId) => readVisibility(durable, userId),
      bus,
      ephemeral,
      logger,
      match: matchHandlers(services, durable),
      call: callHandlers(services, durable, {
        presence: services.presence,
        onQuality: (r) => {
          metrics.callPaths.inc({ path: r.path });
          metrics.callConnectSeconds.observe(r.connectMs / 1000);
          if (r.rttMs !== null) metrics.callRttSeconds.observe(r.rttMs / 1000);
          if (r.lossRatio !== null) metrics.callLossRatio.observe(r.lossRatio);
          if (r.tier !== null) metrics.enhancementTiers.inc({ tier: String(r.tier) });
        },
      }),
      metrics: {
        opened: (outcome) => metrics.wsOpened.inc({ outcome }),
        rejected: (reason) => metrics.wsRejected.inc({ reason }),
        event: (event, outcome) => metrics.wsEvents.inc({ event, outcome }),
        deliveryLatency: (seconds) => metrics.wsDeliveryLatency.observe(seconds),
        busDelivery: (kind) => metrics.busDeliveries.inc({ kind }),
        storeReset: () => metrics.storeResets.inc({ role: 'realtime-gateway' }),
      },
    },
  );
  const ops = await startOpsServer(config.OPS_HOST, config.REALTIME_GATEWAY_OPS_PORT, readiness, metrics);
  return {
    async stop() {
      readiness.startDraining();
      await configSync.stop();
      await gateway.drain(config.SHUTDOWN_GRACE_MS);
      await closeServer(ops);
    },
  };
});
