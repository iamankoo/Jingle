/**
 * Composition of the staff services (Phase 8), on top of the services every role builds. Only the process that serves
 * the staff API and the bootstrap command call it.
 */
import type { EventBus } from '../infra/bus/event-bus.js';
import { CHANNELS } from '../infra/bus/event-bus.js';
import type { DurableStore } from '../infra/durable/durable-store.js';
import type { EphemeralStore } from '../infra/ephemeral/ephemeral-store.js';
import { createAdminService, createStaffService, type StaffSessionSettings } from '../modules/admin/index.js';
import type { PasswordHasher } from '../modules/identity-access/index.js';
import type { ComposedServices } from './compose.js';

export function composeAdmin(deps: {
  readonly services: ComposedServices;
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly bus: EventBus;
  readonly hasher: PasswordHasher;
  readonly secretKey: string;
  readonly session?: StaffSessionSettings;
  readonly wakeOutbox?: () => Promise<void>;
  readonly now?: () => number;
}) {
  const { services, durable, ephemeral, bus } = deps;
  if (deps.secretKey.length < 32) throw new Error('ADMIN_SECRET_KEY must be at least 32 characters');
  const staff = createStaffService({
    durable,
    ephemeral,
    hasher: deps.hasher,
    secretKey: deps.secretKey,
    ...(deps.session ? { settings: deps.session } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  const admin = createAdminService({
    durable,
    ephemeral,
    staff,
    moderation: services.moderation,
    safety: services.safety,
    stats: services.stats,
    metrics: services.aggregateMetrics,
    presence: services.presence,
    lifecycleHooks: services.lifecycleHooks,
    configDefaults: services.runtime.defaults,
    onConfigChanged: async () => {
      await services.runtime.reload();
      await bus.publish(CHANNELS.broadcastConfig, 'changed');
    },
    ...(deps.wakeOutbox ? { wakeOutbox: deps.wakeOutbox } : {}),
  });
  return { staff, admin };
}
