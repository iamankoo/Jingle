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
import { JoinError } from '../../modules/matchmaking/index.js';
import { composeServices, iceSettingsOf } from '../compose.js';
import { callHandlers } from './call-handlers.js';
import { closeServer, Readiness, runRole, startOpsServer } from '../runtime.js';
import { DEFAULT_GATEWAY_TIMING, startGateway } from './gateway.js';

await runRole('realtime-gateway', async (deps) => {
  const { config, logger, metrics, durable, ephemeral, bus } = deps;
  const readiness = new Readiness('realtime-gateway', deps);
  const services = composeServices({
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
      match: {
        async join(userId, data) {
          try {
            await services.matchmaking.join(userId, data);
            return null;
          } catch (error) {
            if (error instanceof JoinError)
              return error.code === 'inactive' || error.code === 'restricted' ? 'forbidden' : error.code;
            throw error;
          }
        },
        async cancel(userId) {
          await services.matchmaking.cancel(userId);
        },
        async endCall(userId) {
          await services.orchestrator.endCallOf(userId, 'left', userId);
        },
        async state(userId) {
          const call = await services.orchestrator.liveCallOf(durable, userId);
          if (call) return { state: call.state === 'active' ? 'in_call' : 'reserved' };
          const stage = await services.matchmaking.currentStage(userId);
          return stage ? { state: 'queued', stage } : { state: 'idle' };
        },
      },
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
      },
    },
  );
  const ops = await startOpsServer(config.OPS_HOST, config.REALTIME_GATEWAY_OPS_PORT, readiness, metrics);
  return {
    async stop() {
      readiness.startDraining();
      await gateway.drain(config.SHUTDOWN_GRACE_MS);
      await closeServer(ops);
    },
  };
});
