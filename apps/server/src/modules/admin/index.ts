/**
 * Admin: layer 5 module (AD-02). Staff accounts, permissions, the audit log, runtime configuration and the staff
 * operations (Phase 8). Public interface only; other code may import this file and nothing else in this directory.
 */
import type { ModuleDescriptor } from '../module.js';

export const adminModule: ModuleDescriptor = {
  name: 'admin',
  layer: 5,
};

export { appendAudit, listAudit, purgeExpiredAudit, verifyChain, type AuditEntry, type AuditOutcome } from './audit.js';
export {
  CONFIG_KEYS,
  CONFIG_SCHEMAS,
  isConfigKey,
  readActiveConfig,
  type ConfigKey,
  type ConfigValue,
  type ConfigValues,
} from './config-store.js';
export {
  FOUNDER_PERMISSIONS,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  ROLES,
  type Permission,
  type Role,
} from './permissions.js';
export { createAdminService, type Actor, type AdminDeps, type AdminService } from './service.js';
export {
  AdminError,
  createStaffService,
  DEFAULT_STAFF_SESSION,
  sameToken,
  STAFF_PASSWORD_MIN,
  type AdminErrorCode,
  type StaffPrincipal,
  type StaffService,
  type StaffSessionSettings,
} from './staff.js';
export {
  createMetrics,
  guard,
  MIN_GROUP,
  ONLINE_PEAK,
  PERIOD_WINDOW_DAYS,
  PERIODS,
  type Metrics,
  type Period,
} from './metrics.js';
export { createStats, type StatName, type Stats } from './stats.js';
export { base32, matchTotp, stepAt, totpCode } from './totp.js';
