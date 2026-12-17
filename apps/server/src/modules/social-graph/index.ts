/**
 * Social Graph: layer 2 module (AD-02). Saved users and blocks (Phase 4).
 * Other modules may import this file and nothing else inside this directory.
 */
import type { ModuleDescriptor } from '../module.js';

export const socialGraphModule: ModuleDescriptor = {
  name: 'social-graph',
  layer: 2,
};

export {
  BLOCK_CACHE_TTL_MS,
  blockSetKey,
  createBlockCache,
  loadBlockSets,
  type BlockCache,
  type BlockSets,
} from './block-cache.js';
export {
  createSocialService,
  SocialError,
  type SocialDeps,
  type SocialErrorCode,
  type SocialService,
} from './service.js';
export {
  deleteBlocksAgainst,
  isBlockedEitherWayDurable,
  lockParticipants,
  purgeUserData,
  watchersOf,
  type BlockedEntry,
  type SavedEntry,
  type Watcher,
} from './store.js';
