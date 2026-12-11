/**
 * ARIL allocation-ceiling extension (postgresql-schema.md §2.6 protocol step 2;
 * DBD-62). Run periodically by Background Workers. Allocation itself (Phase 3)
 * happens in the identity-creation transaction and is capped by the trigger
 * trg_users_within_ceiling, created with identity.users in Phase 3.
 *
 * Order: (a) compute the new ceiling; (b) append it to the external ledger and
 * wait until durable; (c) only then compare-and-set the database row. No database
 * lock is held during (b). A crash between (b) and (c) leaves the ledger ahead.
 *
 * Reserved ARIL IDs (owner decision 2026-12-11, DBD-68): counter values 1-10
 * are permanently reserved and never come from the sequence, whose minimum is
 * 11. The ceiling therefore starts at 10 (the reserved floor), every ledger
 * entry records `reserved_through = 10`, and the restore procedure never sets
 * the counter below 11.
 */
import type { Queryable } from '../../infra/durable/durable-store.js';
import type { AriLedger } from '../../infra/aril-ledger/file-ledger.js';

/** [provisional, OD-01] Sequence maximum. */
export const ARIL_COUNTER_MAX = 99_999_999;

/** Highest permanently reserved counter value (ARIL00000001 ... ARIL00000010). */
export const ARIL_RESERVED_MAX = 10;
/** First counter value for ordinary allocation (ARIL00000011); the sequence's START and MINVALUE. */
export const ARIL_FIRST_ORDINARY = ARIL_RESERVED_MAX + 1;

export type ArilReservation = 'founder' | 'co_founder' | 'platform' | 'future';

/**
 * The reserved IDs as identity.aril_reserved_ids holds them (migration 0003).
 * Holder names are kept in the migration and the design documents only.
 * Reserving an ID creates no account and grants no role (OD-43).
 */
export const ARIL_RESERVED_IDS: readonly { readonly n: number; readonly reservation: ArilReservation }[] = [
  { n: 1, reservation: 'founder' },
  { n: 2, reservation: 'co_founder' },
  { n: 3, reservation: 'co_founder' },
  { n: 4, reservation: 'platform' },
  ...[5, 6, 7, 8, 9, 10].map((n) => ({ n, reservation: 'future' as const })),
];

/** Numeric-range encoding (AD-05; the continuation beyond 99,999,999 is OD-01). */
export function formatArilNumeric(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > ARIL_COUNTER_MAX) throw new RangeError('ARIL counter value out of range');
  return `ARIL${String(n).padStart(8, '0')}`;
}

export function isReservedArilNumber(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= ARIL_RESERVED_MAX;
}

export interface CeilingState {
  readonly committedCeiling: number;
  readonly blockSize: number;
  readonly rowVersion: number;
  readonly lastAllocated: number;
}

export type ExtensionOutcome =
  | { readonly kind: 'not_needed'; readonly headroom: number }
  | { readonly kind: 'exhausted' }
  | { readonly kind: 'extended'; readonly newCeiling: number; readonly ledgerEntryNo: number }
  | { readonly kind: 'lost_race'; readonly newCeiling: number; readonly ledgerEntryNo: number };

/** Extend when headroom falls below half a block [provisional]. */
export function needsExtension(state: CeilingState): boolean {
  return state.committedCeiling - state.lastAllocated < state.blockSize / 2;
}

export function nextCeiling(state: CeilingState): number {
  return Math.min(state.committedCeiling + state.blockSize, ARIL_COUNTER_MAX);
}

export async function readCeilingState(db: Queryable): Promise<CeilingState> {
  const result = await db.query<{
    committed_ceiling: string;
    block_size: number;
    row_version: number;
    last_value: string;
    is_called: boolean;
  }>(
    `SELECT c.committed_ceiling::text AS committed_ceiling, c.block_size, c.row_version,
            s.last_value::text AS last_value, s.is_called
       FROM identity.aril_allocation_ceiling c, identity.aril_counter s
      WHERE c.ceiling_id = 1`,
  );
  const row = result.rows[0];
  if (!row) throw new Error('identity.aril_allocation_ceiling has no row');
  return {
    committedCeiling: Number(row.committed_ceiling),
    blockSize: row.block_size,
    rowVersion: row.row_version,
    // Before the first nextval the highest "used" value is the reserved floor.
    lastAllocated: row.is_called ? Number(row.last_value) : ARIL_RESERVED_MAX,
  };
}

