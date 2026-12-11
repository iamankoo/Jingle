import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFileLedger, LedgerIntegrityError, type LedgerEntry } from './file-ledger.js';

let dir: string;
let path: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jingle-ledger-'));
  path = join(dir, 'aril.ledger');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('file ARIL ledger (development and test only)', () => {
  it('starts empty and appends a hash-chained entry', async () => {
    const ledger = createFileLedger(path);
    expect(await ledger.latest()).toBeNull();
    const first = await ledger.append(0, 1000, 10);
    const second = await ledger.append(1000, 2000, 10);
    expect(first).toMatchObject({
      entry_no: 1,
      previous_ceiling: 0,
      new_ceiling: 1000,
      reserved_through: 10,
      previous_entry_hash: '0'.repeat(64),
    });
    expect(second.previous_entry_hash).toBe(first.entry_hash);
    expect(await ledger.latest()).toEqual(second);
  });

  it('never appends a ceiling at or below the latest one (returns the latest)', async () => {
    const ledger = createFileLedger(path);
    const first = await ledger.append(0, 2000, 10);
    expect(await ledger.append(0, 1000, 10)).toEqual(first);
    expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(1);
  });

  it('serializes concurrent appends into one valid chain', async () => {
    const ledger = createFileLedger(path);
    await Promise.all(Array.from({ length: 10 }, (_, i) => ledger.append(i * 1000, (i + 1) * 1000, 10)));
    const latest = await ledger.latest(); // verifies the whole chain
    expect(latest?.new_ceiling).toBe(10_000);
  });

  it('detects tampering', async () => {
    const ledger = createFileLedger(path);
    await ledger.append(0, 1000, 10);
    await ledger.append(1000, 2000, 10);
    const lines = (await readFile(path, 'utf8')).trim().split('\n');
    const tampered = { ...(JSON.parse(lines[0] as string) as LedgerEntry), new_ceiling: 5000 };
    await writeFile(path, `${JSON.stringify(tampered)}\n${lines[1]}\n`);
    await expect(ledger.latest()).rejects.toThrow(LedgerIntegrityError);
  });

  it('detects a removed entry', async () => {
    const ledger = createFileLedger(path);
    await ledger.append(0, 1000, 10);
    await ledger.append(1000, 2000, 10);
    const lines = (await readFile(path, 'utf8')).trim().split('\n');
    await writeFile(path, `${lines[1]}\n`);
    await expect(ledger.latest()).rejects.toThrow(/wrong entry number/);
  });

  it('records the reserved range in every entry and refuses to change it (DBD-68)', async () => {
    const ledger = createFileLedger(path);
    await ledger.append(10, 1010, 10);
    await expect(ledger.append(1010, 2010, 4)).rejects.toThrow(/reserved range differs/);
    expect((await ledger.latest())?.reserved_through).toBe(10);
  });

  it('refuses a ceiling inside the reserved range', async () => {
    const ledger = createFileLedger(path);
    await expect(ledger.append(0, 10, 10)).rejects.toThrow(/inside the reserved range/);
    expect(await ledger.latest()).toBeNull();
  });

  it('detects an entry whose reserved range was edited', async () => {
    const ledger = createFileLedger(path);
    await ledger.append(10, 1010, 10);
    await ledger.append(1010, 2010, 10);
    const lines = (await readFile(path, 'utf8')).trim().split('\n');
    const edited = { ...(JSON.parse(lines[1] as string) as LedgerEntry), reserved_through: 0 };
    await writeFile(path, `${lines[0]}\n${JSON.stringify(edited)}\n`);
    await expect(ledger.latest()).rejects.toThrow(LedgerIntegrityError);
  });
});
