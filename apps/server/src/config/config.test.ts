import { describe, expect, it } from 'vitest';
import { ConfigError, DEV_ONLINE_COUNT_PLACEHOLDER_VALUE, loadConfig, onlineCountPlaceholder } from './config.js';

const SECRET_VALUE = 'S3cr3t-value-never-logged';

const devEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  APP_ENV: 'development',
  DATABASE_PASSWORD: SECRET_VALUE,
  VALKEY_PASSWORD: SECRET_VALUE,
  KEYED_HASH_SECRET: SECRET_VALUE,
  ...extra,
});

const files: Record<string, string> = {
  '/run/secrets/db': `${SECRET_VALUE}\n`,
  '/run/secrets/valkey': SECRET_VALUE,
  '/run/secrets/keyed': SECRET_VALUE,
  '/run/secrets/empty': '',
};
const readFile = (path: string): string => {
  const value = files[path];
  if (value === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  return value;
};

const prodEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  APP_ENV: 'production',
  DATABASE_HOST: 'db.internal',
  DATABASE_NAME: 'jingle',
  DATABASE_USER: 'jingle_app',
  VALKEY_HOST: 'valkey.internal',
  VALKEY_USERNAME: 'jingle_app',
  PUBLIC_ORIGINS: 'https://jingle.example',
  TURN_URLS: 'turns:turn.jingle.example:443?transport=tcp',
  ARIL_LEDGER_PATH: '/var/lib/jingle/ledger',
  DATABASE_PASSWORD_FILE: '/run/secrets/db',
  VALKEY_PASSWORD_FILE: '/run/secrets/valkey',
  KEYED_HASH_SECRET_FILE: '/run/secrets/keyed',
  ...extra,
});

function problemsOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return [...(error as ConfigError).problems];
  }
  throw new Error('expected ConfigError');
}

describe('loadConfig', () => {
  it('loads development defaults', () => {
    const c = loadConfig(devEnv(), { readFile });
    expect(c.APP_ENV).toBe('development');
    expect(c.DATABASE_SSL).toBe('disable');
    expect(c.DATABASE_POOL_MAX).toBe(5); // interim development setting (OD-40 open)
    expect(c.CLIENT_IP_XFF_POSITION).toBe(0);
    expect(c.secrets.DATABASE_PASSWORD).toBe(SECRET_VALUE);
  });

  it('environment variables override profile defaults', () => {
    const c = loadConfig(devEnv({ HTTP_API_PORT: '4000', DATABASE_POOL_MAX: '3' }), { readFile });
    expect(c.HTTP_API_PORT).toBe(4000);
    expect(c.DATABASE_POOL_MAX).toBe(3);
  });

  it('refuses a missing or unknown APP_ENV', () => {
    expect(problemsOf(() => loadConfig({}, { readFile }))[0]).toMatch(/^APP_ENV/);
    expect(problemsOf(() => loadConfig({ APP_ENV: 'prod' }, { readFile }))[0]).toMatch(/^APP_ENV/);
  });

  it('refuses invalid values and names the key, never the value', () => {
    const problems = problemsOf(() =>
      loadConfig(devEnv({ HTTP_API_PORT: '70000', DATABASE_POOL_MAX: '0' }), { readFile }),
    );
    expect(problems.some((p) => p.startsWith('HTTP_API_PORT'))).toBe(true);
    expect(problems.some((p) => p.startsWith('DATABASE_POOL_MAX'))).toBe(true);
    expect(problems.join()).not.toContain('70000');
  });

  it('refuses missing secrets', () => {
    const problems = problemsOf(() => loadConfig({ APP_ENV: 'development' }, { readFile }));
    expect(problems).toEqual(expect.arrayContaining([expect.stringMatching(/^DATABASE_PASSWORD: missing/)]));
  });

  it('reads only the required secrets when asked', () => {
    const c = loadConfig(
      { APP_ENV: 'development', DATABASE_PASSWORD: 'x' },
      { readFile, requiredSecrets: ['DATABASE_PASSWORD'] },
    );
    expect(c.secrets.VALKEY_PASSWORD).toBe('');
  });

  it('loads a valid production profile from secret files', () => {
    const c = loadConfig(prodEnv(), { readFile });
    expect(c.secrets.DATABASE_PASSWORD).toBe(SECRET_VALUE); // trailing newline removed
    expect(c.DATABASE_SSL).toBe('require');
    expect(c.CLIENT_IP_XFF_POSITION).toBe(1);
  });

  it('refuses plain environment-variable secrets in production', () => {
    const problems = problemsOf(() =>
      loadConfig(prodEnv({ DATABASE_PASSWORD_FILE: '', DATABASE_PASSWORD: SECRET_VALUE }), { readFile }),
    );
    expect(problems.some((p) => p.includes('must come from a protected file'))).toBe(true);
  });

  it('refuses an unreadable or empty secret file', () => {
    expect(problemsOf(() => loadConfig(prodEnv({ DATABASE_PASSWORD_FILE: '/nope' }), { readFile })).join()).toMatch(
      /cannot be read \(ENOENT\)/,
    );
    expect(
      problemsOf(() => loadConfig(prodEnv({ VALKEY_PASSWORD_FILE: '/run/secrets/empty' }), { readFile })).join(),
    ).toMatch(/secret file is empty/);
  });

  it('never puts a secret value in an error', () => {
    const problems = problemsOf(() =>
      loadConfig(prodEnv({ DATABASE_PASSWORD_FILE: '', DATABASE_PASSWORD: SECRET_VALUE, HTTP_API_PORT: 'x' }), {
        readFile,
      }),
    );
    expect(problems.join('\n')).not.toContain(SECRET_VALUE);
  });

  it('refuses insecure transport and the file ledger in production', () => {
    const problems = problemsOf(() =>
      loadConfig(
        prodEnv({
          DATABASE_SSL: 'disable',
          VALKEY_TLS: 'false',
          PUBLIC_ORIGINS: 'http://jingle.example',
          ARIL_LEDGER_PATH: '.data/x',
        }),
        { readFile },
      ),
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^DATABASE_SSL/),
        expect.stringMatching(/^VALKEY_TLS/),
        expect.stringMatching(/^PUBLIC_ORIGINS/),
        expect.stringMatching(/^ARIL_LEDGER_PATH.*OD-42/),
      ]),
    );
  });
});

