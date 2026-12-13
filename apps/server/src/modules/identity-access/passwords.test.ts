import { describe, expect, it } from 'vitest';
import { createArgon2Hasher } from './passwords.js';

// Minimal parameters: this test checks behaviour, not strength. Production parameters come from config.
const hasher = createArgon2Hasher({ memoryKiB: 64, timeCost: 1, parallelism: 1, maxConcurrency: 2 });

describe('Argon2id hasher', () => {
  it('produces self-describing argon2id hashes with a fresh salt each time', async () => {
    const a = await hasher.hash('correct horse battery');
    const b = await hasher.hash('correct horse battery');
    expect(a).toMatch(/^\$argon2id\$v=19\$m=64,t=1,p=1\$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain('correct horse');
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hasher.hash('correct horse battery');
    expect(await hasher.verify(hash, 'correct horse battery')).toBe(true);
    expect(await hasher.verify(hash, 'Correct horse battery')).toBe(false);
    expect(await hasher.verify(hash, '')).toBe(false);
  });

  it('never trims or normalizes the password (DBD-70)', async () => {
    const hash = await hasher.hash(' padded password ');
    expect(await hasher.verify(hash, 'padded password')).toBe(false);
    const composed = await hasher.hash('caf\u00e9-password');
    expect(await hasher.verify(composed, 'cafe\u0301-password')).toBe(false);
  });

  it('treats a malformed stored hash as a failure, never an exception or a success', async () => {
    expect(await hasher.verify('not-a-hash', 'x')).toBe(false);
    expect(await hasher.verify('$argon2id$garbage', 'x')).toBe(false);
  });

  it('can spend a verification of work for an unknown account', async () => {
    await expect(hasher.verifyUnknown('whatever password')).resolves.toBeUndefined();
  });

  it('bounds concurrent hashing', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => hasher.hash(`password number ${i}`)));
    expect(new Set(results).size).toBe(6);
  });
});
