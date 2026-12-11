/**
 * Identity & Access (incl. ARIL Allocator): layer 1 module shell (Phase 1, task 1.2.1).
 *
 * Public interface only. Business logic arrives in the phase that owns this
 * module (Phases.md). Other modules may import this file and nothing else
 * inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const identityAccessModule: ModuleDescriptor = {
  name: 'identity-access',
  layer: 1,
};

export {
  ARIL_COUNTER_MAX,
  ARIL_FIRST_ORDINARY,
  ARIL_RESERVED_IDS,
  ARIL_RESERVED_MAX,
  checkReservedIds,
  extendCeilingIfNeeded,
  formatArilNumeric,
  isReservedArilNumber,
  needsExtension,
  nextCeiling,
  readCeilingState,
  restoredHighWaterMark,
  ReservedArilIntegrityError,
  type ArilReservation,
  type CeilingState,
  type RestoreSources,
  type ExtensionOutcome,
} from './aril-ceiling.js';