export async function extendCeilingIfNeeded(db: Queryable, ledger: AriLedger): Promise<ExtensionOutcome> {
  const state = await readCeilingState(db);
  if (!needsExtension(state)) return { kind: 'not_needed', headroom: state.committedCeiling - state.lastAllocated };
  if (state.committedCeiling >= ARIL_COUNTER_MAX) return { kind: 'exhausted' };

  const target = nextCeiling(state);
  // (b) ledger first; durable before it returns. Throws StoreUnavailableError when unavailable.
  const entry = await ledger.append(state.committedCeiling, target, ARIL_RESERVED_MAX);
  if (entry.reserved_through !== ARIL_RESERVED_MAX) {
    throw new ReservedArilIntegrityError('the ARIL ledger records a different reserved range');
  }
  // A concurrent extender may have recorded a higher ceiling; never write above the ledger.
  const newCeiling = Math.min(entry.new_ceiling, ARIL_COUNTER_MAX);

  // (c) compare-and-set; never lowers the ceiling.
  const updated = await db.query(
    `UPDATE identity.aril_allocation_ceiling
        SET committed_ceiling = $1, ledger_entry_no = $2, extended_at = now(), row_version = row_version + 1
      WHERE ceiling_id = 1 AND row_version = $3 AND committed_ceiling < $1`,
    [newCeiling, entry.entry_no, state.rowVersion],
  );
  return updated.rowCount === 1
    ? { kind: 'extended', newCeiling, ledgerEntryNo: entry.entry_no }
    : { kind: 'lost_race', newCeiling, ledgerEntryNo: entry.entry_no };
}

export class ReservedArilIntegrityError extends Error {
  override readonly name = 'ReservedArilIntegrityError';
}

/**
 * Checks that the database still holds exactly the reserved IDs and that the
 * sequence can never issue one. Returns problem descriptions (no values beyond
 * counter numbers); empty means intact. Run by Background Workers before any
 * ceiling extension and by the restore procedure.
 */
export async function checkReservedIds(db: Queryable): Promise<string[]> {
  const problems: string[] = [];
  const rows = await db.query<{ user_id: string; aril_id: string; reservation: string }>(
    'SELECT r.user_id::text AS user_id, r.aril_id, r.reservation FROM identity.aril_reserved_ids r ORDER BY r.user_id',
  );
  const actual = rows.rows.map((r) => `${r.user_id}:${r.aril_id}:${r.reservation}`);
  const expected = ARIL_RESERVED_IDS.map((r) => `${r.n}:${formatArilNumeric(r.n)}:${r.reservation}`);
  if (actual.join(',') !== expected.join(','))
    problems.push('identity.aril_reserved_ids differs from the reserved set');
  const seq = await db.query<{ min_value: string; start_value: string }>(
    `SELECT min_value::text AS min_value, start_value::text AS start_value
       FROM pg_sequences WHERE schemaname = 'identity' AND sequencename = 'aril_counter'`,
  );
  const s = seq.rows[0];
  if (!s) problems.push('identity.aril_counter not visible');
  else if (Number(s.min_value) < ARIL_FIRST_ORDINARY || Number(s.start_value) < ARIL_FIRST_ORDINARY)
    problems.push('identity.aril_counter could issue a reserved ID');
  return problems;
}

export interface RestoreSources {
  readonly restoredLastValue: number;
  readonly restoredMaxUserId: number;
  readonly restoredCommittedCeiling: number;
  readonly ledgerCeiling: number;
  readonly ledgerReservedThrough: number;
}

/**
 * The high-water mark H of data-lifecycle.md section 6.7 and the setval call
 * that applies it. H is never below the reserved floor, so the next ordinary
 * value is always at least 11 and never a reserved ID.
 */
export function restoredHighWaterMark(sources: RestoreSources): {
  readonly highWaterMark: number;
  readonly setval: { readonly value: number; readonly isCalled: boolean };
} {
  if (sources.ledgerReservedThrough !== ARIL_RESERVED_MAX) {
    throw new ReservedArilIntegrityError('the ARIL ledger records a different reserved range; stop the restore');
  }
  const highWaterMark = Math.max(
    sources.restoredLastValue,
    sources.restoredMaxUserId,
    sources.restoredCommittedCeiling,
    sources.ledgerCeiling,
    ARIL_RESERVED_MAX,
  );
  return highWaterMark <= ARIL_RESERVED_MAX
    ? { highWaterMark, setval: { value: ARIL_FIRST_ORDINARY, isCalled: false } }
    : { highWaterMark, setval: { value: highWaterMark, isCalled: true } };
}
