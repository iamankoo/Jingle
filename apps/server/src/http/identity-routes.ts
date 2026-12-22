/**
 * Identity routes (Phase 3; authentication.md §4, §7, §8). All under /v1.
 *
 *   GET  /v1/session           GetSession      (no age flag needed: it reports whether there is one)
 *   POST /v1/session/age       ConfirmAge      (the only mutation that works without a session)
 *   POST /v1/session/guest     CreateGuestIdentity
 *   POST /v1/account/register  Register
 *   POST /v1/account/login     Login
 *   POST /v1/account/logout    Logout
 *
 * Security properties implemented here:
 *  - every /v1 route except the two session routes above needs a session WITH the age flag (AD-19);
 *  - state-changing requests with a session need the CSRF token (X-CSRF-Token) as well as an
 *    allowed Origin (checked in app.ts); ConfirmAge has no session yet and relies on the Origin check;
 *  - the session cookie is HttpOnly, SameSite=Lax and Secure (and `__Host-` prefixed when Secure);
 *  - responses are built from explicit allow-lists: no ARIL ID, user id, token or hash can leak (AD-04);
 *  - errors are fixed codes: no message, stack, e-mail, password or token reaches a client;
 *  - nothing here sends e-mail or exposes a password-reset operation (AD-25, AD-26).
 */
import fastifyCookie from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { StoreTimeoutError, StoreUnavailableError, TransactionConflictError } from '../infra/errors.js';
import {
  csrfMatches,
  IdentityError,
  type IdentityService,
  type Issued,
  type ResolvedSession,
} from '../modules/identity-access/index.js';
import { createProfile, getUsername, type ProfileService } from '../modules/profile-preferences/index.js';
import type { DurableStore } from '../infra/durable/durable-store.js';
import type { ReferenceService } from '../modules/identity-access/index.js';
import type { MergedHooks } from '../modules/account-lifecycle/index.js';
import type { PresenceService } from '../modules/presence/index.js';
import type { SocialService } from '../modules/social-graph/index.js';
import type { ConnectionRequests } from '../modules/connection-requests/index.js';
import { accountErrorResponse, accountRoutes } from './account-routes.js';
import { safetyRoutes, type SafetyRoutesContext } from './safety-routes.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** The resolved session; null when there is none. Set for every /v1 route by the gate below. */
    session: ResolvedSession | null;
  }
}

export interface IdentityRoutesOptions {
  readonly identity: IdentityService;
  readonly durable: DurableStore;
  readonly cookieSecure: boolean;
  readonly under18CookieTtlS: number;
  /** Phase 4: when present, the profile, social and account-lifecycle routes are served too. */
  readonly account?: {
    readonly profiles: ProfileService;
    readonly social: SocialService;
    readonly references: ReferenceService;
    /** Phase 5: the online-counter fallback route. */
    readonly presence?: PresenceService;
    /** Phase 6: connection requests. */
    readonly requests?: ConnectionRequests;
    readonly calls?: { peerOfRef(userId: number, ref: string): Promise<number | null> };
    readonly lifecycleHooks: MergedHooks;
  };
  /** Phase 8: reports, warnings and announcements. */
  readonly safety?: SafetyRoutesContext;
}

const bodyLimits = { adult: z.strictObject({ adult: z.boolean() }) };
const guestBody = z.strictObject({ username: z.string().max(400) });
// Lengths are bounded here only to keep hostile bodies small; the rules themselves live in the service.
const registerBody = z.strictObject({
  username: z.string().max(400),
  email: z.string().max(400),
  password: z.string().max(1024),
  confirmPassword: z.string().max(1024),
});
const loginBody = z.strictObject({ email: z.string().max(400), password: z.string().max(1024) });

const PUBLIC_GET = '/v1/session';
const PUBLIC_POST = '/v1/session/age';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const sessionCookieName = (secure: boolean): string => (secure ? '__Host-jm_sid' : 'jm_sid');
export const under18CookieName = (secure: boolean): string => (secure ? '__Host-jm_u18' : 'jm_u18');

type Identity =
  | { kind: 'anonymous' }
  | { kind: 'guest'; username: string }
  | { kind: 'registered'; username: string; deletion: { recoverUntil: string } | null };

