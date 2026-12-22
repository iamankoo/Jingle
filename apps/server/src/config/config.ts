/**
 * Layered configuration with startup validation (Phase 1, task 1.6).
 *
 * Layers, lowest first:
 *  1. code defaults;
 *  2. the profile defaults of APP_ENV (development, test, staging, production);
 *  3. environment variables;
 *  4. secrets: for every secret NAME, the file named by NAME_FILE (protected host
 *     file, techstack.md §9.2). A plain NAME environment variable is accepted
 *     only outside staging and production.
 *
 * Any invalid value refuses startup (ConfigError). Values that are provisional or
 * interim are marked; see Phases.md Phase 1 and OD-40.
 */
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { z } from 'zod';

export const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  constructor(readonly problems: readonly string[]) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
  }
}

/** Secret names. Values never appear in logs, errors or the example file. */
export const SECRET_NAMES = [
  'DATABASE_PASSWORD',
  'VALKEY_PASSWORD',
  'KEYED_HASH_SECRET',
  'TURN_SHARED_SECRET',
  'ADMIN_SECRET_KEY',
] as const;
/** Secrets that may be absent: without TURN_SHARED_SECRET no TURN credential is issued (STUN-only ICE, Phase 7). */
export const OPTIONAL_SECRET_NAMES: readonly (typeof SECRET_NAMES)[number][] = [
  'TURN_SHARED_SECRET',
  'ADMIN_SECRET_KEY',
];
export type SecretName = (typeof SECRET_NAMES)[number];

