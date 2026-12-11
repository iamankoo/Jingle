/**
 * HTTP API application (Fastify). Routes are served WITHOUT EdgeFlow's
 * /proxy/{service} prefix, which EdgeFlow strips (AD-26).
 *
 * Phase 1 serves only infrastructure routes: GET /readyz (EdgeFlow's health
 * check, techstack.md §5A), GET /livez, and GET /v1/meta. Product routes arrive
 * with their phases.
 */
import Fastify, { LogController } from 'fastify';
import { LIVENESS_PATH, READINESS_PATH } from '@jingle/contracts';
import type { AppConfig } from '../config/config.js';
import { acceptOrCreateCorrelationId, REQUEST_ID_HEADER, withCorrelation } from '../observability/correlation.js';
import type { Logger } from '../observability/logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { Readiness } from '../roles/runtime.js';
import { clientAddress, isAllowedOrigin } from './request-context.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Client address from the fixed X-Forwarded-For position; null when unknown. */
    clientIp: string | null;
  }
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface HttpApiDeps {
  readonly config: Pick<AppConfig, 'PUBLIC_ORIGINS' | 'CLIENT_IP_XFF_POSITION'>;
  readonly logger: Logger;
  readonly metrics?: Metrics;
  readonly readiness: Pick<Readiness, 'report'>;
}

export async function buildHttpApi(deps: HttpApiDeps) {
  const app = Fastify({
    loggerInstance: deps.logger,
    // Never derive client IP, host or protocol from forwarded headers implicitly.
    trustProxy: false,
    genReqId: (req) => acceptOrCreateCorrelationId(req.headers[REQUEST_ID_HEADER]),
    requestIdHeader: false,
    logController: new LogController({ requestIdLogLabel: 'correlationId', disableRequestLogging: false }),
    bodyLimit: 64 * 1024,
  });

  app.decorateRequest('clientIp', null);

  // Correlation context for everything the request does.
  app.addHook('onRequest', (request, reply, done) => {
    request.clientIp = clientAddress(
      request.headers['x-forwarded-for'],
      request.raw.socket.remoteAddress,
      deps.config.CLIENT_IP_XFF_POSITION,
    );
    void reply.header(REQUEST_ID_HEADER, request.id);
    withCorrelation(request.id, done);
  });

  // Cross-site protection for state-changing requests: the Origin header must be
  // one of the configured public origins. Host and X-Forwarded-Proto are ignored.
  app.addHook('onRequest', async (request, reply) => {
    if (UNSAFE_METHODS.has(request.method) && !isAllowedOrigin(request.headers.origin, deps.config.PUBLIC_ORIGINS)) {
      await reply.code(403).send({ error: 'forbidden_origin' });
    }
  });

  if (deps.metrics) {
    const { httpRequests, httpDuration } = deps.metrics;
    app.addHook('onResponse', (request, reply, done) => {
      const route = request.routeOptions.url ?? 'unmatched';
      httpRequests.inc({ route, method: request.method, status: String(reply.statusCode) });
      httpDuration.observe({ route, method: request.method }, reply.elapsedTime / 1000);
      done();
    });
  }

  app.get(LIVENESS_PATH, async () => ({ status: 'alive' }));
  app.get(READINESS_PATH, async (_request, reply) => {
    const report = await deps.readiness.report();
    return reply.code(report.status === 'ready' ? 200 : 503).send(report);
  });
  app.get('/v1/meta', async () => ({ service: 'jingle-http-api', api: 'v1' }));

  return app;
}
