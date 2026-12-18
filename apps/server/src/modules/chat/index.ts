/**
 * Chat: layer 4 module shell (Phase 1, task 1.2.1).
 *
 * Public interface only. Business logic arrives in the phase that owns this
 * module (Phases.md). Other modules may import this file and nothing else
 * inside this directory (tools/check-boundaries.mjs).
 */
import type { ModuleDescriptor } from '../module.js';

export const chatModule: ModuleDescriptor = {
  name: 'chat',
  layer: 4,
};

export { CHAT_LIMITS, chatSeqKey, createChat, validateChatText } from './service.js';
export type { Chat, ChatAck, ChatDeps, ChatRejection } from './service.js';
