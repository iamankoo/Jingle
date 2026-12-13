/** Tunable identity parameters (DBD-37, DBD-70, DBD-71). All provisional except where a decision says otherwise. */
export interface IdentityPolicy {
  readonly anonymousTtlS: number;
  readonly guestTtlS: number;
  readonly registeredIdleTtlS: number;
  readonly registeredAbsoluteTtlS: number;
  readonly cacheTtlS: number;
  readonly touchIntervalS: number;
  readonly sessionRetentionS: number;
  readonly throttle: {
    readonly loginAccountFree: number;
    readonly loginSourceFree: number;
    readonly baseDelayS: number;
    readonly maxDelayS: number;
    readonly failureWindowS: number;
    readonly agePerSource10Min: number;
    readonly guestPerSourceHour: number;
    readonly registerPerSourceHour: number;
  };
}

export function policyFromConfig(c: {
  readonly SESSION_ANON_TTL_S: number;
  readonly SESSION_GUEST_TTL_S: number;
  readonly SESSION_REGISTERED_IDLE_TTL_S: number;
  readonly SESSION_REGISTERED_ABSOLUTE_TTL_S: number;
  readonly SESSION_CACHE_TTL_S: number;
  readonly SESSION_TOUCH_INTERVAL_S: number;
  readonly SESSION_RETENTION_S: number;
  readonly THROTTLE_LOGIN_ACCOUNT_FREE: number;
  readonly THROTTLE_LOGIN_SOURCE_FREE: number;
  readonly THROTTLE_BASE_DELAY_S: number;
  readonly THROTTLE_MAX_DELAY_S: number;
  readonly THROTTLE_FAILURE_WINDOW_S: number;
  readonly LIMIT_AGE_PER_SOURCE_10MIN: number;
  readonly LIMIT_GUEST_PER_SOURCE_HOUR: number;
  readonly LIMIT_REGISTER_PER_SOURCE_HOUR: number;
}): IdentityPolicy {
  return {
    anonymousTtlS: c.SESSION_ANON_TTL_S,
    guestTtlS: c.SESSION_GUEST_TTL_S,
    registeredIdleTtlS: c.SESSION_REGISTERED_IDLE_TTL_S,
    registeredAbsoluteTtlS: c.SESSION_REGISTERED_ABSOLUTE_TTL_S,
    cacheTtlS: c.SESSION_CACHE_TTL_S,
    touchIntervalS: c.SESSION_TOUCH_INTERVAL_S,
    sessionRetentionS: c.SESSION_RETENTION_S,
    throttle: {
      loginAccountFree: c.THROTTLE_LOGIN_ACCOUNT_FREE,
      loginSourceFree: c.THROTTLE_LOGIN_SOURCE_FREE,
      baseDelayS: c.THROTTLE_BASE_DELAY_S,
      maxDelayS: c.THROTTLE_MAX_DELAY_S,
      failureWindowS: c.THROTTLE_FAILURE_WINDOW_S,
      agePerSource10Min: c.LIMIT_AGE_PER_SOURCE_10MIN,
      guestPerSourceHour: c.LIMIT_GUEST_PER_SOURCE_HOUR,
      registerPerSourceHour: c.LIMIT_REGISTER_PER_SOURCE_HOUR,
    },
  };
}
