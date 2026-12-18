/**
 * HTTP API role (AD-01). Sits behind EdgeFlow (AD-26). Shutdown: readiness turns
 * 503 first (EdgeFlow stops routing after its failure threshold; deploy tooling
 * also sets the instance to `draining`), then in-flight requests finish.
 */
import { buildHttpApi } from '../../http/app.js';
import { wakeDispatchers } from '../../infra/outbox/outbox-writer.js';
import { createArgon2Hasher, createKeyedHash, policyFromConfig } from '../../modules/identity-access/index.js';
import { composeServices, iceSettingsOf } from '../compose.js';
import { closeServer, Readiness, runRole, startOpsServer } from '../runtime.js';
import { tunablesOf } from '../tunables.js';

await runRole('http-api', async (deps) => {
  const { config, logger, metrics, durable, ephemeral, bus } = deps;
  const readiness = new Readiness('http-api', deps);
  const services = composeServices({
    tunables: tunablesOf(config),
    durable,
    ephemeral,
    bus,
    policy: policyFromConfig(config),
    hasher: createArgon2Hasher({
      memoryKiB: config.ARGON2_MEMORY_KIB,
      timeCost: config.ARGON2_TIME_COST,
      parallelism: config.ARGON2_PARALLELISM,
      maxConcurrency: config.ARGON2_MAX_CONCURRENCY,
    }),
    keyedHash: createKeyedHash(config.secrets.KEYED_HASH_SECRET),
    ice: iceSettingsOf(config),
    logger,
    metrics,
    wakeOutbox: () => wakeDispatchers(bus),
  });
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
      cookieSecure: config.SESSION_COOKIE_SECURE,
      under18CookieTtlS: config.UNDER18_COOKIE_TTL_S,
    },
  });
  await app.listen({ host: config.HTTP_API_HOST, port: config.HTTP_API_PORT });
  const ops = await startOpsServer(config.OPS_HOST, config.HTTP_API_OPS_PORT, readiness, metrics);
  return {
    async stop() {
      readiness.startDraining();
      await app.close();
      await closeServer(ops);
    },
  };
});
