/** In-process EventBus for unit tests: publish reaches the handlers subscribed on the same channel. */
import type { EventBus, MessageHandler } from '../../src/infra/bus/event-bus.js';

export interface MemoryBus extends EventBus {
  /** Channels with at least one subscriber. */
  channels(): string[];
}

export function createMemoryBus(): MemoryBus {
  const handlers = new Map<string, Set<MessageHandler>>();
  return {
    async publish(channel, message) {
      const set = handlers.get(channel);
      if (!set) return 0;
      for (const handler of [...set]) handler(message, channel);
      return set.size;
    },
    async subscribe(channel, handler) {
      const set = handlers.get(channel) ?? new Set<MessageHandler>();
      handlers.set(channel, set);
      set.add(handler);
      return async () => {
        set.delete(handler);
        if (set.size === 0) handlers.delete(channel);
      };
    },
    async close() {
      handlers.clear();
    },
    channels: () => [...handlers.keys()],
  };
}
