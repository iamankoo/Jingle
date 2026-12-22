/**
 * Matchmaking: layer 4 module (Phase 6, tasks 6.2 to 6.8).
 *
 * Queue admission, candidate generation, scoring, relaxation and the worker pass. Other modules may import this file
 * and nothing else inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const matchmakingModule: ModuleDescriptor = {
  name: 'matchmaking',
  layer: 4,
};

export {
  createMatchmaking,
  DEFAULT_MATCHMAKING_SETTINGS,
  JoinError,
  purgeSearchOf,
  queueStats,
  type JoinErrorCode,
  type Matchmaking,
  type MatchmakingDeps,
  type MatchmakingSettings,
} from './service.js';
export {
  createQueueStore,
  DEFAULT_QUEUE_SETTINGS,
  type IndexHash,
  type QueueSettings,
  type QueueStore,
} from './queue.js';
export {
  DEFAULT_SCORING,
  deficits,
  genderFit,
  genderTarget,
  keywordDominates,
  mutualScore,
  observedShares,
  oneWayScore,
  pairKey,
  stageAccepts,
  stageAt,
  tierEligible,
  type Gender,
  type GenderPreference,
  type Geography,
  type QueueEntry,
  type ScoringSettings,
  type Stage,
} from './scoring.js';
