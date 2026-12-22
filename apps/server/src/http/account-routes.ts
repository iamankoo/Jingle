/**
 * Account routes (Phase 4). Registered inside the identity routes' plugin context, so the SAME gate
 * applies to every route here: a session with the age flag (AD-19) and, for state-changing methods,
 * the CSRF token and an allowed Origin.
 *
 *   GET    /v1/profile                  GetProfile
 *   PATCH  /v1/profile                  UpdateProfile (enhancement preferences, matchmaking preferences, keywords)
 *   PUT    /v1/profile/visibility       SetVisibility (online | invisible)
 *   PUT    /v1/profile/notifications    UpdateNotificationPreferences
 *   GET    /v1/saved                    ListSavedUsers
 *   POST   /v1/saved                    SaveUser(recent-entry reference)
 *   DELETE /v1/saved/:ref               RemoveSavedUser
 *   PUT    /v1/saved/:ref/notify        SetSavedUserNotify
 *   GET    /v1/blocked                  ListBlockedUsers
 *   POST   /v1/blocked                  BlockUser(recent-entry or saved-entry reference)
 *   DELETE /v1/blocked/:ref             UnblockUser
 *   POST   /v1/account/delete           RequestAccountDeletion (current password)
 *   POST   /v1/account/restore          RestoreAccount (current password)
 *
 * Authorization: all of them but delete/restore need an ACTIVE REGISTERED session. A guest or an
 * anonymous session gets `registered_only`; a session of an account pending deletion gets
 * `deletion_pending` (it may only restore or log out). Every response is built from explicit
 * allow-lists: no ARIL ID, internal id, email or hash is ever returned (AD-04).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Queryable } from '../infra/durable/durable-store.js';
import {
  guestUsernames,
  identityFacts,
  IdentityError,
  type IdentityService,
  type Issued,
  type ReferenceService,
  type ResolvedSession,
} from '../modules/identity-access/index.js';
import type { MergedHooks } from '../modules/account-lifecycle/index.js';
import type { PresenceService } from '../modules/presence/index.js';
import {
  getUsernames,
  isVisibilityMode,
  ValidationError,
  KeywordRateLimitedError,
  type ProfileService,
} from '../modules/profile-preferences/index.js';
import { RequestError, type ConnectionRequests } from '../modules/connection-requests/index.js';
import { SocialError, type SocialService } from '../modules/social-graph/index.js';
import { toPublicProfile } from '../modules/profile-preferences/index.js';

export interface AccountRoutesContext {
  readonly identity: IdentityService;
  readonly profiles: ProfileService;
  readonly social: SocialService;
  readonly references: ReferenceService;
  readonly presence?: PresenceService;
  /** Phase 6: connection requests. */
  readonly requests?: ConnectionRequests;
  /** Phase 7: resolves the call-participant reference a user was given in `match.found` (block from inside a call). */
  readonly calls?: { peerOfRef(userId: number, ref: string): Promise<number | null> };
  readonly db: Queryable;
  readonly lifecycleHooks: MergedHooks;
  readonly setSession: (reply: FastifyReply, issued: Issued) => void;
  readonly clearSession: (reply: FastifyReply) => void;
  readonly sessionBody: (
    request: FastifyRequest,
    session: ResolvedSession | null,
    extra?: { accountSwitched?: boolean },
  ) => Promise<unknown>;
}

const refBody = z.strictObject({ ref: z.string().min(1).max(64) });
const passwordBody = z.strictObject({ password: z.string().max(1024) });
const visibilityBody = z.strictObject({ mode: z.string().max(16) });
const notificationsBody = z.strictObject({ savedUserOnline: z.boolean() });
const notifyBody = z.strictObject({ on: z.boolean() });
const patchBody = z.strictObject({
  enhancements: z.unknown().optional(),
  matchmaking: z.unknown().optional(),
  keywords: z.unknown().optional(),
});
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The calling tab, sent by the web client on every request. Not a secret and not an identity: it only narrows. */
export const pageSessionOf = (request: FastifyRequest): string | undefined => {
  const value = request.headers['x-page-session'];
  return typeof value === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(value) ? value : undefined;
};

/**
 * Ephemeral references are bound to their viewer; the viewer string is the same everywhere, and a
 * recent-entry reference's target is the internal user id as a decimal string. The call phase
 * (Phase 7) issues these; Phase 4 tests issue them through the Reference Service as fixtures.
 */
export const viewerOf = (userId: number): string => `user:${userId}`;

