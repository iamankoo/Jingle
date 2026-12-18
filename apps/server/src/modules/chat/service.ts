/**
 * Live chat (Phase 7, task 7.9; live-chat.md; AD-10).
 *
 * Text only, call-scoped and relayed through the server. NOTHING of a message is stored: the content passes through
 * this function to the peer's delivery channel and is gone (no buffer, no snapshot: OD-09 owner decision of 2026-12-11).
 * What does live in Valkey is content-free and expires on its own: the per-call sequence counter (destroyed at call
 * end), the duplicate-detection marker (the client message id only) and the rate counters.
 *
 * The limits are PROVISIONAL (OD-09 leaves length and rate open): 1000 characters, 10 messages per 10 seconds.
 */
import type { EventBus } from '../../infra/bus/event-bus.js';
import { CHANNELS } from '../../infra/bus/event-bus.js';
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import type { Logger } from '../../observability/logger.js';

export const CHAT_LIMITS = {
  maxChars: 1000,
  messagesPerWindow: 10,
  windowMs: 10_000,
  typingMinIntervalMs: 2_000,
  dedupTtlMs: 10 * 60_000,
  seqTtlMs: 6 * 60 * 60_000,
} as const;

export type ChatRejection = 'invalid' | 'rate_limited' | 'not_in_call';
export type ChatAck =
  | { readonly status: 'sent'; readonly messageId: string; readonly serverTs: number; readonly duplicate: boolean }
  | { readonly status: 'rejected'; readonly reason: ChatRejection };

export interface ChatDeps {
  readonly ephemeral: EphemeralStore;
  readonly bus: EventBus;
  readonly logger: Logger;
  /** The peer of the caller in the call they name, or null (unknown, foreign or ended call). Never from the client. */
  readonly peerOf: (userId: number, callId: string) => Promise<number | null>;
  /** The tab of the peer that owns its side of the call (OD-17), so that only it receives the message. */
  readonly peerPageOf?: (userId: number, callId: string) => Promise<string | null>;
  readonly metrics?: { readonly message: (outcome: 'sent' | 'duplicate' | ChatRejection) => void };
  readonly now?: () => number;
}

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CALL_ID_RE = /^[0-9a-f-]{36}$/i;
// Control characters other than newline and tab are refused; so are bidi overrides that can disguise text.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_RE = /[\u0000-\u0008\u000B-\u001F\u007F‪-‮⁦-⁩]/u;

/** The text after validation (trimmed), or null when it is not an acceptable chat message. */
export function validateChatText(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed === '' || [...trimmed].length > CHAT_LIMITS.maxChars) return null;
  return FORBIDDEN_RE.test(trimmed) ? null : trimmed;
}

export const chatSeqKey = (callId: string): string => `chat:seq:${callId}`;

export function createChat(deps: ChatDeps) {
  const { ephemeral, bus, logger } = deps;
  const now = deps.now ?? Date.now;
  const seen = (o: 'sent' | 'duplicate' | ChatRejection) => deps.metrics?.message(o);

  return {
    async send(userId: number, input: { callId: unknown; clientMsgId: unknown; text: unknown }): Promise<ChatAck> {
      const text = validateChatText(input.text);
      if (
        typeof input.callId !== 'string' ||
        !CALL_ID_RE.test(input.callId) ||
        typeof input.clientMsgId !== 'string' ||
        !CLIENT_ID_RE.test(input.clientMsgId) ||
        text === null
      ) {
        seen('invalid');
        return { status: 'rejected', reason: 'invalid' };
      }
      const callId = input.callId;
      const window = Math.floor(now() / CHAT_LIMITS.windowMs);
      const used = await ephemeral.incr(`chat:rate:${userId}:${window}`, CHAT_LIMITS.windowMs * 2);
      if (used > CHAT_LIMITS.messagesPerWindow) {
        seen('rate_limited');
        return { status: 'rejected', reason: 'rate_limited' };
      }
      const peer = await deps.peerOf(userId, callId);
      if (peer === null) {
        seen('not_in_call'); // after the call ended, or a call that is not theirs: the same answer
        return { status: 'rejected', reason: 'not_in_call' };
      }
      const serverTs = now();
      const dedup = await ephemeral.incr(`chat:dedup:${callId}:${userId}:${input.clientMsgId}`, CHAT_LIMITS.dedupTtlMs);
      if (dedup > 1) {
        seen('duplicate'); // a retry of a message that was already relayed: acknowledged, not relayed again
        return { status: 'sent', messageId: input.clientMsgId, serverTs, duplicate: true };
      }
      const seq = await ephemeral.incr(chatSeqKey(callId), CHAT_LIMITS.seqTtlMs);
      const messageId = String(seq);
      const page = (await deps.peerPageOf?.(userId, callId)) ?? undefined;
      try {
        await bus.publish(
          CHANNELS.deliverUser(peer),
          JSON.stringify({ t: 'event', name: 'chat.message', data: { callId, messageId, text, serverTs }, page }),
        );
      } catch (error) {
        logger.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'chat relay failed'); // never the text
        throw error;
      }
      seen('sent');
      return { status: 'sent', messageId, serverTs, duplicate: false };
    },

    /** Typing indicator: throttled, relayed to the peer only, and nothing is kept. Returns whether it was relayed. */
    async typing(userId: number, callId: unknown): Promise<boolean> {
      if (typeof callId !== 'string' || !CALL_ID_RE.test(callId)) return false;
      const slot = Math.floor(now() / CHAT_LIMITS.typingMinIntervalMs);
      if ((await ephemeral.incr(`chat:typing:${userId}:${slot}`, CHAT_LIMITS.typingMinIntervalMs * 2)) > 1)
        return false;
      const peer = await deps.peerOf(userId, callId);
      if (peer === null) return false;
      const page = (await deps.peerPageOf?.(userId, callId)) ?? undefined;
      await bus.publish(
        CHANNELS.deliverUser(peer),
        JSON.stringify({ t: 'event', name: 'chat.typing', data: { callId }, page }),
      );
      return true;
    },

    /** Call end: the per-call counter is destroyed. (Duplicate markers hold only message ids and expire by TTL.) */
    async destroy(callId: string): Promise<void> {
      await ephemeral.del(chatSeqKey(callId));
    },
  };
}
export type Chat = ReturnType<typeof createChat>;