/** The development-only online-count placeholder value (AD-22). */
export const DEV_ONLINE_COUNT_PLACEHOLDER_VALUE = 100;

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const port = z.coerce.number().int().min(1).max(65535);
const ms = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const EnvSchema = z.object({
  APP_ENV: z.enum(APP_ENVS),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']),
  INSTANCE_ID: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),

  HTTP_API_HOST: z.string().min(1),
  HTTP_API_PORT: port,
  REALTIME_GATEWAY_HOST: z.string().min(1),
  REALTIME_GATEWAY_PORT: port,
  /** Internal ops endpoints (/livez, /readyz, /metrics): never public, never through EdgeFlow. */
  OPS_HOST: z.string().min(1),
  HTTP_API_OPS_PORT: port,
  REALTIME_GATEWAY_OPS_PORT: port,
  WORKERS_OPS_PORT: port,
  SHUTDOWN_GRACE_MS: ms(0, 120_000),

  /** Configured public origins; security decisions never use Host or X-Forwarded-Proto (AD-26). */
  PUBLIC_ORIGINS: z
    .string()
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url())),
  /**
   * Position, counted from the RIGHT (0 = last), of the client address in
   * X-Forwarded-For. Behind Caddy then EdgeFlow the chain is "client, caddy",
   * so the client is at 1. Locally, without an entry proxy, EdgeFlow appends the
   * caller's address as the only entry, so it is at 0.
   */
  CLIENT_IP_XFF_POSITION: z.coerce.number().int().min(0).max(5),

  DATABASE_HOST: z.string().min(1),
  DATABASE_PORT: port,
  DATABASE_NAME: z.string().min(1),
  DATABASE_USER: z.string().min(1),
  DATABASE_SSL: z.enum(['disable', 'require', 'verify-full']),
  /** INTERIM development setting (owner, 2026-12-11). OD-40 stays open for production. */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(20),
  DATABASE_STATEMENT_TIMEOUT_MS: ms(100, 600_000),
  DATABASE_LOCK_TIMEOUT_MS: ms(10, 600_000),
  DATABASE_IDLE_IN_TX_TIMEOUT_MS: ms(100, 600_000),

  VALKEY_HOST: z.string().min(1),
  VALKEY_PORT: port,
  VALKEY_USERNAME: z.string().min(1),
  VALKEY_TLS: bool,

  OUTBOX_POLL_INTERVAL_MS: ms(50, 60_000),
  OUTBOX_CLAIM_LEASE_MS: ms(1_000, 600_000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500),
  OUTBOX_BACKOFF_BASE_MS: ms(10, 60_000),
  OUTBOX_BACKOFF_CAP_MS: ms(100, 3_600_000),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100),
  /** How long a dispatched or dead event is kept before it is deleted (7 days, owner 2026-12-20; OD-20). */
  OUTBOX_RETENTION_S: int(3_600, 7_776_000),

  ARIL_LEDGER_PATH: z.string().min(1),

  /**
   * The staff surface (Phase 8): a separate listener with its own origins and sessions, never routed through EdgeFlow
   * and not for the public internet. It starts only when the optional secret ADMIN_SECRET_KEY is supplied.
   * Lifetimes are PROVISIONAL (OD-18).
   */
  ADMIN_API_HOST: z.string().min(1),
  ADMIN_API_PORT: port,
  ADMIN_ORIGINS: z
    .string()
    .transform((s) =>
      s
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url())),
  ADMIN_SESSION_IDLE_S: int(60, 3_600),
  ADMIN_SESSION_ABSOLUTE_S: int(300, 86_400),
  ADMIN_STEP_UP_S: int(30, 900),

  /**
   * Identity and sessions (Phase 3). Lifetimes are configuration (DBD-37); every
   * value below is PROVISIONAL until the owner sets it. Cookie "Secure" may be
   * false only in development and test (plain-HTTP localhost).
   */
  /**
   * Phase 7 (webrtc-and-media.md section 8; AD-11), all PROVISIONAL. Comma-separated URL lists; empty = none.
   * The TURN credentials are derived from the optional secret TURN_SHARED_SECRET (shared only with the TURN service).
   */
  STUN_URLS: z.string(),
  TURN_URLS: z.string(),
  TURN_CREDENTIAL_TTL_S: int(60, 86_400),
  /** The per-call relay-only capability (OD-08 undecided): off unless the owner decides otherwise. */
  ICE_RELAY_ONLY: bool,
  SESSION_COOKIE_SECURE: bool,
  SESSION_ANON_TTL_S: int(60, 31_536_000),
  SESSION_GUEST_TTL_S: int(60, 31_536_000),
  SESSION_REGISTERED_IDLE_TTL_S: int(60, 31_536_000),
  SESSION_REGISTERED_ABSOLUTE_TTL_S: int(60, 31_536_000),
  SESSION_CACHE_TTL_S: int(1, 3_600),
  SESSION_TOUCH_INTERVAL_S: int(1, 86_400),
  SESSION_RETENTION_S: int(0, 31_536_000),
  /** Retry deterrent after an under-18 declaration (DBD-71): 24 hours. Not age verification. */
  UNDER18_COOKIE_TTL_S: int(60, 31_536_000),

  /** Argon2id parameters [provisional, reviewed periodically]. Defaults are the OWASP minimum profile. */
  ARGON2_MEMORY_KIB: int(8, 4_194_304),
  ARGON2_TIME_COST: int(1, 20),
  ARGON2_PARALLELISM: int(1, 16),
  ARGON2_MAX_CONCURRENCY: int(1, 64),

  /** Progressive backoff without hard lockout (DBD-70) and per-source limits [provisional]. */
  THROTTLE_LOGIN_ACCOUNT_FREE: int(1, 100),
  THROTTLE_LOGIN_SOURCE_FREE: int(1, 1_000),
  THROTTLE_BASE_DELAY_S: int(1, 3_600),
  THROTTLE_MAX_DELAY_S: int(1, 86_400),
  THROTTLE_FAILURE_WINDOW_S: int(60, 86_400),
  LIMIT_AGE_PER_SOURCE_10MIN: int(1, 10_000),
  LIMIT_GUEST_PER_SOURCE_HOUR: int(1, 10_000),
  LIMIT_REGISTER_PER_SOURCE_HOUR: int(1, 10_000),

  /**
   * Provisional launch values of the open decisions (closure decision D8). The defaults are the values the product runs
   * with today; the ranges keep them within what the rest of the system can carry. Not every internal constant is here.
   */
  MATCH_WEIGHT_KEYWORD: int(1, 100_000), // OD-06
  MATCH_MAX_GENDER: int(0, 10_000), // OD-06
  MATCH_MAX_LANGUAGE: int(0, 10_000), // OD-06
  MATCH_MAX_GEOGRAPHY: int(0, 10_000), // OD-06
  MATCH_MAX_WAIT: int(0, 10_000), // OD-06
  MATCH_WAIT_SATURATION_S: int(10, 3_600), // OD-06
  MATCH_RELAX_AFTER_S: int(5, 600), // OD-06
  MATCH_RELAXED_FACTOR: z.coerce.number().min(0).max(1), // OD-06
  MATCH_GENDER_WINDOW: int(1, 200), // OD-06
  MATCH_REMATCH_COOLDOWN_S: int(1, 86_400), // OD-06
  CALL_CONNECT_TIMEOUT_S: int(5, 120), // OD-07; at most the lifetime of the reservation hints
  CHAT_MAX_CHARS: int(1, 1_000), // OD-09; the client and the frame limit are sized for the launch value
  CHAT_MESSAGES_PER_WINDOW: int(1, 15), // OD-09; at most the gateway's burst for chat
  CHAT_WINDOW_S: int(1, 60), // OD-09
  REQUEST_TTL_S: int(30, 3_600), // OD-16
  REQUEST_MAX_PER_SENDER_PER_HOUR: int(1, 1_000), // OD-16
  REQUEST_MAX_PER_PAIR_PER_HOUR: int(1, 100), // OD-16
  REQUEST_DECLINE_COOLDOWN_S: int(0, 86_400), // OD-16
  ENHANCEMENT_DEFAULT_INTENSITY: int(0, 100), // OD-23

  DEV_ONLINE_COUNT_PLACEHOLDER: bool,
});

