/**
 * Module registry, used by the runtime roles (gateways sit above all layers and
 * may import any module). Modules never import this file.
 */
import { accountLifecycleModule } from './account-lifecycle/index.js';
import { adminModule } from './admin/index.js';
import { callOrchestratorModule } from './call-orchestrator/index.js';
import { chatModule } from './chat/index.js';
import { connectionRequestsModule } from './connection-requests/index.js';
import { identityAccessModule } from './identity-access/index.js';
import { matchmakingModule } from './matchmaking/index.js';
import { moderationModule } from './moderation/index.js';
import type { ModuleDescriptor } from './module.js';
import { notificationsModule } from './notifications/index.js';
import { presenceModule } from './presence/index.js';
import { profilePreferencesModule } from './profile-preferences/index.js';
import { safetyPolicyModule } from './safety-policy/index.js';
import { socialGraphModule } from './social-graph/index.js';

export const ALL_MODULES: readonly ModuleDescriptor[] = [
  identityAccessModule,
  profilePreferencesModule,
  socialGraphModule,
  safetyPolicyModule,
  accountLifecycleModule,
  presenceModule,
  callOrchestratorModule,
  matchmakingModule,
  connectionRequestsModule,
  chatModule,
  notificationsModule,
  moderationModule,
  adminModule,
];

export type { ModuleDescriptor } from './module.js';
