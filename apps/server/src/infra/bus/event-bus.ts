/**
 * Event Bus adapter: Valkey Pub/Sub (task 1.4; DBD-41; valkey-design.md §4.10).
 *
 * Transient, fire-and-forget fan-out. Durability comes from the PostgreSQL
 * outbox, never from the bus. Ordering: Valkey delivers the messages one
 * publishing connection sends to one channel in the order they were sent, so a
 * publisher that awaits each publish in turn gives per-key order when each key
 * maps to one channel (and the outbox dispatcher releases one aggregate's events
 * in event_id order).
 *
 * Publishing uses the shared command connection. Subscribing needs a dedicated
 * connection, which this adapter creates on first use.
 */
import type { Redis as Valkey } from 'iovalkey';
import { mapValkeyError } from '../errors.js';

export const CHANNELS = {
  deliverUser: (userId: string | number) => `bus:deliver:user:${userId}`,
  deliverConnection: (connectionId: string) => `bus:deliver:conn:${connectionId}`,
  wakeOutbox: 'bus:wake:outbox',
  broadcastCount: 'bus:broadcast:count',
  broadcastConfig: 'bus:broadcast:config',
} as const;

const CHANNEL_RE =
  /^bus:(deliver:user:\d+|deliver:conn:[A-Za-z0-9-]+|wake:outbox|broadcast:count|broadcast:config|test:[A-Za-z0-9:_-]+)$/;

/** The message published on `bus:deliver:user:<id>`; the gateway turns it into a socket message. */
export type DeliveryMessage =
  | {
      readonly t: 'event';
      readonly name: string;
      readonly data: Record<string, unknown>;
      /** Call-scoped events (OD-17): deliver only to the tab with this page session. */
      readonly page?: string;
      /** With `page`: tell the identity's OTHER tabs only that a call or search is (not) held elsewhere. */
      readonly elsewhere?: boolean;
    }
  | { readonly t: 'revoke'; readonly sessionId: string }
  | { readonly t: 'resync' };

export type MessageHandler = (message: string, channel: string) => void;

export interface EventBus {
  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string, handler: MessageHandler): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

function assertChannel(channel: string): void {
  if (!CHANNEL_RE.test(channel)) throw new RangeError('unknown bus channel');
}

export function createEventBus(commandClient: Valkey): EventBus {
  let subscriber: Valkey | undefined;
  const handlers = new Map<string, Set<MessageHandler>>();

  const getSubscriber = async (): Promise<Valkey> => {
    if (subscriber) return subscriber;
    const sub = commandClient.duplicate({ enableOfflineQueue: true, lazyConnect: true });
    sub.on('error', () => undefined);
    sub.on('message', (channel: string, message: string) => {
      for (const handler of handlers.get(channel) ?? []) {
        try {
          handler(message, channel);
        } catch {
          // A failing handler must not stop delivery to the others.
        }
      }
    });
    try {
      await sub.connect();
    } catch (error) {
      sub.disconnect();
      throw mapValkeyError(error);
    }
    subscriber = sub;
    return sub;
  };

  return {
    async publish(channel, message) {
      assertChannel(channel);
      // Phase 9.5: stamp the publication time on a delivery to a user, so the gateway can measure the server-side delivery
      // latency (jingle_ws_delivery_latency_seconds). Only a time is added; the payload is otherwise untouched.
      const stamped =
        channel.startsWith('bus:deliver:user:') && message.startsWith('{') && message.length > 2
          ? `{"at":${Date.now()},${message.slice(1)}`
          : message;
      try {
        return await commandClient.publish(channel, stamped);
      } catch (error) {
        throw mapValkeyError(error);
      }
    },
    async subscribe(channel, handler) {
      assertChannel(channel);
      const sub = await getSubscriber();
      let set = handlers.get(channel);
      if (!set) {
        set = new Set();
        handlers.set(channel, set);
        try {
          await sub.subscribe(channel);
        } catch (error) {
          handlers.delete(channel);
          throw mapValkeyError(error);
        }
      }
      set.add(handler);
      return async () => {
        const current = handlers.get(channel);
        current?.delete(handler);
        if (current && current.size === 0) {
          handlers.delete(channel);
          await sub.unsubscribe(channel).catch(() => undefined);
        }
      };
    },
    async close() {
      subscriber?.disconnect();
      subscriber = undefined;
      handlers.clear();
    },
  };
}
