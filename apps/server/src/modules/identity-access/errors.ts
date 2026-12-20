/**
 * Identity errors. The HTTP layer maps `code` to a status and a fixed, generic
 * body: messages here are for logs and tests and never reach a client, and they
 * never contain a password, token, e-mail address or ARIL ID.
 */
export type IdentityErrorCode =
  /** A field failed validation; `fields` names which and why (reason codes, not free text). */
  | 'invalid'
  /** No session, or the session does not carry the age flag (AD-19). */
  | 'age_required'
  /** The under-18 retry deterrent is active for this browser (DBD-71). */
  | 'age_blocked'
  | 'username_taken'
  /** Generic duplicate-e-mail answer (DBD-70). */
  | 'email_unavailable'
  | 'invalid_credentials'
  /** Progressive backoff or a per-source limit; `retryAfterS` says when to try again. */
  | 'throttled'
  /** The operation does not apply to this session (for example, registering while registered). */
  | 'conflict'
  /** CSRF token missing or wrong. */
  | 'csrf'
  /** A dependency is down or ARIL allocation is temporarily unavailable. Retryable. */
  | 'unavailable'
  /** The account has an active suspension or ban (Safety Policy, Phase 4). Login is refused. */
  | 'account_restricted'
  /** A registered, active account is required (guests and accounts pending deletion are refused). */
  | 'registered_only'
  /** The account is pending deletion: only restoration and logout are offered. */
  | 'deletion_pending';

export type FieldReason = string;

export class IdentityError extends Error {
  override readonly name = 'IdentityError';
  constructor(
    readonly code: IdentityErrorCode,
    message: string = code,
    readonly options: {
      readonly fields?: Readonly<Record<string, FieldReason>>;
      readonly retryAfterS?: number;
    } = {},
  ) {
    super(message);
  }
  get fields(): Readonly<Record<string, FieldReason>> | undefined {
    return this.options.fields;
  }
  get retryAfterS(): number | undefined {
    return this.options.retryAfterS;
  }
}

/** Allocation was asked for beyond ARIL99999999. OD-01 is undecided, so the allocator refuses (never guesses). */
export class ArilRangeExhaustedError extends Error {
  override readonly name = 'ArilRangeExhaustedError';
  constructor() {
    super('the defined ARIL range is exhausted (OD-01)');
  }
}
