/**
 * Connection Requests: layer 4 module (Phase 6, task 6.9).
 *
 * Other modules may import this file and nothing else inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const connectionRequestsModule: ModuleDescriptor = {
  name: 'connection-requests',
  layer: 4,
};

export {
  createConnectionRequests,
  DEFAULT_REQUEST_SETTINGS,
  purgeRequestsOf,
  RequestError,
  type ConnectionRequests,
  type RequestDeps,
  type RequestErrorCode,
  type RequestListItem,
  type RequestSettings,
  type RespondResult,
  type SendResult,
} from './service.js';
