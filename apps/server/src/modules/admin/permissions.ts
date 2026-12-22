/**
 * The permission catalogue and the role defaults (admin-dashboard.md §3.2). Staff management belongs to the Super
 * Admin alone and nobody may change the audit log: both are fixed by the design. Everything the design leaves "to be
 * decided" (OD-18) is given to the Super Admin ONLY until the owner decides otherwise (least privilege).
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

const SUPER_ADMIN_ONLY: readonly Permission[] = [
  'users.view_contact',
  'users.delete',
  'config.update_safety',
  'safety.emergency',
  'safety.keywords',
  'staff.manage',
];

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  super_admin: PERMISSIONS,
  admin: PERMISSIONS.filter((p) => !SUPER_ADMIN_ONLY.includes(p)),
};