describe('outbox retention', () => {
  it('defaults to seven days and refuses a period outside one hour to ninety days', () => {
    expect(loadConfig(devEnv(), { readFile }).OUTBOX_RETENTION_S).toBe(604_800);
    for (const value of ['3599', '7776001', '1.5', 'week']) {
      const problems = problemsOf(() => loadConfig(devEnv({ OUTBOX_RETENTION_S: value }), { readFile }));
      expect(problems.join()).toContain('OUTBOX_RETENTION_S');
    }
    expect(loadConfig(devEnv({ OUTBOX_RETENTION_S: '3600' }), { readFile }).OUTBOX_RETENTION_S).toBe(3_600);
  });
});

describe('online-count placeholder guard (AD-22)', () => {
  it('is available in development when enabled', () => {
    const c = loadConfig(devEnv({ DEV_ONLINE_COUNT_PLACEHOLDER: 'true' }), { readFile });
    expect(onlineCountPlaceholder(c)).toBe(DEV_ONLINE_COUNT_PLACEHOLDER_VALUE);
    expect(DEV_ONLINE_COUNT_PLACEHOLDER_VALUE).toBe(100);
  });

  it('is off by default', () => {
    expect(onlineCountPlaceholder(loadConfig(devEnv(), { readFile }))).toBeNull();
  });

  it.each(['production', 'staging', 'test'])('refuses to start in %s with the flag set', (appEnv) => {
    const env =
      appEnv === 'test'
        ? devEnv({ APP_ENV: 'test', DEV_ONLINE_COUNT_PLACEHOLDER: 'true' })
        : prodEnv({ APP_ENV: appEnv, DEV_ONLINE_COUNT_PLACEHOLDER: 'true' });
    const problems = problemsOf(() => loadConfig(env, { readFile }));
    expect(problems.join()).toMatch(
      /DEV_ONLINE_COUNT_PLACEHOLDER: the online-count placeholder may be enabled only in development/,
    );
  });

  it('never yields a placeholder outside development even if called directly', () => {
    expect(onlineCountPlaceholder({ APP_ENV: 'production', DEV_ONLINE_COUNT_PLACEHOLDER: true })).toBeNull();
  });
});

describe('placeholder guard ordering', () => {
  it('reports the placeholder refusal even when other keys are invalid', () => {
    const problems = problemsOf(() =>
      loadConfig({ APP_ENV: 'production', DEV_ONLINE_COUNT_PLACEHOLDER: 'true' }, { readFile }),
    );
    expect(problems[0]).toMatch(/^DEV_ONLINE_COUNT_PLACEHOLDER/);
  });
});

describe('launch call policy (OD-08, OD-30)', () => {
  it('is relay-only in production with TURN over TLS on a host of its own', () => {
    const c = loadConfig(prodEnv(), { readFile });
    expect(c.ICE_RELAY_ONLY).toBe(true);
    expect(loadConfig(devEnv(), { readFile }).ICE_RELAY_ONLY).toBe(false);
  });

  it('refuses direct media in production and staging', () => {
    for (const APP_ENV of ['production', 'staging']) {
      const problems = problemsOf(() => loadConfig(prodEnv({ APP_ENV, ICE_RELAY_ONLY: 'false' }), { readFile }));
      expect(problems).toEqual([expect.stringMatching(/^ICE_RELAY_ONLY/)]);
    }
  });

  it.each([
    ['no TURN at all', ''],
    ['plain TURN', 'turn:turn.jingle.example:3478?transport=udp'],
    ['TLS on another port', 'turns:turn.jingle.example:5349?transport=tcp'],
    ['TLS on the site host', 'turns:jingle.example:443?transport=tcp'],
  ])('refuses %s in production', (_, TURN_URLS) => {
    const problems = problemsOf(() => loadConfig(prodEnv({ TURN_URLS }), { readFile }));
    expect(problems).toEqual([expect.stringMatching(/^TURN_URLS/)]);
  });
});

describe('OD-20 retention periods (Phase 9.2)', () => {
  it('ships the approved defaults for the periods that are configuration: sessions 30 days, outbox 7 days', () => {
    const config = loadConfig(devEnv(), { readFile });
    expect(config.SESSION_RETENTION_S).toBe(30 * 86_400);
    expect(config.OUTBOX_RETENTION_S).toBe(7 * 86_400);
  });
});
