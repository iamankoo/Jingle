/**
 * Call Orchestrator: layer 3 module (Phase 6, task 6.1).
 *
 * The participant state, the atomic dual reservation, call records and their end (AD-06, AD-07, AD-08).
 * Other modules may import this file and nothing else inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const callOrchestratorModule: ModuleDescriptor = {
  name: 'call-orchestrator',
  layer: 3,
};

export {
  iceConfigFor,
  NO_ICE,
  splitUrls,
  turnCredential,
  verifyTurnCredential,
  type IceConfig,
  type IceServer,
  type IceSettings,
} from './ice.js';
export {
  callActiveKey,
  callStats,
  createCallOrchestrator,
  DEFAULT_CALL_SETTINGS,
  purgeCallsOf,
  reservationHintKey,
  ReservationError,
  type CallDeps,
  type CallEndReason,
  type CallOrchestrator,
  type CallOrigin,
  type CallSettings,
  type LiveCall,
  type ParticipantState,
  type ReservationFailure,
  type Reserved,
  type ReserveInput,
} from './service.js';
