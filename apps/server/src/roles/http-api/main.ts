/**
 * HTTP API role (AD-01). Sits behind EdgeFlow (AD-26). Shutdown: readiness turns
 * 503 first (EdgeFlow stops routing after its failure threshold; deploy tooling
 * also sets the instance to `draining`), then in-flight requests finish.
 */
import { buildHttpApi } from '../../http/app.js';
import { closeServer, Readiness, runRole, startOpsServer } from '../runtime.js';

await runRole('http-api', async (deps) => {
  const { config, logger, metrics } = deps;
  const readiness = new Readiness('http-api', deps);
  const app = await buildHttpApi({ config, logger, metrics, readiness });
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
