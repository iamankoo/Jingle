/**
 * The staff API (Phase 8, task 8.5; admin-dashboard.md §2). A SEPARATE application on its own listener: it is not
 * part of the user API, is not registered with EdgeFlow, has its own allowed origins and its own session cookie
 * (SameSite=Strict), and a user session means nothing to it.
 *
 * Every route needs a staff session except sign-in; state-changing requests need an allowed Origin and the CSRF
 * token. Permissions are checked by the Admin module, never here or in the console.
 */
import fastifyCookie from '@fastify/cookie';
import Fastify, { LogController, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { StoreTimeoutError, StoreUnavailableError, TransactionConflictError } from '../infra/errors.js';
import {
  AdminError,
  CONFIG_KEYS,
  sameToken,
  type Actor,
  type AdminErrorCode,
  type AdminService,
  type StaffPrincipal,
  type StaffService,
} from '../modules/admin/index.js';
import { acceptOrCreateCorrelationId, REQUEST_ID_HEADER, withCorrelation } from '../observability/correlation.js';
import type { Logger } from '../observability/logger.js';
import { clientAddress, isAllowedOrigin } from './request-context.js';

declare module 'fastify' {
  interface FastifyRequest {
    staffPrincipal: StaffPrincipal | null;
  }
}

export interface AdminApiDeps {
  readonly origins: readonly string[];
  readonly clientIpPosition: number;
  readonly cookieSecure: boolean;
  readonly admin: AdminService;
  readonly staff: StaffService;
  readonly logger: Logger;
}

export const adminCookieName = (secure: boolean): string => (secure ? '__Host-jm_admin' : 'jm_admin');

const STATUS: Record<AdminErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  step_up_required: 403,
  invalid: 400,
  not_found: 404,
  conflict: 409,
  throttled: 429,
};

const id = z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const idParams = z.object({ id });
const reason = z.string().max(500);
const password = z.string().max(1024);
const code = z.string().max(16);
const sanctionType = z.enum(['warning', 'matchmaking_restriction', 'temporary_suspension', 'permanent_ban']);
const hours = z.number().int().min(1).max(8760);