export async function identityRoutes(app: FastifyInstance, options: IdentityRoutesOptions): Promise<void> {
  const { identity, durable } = options;
  const sidName = sessionCookieName(options.cookieSecure);
  const u18Name = under18CookieName(options.cookieSecure);
  const cookieBase = { path: '/', httpOnly: true, secure: options.cookieSecure, sameSite: 'lax' as const };

  await app.register(fastifyCookie);

  app.decorateRequest('session', null);

  // Nothing under /v1 is cacheable: responses depend on the session cookie.
  app.addHook('onRequest', async (_request, reply) => {
    void reply.header('cache-control', 'no-store');
  });

  const setSession = (reply: FastifyReply, issued: Issued): void => {
    void reply.setCookie(sidName, issued.session.token, { ...cookieBase, maxAge: issued.cookieMaxAgeS });
  };
  const clearSession = (reply: FastifyReply): void => {
    void reply.clearCookie(sidName, cookieBase);
  };

  async function identityOf(session: ResolvedSession): Promise<Identity> {
    if (session.kind === 'anonymous') return { kind: 'anonymous' };
    if (session.kind === 'guest') return { kind: 'guest', username: session.guestUsername ?? '' };
    const username = session.userId === undefined ? null : await getUsername(durable, session.userId);
    return {
      kind: 'registered',
      username: username ?? '',
      deletion:
        session.accountStatus === 'deletion_pending' && session.purgeAfter
          ? { recoverUntil: session.purgeAfter.toISOString() }
          : null,
    };
  }

  /** The one response shape: an explicit allow-list (AD-04, X-2). */
  async function sessionBody(
    request: FastifyRequest,
    session: ResolvedSession | null,
    extra: { accountSwitched?: boolean } = {},
  ) {
    const blocked = request.cookies[u18Name] === '1';
    if (!session) {
      return { ageConfirmed: false, ageBlocked: blocked, identity: { kind: 'anonymous' } as Identity };
    }
    return {
      ageConfirmed: true,
      ageBlocked: false,
      identity: await identityOf(session),
      csrfToken: session.csrfToken,
      ...(extra.accountSwitched ? { accountSwitched: true } : {}),
    };
  }

  // ------------------------------------------------------------------ gate: session, age flag, CSRF

  app.addHook('preHandler', async (request, reply) => {
    const path = request.routeOptions.url ?? '';
    const cookie = request.cookies[sidName];
    request.session = await identity.resolve(cookie);
    const isPublic =
      (request.method === 'GET' && path === PUBLIC_GET) || (request.method === 'POST' && path === PUBLIC_POST);
    if (isPublic) return;
    if (!request.session) {
      return reply.code(403).send({ error: 'age_required' });
    }
    if (
      UNSAFE.has(request.method) &&
      !csrfMatches(request.session.token, request.headers['x-csrf-token'] as string | undefined)
    ) {
      return reply.code(403).send({ error: 'csrf' });
    }
    return undefined;
  });

  // ------------------------------------------------------------------ routes

  app.get(PUBLIC_GET, async (request) => sessionBody(request, request.session));

  app.post(PUBLIC_POST, async (request, reply) => {
    const body = bodyLimits.adult.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid' });
    const result = await identity.confirmAge({
      adult: body.data.adult,
      retryBlocked: request.cookies[u18Name] === '1',
      existing: request.session,
      source: request.clientIp,
    });
    if (result.outcome === 'denied') {
      // A retry deterrent for 24 hours, in this browser only. Not age verification (DBD-71).
      void reply.setCookie(u18Name, '1', { ...cookieBase, maxAge: options.under18CookieTtlS });
      return { ageConfirmed: false, ageBlocked: true, identity: { kind: 'anonymous' } };
    }
    if (result.issued) setSession(reply, result.issued);
    return sessionBody(request, result.issued?.session ?? result.existing);
  });

  app.post('/v1/session/guest', async (request, reply) => {
    const body = guestBody.safeParse(request.body);
    if (!body.success || !request.session) return reply.code(400).send({ error: 'invalid' });
    const issued = await identity.createGuest(request.session, body.data.username, request.clientIp);
    setSession(reply, issued);
    return sessionBody(request, issued.session);
  });

  /** Logout, login and register end the previous identity's page session: its Recent Users references stop working (AD-15). */
  const revokeRecentOf = async (session: { userId?: number | undefined }): Promise<void> => {
    if (session.userId !== undefined)
      await options.account?.references.revokeAll(`user:${session.userId}`).catch(() => undefined);
  };

  app.post('/v1/account/register', async (request, reply) => {
    const body = registerBody.safeParse(request.body);
    if (!body.success || !request.session) return reply.code(400).send({ error: 'invalid' });
    await revokeRecentOf(request.session);
    const issued = await identity.register(request.session, body.data, request.clientIp, (tx, ctx) =>
      createProfile(tx, { userId: ctx.userId, username: ctx.username, usernameKey: ctx.usernameKey }),
    );
    setSession(reply, issued);
    return sessionBody(request, issued.session, { accountSwitched: true });
  });

  app.post('/v1/account/login', async (request, reply) => {
    const body = loginBody.safeParse(request.body);
    if (!body.success || !request.session) return reply.code(400).send({ error: 'invalid' });
    await revokeRecentOf(request.session);
    const issued = await identity.login(request.session, body.data, request.clientIp);
    setSession(reply, issued);
    return sessionBody(request, issued.session, { accountSwitched: true });
  });

  app.post('/v1/account/logout', async (request, reply) => {
    if (!request.session) return reply.code(403).send({ error: 'age_required' });
    await revokeRecentOf(request.session);
    const { issued, accountSwitched } = await identity.logout(request.session);
    if (issued) {
      setSession(reply, issued);
      return sessionBody(request, issued.session, { accountSwitched });
    }
    if (accountSwitched) clearSession(reply); // anonymous session could not be created: the age gate repeats
    return accountSwitched
      ? { ageConfirmed: false, ageBlocked: false, identity: { kind: 'anonymous' }, accountSwitched: true }
      : sessionBody(request, request.session);
  });

  if (options.account) {
    await accountRoutes(app, {
      identity,
      db: durable,
      profiles: options.account.profiles,
      social: options.account.social,
      references: options.account.references,
      ...(options.account.presence ? { presence: options.account.presence } : {}),
      ...(options.account.requests ? { requests: options.account.requests } : {}),
      ...(options.account.calls ? { calls: options.account.calls } : {}),
      lifecycleHooks: options.account.lifecycleHooks,
      setSession,
      clearSession,
      sessionBody,
    });
  }
  if (options.safety) await safetyRoutes(app, options.safety);
}

