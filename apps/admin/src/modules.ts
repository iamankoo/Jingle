/** The 11 administration modules (architecture.md; Phases.md task 2.9). Each opens with the permission it needs. */
export interface AdminModule {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  readonly permission: string;
}

export const MODULES: readonly AdminModule[] = [
  {
    path: 'overview',
    title: 'Overview',
    description: 'Platform health and headline figures.',
    permission: 'overview.view',
  },
  {
    path: 'users',
    title: 'User management',
    description: 'Look up and manage user accounts.',
    permission: 'users.view',
  },
  {
    path: 'live',
    title: 'Live monitoring',
    description: 'See who is online right now.',
    permission: 'monitoring.view',
  },
  {
    path: 'matchmaking',
    title: 'Matchmaking monitoring',
    description: 'Queue sizes and match outcomes.',
    permission: 'monitoring.view',
  },
  { path: 'calls', title: 'Active-call monitoring', description: 'Calls in progress.', permission: 'monitoring.view' },
  {
    path: 'reports',
    title: 'Reports and moderation',
    description: 'Review reports and take action.',
    permission: 'reports.view',
  },
  {
    path: 'safety',
    title: 'Safety controls',
    description: 'Platform safety switches and restrictions.',
    permission: 'safety.view',
  },
  { path: 'analytics', title: 'Analytics', description: 'Usage trends over time.', permission: 'analytics.view' },
  {
    path: 'notifications',
    title: 'Notifications',
    description: 'Messages to users and staff.',
    permission: 'announcements.send',
  },
  {
    path: 'configuration',
    title: 'Configuration',
    description: 'Platform settings and limits.',
    permission: 'config.view',
  },
  { path: 'audit', title: 'Audit logs', description: 'A record of administrative actions.', permission: 'audit.view' },
];
