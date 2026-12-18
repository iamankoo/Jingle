/**
 * Reference Service (task 3.4; AD-04; identity-and-aril-id.md §3.3).
 *
 * Clients act on other users through OPAQUE references and never see an ARIL ID. A reference
 * is 24 random bytes (base64url): it carries no information about the target, is not
 * enumerable, and is BOUND to its viewer. Resolving it with any other viewer fails exactly
 * like an unknown reference.
 *
 * This service covers the ephemeral references (call participant, recent entry, and any scope
 * a later phase keeps in Valkey). Durable references (saved entry, blocked entry, request)
 * are the random-UUID primary keys of their own tables (DBD-39): `newDurableReference()`.
 * Only a SHA-256 of the reference is used in the key name; nothing is stored without a TTL.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';

export const REFERENCE_SCOPES = [
  'call-participant',
  'recent-entry',
  'saved-entry',
  'blocked-entry',
  'request',
] as const;
export type ReferenceScope = (typeof REFERENCE_SCOPES)[number];

const REFERENCE_RE = /^[A-Za-z0-9_-]{32}$/;
const GENERATION_TTL_MS = 12 * 60 * 60 * 1000; // longer than any reference lifetime, so a reference never outlives its counter
const generationKey = (viewer: string): string =>
  `session:ref-gen:${createHash('sha256').update(viewer, 'utf8').digest('hex')}`;
const keyOf = (scope: ReferenceScope, reference: string): string =>
  `session:ref:${scope}:${createHash('sha256').update(reference, 'utf8').digest('hex')}`;

export interface ReferenceService {
  /** `viewer` identifies who may resolve it (for example `user:42` or a page-session id); `target` is what it resolves to. */
  issue(input: {
    scope: ReferenceScope;
    viewer: string;
    target: string;
    ttlMs: number;
    /** Binds the reference to one tab of the viewer: it then resolves only when that page session asks. */
    page?: string | undefined;
  }): Promise<string>;
  /** The target, or null when the reference is unknown, expired, of another scope, or bound to another viewer. */
  resolve(input: {
    scope: ReferenceScope;
    viewer: string;
    reference: string;
    page?: string | undefined;
  }): Promise<string | null>;
  revoke(input: { scope: ReferenceScope; reference: string }): Promise<void>;
  /** Invalidates EVERY reference issued to this viewer so far (logout or account switch), without enumerating them. */
  revokeAll(viewer: string): Promise<void>;
}

export function createReferenceService(ephemeral: EphemeralStore): ReferenceService {
  return {
    async issue({ scope, viewer, target, ttlMs, page }) {
      const reference = randomBytes(24).toString('base64url');
      const gen = (await ephemeral.get(generationKey(viewer))) ?? '0';
      await ephemeral.setWithTtl(keyOf(scope, reference), JSON.stringify({ viewer, target, gen, page }), ttlMs);
      return reference;
    },
    async resolve({ scope, viewer, reference, page }) {
      if (!REFERENCE_RE.test(reference)) return null;
      const raw = await ephemeral.get(keyOf(scope, reference));
      if (raw === null) return null;
      try {
        const record = JSON.parse(raw) as { viewer?: unknown; target?: unknown; gen?: unknown; page?: unknown };
        if (record.viewer !== viewer || typeof record.target !== 'string') return null;
        if (record.page !== undefined && record.page !== page) return null; // another tab's reference
        // References issued before the viewer's last logout or account switch no longer resolve.
        return (record.gen ?? '0') === ((await ephemeral.get(generationKey(viewer))) ?? '0') ? record.target : null;
      } catch {
        return null;
      }
    },
    async revokeAll(viewer) {
      await ephemeral.incr(generationKey(viewer), GENERATION_TTL_MS);
    },
    async revoke({ scope, reference }) {
      if (REFERENCE_RE.test(reference)) await ephemeral.del(keyOf(scope, reference));
    },
  };
}

/** A random identifier for a durable reference row (saved, blocked, request). Carries no information. */
export const newDurableReference = (): string => randomUUID();
