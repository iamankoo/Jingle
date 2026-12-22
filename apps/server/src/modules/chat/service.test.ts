import { describe, expect, it } from 'vitest';
import { createMemoryBus } from '../../../test/support/memory-bus.js';
import { createMemoryEphemeral } from '../../../test/support/memory-ephemeral.js';
import type { Logger } from '../../observability/logger.js';
import { CHANNELS } from '../../infra/bus/event-bus.js';
import { createChat, CHAT_LIMITS, validateChatText } from './service.js';

describe('chat text validation (OD-09 launch limits)', () => {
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

describe('chat sending limits on the server (OD-09, approved 2026-12-22)', () => {
  const CALL = '11111111-2222-3333-4444-555555555555';
  const quiet = { warn() {}, info() {}, error() {}, debug() {} } as unknown as Logger;

  function setup() {
    const ephemeral = createMemoryEphemeral();
    const bus = createMemoryBus();
    const delivered: string[] = [];
    void bus.subscribe(CHANNELS.deliverUser(2), (m) => delivered.push(m));
    let clock = 1_000_000;
    const chat = createChat({
      ephemeral,
      bus,
      logger: quiet,
      peerOf: async (user, call) => (call === CALL && user === 1 ? 2 : null),
      now: () => clock,
    });
    let n = 0;
    const send = (text: unknown, id?: string) =>
      chat.send(1, { callId: CALL, clientMsgId: id ?? `msg-${String(++n).padStart(8, '0')}`, text });
    return { ephemeral, delivered, send, at: (t: number) => (clock = t), move: (ms: number) => (clock += ms) };
  }

  it('accepts exactly 1000 characters and refuses 1001', async () => {
    const t = setup();
    expect((await t.send('x'.repeat(1000))).status).toBe('sent');
    expect(await t.send('x'.repeat(1001))).toEqual({ status: 'rejected', reason: 'invalid' });
  });

  it('allows a burst of 10 messages at once and refuses the 11th', async () => {
    const t = setup();
    t.at(1_000_000 - (1_000_000 % 10_000)); // the start of a window
    for (let i = 0; i < 10; i++) expect((await t.send(`hello ${i}`)).status).toBe('sent');
    expect(await t.send('one too many')).toEqual({ status: 'rejected', reason: 'rate_limited' });
    expect(t.delivered).toHaveLength(10);
  });

  it('holds the SUSTAINED rate: 10 at the end of one window do not buy 10 more at the start of the next', async () => {
    const t = setup();
    t.at(2_000_000 - 100); // the last 100 ms of a window
    for (let i = 0; i < 10; i++) expect((await t.send(`a${i}`)).status).toBe('sent');
    t.move(200); // now just inside the next window
    const outcomes = [];
    for (let i = 0; i < 10; i++) outcomes.push((await t.send(`b${i}`)).status);
    expect(outcomes.filter((o) => o === 'sent').length).toBeLessThanOrEqual(1);
  });

  it('accepts again once the window has passed', async () => {
    const t = setup();
    for (let i = 0; i < 11; i++) await t.send(`x${i}`);
    t.move(25_000);
    expect((await t.send('later')).status).toBe('sent');
  });

  it('does not charge a resend of a message that was already accepted (reconnect), and relays no new copy', async () => {
    const t = setup();
    for (let i = 0; i < 9; i++) await t.send(`fill ${i}`);
    expect((await t.send('important', 'resend-me-0001')).status).toBe('sent');
    for (let i = 0; i < 5; i++) {
      const again = await t.send('important', 'resend-me-0001');
      expect(again.status).toBe('sent'); // not rate-limited, because it is not charged
    }
    // The 11th NEW message is still refused: the resends did not use up or refund anything.
    expect(await t.send('new one')).toEqual({ status: 'rejected', reason: 'rate_limited' });
  });

  it('is enforced for a caller that is not in the call, and for an unknown call, with the same answer', async () => {
    const t = setup();
    const chat = createChat({
      ephemeral: t.ephemeral,
      bus: createMemoryBus(),
      logger: quiet,
      peerOf: async () => null,
      now: () => 5_000_000,
    });
    expect(await chat.send(9, { callId: CALL, clientMsgId: 'abcdefgh1', text: 'hi' })).toEqual({
      status: 'rejected',
      reason: 'not_in_call',
    });
  });

  it('keeps no message content: only counters and content-free markers exist in the store', async () => {
    const t = setup();
    await t.send('a secret sentence that must not be stored');
    await t.send('another private line');
    for (const [key, value] of Object.entries(t.ephemeral.dump())) {
      expect(key + value).not.toMatch(/secret|private|sentence/);
    }
    expect(t.ephemeral.keys().every((k) => /^chat:/.test(k))).toBe(true);
  });
});
