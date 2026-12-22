/**
 * Live chat (Phase 7, task 7.9; live-chat.md; AD-10).
 *
 * Text only, call-scoped and relayed through the server. NOTHING of a message is stored: the content passes through
 * this function to the peer's delivery channel and is gone (no buffer, no snapshot: OD-09 owner decision of 2026-12-11).
 * What does live in Valkey is content-free and expires on its own: the per-call sequence counter (destroyed at call
 * end), the duplicate and delivery markers (the client message id only) and the rate counters.
 *
 * Delivery through a short disconnect (D6): the SENDER's page keeps an unconfirmed message in memory and sends it again
 * until the recipient's page confirms it (`chat.delivered`). A repeat is relayed again unless it was confirmed.
 *
 * The limits are the launch values the owner approved on 2026-12-22 (OD-09): 1000 characters, 10 messages per 10 seconds per
 * user, as a burst up to 10 with the sustained rate held by a sliding window. Chat has no HTTP route: this is the only path.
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
  /** An unconfirmed repeat is relayed at most this often, and this many times. */
  relayGapMs: 2_000,
  maxRelays: 10,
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
  /** The caller's own owning tab, for an answer that goes through the bus. */
  readonly ownPageOf?: (userId: number) => Promise<string | null>;
  readonly metrics?: { readonly message: (outcome: 'sent' | 'duplicate' | ChatRejection) => void };
  readonly now?: () => number;
  /** Configured provisional limits (OD-09). */
  readonly limits?: { readonly maxChars: number; readonly messagesPerWindow: number; readonly windowMs: number };
}

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const CALL_ID_RE = /^[0-9a-f-]{36}$/i;
// Control characters other than newline and tab are refused; so are bidi overrides that can disguise text.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_RE = /[\u0000-\u0008\u000B-\u001F\u007F‪-‮⁦-⁩]/u;

/** The text after validation (trimmed), or null when it is not an acceptable chat message. */
export function validateChatText(text: unknown, maxChars: number = CHAT_LIMITS.maxChars): string | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed === '' || [...trimmed].length > maxChars) return null;
  return FORBIDDEN_RE.test(trimmed) ? null : trimmed;
}

export const chatSeqKey = (callId: string): string => `chat:seq:${callId}`;
const markerKey = (kind: 'dedup' | 'slot' | 'delivered', callId: string, sender: number, clientMsgId: string) =>
  `chat:${kind}:${callId}:${sender}:${clientMsgId}`;

export function createChat(deps: ChatDeps) {
  const { ephemeral, bus, logger } = deps;
  const now = deps.now ?? Date.now;
  const limits = deps.limits ?? CHAT_LIMITS;
  const seen = (o: 'sent' | 'duplicate' | ChatRejection) => deps.metrics?.message(o);

  /** Tells the sender's owning tab that the recipient's page has the message. */
  async function publishDelivered(to: number, page: string | undefined, callId: string, clientMsgId: string) {
    await bus.publish(
      CHANNELS.deliverUser(to),
      JSON.stringify({ t: 'event', name: 'chat.delivered', data: { callId, clientMsgId }, page }),
    );
  }

  return {
    /** The recipient's page confirms a message. Only for its own live call; the sender is derived, never named. */
    async delivered(userId: number, callId: unknown, clientMsgId: unknown): Promise<boolean> {
      if (typeof callId !== 'string' || !CALL_ID_RE.test(callId)) return false;
      if (typeof clientMsgId !== 'string' || !CLIENT_ID_RE.test(clientMsgId)) return false;
      const sender = await deps.peerOf(userId, callId);
      if (sender === null) return false;
      await ephemeral.setWithTtl(markerKey('delivered', callId, sender, clientMsgId), '1', CHAT_LIMITS.dedupTtlMs);
      await publishDelivered(sender, (await deps.peerPageOf?.(userId, callId)) ?? undefined, callId, clientMsgId);
      return true;
    },

    async send(userId: number, input: { callId: unknown; clientMsgId: unknown; text: unknown }): Promise<ChatAck> {
      const text = validateChatText(input.text, limits.maxChars);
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
      const clientMsgId = input.clientMsgId;
      const dedupKey = markerKey('dedup', callId, userId, clientMsgId);
      // A repeat of a message already accepted is not charged again: the sender is waiting for its confirmation.
      if ((await ephemeral.get(dedupKey)) === null) {
        // Sliding window (OD-09, 2026-12-22): a burst of up to the limit is allowed, but the SUSTAINED rate is held to
        // the limit in any window. A plain per-window counter would let 2 x the limit through at a window boundary.
        const at = now();
        const window = Math.floor(at / limits.windowMs);
        const current = await ephemeral.incr(`chat:rate:${userId}:${window}`, limits.windowMs * 2);
        const previous = Number((await ephemeral.get(`chat:rate:${userId}:${window - 1}`)) ?? 0);
        const elapsed = (at % limits.windowMs) / limits.windowMs;
        const used = current + Math.floor(previous * (1 - elapsed));
        if (used > limits.messagesPerWindow) {
          seen('rate_limited');
          return { status: 'rejected', reason: 'rate_limited' };
        }
      }
      const peer = await deps.peerOf(userId, callId);
      if (peer === null) {
        seen('not_in_call'); // after the call ended, or a call that is not theirs: the same answer
        return { status: 'rejected', reason: 'not_in_call' };
      }
      const serverTs = now();
      const duplicate = (): ChatAck => {
        seen('duplicate'); // acknowledged, not relayed again
        return { status: 'sent', messageId: clientMsgId, serverTs, duplicate: true };
      };
      if ((await ephemeral.get(markerKey('delivered', callId, userId, clientMsgId))) !== null) {
        // The peer has it; only the confirmation was lost on the way back.
        const own = (await deps.ownPageOf?.(userId)) ?? undefined;
        await publishDelivered(userId, own, callId, clientMsgId);
        return duplicate();
      }
      if ((await ephemeral.incr(markerKey('slot', callId, userId, clientMsgId), CHAT_LIMITS.relayGapMs)) > 1)
        return duplicate();
      if ((await ephemeral.incr(dedupKey, CHAT_LIMITS.dedupTtlMs)) > CHAT_LIMITS.maxRelays) return duplicate();
      const seq = await ephemeral.incr(chatSeqKey(callId), CHAT_LIMITS.seqTtlMs);
      const messageId = String(seq);
      const page = (await deps.peerPageOf?.(userId, callId)) ?? undefined;
      try {
        await bus.publish(
          CHANNELS.deliverUser(peer),
          JSON.stringify({
            t: 'event',
            name: 'chat.message',
            data: { callId, messageId, clientMsgId, text, serverTs },
            page,
          }),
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
