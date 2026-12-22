/**
 * Safety Policy: layer 2 module (AD-02). The SANCTIONS REGISTRY CORE (Phase 4, task 4.5): storage
 * and query interface for warnings, matchmaking restrictions, temporary suspensions and bans,
 * with scope and expiry, and the events `sanction.applied` / `sanction.lifted`.
 *
 * The staff workflow that decides sanctions lives in Moderation and Admin (Phase 8). Reason codes are free
 * lowercase codes: the sanction catalogue is a policy decision that has not been taken.
 * Other modules may import this file and nothing else inside this directory.
 */
import type { ModuleDescriptor } from '../module.js';

export const safetyPolicyModule: ModuleDescriptor = {
  name: 'safety-policy',
  layer: 2,
};

export {
  createSafetyService,
  isMatchmakingRestrictedIn,
  SANCTION_TYPES,
  SafetyError,
  type ActiveSanction,
  type ApplySanctionInput,
  type SafetyDeps,
  type SanctionRecord,
  type SafetyService,
  type SanctionType,
} from './service.js';
