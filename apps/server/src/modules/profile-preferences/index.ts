/**
 * Profile & Preferences: layer 2 module shell (Phase 1, task 1.2.1).
 *
 * Public interface only. Business logic arrives in the phase that owns this
 * module (Phases.md). Other modules may import this file and nothing else
 * inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const profilePreferencesModule: ModuleDescriptor = {
  name: 'profile-preferences',
  layer: 2,
};
