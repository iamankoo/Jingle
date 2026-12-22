/**
 * The permission catalogue and the role defaults (admin-dashboard.md §3.2). OD-18, decided 2026-12-22: the Super Admin
 * and the two co-founder Admins hold EVERY permission; the bootstrap grants all of them (FOUNDER_PERMISSIONS). The role
 * default below is the starting set for ORDINARY staff that a founder creates later; it is least privilege, and a
 * founder can widen it. No department narrows anything: departments only set a default dashboard focus. Nobody may
 * change the audit log, and `staff.manage` is only ever given by the bootstrap (it can not be granted through the
 * console, so a staff member cannot escalate).
 */
export const PERMISSIONS = [
  'overview.view',
  'monitoring.view',
  'analytics.view',
  'reports.view',
  'reports.decide',
  'sanctions.apply',
  'sanctions.lift',
  'users.view',
  'users.view_contact',
  'users.restore',
  'users.delete',
  'config.view',
  'config.update',
  'config.update_safety',
  'safety.view',
  'safety.emergency',
  'safety.keywords',
  'announcements.send',
  'audit.view',
  'staff.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ['super_admin', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** What an ordinary staff member does NOT receive by default. */
const WITHHELD_FROM_ORDINARY_STAFF: readonly Permission[] = [
  'users.view_contact',
  'users.delete',
  'config.update_safety',
  'safety.emergency',
  'safety.keywords',
  'staff.manage',
];

/** The founders (Super Admin and both co-founder Admins): everything. */
export const FOUNDER_PERMISSIONS: readonly Permission[] = PERMISSIONS;

/** The default for an ordinary staff account created through the console. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  super_admin: PERMISSIONS,
  admin: PERMISSIONS.filter((p) => !WITHHELD_FROM_ORDINARY_STAFF.includes(p)),
};
