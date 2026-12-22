/**
 * HTTP API role (AD-01). Sits behind EdgeFlow (AD-26). Shutdown: readiness turns
 * 503 first (EdgeFlow stops routing after its failure threshold; deploy tooling
 * also sets the instance to `draining`), then in-flight requests finish.
 */
import { buildHttpApi } from '../../http/app.js';
import { wakeDispatchers } from '../../infra/outbox/outbox-writer.js';
import { createArgon2Hasher, createKeyedHash, policyFromConfig } from '../../modules/identity-access/index.js';
import { DEFAULT_STAFF_SESSION } from '../../modules/admin/index.js';
import { composeServices, iceSettingsOf } from '../compose.js';
import { composeAdmin } from '../compose-admin.js';
import { startConfigSync } from '../runtime-config.js';
import { buildAdminApi } from '../../http/admin-app.js';
import { closeServer, Readiness, runRole, startOpsServer } from '../runtime.js';
import { tunablesOf } from '../tunables.js';

await runRole('http-api', async (deps) => {
  const { config, logger, metrics, durable, ephemeral, bus } = deps;
  const readiness = new Readiness('http-api', deps);
  const hasher = createArgon2Hasher({
    memoryKiB: config.ARGON2_MEMORY_KIB,
    timeCost: config.ARGON2_TIME_COST,
    parallelism: config.ARGON2_PARALLELISM,
    maxConcurrency: config.ARGON2_MAX_CONCURRENCY,
  });
  const services = composeServices({
    tunables: tunablesOf(config),
    durable,
    ephemeral,
    bus,
    policy: policyFromConfig(config),
    hasher,
    keyedHash: createKeyedHash(config.secrets.KEYED_HASH_SECRET),
    ice: iceSettingsOf(config),
    logger,
    metrics,
    wakeOutbox: () => wakeDispatchers(bus),
  });
  const configSync = await startConfigSync(
    services.runtime,
    () => logger.warn('could not reload the runtime configuration'),
    bus,
  );
  const app = await buildHttpApi({
    config,
    logger,
    metrics,
    readiness,
    identity: {
      service: services.identity,
      durable,
      account: {
        profiles: services.profiles,
        social: services.social,
        references: services.references,
        presence: services.presence,
        lifecycleHooks: services.lifecycleHooks,
        requests: services.requests,
        calls: services.orchestrator,
      },
      safety: {
        moderation: services.moderation,
        safety: services.safety,
        references: services.references,
        calls: services.orchestrator,
        announcement: () => {
          const a = services.runtime.current().announcement;
          return a.active && a.message !== '' ? a.message : null;
        },
      },
      cookieSecure: config.SESSION_COOKIE_SECURE,
      under18CookieTtlS: config.UNDER18_COOKIE_TTL_S,
    },
  });
  await app.listen({ host: config.HTTP_API_HOST, port: config.HTTP_API_PORT });
  // The staff API: its own listener, only when its secret and origins are configured.
  let adminApp: Awaited<ReturnType<typeof buildAdminApi>> | undefined;
  if (config.secrets.ADMIN_SECRET_KEY !== '' && config.ADMIN_ORIGINS.length > 0) {
    const { admin, staff } = composeAdmin({
      services,
      durable,
      ephemeral,
      bus,
      hasher,
      secretKey: config.secrets.ADMIN_SECRET_KEY,
      session: {
        ...DEFAULT_STAFF_SESSION,
        idleMs: config.ADMIN_SESSION_IDLE_S * 1000,
        absoluteMs: config.ADMIN_SESSION_ABSOLUTE_S * 1000,
        stepUpMs: config.ADMIN_STEP_UP_S * 1000,
      },
      wakeOutbox: () => wakeDispatchers(bus),
    });
    adminApp = await buildAdminApi({
      origins: config.ADMIN_ORIGINS,
      clientIpPosition: config.CLIENT_IP_XFF_POSITION,
      cookieSecure: config.SESSION_COOKIE_SECURE,
      admin,
      staff,
      logger,
    });
    await adminApp.listen({ host: config.ADMIN_API_HOST, port: config.ADMIN_API_PORT });
  }
  const ops = await startOpsServer(config.OPS_HOST, config.HTTP_API_OPS_PORT, readiness, metrics);
  return {
    async stop() {
      readiness.startDraining();
      await configSync.stop();
      await app.close();
      await adminApp?.close();
      await closeServer(ops);
    },
  };
});
