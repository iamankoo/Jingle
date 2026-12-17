/**
 * Notifications: layer 4 module (Phase 5, task 5.6).
 *
 * The Notification Dispatcher for saved-user online notifications. Other modules may import this file
 * and nothing else inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const notificationsModule: ModuleDescriptor = {
  name: 'notifications',
  layer: 4,
};

export {
  ackKey,
  cooldownKey,
  createNotificationService,
  dedupKey,
  DEFAULT_NOTIFICATION_SETTINGS,
  SUPPRESS_UNTIL_KEY,
  type DeliveryMessage,
  type DispatchOutcome,
  type NotificationDeps,
  type NotificationService,
  type NotificationSettings,
  type SkipReason,
} from './service.js';
