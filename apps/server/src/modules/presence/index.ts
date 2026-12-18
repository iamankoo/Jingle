/**
 * Presence: layer 3 module (Phase 5, task 5.4).
 *
 * Per-identity presence leases, the Transition Detector, the Visibility Filter, the online-counter
 * aggregation and the availability answer for Connection Requests. Other modules may import this
 * file and nothing else inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const presenceModule: ModuleDescriptor = {
  name: 'presence',
  layer: 3,
};

export {
  createPresenceService,
  connectionKey,
  connectionsByUserKey,
  DEFAULT_PRESENCE_SETTINGS,
  leaseKey,
  PRESENCE_COUNT_KEY,
  subjectId,
  type ConnectInfo,
  type ConnectResult,
  type Lease,
  type PresenceService,
  type PresenceSettings,
  type Subject,
  type Visibility,
} from './service.js';