const loginBody = z.strictObject({ login: z.string().max(64), password, code });
const stepUpBody = z.strictObject({ password, code });
const versionBody = z.strictObject({ version: z.number().int().min(1) });
const decisionBody = z.strictObject({
  version: z.number().int().min(1),
  decision: z.enum(['dismiss', 'escalate', ...sanctionType.options]),
  notes: z.string().max(2000).optional(),
  durationHours: hours.optional(),
  underageFinding: z.enum(['credible', 'not_established']).optional(),
});
const sanctionBody = z.strictObject({ type: sanctionType, durationHours: hours.optional(), reason });
const reasonBody = z.strictObject({ reason });
const analyticsQuery = z.strictObject({ period: z.enum(['day', 'week', 'month']).optional() });
const reportQuery = z.strictObject({
  closed: z.enum(['true', 'false']).optional(),
  category: z.string().max(40).optional(),
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
});
const userQuery = z.strictObject({ q: z.string().max(254) });
const configParams = z.object({ key: z.enum(CONFIG_KEYS as [string, ...string[]]) });
const configBody = z.strictObject({
  expectedVersion: z.number().int().min(0),
  value: z.unknown().optional(),
  rollbackTo: z.number().int().min(1).optional(),
  reason,
});
const auditQuery = z.strictObject({
  actor: id.optional(),
  action: z.string().max(80).optional(),
  outcome: z.enum(['allowed', 'denied', 'failed']).optional(),
  before: id.optional(),
});
const departmentCodes = z.array(z.string().max(40)).max(10);
const createStaffBody = z.strictObject({
  login: z.string().max(64),
  displayName: z.string().max(80),
  password,
  departments: departmentCodes.optional(),
});
const createDepartmentBody = z.strictObject({ code: z.string().max(40), name: z.string().max(60) });
const updateStaffBody = z.strictObject({
  status: z.enum(['active', 'disabled']).optional(),
  permissions: z.array(z.string().max(64)).max(64).optional(),
  departments: departmentCodes.optional(),
  password: password.optional(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AdminError('invalid');
  return result.data;
}

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export async function buildAdminApi(deps: AdminApiDeps) {
  const { admin, staff } = deps;
  const app = Fastify({
    loggerInstance: deps.logger,
    trustProxy: false,
    genReqId: (req) => acceptOrCreateCorrelationId(req.headers[REQUEST_ID_HEADER]),
    requestIdHeader: false,
    logController: new LogController({ requestIdLogLabel: 'correlationId', disableRequestLogging: false }),
    bodyLimit: 64 * 1024,
  });
  await app.register(fastifyCookie);
  app.decorateRequest('staffPrincipal', null);

  const cookieName = adminCookieName(deps.cookieSecure);
  const cookie = { path: '/', httpOnly: true, secure: deps.cookieSecure, sameSite: 'strict' as const };

  app.addHook('onRequest', (request, reply, done) => {
    void reply.headers({
      [REQUEST_ID_HEADER]: request.id,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    });
    withCorrelation(request.id, done);
  });
  app.addHook('onRequest', async (request, reply) => {
    if (UNSAFE.has(request.method) && !isAllowedOrigin(request.headers.origin, deps.origins)) {
      await reply.code(403).send({ error: 'forbidden_origin' });
    }
  });

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'not_found' }));
  app.setErrorHandler((error, request, reply: FastifyReply) => {
    if (error instanceof AdminError) {
      return reply
        .code(STATUS[error.code])
        .send({ error: error.code, ...(error.fields ? { fields: error.fields } : {}) });
    }
    if (
      error instanceof StoreUnavailableError ||
      error instanceof StoreTimeoutError ||
      error instanceof TransactionConflictError
    ) {
      request.log.warn({ error: (error as Error).name }, 'dependency unavailable');
      return reply.code(503).header('retry-after', '2').send({ error: 'unavailable' });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500)
      return reply.code(status).send({ error: 'invalid' });
    request.log.error({ error: (error as Error | undefined)?.name ?? 'unknown' }, 'unhandled error');
    return reply.code(500).send({ error: 'internal_error' });
  });

  const SIGN_IN = '/admin/v1/session';
  app.addHook('preHandler', async (request) => {
    const path = request.routeOptions.url;
    if (path === undefined || (request.method === 'POST' && path === SIGN_IN)) return;
    const token = request.cookies[cookieName];
    const who = token ? await staff.resolve(token) : null;
    if (!who) throw new AdminError('unauthorized');
    const csrf = request.headers['x-csrf-token'];
    if (UNSAFE.has(request.method) && (typeof csrf !== 'string' || !sameToken(csrf, who.csrfToken))) {
      throw new AdminError('forbidden', { csrf: 'invalid' });
    }
    request.staffPrincipal = who;
  });

  const actor = (request: FastifyRequest): Actor => ({
    who: request.staffPrincipal as StaffPrincipal,
    requestId: request.id,
  });
  const me = (who: StaffPrincipal) => ({
    login: who.login,
    displayName: who.displayName,
    role: who.role,
    permissions: [...who.permissions],
    departments: [...who.departments],
    steppedUp: who.steppedUp,
    csrfToken: who.csrfToken,
  });

  // ------------------------------------------------------------------ session

  app.post(SIGN_IN, async (request, reply) => {
    const body = parse(loginBody, request.body);
    const source =
      clientAddress(request.headers['x-forwarded-for'], request.raw.socket.remoteAddress, deps.clientIpPosition) ??
      'unknown';
    const session = await staff.login({ ...body, source, requestId: request.id });
    void reply.setCookie(cookieName, session.token, cookie);
    const who = await staff.resolve(session.token);
    if (!who) throw new AdminError('unauthorized');
    return me(who);
  });
  app.get(SIGN_IN, async (request) => me(request.staffPrincipal as StaffPrincipal));
  app.delete(SIGN_IN, async (request, reply) => {
    await staff.logout(request.staffPrincipal as StaffPrincipal, request.id);
    void reply.clearCookie(cookieName, cookie);
    return reply.code(204).send();
  });
  app.post(`${SIGN_IN}/step-up`, async (request, reply) => {
    const body = parse(stepUpBody, request.body);
    await staff.stepUp(request.staffPrincipal as StaffPrincipal, body.password, body.code, request.id);
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ monitoring

  app.get('/admin/v1/overview', (request) => admin.overview(actor(request)));
  app.get('/admin/v1/monitoring', (request) => admin.monitoring(actor(request)));
  app.get('/admin/v1/analytics', (request) =>
    admin.analytics(actor(request), parse(analyticsQuery, request.query).period),
  );

  // ------------------------------------------------------------------ reports and sanctions

  app.get('/admin/v1/reports', (request) => {
    const q = parse(reportQuery, request.query);
    return admin.listReports(actor(request), {
      closed: q.closed === 'true',
      category: q.category,
      offset: q.offset ?? 0,
    });
  });
  app.get('/admin/v1/reports/:id', (request) => admin.getReport(actor(request), parse(idParams, request.params).id));
  app.post('/admin/v1/reports/:id/claim', async (request, reply) => {
    const { version } = parse(versionBody, request.body);
    await admin.claimReport(actor(request), parse(idParams, request.params).id, version);
    return reply.code(204).send();
  });
  app.post('/admin/v1/reports/:id/decision', (request) =>
    admin.decideReport(actor(request), {
      reportId: parse(idParams, request.params).id,
      ...parse(decisionBody, request.body),
    }),
  );
  app.post('/admin/v1/users/:id/sanctions', (request) =>
    admin.applySanction(actor(request), {
      userId: parse(idParams, request.params).id,
      ...parse(sanctionBody, request.body),
    }),
  );
  app.get('/admin/v1/sanctions', (request) => admin.listSanctions(actor(request)));
  app.post('/admin/v1/sanctions/:id/lift', async (request, reply) => {
    const body = parse(reasonBody, request.body);
    await admin.liftSanction(actor(request), parse(idParams, request.params).id, body.reason);
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ users

  app.get('/admin/v1/users', (request) => admin.searchUsers(actor(request), parse(userQuery, request.query).q));
  app.get('/admin/v1/users/:id', (request) => admin.getUser(actor(request), parse(idParams, request.params).id));
  app.post('/admin/v1/users/:id/restore', async (request, reply) => {
    const body = parse(reasonBody, request.body);
    await admin.restoreUser(actor(request), parse(idParams, request.params).id, body.reason);
    return reply.code(204).send();
  });
  app.post('/admin/v1/users/:id/delete', async (request, reply) => {
    const body = parse(reasonBody, request.body);
    await admin.deleteUser(actor(request), parse(idParams, request.params).id, body.reason);
    return reply.code(204).send();
  });

  // ------------------------------------------------------------------ configuration

  app.get('/admin/v1/config', (request) => admin.getConfig(actor(request)));
  app.get('/admin/v1/config/:key/history', (request) =>
    admin.configHistory(actor(request), parse(configParams, request.params).key as (typeof CONFIG_KEYS)[number]),
  );
  app.put('/admin/v1/config/:key', (request) =>
    admin.updateConfig(actor(request), {
      key: parse(configParams, request.params).key as (typeof CONFIG_KEYS)[number],
      ...parse(configBody, request.body),
    }),
  );

  // ------------------------------------------------------------------ audit and staff

  app.get('/admin/v1/audit', (request) => {
    const q = parse(auditQuery, request.query);
    return admin.listAudit(actor(request), {
      actorAdminId: q.actor,
      action: q.action,
      outcome: q.outcome,
      beforeId: q.before,
    });
  });
  app.get('/admin/v1/audit/verify', (request) => admin.verifyAudit(actor(request)));
  app.get('/admin/v1/departments', (request) => admin.listDepartments(actor(request)));
  app.post('/admin/v1/departments', (request) =>
    admin.createDepartment(actor(request), parse(createDepartmentBody, request.body)),
  );
  app.get('/admin/v1/staff', (request) => admin.listStaff(actor(request)));
  app.post('/admin/v1/staff', (request) => admin.createStaff(actor(request), parse(createStaffBody, request.body)));
  app.patch('/admin/v1/staff/:id', (request) =>
    admin.updateStaff(actor(request), parse(idParams, request.params).id, parse(updateStaffBody, request.body)),
  );

  return app;
}