// ---------------------------------------------------------------------- error mapping

const STATUS: Record<IdentityError['code'], number> = {
  invalid: 400,
  age_required: 403,
  age_blocked: 403,
  username_taken: 409,
  email_unavailable: 409,
  invalid_credentials: 401,
  throttled: 429,
  conflict: 409,
  csrf: 403,
  unavailable: 503,
  account_restricted: 403,
  registered_only: 403,
  deletion_pending: 403,
};

/** Maps any error to a fixed client body. Messages, stacks and driver details never leave the server. */
export function sendError(request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply {
  const phase4 = accountErrorResponse(error);
  if (phase4) return reply.code(phase4.status).send(phase4.body);
  if (error instanceof IdentityError) {
    if (error.retryAfterS !== undefined) void reply.header('retry-after', String(error.retryAfterS));
    const body: { error: string; fields?: Readonly<Record<string, string>> } = { error: error.code };
    if (error.code === 'invalid' || error.code === 'username_taken' || error.code === 'email_unavailable') {
      if (error.fields) body.fields = error.fields;
    }
    return reply.code(STATUS[error.code]).send(body);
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
  if (typeof status === 'number' && status >= 400 && status < 500) {
    // Fastify's own client errors (bad JSON, wrong content type, body too large).
    return reply.code(status).send({ error: 'invalid' });
  }
  request.log.error({ error: (error as Error | undefined)?.name ?? 'unknown' }, 'unhandled error');
  return reply.code(500).send({ error: 'internal_error' });
}
