/** The 11 administration modules (architecture.md; Phases.md task 2.9). Features arrive in Phase 8. */
export interface AdminModule {
  readonly path: string;
  readonly title: string;
  readonly description: string;
}

export const MODULES: readonly AdminModule[] = [
  { path: 'overview', title: 'Overview', description: 'Platform health and headline figures.' },
  { path: 'users', title: 'User management', description: 'Look up and manage user accounts.' },
  { path: 'live', title: 'Live monitoring', description: 'See who is online right now.' },
  { path: 'matchmaking', title: 'Matchmaking monitoring', description: 'Queue sizes and match outcomes.' },
  { path: 'calls', title: 'Active-call monitoring', description: 'Calls in progress.' },
  { path: 'reports', title: 'Reports and moderation', description: 'Review reports and take action.' },
  { path: 'safety', title: 'Safety controls', description: 'Platform safety switches and restrictions.' },
  { path: 'analytics', title: 'Analytics', description: 'Usage trends over time.' },
  { path: 'notifications', title: 'Notifications', description: 'Messages to users and staff.' },
  { path: 'configuration', title: 'Configuration', description: 'Platform settings and limits.' },
  { path: 'audit', title: 'Audit logs', description: 'A record of administrative actions.' },
];