export type EnvValues = z.infer<typeof EnvSchema>;

export interface AppConfig extends EnvValues {
  readonly secrets: Readonly<Record<SecretName, string>>;
}

const CODE_DEFAULTS: Record<string, string> = {
  LOG_LEVEL: 'info',
  STUN_URLS: '',
  TURN_URLS: '',
  TURN_CREDENTIAL_TTL_S: '3600',
  ICE_RELAY_ONLY: 'false',
  HTTP_API_HOST: '127.0.0.1',
  HTTP_API_PORT: '3000',
  REALTIME_GATEWAY_HOST: '127.0.0.1',
  REALTIME_GATEWAY_PORT: '3001',
  OPS_HOST: '127.0.0.1',
  HTTP_API_OPS_PORT: '9100',
  REALTIME_GATEWAY_OPS_PORT: '9101',
  WORKERS_OPS_PORT: '9102',
  SHUTDOWN_GRACE_MS: '10000',
  DATABASE_PORT: '5432',
  DATABASE_SSL: 'require',
  DATABASE_POOL_MAX: '5',
  // [provisional] database-design.md §12 per-role timeouts
  DATABASE_STATEMENT_TIMEOUT_MS: '5000',
  DATABASE_LOCK_TIMEOUT_MS: '2000',
  DATABASE_IDLE_IN_TX_TIMEOUT_MS: '10000',
  VALKEY_PORT: '6379',
  VALKEY_TLS: 'true',
  // [provisional] postgresql-schema.md §8.1 (DBD-60); the retention period is the owner's (OD-20)
  OUTBOX_POLL_INTERVAL_MS: '1000',
  OUTBOX_CLAIM_LEASE_MS: '30000',
  OUTBOX_BATCH_SIZE: '50',
  OUTBOX_BACKOFF_BASE_MS: '1000',
  OUTBOX_BACKOFF_CAP_MS: '300000',
  OUTBOX_MAX_ATTEMPTS: '10',
  OUTBOX_RETENTION_S: '604800',
  DEV_ONLINE_COUNT_PLACEHOLDER: 'false',
  CLIENT_IP_XFF_POSITION: '1',
  // [provisional, DBD-37] session lifetimes
  SESSION_COOKIE_SECURE: 'true',
  SESSION_ANON_TTL_S: '86400',
  SESSION_GUEST_TTL_S: '86400',
  SESSION_REGISTERED_IDLE_TTL_S: '604800',
  SESSION_REGISTERED_ABSOLUTE_TTL_S: '2592000',
  SESSION_CACHE_TTL_S: '300',
  SESSION_TOUCH_INTERVAL_S: '300',
  SESSION_RETENTION_S: '2592000',
  UNDER18_COOKIE_TTL_S: '86400',
  // [provisional] OWASP minimum Argon2id profile; benchmark before launch
  ARGON2_MEMORY_KIB: '19456',
  ARGON2_TIME_COST: '2',
  ARGON2_PARALLELISM: '1',
  ARGON2_MAX_CONCURRENCY: '4',
  // [provisional] DBD-70
  THROTTLE_LOGIN_ACCOUNT_FREE: '5',
  THROTTLE_LOGIN_SOURCE_FREE: '20',
  THROTTLE_BASE_DELAY_S: '2',
  THROTTLE_MAX_DELAY_S: '900',
  THROTTLE_FAILURE_WINDOW_S: '900',
  LIMIT_AGE_PER_SOURCE_10MIN: '30',
  LIMIT_GUEST_PER_SOURCE_HOUR: '20',
  LIMIT_REGISTER_PER_SOURCE_HOUR: '10',
  // [provisional, D8] see the schema
  MATCH_WEIGHT_KEYWORD: '1000',
  MATCH_MAX_GENDER: '100',
  MATCH_MAX_LANGUAGE: '100',
  MATCH_MAX_GEOGRAPHY: '200',
  MATCH_MAX_WAIT: '100',
  MATCH_WAIT_SATURATION_S: '300',
  MATCH_RELAX_AFTER_S: '45',
  MATCH_RELAXED_FACTOR: '0.4',
  MATCH_GENDER_WINDOW: '20',
  MATCH_REMATCH_COOLDOWN_S: '300',
  CALL_CONNECT_TIMEOUT_S: '30',
  CHAT_MAX_CHARS: '1000',
  CHAT_MESSAGES_PER_WINDOW: '10',
  CHAT_WINDOW_S: '10',
  REQUEST_TTL_S: '120',
  REQUEST_MAX_PER_SENDER_PER_HOUR: '10',
  REQUEST_MAX_PER_PAIR_PER_HOUR: '3',
  REQUEST_DECLINE_COOLDOWN_S: '600',
  ENHANCEMENT_DEFAULT_INTENSITY: '50',
  ADMIN_API_HOST: '127.0.0.1',
  ADMIN_API_PORT: '3010',
  ADMIN_ORIGINS: '',
  ADMIN_SESSION_IDLE_S: '900',
  ADMIN_SESSION_ABSOLUTE_S: '28800',
  ADMIN_STEP_UP_S: '300',
};

