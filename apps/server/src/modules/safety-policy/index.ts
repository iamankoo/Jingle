/**
 * Safety Policy: layer 2 module (AD-02). The SANCTIONS REGISTRY CORE (Phase 4, task 4.5): storage
 * and query interface for warnings, matchmaking restrictions, temporary suspensions and bans,
 * with scope and expiry, and the events `sanction.applied` / `sanction.lifted`.
 *
 * Out of scope here (Phase 8): the staff workflow that decides sanctions, reports, the sanction
 * catalogue of reason codes, and the foreign keys to reports and staff accounts.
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
  type SafetyService,
  type SanctionType,
} from './service.js';
