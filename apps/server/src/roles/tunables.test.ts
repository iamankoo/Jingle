import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config/config.js';
import { DEFAULT_CALL_SETTINGS } from '../modules/call-orchestrator/index.js';
import { CHAT_LIMITS } from '../modules/chat/index.js';
import { DEFAULT_REQUEST_SETTINGS } from '../modules/connection-requests/index.js';
import { DEFAULT_MATCHMAKING_SETTINGS } from '../modules/matchmaking/index.js';
import { tunablesOf } from './tunables.js';

const load = (over: Record<string, string> = {}) =>
  loadConfig({ APP_ENV: 'test', DATABASE_PASSWORD: 'x', VALKEY_PASSWORD: 'x', KEYED_HASH_SECRET: 'x', ...over });

describe('provisional launch values (D8)', () => {
  it('defaults are exactly the values the modules use without configuration', () => {
    const t = tunablesOf(load());
    expect(t.call).toEqual(DEFAULT_CALL_SETTINGS);
    expect(t.matchmaking).toEqual(DEFAULT_MATCHMAKING_SETTINGS);
    expect(t.chat).toEqual(CHAT_LIMITS);
    expect(t.requests).toEqual(DEFAULT_REQUEST_SETTINGS);
    expect(t.enhancementIntensity).toBe(50);
  });

  it('applies configured values in the units the modules use', () => {
    const t = tunablesOf(load({ CALL_CONNECT_TIMEOUT_S: '45', MATCH_RELAX_AFTER_S: '60', CHAT_MAX_CHARS: '500' }));
    expect(t.call.connectTimeoutMs).toBe(45_000);
    expect(t.matchmaking.scoring.relaxAfterMs).toBe(60_000);
    expect(t.chat.maxChars).toBe(500);
  });

  it.each([
    ['MATCH_WEIGHT_KEYWORD', 1, 100_000],
    ['MATCH_MAX_GENDER', 0, 10_000],
    ['MATCH_MAX_LANGUAGE', 0, 10_000],
    ['MATCH_MAX_GEOGRAPHY', 0, 10_000],
    ['MATCH_MAX_WAIT', 0, 10_000],
    ['MATCH_WAIT_SATURATION_S', 10, 3_600],
    ['MATCH_RELAX_AFTER_S', 5, 600],
    ['MATCH_RELAXED_FACTOR', 0, 1],
    ['MATCH_GENDER_WINDOW', 1, 200],
    ['MATCH_REMATCH_COOLDOWN_S', 1, 86_400],
    ['CALL_CONNECT_TIMEOUT_S', 5, 120],
    ['CHAT_MAX_CHARS', 1, 1_000],
    ['CHAT_MESSAGES_PER_WINDOW', 1, 15],
    ['CHAT_WINDOW_S', 1, 60],
    ['REQUEST_TTL_S', 30, 3_600],
    ['REQUEST_MAX_PER_SENDER_PER_HOUR', 1, 1_000],
    ['REQUEST_MAX_PER_PAIR_PER_HOUR', 1, 100],
    ['REQUEST_DECLINE_COOLDOWN_S', 0, 86_400],
    ['ENHANCEMENT_DEFAULT_INTENSITY', 0, 100],
  ])('bounds %s to %d..%d', (name, min, max) => {
    for (const bad of [min - 1, max + 1]) expect(() => load({ [name]: String(bad) })).toThrow(`${name}:`);
    expect(() => load({ [name]: 'not-a-number' })).toThrow(`${name}:`);
  });

  it.each([
    [{ CHAT_MAX_CHARS: '5000' }, 'CHAT_MAX_CHARS'],
    [{ CALL_CONNECT_TIMEOUT_S: '600' }, 'CALL_CONNECT_TIMEOUT_S'],
    [{ MATCH_RELAXED_FACTOR: '2' }, 'MATCH_RELAXED_FACTOR'],
    [{ MATCH_WEIGHT_KEYWORD: '500' }, 'keyword dominance'],
    [{ REQUEST_MAX_PER_PAIR_PER_HOUR: '20' }, 'REQUEST_MAX_PER_PAIR_PER_HOUR'],
    [{ ENHANCEMENT_DEFAULT_INTENSITY: '101' }, 'ENHANCEMENT_DEFAULT_INTENSITY'],
  ])('refuses to start with %o', (over, named) => {
    expect(() => load(over)).toThrow(named);
  });
});