const PROFILE_DEFAULTS: Record<AppEnv, Record<string, string>> = {
  development: {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_NAME: 'jingle',
    DATABASE_USER: 'jingle_app',
    VALKEY_HOST: '127.0.0.1',
    VALKEY_USERNAME: 'jingle_app',
    LOG_LEVEL: 'debug',
    DATABASE_SSL: 'disable',
    VALKEY_TLS: 'false',
    CLIENT_IP_XFF_POSITION: '0',
    PUBLIC_ORIGINS: 'http://localhost:5173,http://127.0.0.1:5173',
    ADMIN_ORIGINS: 'http://localhost:5174,http://127.0.0.1:5174',
    ARIL_LEDGER_PATH: '.data/aril-ledger.jsonl',
    SESSION_COOKIE_SECURE: 'false',
  },
  test: {
    DATABASE_HOST: '127.0.0.1',
    DATABASE_NAME: 'jingle_test',
    DATABASE_USER: 'jingle_app',
    VALKEY_HOST: '127.0.0.1',
    VALKEY_USERNAME: 'jingle_app',
    LOG_LEVEL: 'silent',
    DATABASE_SSL: 'disable',
    VALKEY_TLS: 'false',
    CLIENT_IP_XFF_POSITION: '0',
    PUBLIC_ORIGINS: 'http://localhost:5173',
    ADMIN_ORIGINS: 'http://localhost:5174',
    ARIL_LEDGER_PATH: '.data/aril-ledger.test.jsonl',
    SESSION_COOKIE_SECURE: 'false',
  },
  // Launch policy (owner, 2026-12-20): all call media goes through TURN (OD-08).
  staging: { ICE_RELAY_ONLY: 'true' },
  production: { ICE_RELAY_ONLY: 'true' },
};

