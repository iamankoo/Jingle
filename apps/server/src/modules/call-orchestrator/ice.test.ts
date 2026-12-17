/* eslint-disable @typescript-eslint/no-non-null-assertion -- test lookups of values the same test just created */
import { describe, expect, it } from 'vitest';
import { iceConfigFor, NO_ICE, splitUrls, turnCredential, verifyTurnCredential, type IceSettings } from './ice.js';

const SETTINGS: IceSettings = {
  stunUrls: ['stun:s:3478'],
  turnUrls: ['turn:t:3478?transport=udp'],
  turnSecret: 'unit-test-secret',
  credentialTtlS: 600,
  relayOnly: false,
};
const NOW = 1_800_000_000_000;

describe('TURN credentials (AD-11)', () => {
  it('derive per call and per participant from the shared secret, with the expiry in the username', () => {
    const a = iceConfigFor(SETTINGS, { callId: 'call-1', participantRef: 'ref-a', now: NOW });
    const b = iceConfigFor(SETTINGS, { callId: 'call-1', participantRef: 'ref-b', now: NOW });
    const turn = (c: typeof a) => c.servers.find((s) => s.credential !== undefined)!;
    expect(turn(a).username).toBe(`${(NOW + 600_000) / 1000}:call-1.ref-a`);
    expect(turn(a).username).not.toBe(turn(b).username);
    expect(turn(a).credential).not.toBe(turn(b).credential);
    expect(a.expiresAt).toBe(NOW + 600_000);
  });

  it('are the standard HMAC-SHA1 form the TURN service checks, and expire', () => {
    const c = iceConfigFor(SETTINGS, { callId: 'c', participantRef: 'p', now: NOW });
    const t = c.servers.find((s) => s.credential)!;
    expect(verifyTurnCredential('unit-test-secret', t.username!, t.credential!, NOW)).toBe(true);
    expect(verifyTurnCredential('unit-test-secret', t.username!, t.credential!, NOW + 599_000)).toBe(true);
    expect(verifyTurnCredential('unit-test-secret', t.username!, t.credential!, NOW + 601_000)).toBe(false);
    expect(verifyTurnCredential('wrong-secret', t.username!, t.credential!, NOW)).toBe(false);
    // Changing the expiry in the username invalidates the credential (it cannot be extended by the client).
    const stretched = t.username!.replace(/^\d+/, String((NOW + 9_999_999_000) / 1000));
    expect(verifyTurnCredential('unit-test-secret', stretched, t.credential!, NOW)).toBe(false);
    expect(turnCredential('unit-test-secret', t.username!)).toBe(t.credential);
  });

  it('issue nothing without a secret or without TURN URLs, and carry the relay-only switch', () => {
    expect(
      iceConfigFor({ ...SETTINGS, turnSecret: '' }, { callId: 'c', participantRef: 'p', now: NOW }).servers,
    ).toEqual([{ urls: ['stun:s:3478'] }]);
    expect(
      iceConfigFor({ ...SETTINGS, turnUrls: [] }, { callId: 'c', participantRef: 'p', now: NOW }).expiresAt,
    ).toBeNull();
    expect(iceConfigFor(NO_ICE, { callId: 'c', participantRef: 'p', now: NOW })).toEqual({
      servers: [],
      relayOnly: false,
      expiresAt: null,
    });
    expect(
      iceConfigFor({ ...SETTINGS, relayOnly: true }, { callId: 'c', participantRef: 'p', now: NOW }).relayOnly,
    ).toBe(true);
  });

  it('splits URL lists', () => {
    expect(splitUrls(' stun:a , turn:b ,, ')).toEqual(['stun:a', 'turn:b']);
    expect(splitUrls('')).toEqual([]);
  });
});
