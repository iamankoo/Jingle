/**
 * Argon2id password hashing (G2; techstack.md §7.2). The encoded hash carries its own
 * parameters and salt, so parameters can change without invalidating old hashes.
 * Hashing is memory-hard, so concurrency is bounded (each hash holds `memoryKiB`).
 * Passwords are never logged, returned or normalized.
 */
import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(encodedHash: string, password: string): Promise<boolean>;
  /** Spends the same work as a real verification (used when the e-mail is unknown). */
  verifyUnknown(password: string): Promise<void>;
}

export interface Argon2Settings {
  readonly memoryKiB: number;
  readonly timeCost: number;
  readonly parallelism: number;
  readonly maxConcurrency: number;
}

class Semaphore {
  private waiting: (() => void)[] = [];
  private active = 0;
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }
}

export function createArgon2Hasher(settings: Argon2Settings): PasswordHasher {
  const gate = new Semaphore(settings.maxConcurrency);
  const options = {
    type: argon2.argon2id,
    memoryCost: settings.memoryKiB,
    timeCost: settings.timeCost,
    parallelism: settings.parallelism,
  } as const;
  let dummy: Promise<string> | undefined;
  return {
    hash: (password) => gate.run(() => argon2.hash(password, options)),
    async verify(encodedHash, password) {
      try {
        return await gate.run(() => argon2.verify(encodedHash, password));
      } catch {
        return false; // a malformed stored hash never authenticates
      }
    },
    async verifyUnknown(password) {
      dummy ??= gate.run(() => argon2.hash(randomBytes(16).toString('hex'), options));
      const encoded = await dummy;
      await gate.run(() => argon2.verify(encoded, password)).catch(() => false);
    },
  };
}
