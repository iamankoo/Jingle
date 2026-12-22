/**
 * HTTP API application (Fastify). Routes are served WITHOUT EdgeFlow's
 * /proxy/{service} prefix, which EdgeFlow strips (AD-26).
 *
 * Infrastructure routes: GET /readyz (EdgeFlow's health check, techstack.md §5A),
 * GET /livez, and GET /v1/meta. Phase 3 adds the identity routes (identity-routes.ts)
 * when an identity service is supplied. Every unknown path, including any password-reset
 * path, gets the same generic 404 (AD-25).
 */
import Fastify, { LogController } from 'fastify';
import { LIVENESS_PATH, READINESS_PATH } from '@jingle/contracts';
import type { AppConfig } from '../config/config.js';
import { acceptOrCreateCorrelationId, REQUEST_ID_HEADER, withCorrelation } from '../observability/correlation.js';
import type { Logger } from '../observability/logger.js';
import type { Metrics } from '../observability/metrics.js';
import type { Readiness } from '../roles/runtime.js';
import type { DurableStore } from '../infra/durable/durable-store.js';
import type { IdentityService } from '../modules/identity-access/index.js';
import { identityRoutes, sendError, type IdentityRoutesOptions } from './identity-routes.js';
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
  /** Phase 3: when present, the identity routes are served under /v1. */
  readonly identity?: {
    readonly service: IdentityService;
    readonly durable: DurableStore;
    readonly cookieSecure: boolean;
    readonly under18CookieTtlS: number;
    /** Phase 4 services; when absent the account routes are not served. */
    readonly account?: IdentityRoutesOptions['account'];
    readonly safety?: IdentityRoutesOptions['safety'];
  };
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

  // One generic answer for every unknown path and every error: nothing about the request,
  // the code or a dependency is reflected to the client.
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'not_found' }));
  app.setErrorHandler((error, request, reply) => sendError(request, reply, error));

  if (deps.identity) {
    await app.register(identityRoutes, {
      identity: deps.identity.service,
      durable: deps.identity.durable,
      cookieSecure: deps.identity.cookieSecure,
      under18CookieTtlS: deps.identity.under18CookieTtlS,
      ...(deps.identity.account ? { account: deps.identity.account } : {}),
      ...(deps.identity.safety ? { safety: deps.identity.safety } : {}),
    });
  }

  return app;
}
