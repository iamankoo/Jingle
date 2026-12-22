/**
 * Moderation: layer 4 module (AD-02). Report intake, review queue and decisions (Phase 8).
 * Public interface only. Other modules may import this file and nothing else inside this directory.
 */
import type { ModuleDescriptor } from '../module.js';

export const moderationModule: ModuleDescriptor = {
  name: 'moderation',
  layer: 4,
};

export {
  anonymizeReporter,
  cleanText,
  createModeration,
  DEFAULT_MODERATION_LIMITS,
  DESCRIPTION_MAX,
  ESCALATED_PRIORITY,
  findingAllowed,
  isReportCategory,
  ModerationError,
  NOTES_MAX,
  priorityOf,
  REPORT_CATEGORIES,
  UNDERAGE_FINDINGS,
  type Decision,
  type Moderation,
  type ModerationDeps,
  type ModerationLimits,
  type Report,
  type ReportCategory,
  type UnderageFinding,
} from './service.js';
