/**
 * Realtime Gateway role (AD-01). Drain order on shutdown (techstack.md §5):
 * the entry proxy removes the instance from its upstreams (deploy tooling),
 * then the gateway sends a reconnect hint (close 1012) and closes.
 */
import { closeServer, Readiness, runRole, startOpsServer } from '../runtime.js';
import { startGateway } from './gateway.js';

await runRole('realtime-gateway', async (deps) => {
  const { config, metrics } = deps;
  const readiness = new Readiness('realtime-gateway', deps);
  const gateway = await startGateway({
    host: config.REALTIME_GATEWAY_HOST,
    port: config.REALTIME_GATEWAY_PORT,
    appEnv: config.APP_ENV,
    publicOrigins: config.PUBLIC_ORIGINS,
    onConnectionCountChange: (count) => metrics.wsConnections.set(count),
  });
  const ops = await startOpsServer(config.OPS_HOST, config.REALTIME_GATEWAY_OPS_PORT, readiness, metrics);
  return {
    async stop() {
      readiness.startDraining();
      await gateway.drain(config.SHUTDOWN_GRACE_MS);
      await closeServer(ops);
    },
  };
});
