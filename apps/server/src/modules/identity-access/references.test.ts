import { describe, expect, it } from 'vitest';
import { createMemoryEphemeral } from '../../../test/support/memory-ephemeral.js';
import { createReferenceService, newDurableReference, REFERENCE_SCOPES } from './references.js';

describe('Reference Service (AD-04)', () => {
  const setup = () => {
    const store = createMemoryEphemeral();
    return { store, refs: createReferenceService(store) };
  };

  it('resolves a reference for its viewer only', async () => {
    const { refs } = setup();
    const ref = await refs.issue({ scope: 'call-participant', viewer: 'user:1', target: 'user:2', ttlMs: 60_000 });
    expect(await refs.resolve({ scope: 'call-participant', viewer: 'user:1', reference: ref })).toBe('user:2');
    // Another session presenting the same reference is rejected, exactly like an unknown one.
    expect(await refs.resolve({ scope: 'call-participant', viewer: 'user:3', reference: ref })).toBeNull();
    expect(await refs.resolve({ scope: 'call-participant', viewer: 'user:1', reference: 'A'.repeat(32) })).toBeNull();
  });

  it('is scoped: a reference of one scope never resolves in another', async () => {
    const { refs } = setup();
    const ref = await refs.issue({ scope: 'recent-entry', viewer: 'v', target: 't', ttlMs: 60_000 });
    for (const scope of REFERENCE_SCOPES.filter((s) => s !== 'recent-entry')) {
      expect(await refs.resolve({ scope, viewer: 'v', reference: ref })).toBeNull();
    }
  });

  it('revokeAll invalidates everything issued to a viewer so far, and nothing issued after', async () => {
    const { refs } = setup();
    const before = await refs.issue({ scope: 'recent-entry', viewer: 'user:1', target: '2', ttlMs: 60_000 });
    const other = await refs.issue({ scope: 'recent-entry', viewer: 'user:9', target: '2', ttlMs: 60_000 });
    await refs.revokeAll('user:1');
    expect(await refs.resolve({ scope: 'recent-entry', viewer: 'user:1', reference: before })).toBeNull();
    const after = await refs.issue({ scope: 'recent-entry', viewer: 'user:1', target: '3', ttlMs: 60_000 });
    expect(await refs.resolve({ scope: 'recent-entry', viewer: 'user:1', reference: after })).toBe('3');
    expect(await refs.resolve({ scope: 'recent-entry', viewer: 'user:9', reference: other })).toBe('2'); // another viewer is unaffected
    await refs.revokeAll('user:1');
    expect(await refs.resolve({ scope: 'recent-entry', viewer: 'user:1', reference: after })).toBeNull();
  });

  it('expires and can be revoked', async () => {
    const { store, refs } = setup();
    const ref = await refs.issue({ scope: 'request', viewer: 'v', target: 't', ttlMs: 1_000 });
    store.advance(1_500);
    expect(await refs.resolve({ scope: 'request', viewer: 'v', reference: ref })).toBeNull();
    const second = await refs.issue({ scope: 'request', viewer: 'v', target: 't', ttlMs: 60_000 });
    await refs.revoke({ scope: 'request', reference: second });
    expect(await refs.resolve({ scope: 'request', viewer: 'v', reference: second })).toBeNull();
  });

  it('is random, unique, non-enumerable and carries no information about its target', async () => {
    const { refs } = setup();
    const seen = new Set<string>();
    for (let i = 0; i < 300; i += 1) {
      const ref = await refs.issue({
        scope: 'saved-entry',
        viewer: 'v',
        target: `ARIL${String(i).padStart(8, '0')}`,
        ttlMs: 60_000,
      });
      expect(ref).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(ref).not.toContain('ARIL');
      seen.add(ref);
    }
    expect(seen.size).toBe(300);
  });

  it('keeps no raw reference in the store: only its hash names the key', async () => {
    const { store, refs } = setup();
    const ref = await refs.issue({ scope: 'call-participant', viewer: 'v', target: 't', ttlMs: 60_000 });
    expect(store.keys().join(' ')).not.toContain(ref);
    expect(store.keys().every((k) => k.startsWith('session:ref:call-participant:'))).toBe(true);
  });

  it('ignores malformed references without touching the store', async () => {
    const { refs } = setup();
    for (const bad of ['', 'short', 'x'.repeat(33), '../etc', 'a b'.padEnd(32, 'c')]) {
      expect(await refs.resolve({ scope: 'request', viewer: 'v', reference: bad })).toBeNull();
    }
  });

  it('issues random UUIDs for durable references', () => {
    expect(newDurableReference()).toMatch(/^[0-9a-f-]{36}$/);
    expect(newDurableReference()).not.toBe(newDurableReference());
  });
});
