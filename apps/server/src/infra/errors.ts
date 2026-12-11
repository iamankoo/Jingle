/**
 * Typed infrastructure errors (task 1.4). Callers branch on the class, never on
 * a message, and fail closed on StoreUnavailableError (valkey-design.md §9).
 * Messages never contain query parameters, keys or values.
 */
export type StoreName = 'postgresql' | 'valkey' | 'aril-ledger';

export class InfraError extends Error {
  constructor(
    message: string,
    readonly store: StoreName,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** The store cannot be reached, refused the connection, or the pool is exhausted. Retryable. */
export class StoreUnavailableError extends InfraError {
  override readonly name = 'StoreUnavailableError';
  readonly retryable = true;
}

/** A statement, lock or command exceeded its timeout. Retryable. */
export class StoreTimeoutError extends InfraError {
  override readonly name = 'StoreTimeoutError';
  readonly retryable = true;
}

/** A uniqueness, foreign-key, check or exclusion constraint rejected the write. */
export class ConstraintViolationError extends InfraError {
  override readonly name = 'ConstraintViolationError';
  readonly retryable = false;
  constructor(
    store: StoreName,
    readonly constraint: string | undefined,
    readonly kind: 'unique' | 'foreign_key' | 'check' | 'not_null' | 'exclusion' | 'trigger',
    code?: string,
  ) {
    super(`constraint violation (${kind}${constraint ? `: ${constraint}` : ''})`, store, code);
  }
}

/** Serialization failure or deadlock: the whole transaction may be retried. */
export class TransactionConflictError extends InfraError {
  override readonly name = 'TransactionConflictError';
  readonly retryable = true;
}

/** Anything else: a programming or schema error. Not retryable. */
export class StoreQueryError extends InfraError {
  override readonly name = 'StoreQueryError';
  readonly retryable = false;
}

const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'EPIPE',
  'EAI_AGAIN',
]);

/** Maps a node-postgres error to a typed error. SQLSTATE classes per the PostgreSQL manual. */
export function mapPostgresError(error: unknown): InfraError {
  if (error instanceof InfraError) return error;
  const e = error as { code?: string; constraint?: string; message?: string };
  const code = e.code;
  if (code && CONNECTION_CODES.has(code))
    return new StoreUnavailableError('postgresql unreachable', 'postgresql', code);
  if (
    typeof e.message === 'string' &&
    /timeout exceeded when trying to connect|Connection terminated/i.test(e.message)
  ) {
    return new StoreUnavailableError('postgresql connection unavailable', 'postgresql', code);
  }
  if (typeof e.message === 'string' && /Query read timeout/i.test(e.message)) {
    return new StoreTimeoutError('postgresql query timeout', 'postgresql', code);
  }
  switch (code) {
    case '23505':
      return new ConstraintViolationError('postgresql', e.constraint, 'unique', code);
    case '23503':
      return new ConstraintViolationError('postgresql', e.constraint, 'foreign_key', code);
    case '23514':
      return new ConstraintViolationError('postgresql', e.constraint, 'check', code);
    case '23502':
      return new ConstraintViolationError('postgresql', e.constraint, 'not_null', code);
    case '23P01':
      return new ConstraintViolationError('postgresql', e.constraint, 'exclusion', code);
    case 'P0001':
      return new ConstraintViolationError('postgresql', e.constraint, 'trigger', code);
    case '40001':
    case '40P01':
      return new TransactionConflictError('transaction conflict', 'postgresql', code);
    case '57014':
    case '55P03':
      return new StoreTimeoutError('postgresql statement or lock timeout', 'postgresql', code);
    case '57P01':
    case '57P02':
    case '57P03':
    case '53300':
    case '08000':
    case '08001':
    case '08003':
    case '08006':
      return new StoreUnavailableError('postgresql unavailable', 'postgresql', code);
    default:
      return new StoreQueryError('postgresql query failed', 'postgresql', code);
  }
}

/** Maps a Valkey client error to a typed error. */
export function mapValkeyError(error: unknown): InfraError {
  if (error instanceof InfraError) return error;
  const e = error as { code?: string; name?: string; message?: string };
  if (
    (e.code && CONNECTION_CODES.has(e.code)) ||
    /Connection is closed|Stream isn't writeable|MaxRetriesPerRequest|enableOfflineQueue/i.test(e.message ?? '')
  ) {
    return new StoreUnavailableError('valkey unavailable', 'valkey', e.code);
  }
  if (/timed? ?out/i.test(e.message ?? '')) return new StoreTimeoutError('valkey command timeout', 'valkey', e.code);
  if (/^NOPERM|^NOAUTH|^WRONGPASS/.test(e.message ?? ''))
    return new StoreUnavailableError('valkey access refused', 'valkey', 'AUTH');
  return new StoreQueryError('valkey command failed', 'valkey', e.code);
}