function readSecret(
  name: SecretName,
  env: NodeJS.ProcessEnv,
  appEnv: AppEnv,
  problems: string[],
  readFile: (path: string) => string,
): string {
  const filePath = env[`${name}_FILE`];
  const plain = env[name];
  if (filePath !== undefined && filePath !== '') {
    if (plain !== undefined) problems.push(`${name}: set either ${name}_FILE or ${name}, not both`);
    try {
      const value = readFile(filePath).replace(/\r?\n$/, '');
      if (value === '') problems.push(`${name}_FILE: the secret file is empty`);
      return value;
    } catch (error) {
      problems.push(
        `${name}_FILE: the secret file cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`,
      );
      return '';
    }
  }
  if (plain !== undefined && plain !== '') {
    if (appEnv === 'staging' || appEnv === 'production') {
      problems.push(
        `${name}: in ${appEnv} a secret must come from a protected file (${name}_FILE), not an environment variable`,
      );
    }
    return plain;
  }
  problems.push(`${name}: missing (set ${name}_FILE to a protected file)`);
  return '';
}

export interface LoadOptions {
  readonly readFile?: (path: string) => string;
  /** Secrets this process needs; the others are not read. Default: all. */
  readonly requiredSecrets?: readonly SecretName[];
}

/** Loads and validates configuration. Throws ConfigError; never logs secret values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, options: LoadOptions = {}): AppConfig {
  const readFile = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'));
  const appEnvResult = z.enum(APP_ENVS).safeParse(env.APP_ENV);
  if (!appEnvResult.success) {
    throw new ConfigError([`APP_ENV: must be one of ${APP_ENVS.join(', ')}`]);
  }
  const appEnv = appEnvResult.data;

  const merged: Record<string, string | undefined> = {
    ...CODE_DEFAULTS,
    ...PROFILE_DEFAULTS[appEnv],
    INSTANCE_ID: `${hostname()}-${process.pid}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64),
  };
  for (const key of Object.keys(EnvSchema.shape)) {
    const value = env[key];
    if (value !== undefined && value !== '') merged[key] = value;
  }

  const problems: string[] = [];
  // The AD-22 guard is checked on the raw value, so it is reported even when
  // other keys are invalid too.
  if (merged.DEV_ONLINE_COUNT_PLACEHOLDER === 'true' && appEnv !== 'development') {
    problems.push(
      `DEV_ONLINE_COUNT_PLACEHOLDER: the online-count placeholder may be enabled only in development; refusing to start in ${appEnv}`,
    );
  }
  const parsed = EnvSchema.safeParse(merged);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      // The message names the key and the rule, never the rejected value.
      problems.push(`${issue.path.join('.')}: ${issue.message}`);
    }
  }
  const required = new Set(options.requiredSecrets ?? SECRET_NAMES.filter((n) => !OPTIONAL_SECRET_NAMES.includes(n)));
  const present = (name: SecretName) => (env[name] ?? '') !== '' || (env[`${name}_FILE`] ?? '') !== '';
  const secrets = Object.fromEntries(
    SECRET_NAMES.map((name) => [
      name,
      required.has(name) || (OPTIONAL_SECRET_NAMES.includes(name) && present(name))
        ? readSecret(name, env, appEnv, problems, readFile)
        : '',
    ]),
  ) as Record<SecretName, string>;

  if (parsed.success) problems.push(...profileGuards(parsed.data));
  if (problems.length > 0) throw new ConfigError(problems);
  return Object.freeze({ ...(parsed.data as EnvValues), secrets: Object.freeze(secrets) });
}

/** Rules that depend on the profile (the AD-22 placeholder guard runs earlier, in loadConfig). */
function profileGuards(c: EnvValues): string[] {
  const problems: string[] = [];
  if (c.SESSION_REGISTERED_IDLE_TTL_S > c.SESSION_REGISTERED_ABSOLUTE_TTL_S) {
    problems.push('SESSION_REGISTERED_IDLE_TTL_S: must not exceed SESSION_REGISTERED_ABSOLUTE_TTL_S');
  }
  if (c.THROTTLE_BASE_DELAY_S > c.THROTTLE_MAX_DELAY_S) {
    problems.push('THROTTLE_BASE_DELAY_S: must not exceed THROTTLE_MAX_DELAY_S');
  }
  if (c.MATCH_MAX_GENDER + c.MATCH_MAX_LANGUAGE + c.MATCH_MAX_GEOGRAPHY + c.MATCH_MAX_WAIT >= c.MATCH_WEIGHT_KEYWORD) {
    problems.push('MATCH_WEIGHT_KEYWORD: must exceed the sum of the other four MATCH_MAX_* values (keyword dominance)');
  }
  if (c.REQUEST_MAX_PER_PAIR_PER_HOUR > c.REQUEST_MAX_PER_SENDER_PER_HOUR) {
    problems.push('REQUEST_MAX_PER_PAIR_PER_HOUR: must not exceed REQUEST_MAX_PER_SENDER_PER_HOUR');
  }
  if (c.APP_ENV === 'staging' || c.APP_ENV === 'production') {
    for (const origin of c.ADMIN_ORIGINS) {
      if (!origin.startsWith('https://')) problems.push(`ADMIN_ORIGINS: every origin must use https in ${c.APP_ENV}`);
      const host = URL.parse(origin)?.hostname;
      if (c.PUBLIC_ORIGINS.some((o) => URL.parse(o)?.hostname === host)) {
        problems.push('ADMIN_ORIGINS: the staff origin must use a host separate from the public site');
      }
    }
    if (c.DATABASE_SSL === 'disable') problems.push(`DATABASE_SSL: must not be "disable" in ${c.APP_ENV}`);
    if (!c.VALKEY_TLS) problems.push(`VALKEY_TLS: must be true in ${c.APP_ENV}`);
    if (!c.SESSION_COOKIE_SECURE) problems.push(`SESSION_COOKIE_SECURE: must be true in ${c.APP_ENV}`);
    if (c.ARGON2_MEMORY_KIB < 19_456 || c.ARGON2_TIME_COST < 2) {
      problems.push(`ARGON2_MEMORY_KIB/ARGON2_TIME_COST: below the minimum Argon2id profile in ${c.APP_ENV}`);
    }
    if (!c.ICE_RELAY_ONLY) problems.push(`ICE_RELAY_ONLY: must be true in ${c.APP_ENV} (OD-08)`);
    const appHosts = c.PUBLIC_ORIGINS.map((origin) => URL.parse(origin)?.hostname);
    const turnTls = c.TURN_URLS.split(',')
      .map((url) => /^turns:([^:?]+|\[[^\]]+\]):443(\?transport=tcp)?$/.exec(url.trim())?.[1])
      .filter((host) => host !== undefined);
    if (!turnTls.some((host) => !appHosts.includes(host))) {
      problems.push(
        `TURN_URLS: ${c.APP_ENV} needs a turns: address on port 443, on a host separate from the site (OD-30)`,
      );
    }
    if (c.PUBLIC_ORIGINS.length === 0) problems.push('PUBLIC_ORIGINS: required');
    for (const origin of c.PUBLIC_ORIGINS) {
      if (!origin.startsWith('https://')) problems.push(`PUBLIC_ORIGINS: every origin must use https in ${c.APP_ENV}`);
    }
    if (c.ARIL_LEDGER_PATH.startsWith('.data/')) {
      problems.push(
        'ARIL_LEDGER_PATH: the development file ledger may not be used here; the production ledger location is OD-42',
      );
    }
  }
  return problems;
}

/** The online-count placeholder in effect, or null. Only ever non-null in development. */
export function onlineCountPlaceholder(
  config: Pick<EnvValues, 'APP_ENV' | 'DEV_ONLINE_COUNT_PLACEHOLDER'>,
): number | null {
  return config.APP_ENV === 'development' && config.DEV_ONLINE_COUNT_PLACEHOLDER
    ? DEV_ONLINE_COUNT_PLACEHOLDER_VALUE
    : null;
}
