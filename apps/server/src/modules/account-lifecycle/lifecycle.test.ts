import { describe, expect, it } from 'vitest';
import type { Queryable } from '../../infra/durable/durable-store.js';
import { mergeParticipants, RECOVERY_PERIOD_DAYS } from './index.js';

const tx = {} as Queryable;

describe('account lifecycle participants (task 4.6, 4.8)', () => {
  it('runs every participant in registration order, for each transition separately', async () => {
    const calls: string[] = [];
    const hooks = mergeParticipants([
      {
        name: 'a',
        onDeletionRequested: async () => void calls.push('a:request'),
        onPurged: async () => void calls.push('a:purge'),
      },
      {
        name: 'b',
        onRestored: async () => void calls.push('b:restore'),
        onPurged: async () => void calls.push('b:purge'),
      },
      { name: 'c' },
    ]);
    await hooks.onDeletionRequested(tx, 1);
    await hooks.onRestored(tx, 1);
    await hooks.onPurged(tx, 1);
    expect(calls).toEqual(['a:request', 'b:restore', 'a:purge', 'b:purge']);
  });

  it('a failing participant fails the whole transition (the caller rolls the transaction back)', async () => {
    const calls: string[] = [];
    const hooks = mergeParticipants([
      { name: 'ok', onPurged: async () => void calls.push('first') },
      {
        name: 'bad',
        onPurged: async () => {
          throw new Error('boom');
        },
      },
      { name: 'never', onPurged: async () => void calls.push('never') },
    ]);
    await expect(hooks.onPurged(tx, 7)).rejects.toThrow('boom');
    expect(calls).toEqual(['first']);
  });

  it('passes the user and the transaction through', async () => {
    let seen: [unknown, number] | undefined;
    const hooks = mergeParticipants([{ name: 'p', onPurged: async (t, id) => void (seen = [t, id]) }]);
    await hooks.onPurged(tx, 99);
    expect(seen).toEqual([tx, 99]);
  });

  it('the recovery period is the approved 30 days', () => {
    expect(RECOVERY_PERIOD_DAYS).toBe(30);
  });
});
