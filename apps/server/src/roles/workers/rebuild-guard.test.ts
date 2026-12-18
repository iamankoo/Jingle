import { describe, expect, it } from 'vitest';
import { createRebuildGuard, PRESENCE_REBUILD_MS } from './rebuild-guard.js';

describe('cleanup after a store reset', () => {
  const setup = () => {
    const store = { epoch: 'first', reset: false, down: false };
    let time = 1_000;
    const trusted = createRebuildGuard(
      {
        storeEpoch: async () => {
          if (store.down) throw new Error('unavailable');
          return { epoch: store.epoch, reset: store.reset };
        },
      },
      () => time,
    );
    return { store, trusted, advance: (ms: number) => (time += ms) };
  };

  it('does not believe absent presence until a full rebuild time after starting', async () => {
    const { trusted, advance } = setup();
    expect(await trusted()).toBe(false);
    advance(PRESENCE_REBUILD_MS - 1);
    expect(await trusted()).toBe(false);
    advance(1);
    expect(await trusted()).toBe(true);
  });

  it.each([
    ['another process created the new epoch', { epoch: 'second', reset: false }],
    ['this check created it', { epoch: 'second', reset: true }],
  ])('waits again after a reset (%s)', async (_label, after) => {
    const { store, trusted, advance } = setup();
    await trusted();
    advance(PRESENCE_REBUILD_MS);
    expect(await trusted()).toBe(true);
    Object.assign(store, after);
    expect(await trusted()).toBe(false);
    store.reset = false;
    advance(PRESENCE_REBUILD_MS);
    expect(await trusted()).toBe(true);
  });

  it('fails closed while the store cannot be reached', async () => {
    const { store, trusted } = setup();
    store.down = true;
    await expect(trusted()).rejects.toThrow('unavailable');
  });
});
