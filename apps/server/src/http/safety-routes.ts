/**
 * User safety routes (Phase 8). Registered inside the identity routes, so the same gate applies: a session with the
 * age flag, and the CSRF token plus an allowed Origin for state-changing methods.
 *
 *   POST /v1/reports               SubmitReport (guest or registered)
 *   GET  /v1/warnings              warnings the user has not confirmed yet
 *   POST /v1/warnings/acknowledge
 *   GET  /v1/announcement          the current staff announcement, if any
 *
 * A report is answered the same way whether it was new or a repeat, and nothing about the reported person or the
 * outcome is ever returned.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ReferenceService } from '../modules/identity-access/index.js';
import { ModerationError, REPORT_CATEGORIES, type Moderation } from '../modules/moderation/index.js';
import type { SafetyService } from '../modules/safety-policy/index.js';
import { pageSessionOf, viewerOf } from './account-routes.js';

export interface SafetyRoutesContext {
  readonly moderation: Moderation;
  readonly safety: SafetyService;
  readonly references: ReferenceService;
  readonly calls: { reportablePeer(userId: number, ref: string): Promise<number | null> };
  readonly announcement: () => string | null;
}

const reportBody = z.strictObject({
  ref: z.string().min(1).max(64),
  category: z.enum(REPORT_CATEGORIES),
  description: z.string().max(2000).optional(),
});

export async function safetyRoutes(app: FastifyInstance, ctx: SafetyRoutesContext): Promise<void> {
  app.post('/v1/reports', async (request, reply) => {
    const s = request.session;
    if (!s || s.kind === 'anonymous' || s.userId === undefined) {
      return reply.code(403).send({ error: 'identity_required' });
    }
    const body = reportBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid' });
    const { ref, category, description } = body.data;
    let target = await ctx.calls.reportablePeer(s.userId, ref);
    if (target === null) {
      const recent = await ctx.references.resolve({
        scope: 'recent-entry',
        viewer: viewerOf(s.userId),
        reference: ref,
        page: pageSessionOf(request),
      });
      if (recent !== null && /^[1-9][0-9]{0,17}$/.test(recent)) target = Number(recent);
    }
    // Unknown, expired and foreign references look the same.
    if (target === null || target === s.userId) return reply.code(409).send({ error: 'not_available' });
    try {
      await ctx.moderation.submit({ reporterId: s.userId, reportedId: target, category, description });
    } catch (error) {
      if (!(error instanceof ModerationError)) throw error;
      if (error.code === 'throttled') return reply.code(429).header('retry-after', '600').send({ error: 'throttled' });
      return reply.code(400).send({ error: 'invalid' });
    }
    return reply.code(202).send({ received: true });
  });

  app.get('/v1/warnings', async (request) => {
    const userId = request.session?.userId;
    if (userId === undefined) return { warnings: [] };
    const warnings = await ctx.safety.pendingWarnings(userId);
    return { warnings: warnings.map((w) => ({ reason: w.reasonCode })) };
  });

  app.post('/v1/warnings/acknowledge', async (request, reply) => {
    const userId = request.session?.userId;
    if (userId !== undefined) await ctx.safety.acknowledgeWarnings(userId);
    return reply.code(204).send();
  });

  app.get('/v1/announcement', async () => ({ message: ctx.announcement() }));
}