export async function accountRoutes(app: FastifyInstance, ctx: AccountRoutesContext): Promise<void> {
  /** The active registered user behind the request, or null after sending the refusal. */
  function activeUser(request: FastifyRequest, reply: FastifyReply): number | null {
    const s = request.session;
    if (!s || s.kind !== 'registered' || s.userId === undefined) {
      void reply.code(403).send({ error: 'registered_only' });
      return null;
    }
    if (s.accountStatus !== 'active') {
      void reply.code(403).send({ error: 'deletion_pending' });
      return null;
    }
    return s.userId;
  }

  const invalid = (reply: FastifyReply) => reply.code(400).send({ error: 'invalid' });

  // ------------------------------------------------------------------ online counter (fallback, task 5.5)

  // GetOnlineCount: the fallback when the live connection is not available. Any age-confirmed session may
  // read the aggregate (no identity is exposed). `null` means unavailable (the store cannot answer).
  app.get('/v1/presence/count', async (_request, reply) => {
    if (!ctx.presence) return reply.code(404).send({ error: 'not_found' });
    try {
      const cached = await ctx.presence.cachedCount();
      return { count: cached ?? (await ctx.presence.recount()) };
    } catch {
      return { count: null };
    }
  });

  // ------------------------------------------------------------------ profile

  app.get('/v1/profile', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const profile = await ctx.profiles.getProfile(userId);
    if (!profile) return reply.code(404).send({ error: 'not_found' });
    return profile;
  });

  app.patch('/v1/profile', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const body = patchBody.safeParse(request.body);
    if (!body.success) return invalid(reply);
    return ctx.profiles.updateProfile(userId, body.data);
  });

  app.put('/v1/profile/visibility', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const body = visibilityBody.safeParse(request.body);
    if (!body.success || !isVisibilityMode(body.data.mode)) return invalid(reply);
    await ctx.profiles.setVisibility(userId, body.data.mode);
    return { visibility: body.data.mode };
  });

  app.put('/v1/profile/notifications', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const body = notificationsBody.safeParse(request.body);
    if (!body.success) return invalid(reply);
    await ctx.profiles.updateNotificationPreferences(userId, body.data);
    return { notifications: { savedUserOnline: body.data.savedUserOnline } };
  });

  // ------------------------------------------------------------------ saved users

  // ------------------------------------------------------------------ connection requests (Phase 6, task 6.9)

  const requests = ctx.requests;
  if (requests) {
    const respondBody = z.strictObject({ accept: z.boolean() });
    const requestFailure = (reply: FastifyReply, error: unknown) => {
      if (error instanceof RequestError) {
        return reply
          .code(error.code === 'rate_limited' ? 429 : 403)
          .send({ error: error.code === 'rate_limited' ? 'rate_limited' : 'registered_only' });
      }
      throw error;
    };

    app.post('/v1/requests', async (request, reply) => {
      const userId = activeUser(request, reply);
      if (userId === null) return reply;
      const body = refBody.safeParse(request.body);
      const page = pageSessionOf(request);
      if (!body.success || page === undefined) return invalid(reply);
      try {
        // `unavailable` is one uniform answer for every reason the request could not be made (AD-14).
        return await requests.send(userId, body.data.ref, { page, session: request.session?.sessionId ?? null });
      } catch (error) {
        return requestFailure(reply, error);
      }
    });

    app.get('/v1/requests', async (request, reply) => {
      const userId = activeUser(request, reply);
      if (userId === null) return reply;
      return requests.list(userId);
    });

    app.post('/v1/requests/:ref/respond', async (request, reply) => {
      const userId = activeUser(request, reply);
      if (userId === null) return reply;
      const body = respondBody.safeParse(request.body);
      const ref = (request.params as { ref: string }).ref;
      const page = pageSessionOf(request);
      if (!body.success || !UUID_RE.test(ref) || (body.data.accept && page === undefined)) return invalid(reply);
      const owner = page === undefined ? undefined : { page, session: request.session?.sessionId ?? null };
      return requests.respond(userId, ref, body.data.accept, owner);
    });

    app.delete('/v1/requests/:ref', async (request, reply) => {
      const userId = activeUser(request, reply);
      if (userId === null) return reply;
      const ref = (request.params as { ref: string }).ref;
      if (UUID_RE.test(ref)) await requests.cancel(userId, ref);
      return reply.code(204).send(); // idempotent
    });
  }

  app.get('/v1/saved', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const entries = await ctx.social.listSaved(userId);
    const ids = entries.map((e) => e.userId);
    const [facts, names] = await Promise.all([identityFacts(ctx.db, ids), getUsernames(ctx.db, ids)]);
    // A saved user is hidden while their account is pending deletion (and gone after the purge).
    const visible = entries.filter((e) => facts.get(e.userId)?.status === 'active' && names.has(e.userId));
    return {
      users: visible.map((e) => ({
        ...toPublicProfile({ username: names.get(e.userId) as string }),
        ref: e.ref,
        notifyOnline: e.notifyOnline,
      })),
    };
  });

  /** The user behind a recent-entry or saved-entry reference of this viewer, or null (unknown, expired, foreign). */
  async function targetOf(
    userId: number,
    ref: string,
    allowSavedEntry: boolean,
    page: string | undefined,
  ): Promise<number | null> {
    if (allowSavedEntry && UUID_RE.test(ref)) {
      return (await ctx.social.resolveSaved(userId, ref)) ?? (await ctx.calls?.peerOfRef(userId, ref)) ?? null;
    }
    const target = await ctx.references.resolve({
      scope: 'recent-entry',
      viewer: viewerOf(userId),
      reference: ref,
      page,
    });
    return target !== null && /^[1-9][0-9]{0,17}$/.test(target) ? Number(target) : null;
  }

  app.post('/v1/saved', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const body = refBody.safeParse(request.body);
    if (!body.success) return invalid(reply);
    const target = await targetOf(userId, body.data.ref, false, pageSessionOf(request));
    if (target === null) return reply.code(409).send({ error: 'not_available' });
    const fact = (await identityFacts(ctx.db, [target])).get(target);
    if (!fact || fact.status !== 'active') return reply.code(409).send({ error: 'not_available' });
    if (fact.kind !== 'registered') return reply.code(422).send({ error: 'not_saveable' }); // guests cannot be saved permanently
    const saved = await ctx.social.saveUser(userId, target);
    return reply.code(saved.created ? 201 : 200).send({ ref: saved.ref });
  });

  app.delete('/v1/saved/:ref', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const ref = (request.params as { ref: string }).ref;
    if (!UUID_RE.test(ref)) return reply.code(204).send(); // idempotent: nothing to remove
    await ctx.social.removeSavedUser(userId, ref);
    return reply.code(204).send();
  });

  app.put('/v1/saved/:ref/notify', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const ref = (request.params as { ref: string }).ref;
    const body = notifyBody.safeParse(request.body);
    if (!body.success || !UUID_RE.test(ref)) return invalid(reply);
    await ctx.social.setSavedUserNotify(userId, ref, body.data.on);
    return { notifyOnline: body.data.on };
  });

  // ------------------------------------------------------------------ blocks

  app.get('/v1/blocked', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const entries = await ctx.social.listBlocked(userId);
    const ids = entries.map((e) => e.userId);
    const [names, guests] = await Promise.all([getUsernames(ctx.db, ids), guestUsernames(ctx.db, ids)]);
    return {
      users: entries.map((e) => ({
        ...toPublicProfile({ username: names.get(e.userId) ?? guests.get(e.userId) ?? 'Unavailable user' }),
        ref: e.ref,
      })),
    };
  });

  app.post('/v1/blocked', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const body = refBody.safeParse(request.body);
    if (!body.success) return invalid(reply);
    const target = await targetOf(userId, body.data.ref, true, pageSessionOf(request));
    if (target === null || target === userId) return reply.code(409).send({ error: 'not_available' });
    const fact = (await identityFacts(ctx.db, [target])).get(target);
    if (!fact || (fact.status !== 'active' && fact.status !== 'deletion_pending')) {
      return reply.code(409).send({ error: 'not_available' });
    }
    const blocked = await ctx.social.blockUser(userId, target); // a guest identity may be blocked
    return reply.code(blocked.created ? 201 : 200).send({ ref: blocked.ref });
  });

  app.delete('/v1/blocked/:ref', async (request, reply) => {
    const userId = activeUser(request, reply);
    if (userId === null) return reply;
    const ref = (request.params as { ref: string }).ref;
    if (UUID_RE.test(ref)) await ctx.social.unblockUser(userId, ref);
    return reply.code(204).send(); // idempotent
  });

  // ------------------------------------------------------------------ account deletion and restoration

  app.post('/v1/account/delete', async (request, reply) => {
    const s = request.session;
    if (!s || s.kind !== 'registered') return reply.code(403).send({ error: 'registered_only' });
    const body = passwordBody.safeParse(request.body);
    if (!body.success) return invalid(reply);
    const result = await ctx.identity.requestDeletion(s, body.data.password, request.clientIp, ctx.lifecycleHooks);
    if (result.issued) ctx.setSession(reply, result.issued);
    else ctx.clearSession(reply); // the anonymous session could not be created: the age gate repeats
    const session = await ctx.sessionBody(request, result.issued?.session ?? null, { accountSwitched: true });
    return { ...(session as object), deletion: { recoverUntil: result.purgeAfter.toISOString() } };
  });

  app.post('/v1/account/restore', async (request, reply) => {
    const s = request.session;
    if (!s || s.kind !== 'registered') return reply.code(403).send({ error: 'registered_only' });
    const body = passwordBody.safeParse(request.body);
    if (!body.success) return invalid(reply);
    const issued = await ctx.identity.restoreAccount(s, body.data.password, request.clientIp, ctx.lifecycleHooks);
    ctx.setSession(reply, issued);
    return ctx.sessionBody(request, issued.session, { accountSwitched: true });
  });
}

/** Maps this phase's errors to fixed client bodies. Returns null for an error it does not own. */
export function accountErrorResponse(error: unknown): { status: number; body: Record<string, unknown> } | null {
  if (error instanceof ValidationError) return { status: 400, body: { error: 'invalid', fields: error.fields } };
  if (error instanceof KeywordRateLimitedError) return { status: 429, body: { error: 'rate_limited' } };
  if (error instanceof SocialError) {
    return error.code === 'not_saveable'
      ? { status: 422, body: { error: 'not_saveable' } }
      : { status: 409, body: { error: 'not_available' } };
  }
  if (error instanceof IdentityError && (error.code === 'registered_only' || error.code === 'deletion_pending')) {
    return { status: 403, body: { error: error.code } };
  }
  return null;
}
