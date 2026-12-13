import { describe, expect, it } from 'vitest';
import { createMemoryEphemeral } from '../../../test/support/memory-ephemeral.js';
import { IdentityError } from './errors.js';
import { backoffDelayS, createThrottle } from './throttle.js';
import { createKeyedHash } from './tokens.js';

const policy = { loginAccountFree: 3, loginSourceFree: 6, baseDelayS: 2, maxDelayS: 60, failureWindowS: 900 } as never;
const keyed = createKeyedHash('unit-test-keyed-hash-secret');

async function refusal(fn: () => Promise<unknown>): Promise<IdentityError | null> {
  try {
    await fn();
    return null;
  } catch (error) {
    if (error instanceof IdentityError) return error;
    throw error;
  }
}

describe('backoffDelayS (progressive, capped, no lockout)', () => {
  it('is zero within the free attempts, then doubles up to the cap', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => backoffDelayS(n, 3, 2, 60));
    expect(delays).toEqual([0, 0, 0, 2, 4, 8, 16, 32, 60, 60]);
  });
  it('never exceeds the cap, however many failures', () => {
    expect(backoffDelayS(10_000, 3, 2, 900)).toBe(900);
  });
});

describe('login throttle (DBD-70)', () => {
  const setup = () => {
    const store = createMemoryEphemeral();
    return { store, throttle: createThrottle(store, keyed, { ...(policy as object), agePerSource10Min: 1 } as never) };
  };

  it('allows the free attempts, then refuses with Retry-After, and recovers by itself', async () => {
    const { store, throttle } = setup();
    for (let i = 0; i < 3; i += 1) {
      await throttle.assertLoginAllowed('a@example.com', '198.51.100.7');
      await throttle.recordLoginFailure('a@example.com', '198.51.100.7');
    }
    await throttle.assertLoginAllowed('a@example.com', '198.51.100.7'); // 3 failures are still free
    await throttle.recordLoginFailure('a@example.com', '198.51.100.7'); // the 4th starts a 2 s delay
    const refused = await refusal(() => throttle.assertLoginAllowed('a@example.com', '198.51.100.7'));
    expect(refused?.code).toBe('throttled');
    expect(refused?.retryAfterS).toBe(2);
    store.advance(2_100);
    await throttle.assertLoginAllowed('a@example.com', '198.51.100.7'); // no hard lockout
  });

  it('a refused attempt does not lengthen the delay', async () => {
    const { store, throttle } = setup();
    for (let i = 0; i < 4; i += 1) await throttle.recordLoginFailure('b@example.com', null);
    const first = await refusal(() => throttle.assertLoginAllowed('b@example.com', null));
    for (let i = 0; i < 20; i += 1) await refusal(() => throttle.assertLoginAllowed('b@example.com', null));
    const later = await refusal(() => throttle.assertLoginAllowed('b@example.com', null));
    expect(later?.retryAfterS).toBeLessThanOrEqual(first?.retryAfterS ?? 0);
    store.advance(2_500);
    await throttle.assertLoginAllowed('b@example.com', null);
  });

  it('is per account: another account is not delayed (different source budget aside)', async () => {
    const { throttle } = setup();
    for (let i = 0; i < 4; i += 1) await throttle.recordLoginFailure('victim@example.com', '203.0.113.1');
    expect((await refusal(() => throttle.assertLoginAllowed('victim@example.com', '203.0.113.2')))?.code).toBe(
      'throttled',
    );
    await throttle.assertLoginAllowed('other@example.com', '203.0.113.2');
  });

  it('is per source: many accounts from one address are delayed', async () => {
    const { throttle } = setup();
    for (let i = 0; i < 7; i += 1) await throttle.recordLoginFailure(`user${i}@example.com`, '203.0.113.50');
    expect((await refusal(() => throttle.assertLoginAllowed('fresh@example.com', '203.0.113.50')))?.code).toBe(
      'throttled',
    );
    await throttle.assertLoginAllowed('fresh@example.com', '203.0.113.51');
  });

  it('a success clears the account counter and its delay', async () => {
    const { throttle } = setup();
    for (let i = 0; i < 4; i += 1) await throttle.recordLoginFailure('c@example.com', null);
    await throttle.recordLoginSuccess('c@example.com');
    await throttle.assertLoginAllowed('c@example.com', null);
  });

  it('treats an unknown account exactly like a known one (no enumeration through the throttle)', async () => {
    const { throttle } = setup();
    for (let i = 0; i < 4; i += 1) await throttle.recordLoginFailure('nobody@example.com', null);
    expect((await refusal(() => throttle.assertLoginAllowed('nobody@example.com', null)))?.code).toBe('throttled');
  });

  it('the failure window ends the memory of old failures', async () => {
    const { store, throttle } = setup();
    for (let i = 0; i < 3; i += 1) await throttle.recordLoginFailure('d@example.com', null);
    store.advance(901_000);
    await throttle.recordLoginFailure('d@example.com', null); // the counter restarted: still free
    await throttle.assertLoginAllowed('d@example.com', null);
  });

  it('keeps no raw address and no e-mail in any key or value (DBD-54)', async () => {
    const { store, throttle } = setup();
    await throttle.recordLoginFailure('private.person@example.com', '203.0.113.77');
    await throttle.limit('register', '203.0.113.77', 5, 3600);
    const everything = JSON.stringify(store.dump()) + store.keys().join(' ');
    expect(everything).not.toContain('private');
    expect(everything).not.toContain('203.0.113.77');
    expect(everything).not.toContain('example.com');
    expect(store.keys().every((k) => k.startsWith('rate_limit:'))).toBe(true);
  });

  it('FAILS CLOSED when the store is unavailable (DBD-67)', async () => {
    const { store, throttle } = setup();
    store.down();
    await expect(throttle.assertLoginAllowed('a@example.com', '1.2.3.4')).rejects.toMatchObject({
      name: 'StoreUnavailableError',
    });
    await expect(throttle.limit('guest', '1.2.3.4', 5, 60)).rejects.toMatchObject({ name: 'StoreUnavailableError' });
  });
});

describe('per-source fixed-window limits', () => {
  it('count every attempt, refuse over the maximum, and reset after the window', async () => {
    const store = createMemoryEphemeral();
    const throttle = createThrottle(store, keyed, policy);
    for (let i = 0; i < 3; i += 1) await throttle.limit('guest', '198.51.100.1', 3, 3600);
    const refused = await refusal(() => throttle.limit('guest', '198.51.100.1', 3, 3600));
    expect(refused?.code).toBe('throttled');
    expect(refused?.retryAfterS).toBeGreaterThan(0);
    await throttle.limit('guest', '198.51.100.2', 3, 3600); // another source
    await throttle.limit('register', '198.51.100.1', 3, 3600); // another operation
    store.advance(3_601_000);
    await throttle.limit('guest', '198.51.100.1', 3, 3600);
  });

  it('puts an unknown source in one shared bucket instead of skipping the limit', async () => {
    const store = createMemoryEphemeral();
    const throttle = createThrottle(store, keyed, policy);
    await throttle.limit('age', null, 1, 600);
    expect((await refusal(() => throttle.limit('age', null, 1, 600)))?.code).toBe('throttled');
  });
});
