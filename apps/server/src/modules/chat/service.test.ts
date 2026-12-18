import { describe, expect, it } from 'vitest';
import { CHAT_LIMITS, validateChatText } from './service.js';

describe('chat text validation (OD-09 limits are provisional)', () => {
  it('accepts plain text, emoji and newlines, and trims', () => {
    expect(validateChatText('  hello 👋\nsecond line  ')).toBe('hello 👋\nsecond line');
    expect(validateChatText('مرحبا')).toBe('مرحبا');
  });
  it('rejects empty, whitespace-only and non-string input', () => {
    for (const v of ['', '   \n\t ', 42, null, undefined, {}, ['a']]) expect(validateChatText(v)).toBeNull();
  });
  it('limits the length in characters, not bytes', () => {
    expect(validateChatText('x'.repeat(CHAT_LIMITS.maxChars))).not.toBeNull();
    expect(validateChatText('x'.repeat(CHAT_LIMITS.maxChars + 1))).toBeNull();
    expect(validateChatText('😀'.repeat(CHAT_LIMITS.maxChars))).not.toBeNull();
  });
  it('rejects control characters and bidirectional overrides', () => {
    for (const bad of ['a\u0000b', 'a\u0007b', 'a\u001Bb', 'a‮b', 'a⁦b', 'a\u007Fb']) {
      expect(validateChatText(bad)).toBeNull();
    }
  });
});
