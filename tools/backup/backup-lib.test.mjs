// Phase 9.7 unit tests: encryption, tamper and truncation detection, key handling. No Docker needed.
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BackupError, decryptFile, encryptFile, generateKeyFile, readKey, sha256File } from './backup-lib.mjs';

const dir = mkdtempSync(join(tmpdir(), 'jingle-backup-unit-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const plain = join(dir, 'plain.bin');
writeFileSync(plain, Buffer.concat([Buffer.from('PGDMP'), Buffer.alloc(200_000, 7), Buffer.from('synthetic')]));
const keyFile = generateKeyFile(join(dir, 'k1.key'));
const otherKey = generateKeyFile(join(dir, 'k2.key'));

describe('key files', () => {
  it('reads a 32-byte base64 key and refuses anything else', () => {
    expect(readKey(keyFile)).toHaveLength(32);
    writeFileSync(join(dir, 'short.key'), 'c2hvcnQ=\n');
    expect(() => readKey(join(dir, 'short.key'))).toThrow(BackupError);
  });
  it('writes a fresh random key each time', () => {
    expect(readFileSync(keyFile, 'utf8')).not.toBe(readFileSync(otherKey, 'utf8'));
  });
  it('creates the key file readable by the owner only (where the platform supports modes)', () => {
    if (process.platform !== 'win32') expect(statSync(keyFile).mode & 0o077).toBe(0);
  });
});

describe('AES-256-GCM backup encryption', () => {
  const enc = join(dir, 'a.enc');
  it('round-trips and does not leave plaintext in the encrypted file', async () => {
    await encryptFile(plain, enc, readKey(keyFile));
    expect(readFileSync(enc).includes(Buffer.from('synthetic'))).toBe(false);
    const out = join(dir, 'a.out');
    await decryptFile(enc, out, readKey(keyFile));
    expect(await sha256File(out)).toBe(await sha256File(plain));
  });
  it('uses a different IV every time (same input, different ciphertext)', async () => {
    const enc2 = join(dir, 'b.enc');
    await encryptFile(plain, enc2, readKey(keyFile));
    expect(readFileSync(enc2).equals(readFileSync(enc))).toBe(false);
  });
  it('refuses the wrong key and writes no plaintext', async () => {
    const out = join(dir, 'wrong.out');
    await expect(decryptFile(enc, out, readKey(otherKey))).rejects.toThrow(/authentication/);
    expect(() => statSync(out)).toThrow();
  });
  it('detects a single flipped bit anywhere in the body', async () => {
    const bytes = readFileSync(enc);
    for (const at of [30, 5_000, bytes.length - 40]) {
      const copy = Buffer.from(bytes);
      copy[at] ^= 1;
      const f = join(dir, `flip-${at}.enc`);
      writeFileSync(f, copy);
      await expect(decryptFile(f, join(dir, `flip-${at}.out`), readKey(keyFile))).rejects.toThrow(BackupError);
    }
  });
  it('detects truncation, at every length tried, including inside the header', async () => {
    const bytes = readFileSync(enc);
    for (const keep of [0, 10, 30, 1000, bytes.length - 17, bytes.length - 1]) {
      const f = join(dir, `cut-${keep}.enc`);
      writeFileSync(f, bytes.subarray(0, keep));
      await expect(decryptFile(f, join(dir, `cut-${keep}.out`), readKey(keyFile))).rejects.toThrow(BackupError);
    }
  });
  it('refuses a file that is not an encrypted backup', async () => {
    await expect(decryptFile(plain, join(dir, 'n.out'), readKey(keyFile))).rejects.toThrow(BackupError);
  });
});
