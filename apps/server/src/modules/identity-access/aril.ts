/**
 * ARIL encoding (AD-05; identity-and-aril-id.md §3.2).
 *
 * `encodeAril(n)` is the deterministic encoding function. It covers the numeric range
 * `ARIL00000001` … `ARIL99999999` ONLY. Beyond it the continuation is undefined (OD-01),
 * so it REFUSES instead of guessing. ARIL IDs exist server-side only (AD-04): nothing in
 * this module returns one to a client.
 */
import { ARIL_COUNTER_MAX, formatArilNumeric, isReservedArilNumber } from './aril-ceiling.js';
import { ArilRangeExhaustedError } from './errors.js';

export function encodeAril(n: number): string {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('ARIL counter value out of range');
  if (n > ARIL_COUNTER_MAX) throw new ArilRangeExhaustedError();
  return formatArilNumeric(n);
}

/** Counter values left in the numeric range after `lastAllocated`. */
export const remainingNumericCapacity = (lastAllocated: number): number =>
  Math.max(0, ARIL_COUNTER_MAX - lastAllocated);

export { isReservedArilNumber };
