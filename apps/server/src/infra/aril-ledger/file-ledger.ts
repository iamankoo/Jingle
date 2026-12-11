/**
 * ARIL high-water-mark ledger (postgresql-schema.md §2.6, DBD-62).
 *
 * DEVELOPMENT AND TEST ONLY: a local append-only JSON-lines file with a SHA-256
 * hash chain. The production ledger location is OD-42 and must be decided before
 * the first production identity is created; the configuration refuses this file
 * ledger in staging and production.
 *
 * Every entry records `reserved_through`: the highest permanently reserved
 * ARIL counter value (10, owner decision 2026-12-11). It is part of the hash, so
 * the reservation cannot be changed without breaking the chain, and a restore
 * reads it from outside the database.
 *
 * Every append is fsync'd before it returns, so a caller that updates the
 * database afterwards can never leave the database ahead of the ledger.
 */
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { StoreUnavailableError } from '../errors.js';

export interface LedgerEntry {
  readonly entry_no: number;
  readonly previous_ceiling: number;
  readonly new_ceiling: number;
  readonly reserved_through: number;
  readonly written_at: string;
  readonly previous_entry_hash: string;
  readonly entry_hash: string;
}

export interface AriLedger {
  /** The last entry after verifying the whole chain, or null when empty. */
  latest(): Promise<LedgerEntry | null>;
  /** Appends durably and returns the entry. */
  append(previousCeiling: number, newCeiling: number, reservedThrough: number): Promise<LedgerEntry>;
}

export class LedgerIntegrityError extends Error {
  override readonly name = 'LedgerIntegrityError';
}

const GENESIS_HASH = '0'.repeat(64);
const STALE_LOCK_MS = 30_000;

export function hashEntry(entry: Omit<LedgerEntry, 'entry_hash'>): string {
  const canonical = JSON.stringify([
    entry.entry_no,
    entry.previous_ceiling,
    entry.new_ceiling,
    entry.reserved_through,
    entry.written_at,
    entry.previous_entry_hash,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * Verifies the chain, monotonic ceilings and an unchanging reserved range above
 * which every ceiling lies. Throws LedgerIntegrityError.
 */
export function verifyLedger(entries: readonly LedgerEntry[]): void {
  let previousHash = GENESIS_HASH;
  let previousCeiling = -1;
  entries.forEach((entry, index) => {
    if (entry.entry_no !== index + 1) throw new LedgerIntegrityError(`entry ${index + 1}: wrong entry number`);
    if (entry.previous_entry_hash !== previousHash)
      throw new LedgerIntegrityError(`entry ${entry.entry_no}: broken hash chain`);
    if (hashEntry(entry) !== entry.entry_hash) throw new LedgerIntegrityError(`entry ${entry.entry_no}: hash mismatch`);
    if (entry.new_ceiling <= previousCeiling)
      throw new LedgerIntegrityError(`entry ${entry.entry_no}: ceiling not increasing`);
    const first = entries[0];
    if (!Number.isInteger(entry.reserved_through) || entry.reserved_through < 0)
      throw new LedgerIntegrityError(`entry ${entry.entry_no}: missing reserved range`);
    if (first && entry.reserved_through !== first.reserved_through)
      throw new LedgerIntegrityError(`entry ${entry.entry_no}: reserved range changed`);
    if (entry.new_ceiling <= entry.reserved_through)
      throw new LedgerIntegrityError(`entry ${entry.entry_no}: ceiling inside the reserved range`);
    previousHash = entry.entry_hash;
    previousCeiling = entry.new_ceiling;
  });
}

export function createFileLedger(path: string): AriLedger {
  const lockPath = `${path}.lock`;

  const readAll = async (): Promise<LedgerEntry[]> => {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new StoreUnavailableError('aril ledger unreadable', 'aril-ledger', (error as NodeJS.ErrnoException).code);
    }
    const entries = text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line, i) => {
        try {
          return JSON.parse(line) as LedgerEntry;
        } catch {
          throw new LedgerIntegrityError(`line ${i + 1}: not valid JSON`);
        }
      });
    verifyLedger(entries);
    return entries;
  };

  const withLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    await mkdir(dirname(path), { recursive: true });
    const deadline = Date.now() + 5_000;
    for (;;) {
      try {
        const handle = await open(lockPath, 'wx');
        await handle.writeFile(`${process.pid} ${Date.now()}`);
        await handle.close();
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new StoreUnavailableError(
            'aril ledger lock failed',
            'aril-ledger',
            (error as NodeJS.ErrnoException).code,
          );
        }
        const age = await stat(lockPath).then(
          (s) => Date.now() - s.mtimeMs,
          () => 0,
        );
        if (age > STALE_LOCK_MS) await rm(lockPath, { force: true });
        else if (Date.now() > deadline)
          throw new StoreUnavailableError('aril ledger is locked', 'aril-ledger', 'LOCKED');
        else await new Promise((r) => setTimeout(r, 25));
      }
    }
    try {
      return await fn();
    } finally {
      await rm(lockPath, { force: true });
    }
  };

  return {
    async latest() {
      const entries = await readAll();
      return entries.at(-1) ?? null;
    },
    append(previousCeiling, newCeiling, reservedThrough) {
      return withLock(async () => {
        const entries = await readAll();
        const last = entries.at(-1);
        if (last && reservedThrough !== last.reserved_through) {
          throw new LedgerIntegrityError('reserved range differs from the ledger');
        }
        if (newCeiling <= reservedThrough) throw new LedgerIntegrityError('ceiling inside the reserved range');
        if (last && newCeiling <= last.new_ceiling) {
          // A concurrent extender already recorded at least this ceiling.
          return last;
        }
        const base = {
          entry_no: (last?.entry_no ?? 0) + 1,
          previous_ceiling: previousCeiling,
          new_ceiling: newCeiling,
          reserved_through: reservedThrough,
          written_at: new Date().toISOString(),
          previous_entry_hash: last?.entry_hash ?? GENESIS_HASH,
        };
        const entry: LedgerEntry = { ...base, entry_hash: hashEntry(base) };
        const handle = await open(path, 'a');
        try {
          await handle.appendFile(`${JSON.stringify(entry)}\n`, 'utf8');
          await handle.sync();
        } catch (error) {
          throw new StoreUnavailableError(
            'aril ledger write failed',
            'aril-ledger',
            (error as NodeJS.ErrnoException).code,
          );
        } finally {
          await handle.close();
        }
        return entry;
      });
    },
  };
}
