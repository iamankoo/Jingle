/**
 * The STAGING topology as written in infra/staging (Phases.md task 9.1): routing and security rules of the entry proxy, the
 * private-network shape of the Compose file, the EdgeFlow settings, the image definitions, and the rule that the runtime
 * configuration it carries is accepted with production semantics and refused when a secret or a rule is missing.
 * These tests read files only. The live proxy behaviour is checked by `npm run staging:verify-edge`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/config.js';

const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
const raw = (path: string) => readFileSync(join(repoRoot, path), 'utf8');
const lines = (path: string) =>
  raw(path)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

/** The lines inside the block opened by `opening` (a line ending in `{`). */
function block(all: string[], opening: string): string[] {
  const start = all.indexOf(opening);
  expect(start, opening).toBeGreaterThanOrEqual(0);
  let depth = 1;
  for (let i = start + 1; i < all.length; i += 1) {
    if (all[i]?.endsWith('{')) depth += 1;
    if (all[i] === '}') depth -= 1;
    if (depth === 0) return all.slice(start + 1, i);
  }
  throw new Error(`unclosed block ${opening}`);
}

describe('staging entry proxy (infra/staging/Caddyfile)', () => {
  const caddy = lines('infra/staging/Caddyfile');
  const text = caddy.join('\n');
  const site = block(caddy, '{$JINGLE_SITE_ADDRESS:https://staging.jingle.invalid} {');

  it('terminates TLS from certificate files and has no real host name or secret in the file', () => {
    expect(site).toContain(
      'tls {$JINGLE_TLS_CERT:/etc/caddy/tls/origin.pem} {$JINGLE_TLS_KEY:/etc/caddy/tls/origin.key}',
    );
    expect(text).toContain('https://staging.jingle.invalid'); // a name that cannot resolve: the owner must set the real one
    expect(text).not.toMatch(/password|secret|token|BEGIN /i);
    expect(site.some((l) => l.startsWith('Strict-Transport-Security'))).toBe(true);
  });

  it('blocks /services, /metrics, /health and /echo (and EdgeFlow and ops paths) before anything else', () => {
    const matcher = site.find((l) => l.startsWith('@internal path'));
    expect(matcher).toBeDefined();
    for (const path of ['/services', '/metrics', '/health', '/echo', '/proxy', '/api', '/livez', '/readyz']) {
      expect(matcher).toContain(`${path} `);
      expect(matcher).toContain(`${path}/*`);
    }
    const handle = block(site, 'handle @internal {');
    expect(handle).toEqual(['respond "not found" 404']);
    expect(site.indexOf('handle @internal {')).toBeLessThan(site.indexOf('handle /ws {'));
    expect(site.indexOf('handle @internal {')).toBeLessThan(site.indexOf('handle /v1/* {'));
  });

  it('sends the WebSocket straight to the Realtime Gateway and never through EdgeFlow', () => {
    const ws = block(site, 'handle /ws {').join('\n');
    expect(ws).toContain('JINGLE_GATEWAY_UPSTREAMS:realtime-gateway:3001');
    expect(ws).not.toMatch(/edgeflow|8080|proxy\/api/i);
  });

  it('sends the HTTP API, and only it, through EdgeFlow with the /proxy/api rewrite', () => {
    const api = block(site, 'handle /v1/* {').join('\n');
    expect(api).toContain('rewrite * /proxy/api{uri}');
    expect(api).toContain('JINGLE_EDGEFLOW_UPSTREAM:edgeflow:8080');
    expect(caddy.filter((l) => l.startsWith('reverse_proxy'))).toHaveLength(2);
    expect(text).not.toMatch(/3478|turns?:|layer4/); // STUN, TURN and media never pass through here
  });

  it('sets, not appends, the client address and drops other forwarding headers', () => {
    const api = block(site, 'handle /v1/* {');
    const proxy = block(api, api.find((l) => l.startsWith('reverse_proxy')) as string);
    expect(proxy).toEqual(
      expect.arrayContaining([
        'header_up X-Forwarded-For {client_ip}',
        'header_up -Forwarded',
        'header_up -X-Real-IP',
        'header_up -CF-Connecting-IP',
      ]),
    );
  });

  it('trusts forwarding headers only from the configured proxies, by default none that can be remote', () => {
    const servers = block(caddy, 'servers {');
    expect(servers).toContain('trusted_proxies static {$JINGLE_TRUSTED_PROXIES:127.0.0.1/32}');
    expect(servers).toContain('client_ip_headers CF-Connecting-IP');
    expect(text).not.toMatch(/0\.0\.0\.0\/0|::\/0/);
  });

  it('limits requests per source for the API and for WebSocket attempts', () => {
    const global = block(caddy, '{');
    expect(global).toContain('order rate_limit before basicauth');
    for (const [handle, zone] of [
      ['handle /v1/* {', 'zone api_per_source {'],
      ['handle /ws {', 'zone websocket_per_source {'],
    ] as const) {
      const rate = block(block(site, handle), 'rate_limit {');
      const zoneBlock = block(rate, zone);
      expect(zoneBlock).toContain('key {client_ip}');
      expect(zoneBlock.some((l) => /^events \d+$/.test(l))).toBe(true);
      expect(zoneBlock.some((l) => /^window \d+[sm]$/.test(l))).toBe(true);
    }
  });

  it('exposes the admin API only on a unix socket inside the container', () => {
    expect(caddy).toContain('admin unix//tmp/caddy-admin.sock');
    expect(text).not.toMatch(/admin (localhost|:|0\.0\.0\.0)/);
  });
});

describe('staging Compose topology (infra/staging/docker-compose.yml)', () => {
  const compose = raw('infra/staging/docker-compose.yml');
  /** The top-level service blocks, by name. */
  const services = (() => {
    const out = new Map<string, string>();
    const section = compose.slice(compose.indexOf('\nservices:\n'), compose.indexOf('\nnetworks:\n'));
    const parts = section.split(/\n {2}([a-z-]+):\n/);
    for (let i = 1; i < parts.length; i += 2) out.set(parts[i] as string, parts[i + 1] as string);
    return out;
  })();

  it('defines every service of the approved topology', () => {
    expect([...services.keys()].sort()).toEqual(
      [
        'caddy',
        'edgeflow',
        'edgeflow-base',
        'http-api',
        'migrate',
        'postgres',
        'realtime-gateway',
        'register',
        'turn',
        'valkey',
        'workers',
      ].sort(),
    );
  });

  it('publishes ports from the entry proxy only', () => {
    const publishing = [...services.entries()].filter(([, body]) => /^ {4}ports:/m.test(body)).map(([name]) => name);
    expect(publishing).toEqual(['caddy']);
    expect(compose).not.toMatch(/- ["'][^"']*(5432|6379|8080|3000|3001|3010|910\d):/);
  });

  it('keeps the backend network internal and puts only the entry proxy on the public one', () => {
    expect(compose).toMatch(/backend:\n {4}internal: true/);
    expect(services.get('caddy')).toMatch(/networks: \[public, backend\]/);
    for (const name of ['postgres', 'valkey', 'edgeflow', 'http-api', 'realtime-gateway', 'workers', 'migrate']) {
      expect(services.get(name) as string, name).not.toMatch(/networks: \[[^\]]*public/);
    }
    expect(compose).toContain('networks: [backend]'); // the shared hardening block
  });

  it('keeps the Background Workers off the entry proxy and the EdgeFlow registry', () => {
    const caddy = lines('infra/staging/Caddyfile').join('\n');
    expect(caddy).not.toMatch(/workers/);
    expect(services.get('register') as string).toContain('API_INSTANCE_HOST: http-api');
    expect(services.get('register') as string).not.toMatch(/workers|realtime-gateway/);
    expect(raw('infra/staging/register-api.mjs')).not.toMatch(/workers|realtime-gateway/);
  });

  it('runs TURN on the host network behind a profile, as its own service, with TLS and no private relay peers', () => {
    const turn = services.get('turn') as string;
    expect(turn).toContain('profiles: [turn]');
    expect(turn).toContain('network_mode: host');
    expect(turn).toContain('--tls-listening-port=443');
    expect(turn).toContain('--no-udp --no-tcp');
    for (const range of ['10.0.0.0-', '172.16.0.0-', '192.168.0.0-', '169.254.0.0-', '127.0.0.0-']) {
      expect(turn).toContain(`--denied-peer-ip=${range}`);
    }
    expect(turn).not.toMatch(/static-auth-secret="[^$]/); // the secret is read from a file
  });

  it('reads every secret from a file, keeps none in the file and hardens the application containers', () => {
    expect(compose).not.toMatch(/(PASSWORD|SECRET|TOKEN|KEY): [A-Za-z0-9+/=_-]{16,}\s*$/m);
    expect(compose).toMatch(/DATABASE_PASSWORD_FILE: \/run\/secrets\//);
    expect(compose).toMatch(/VALKEY_PASSWORD_FILE: \/run\/secrets\//);
    const hardening = compose.slice(compose.indexOf('x-hardening:'), compose.indexOf('x-server-env:'));
    for (const item of ['read_only: true', 'cap_drop: [ALL]', 'no-new-privileges:true'])
      expect(hardening).toContain(item);
    for (const name of ['http-api', 'realtime-gateway', 'workers', 'migrate']) {
      expect(services.get(name) as string, name).toContain('<<: *server');
    }
  });

  it('starts the runtime only after the schema is applied and the stores are healthy, and checks readiness', () => {
    for (const name of ['http-api', 'realtime-gateway', 'workers']) {
      const body = services.get(name) as string;
      expect(body, name).toContain('service_completed_successfully');
      expect(body, name).toContain('condition: service_healthy');
      expect(body, name).toContain('/readyz');
    }
    expect(services.get('migrate') as string).toContain('migrate-cli.js');
    expect(services.get('postgres') as string).toContain('pg_isready');
    expect(services.get('restart') ?? '').toBe('');
    for (const name of ['http-api', 'edgeflow', 'valkey', 'postgres'])
      expect(`${services.get(name)}${compose}`, name).toContain('unless-stopped');
  });

  it('requires the deployment values instead of defaulting them', () => {
    for (const variable of ['JINGLE_PUBLIC_ORIGIN', 'JINGLE_ADMIN_ORIGIN', 'JINGLE_STUN_URLS', 'JINGLE_TURN_URLS']) {
      expect(compose).toContain(`\${${variable}:?`);
    }
    expect(raw('infra/staging/staging.environment.example')).not.toMatch(/(PASSWORD|SECRET|TOKEN)=/);
  });

  it('pins the data-store images by digest and EdgeFlow to its public commit', () => {
    expect(compose).toMatch(/image: valkey\/valkey@sha256:[0-9a-f]{64}/);
    // PostgreSQL and coturn are built from the official images, pinned by digest, with their packages upgraded (Phase 9.4).
    expect(compose).toContain('dockerfile: Dockerfile.postgres');
    expect(compose).toContain('dockerfile: Dockerfile.turn');
    expect(raw('infra/staging/Dockerfile.postgres')).toMatch(/^FROM postgres@sha256:[0-9a-f]{64}$/m);
    expect(raw('infra/staging/Dockerfile.postgres')).toContain('apk upgrade');
    expect(raw('infra/staging/Dockerfile.turn')).toMatch(/^FROM coturn\/coturn@sha256:[0-9a-f]{64}$/m);
    expect(raw('infra/staging/Dockerfile.turn')).toContain('apk upgrade');
    expect(raw('infra/staging/Dockerfile.turn')).toMatch(/^USER nobody:nogroup$/m);
    // The server runtime is digest-pinned, upgraded, and ships no package manager (npm is not used at run time).
    const server = raw('infra/staging/Dockerfile.server');
    expect(server).toMatch(/^FROM node:24-alpine@sha256:[0-9a-f]{64} AS runtime$/m);
    expect(server).toContain('apk upgrade');
    expect(server).toContain('rm -rf /usr/local/lib/node_modules/npm');
    expect(compose).toContain('EdgeFlow.git#169b4c885787514b56558f54f8cdfb35b87f1933');
    // Phase 9.4: the image that runs is the unmodified build plus the OS security update, nothing else.
    expect(compose).toContain('additional_contexts');
    expect(compose).toContain('service:edgeflow-base');
    const derived = raw('infra/staging/Dockerfile.edgeflow');
    expect(derived).toMatch(/^FROM base$/m);
    expect(derived).toContain('apt-get -y --no-install-recommends upgrade');
    expect(derived).toContain('USER edgeflow:edgeflow');
    expect(derived).not.toMatch(/COPY|ENTRYPOINT|CMD|EXPOSE|HEALTHCHECK/);
  });
});

describe('staging EdgeFlow configuration (infra/staging/edgeflow.config.yaml)', () => {
  const staging = raw('infra/staging/edgeflow.config.yaml');
  const local = raw('infra/edgeflow/config.yaml');
  const setting = (text: string, name: string) => new RegExp(`^ *${name}: *(.+?)(?: +#.*)?$`, 'm').exec(text)?.[1];

  it('carries the same mandatory settings as the local configuration', () => {
    for (const name of ['strategy', 'connection_counting', 'http_path', 'token_env', 'password_env', 'type']) {
      expect(setting(staging, name), name).toBe(setting(local, name));
    }
    expect(staging).toMatch(/cache:\n {2}enabled: false/);
    expect(staging).toMatch(/rate_limit:\n {2}enabled: false/);
    expect(staging).toMatch(/redis:\n {2}enabled: false/);
    expect(staging).toMatch(/circuit_breaker:\n {4}enabled: true/);
    expect(staging).toContain('environment: staging');
    expect(setting(staging, 'http_path')).toBe('/readyz');
  });

  it('reaches PostgreSQL by its private name, listens inside the private network and holds no secret', () => {
    expect(setting(staging, 'host')).toBeDefined();
    expect(staging).toMatch(/database:[\s\S]*?host: postgres/);
    expect(staging).not.toMatch(/password: /);
    expect(staging).not.toMatch(/token: /);
  });
});

describe('staging image definitions', () => {
  it('builds one server image for the three roles, runs as an unprivileged user and bakes in no secret', () => {
    const file = raw('infra/staging/Dockerfile.server');
    expect(file).toMatch(/^USER node$/m);
    expect(file).not.toMatch(/^ENV .*(PASSWORD|SECRET|TOKEN)/im);
    expect(file).not.toMatch(/COPY .*(\.data|secrets|\.env)/);
    expect(file).toContain('npm ci --omit=dev');
    expect(file).toContain('apps/server/migrations');
  });

  it('builds the entry proxy with the rate-limit module and keeps keys and secrets out of the build context', () => {
    const edge = raw('infra/staging/Dockerfile.edge');
    expect(edge).toContain('--with github.com/mholt/caddy-ratelimit@${RATELIMIT_COMMIT}');
    // Pinned: Caddy version, the module to a full commit, and both base images by digest (the builder image pins xcaddy).
    expect(edge).toMatch(/^ARG CADDY_VERSION=v\d+\.\d+\.\d+$/m);
    expect(edge).toMatch(/^ARG RATELIMIT_COMMIT=[0-9a-f]{40}$/m);
    expect(edge).toMatch(/^FROM caddy:\d+\.\d+\.\d+-builder@sha256:[0-9a-f]{64} AS caddy-build$/m);
    expect(edge).toMatch(/^FROM caddy:\d+\.\d+\.\d+-alpine@sha256:[0-9a-f]{64} AS caddy$/m);
    // The build itself fails if the module is missing from the binary.
    expect(edge).toContain("caddy list-modules --versions | grep -E '^http.handlers.rate_limit'");
    const ignore = raw('.dockerignore');
    for (const entry of ['.git', '.data', '**/secrets', '**/*.key', '**/*.pem', '.env'])
      expect(ignore).toContain(entry);
  });
});

describe('staging image vulnerability scan (CI job staging-edge)', () => {
  const ci = raw('.github/workflows/ci.yml');
  const job = ci.slice(ci.indexOf('  staging-edge:'), ci.indexOf('  staging-stack:'));

  it('pins the scanner by version and checksum, and every action in the job by commit', () => {
    expect(job).toMatch(/trivy_0\.\d+\.\d+_Linux-64bit\.tar\.gz/);
    expect(job).toMatch(/[0-9a-f]{64} {2}trivy\.tar\.gz/);
    expect(job).toContain('sha256sum -c -');
    for (const use of job.match(/uses: \S+/g) ?? []) expect(use).toMatch(/@[0-9a-f]{40}$/);
  });

  it('downloads a fresh database and fails loudly when it cannot, scans the whole image, and gates on CRITICAL and HIGH', () => {
    expect(job).toContain('--download-db-only');
    expect(job).toContain('the image was NOT scanned');
    expect(job).toContain('--list-all-pkgs');
    expect(job).toContain('--expect-go-binary usr/bin/caddy');
    expect(job).toContain('github.com/mholt/caddy-ratelimit@');
    expect(job).toContain('--fixture-expect golang.org/x/crypto');
    expect(job).not.toMatch(/--ignore-unfixed|--skip-db-update=false|continue-on-error/);
  });

  it('keeps the machine-readable report as an artifact even when the gate fails', () => {
    const upload = job.slice(job.indexOf('keep the machine-readable scan report'));
    expect(upload).toContain('if: always()');
    expect(upload).toContain('path: scan/');
  });

  it('suppresses nothing without a documented, approved, expiring exception', () => {
    const exceptions = JSON.parse(raw('infra/staging/image-scan-exceptions.json')) as {
      exceptions: Array<Record<string, string>>;
    };
    for (const e of exceptions.exceptions) {
      for (const key of ['id', 'package', 'reason', 'approvedBy', 'expires']) expect(e[key]).toBeTruthy();
      expect(Date.parse(e['expires'] ?? '')).toBeGreaterThan(Date.now());
    }
    expect(raw('infra/staging/Dockerfile.edge')).toContain('RUN apk upgrade --no-cache');
  });

  it('keeps the Caddy features that reach go-jose v3 (CVE-2026-116587 review) switched off', () => {
    // go-jose/v3 is compiled into Caddy only through the built-in ACME server and local CA (caddypki). The dependency review
    // (infra/staging/README.md) rests on the entry proxy never configuring them.
    const caddy = raw('infra/staging/Caddyfile')
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(caddy).not.toMatch(/\bacme_server\b|\bpki\b|\btls\s+internal\b|\bon_demand_tls\b|\bissuer\b|\bacme_ca\b/);
    expect(caddy).toContain('admin unix//tmp/caddy-admin.sock');
  });

  it('keeps the vulnerable fixture out of the staging image and out of the Compose build', () => {
    expect(raw('infra/staging/docker-compose.yml')).not.toContain('fixtures');
    expect(raw('infra/staging/Dockerfile.edge')).not.toContain('fixtures');
    expect(raw('tools/fixtures/vulnerable-go/Dockerfile')).toMatch(/TEST FIXTURE ONLY/);
  });
});

describe('staging runtime configuration semantics', () => {
  /** The `x-server-env` block of the Compose file, with the required deployment values filled in. */
  const compose = raw('infra/staging/docker-compose.yml');
  const block1 = compose.slice(compose.indexOf('x-server-env:'), compose.indexOf('x-server: &server'));
  const deployment: Record<string, string> = {
    JINGLE_PUBLIC_ORIGIN: 'https://staging.example.org',
    JINGLE_ADMIN_ORIGIN: 'https://admin-staging.example.org',
    JINGLE_STUN_URLS: 'stun:turn.example.org:443',
    JINGLE_TURN_URLS: 'turns:turn.example.org:443?transport=tcp',
  };
  const env: NodeJS.ProcessEnv = {};
  for (const line of block1.split('\n').slice(1)) {
    const match = /^ {2}([A-Z0-9_]+): (.*?)(?: +#.*)?$/.exec(line);
    if (!match) continue;
    const value = (match[2] as string)
      .replace(/^'(.*)'$/, '$1')
      .replace(/\$\{([A-Z_]+):\?[^}]*\}/, (_all, name: string) => deployment[name] ?? '');
    env[match[1] as string] = value;
  }
  const files: Record<string, string> = {};
  for (const [key, value] of Object.entries(env))
    if (key.endsWith('_FILE')) files[value as string] = `secret-for-${key}-0123456789abcdef`;
  const readFile = (path: string) => {
    if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return files[path] as string;
  };

  it('is accepted by the application with production semantics when every secret file exists', () => {
    const config = loadConfig(env, { readFile });
    expect(config.APP_ENV).toBe('staging');
    expect(config.DATABASE_SSL).toBe('require');
    expect(config.VALKEY_TLS).toBe(true);
    expect(config.ICE_RELAY_ONLY).toBe(true);
    expect(config.SESSION_COOKIE_SECURE).toBe(true);
    expect(config.DEV_ONLINE_COUNT_PLACEHOLDER).toBe(false); // the placeholder counter is disabled
    expect(config.CLIENT_IP_XFF_POSITION).toBe(1);
  });

  it('refuses to start when a required secret file is missing', () => {
    for (const name of ['DATABASE_PASSWORD_FILE', 'VALKEY_PASSWORD_FILE', 'KEYED_HASH_SECRET_FILE']) {
      const missing = Object.fromEntries(Object.entries(files).filter(([path]) => path !== env[name]));
      expect(
        () => loadConfig(env, { readFile: (p) => (p in missing ? (missing[p] as string) : fail(p)) }),
        name,
      ).toThrow(ConfigError);
    }
  });

  it('refuses a plain secret in the environment, a plaintext store connection and a weakened relay rule', () => {
    const { DATABASE_PASSWORD_FILE: _unused, ...withoutFile } = env;
    expect(() => loadConfig({ ...withoutFile, DATABASE_PASSWORD: 'plain-text-secret-value' }, { readFile })).toThrow(
      /protected file/,
    );
    expect(() => loadConfig({ ...env, DATABASE_SSL: 'disable' }, { readFile })).toThrow(/DATABASE_SSL/);
    expect(() => loadConfig({ ...env, VALKEY_TLS: 'false' }, { readFile })).toThrow(/VALKEY_TLS/);
    expect(() => loadConfig({ ...env, ICE_RELAY_ONLY: 'false' }, { readFile })).toThrow(/ICE_RELAY_ONLY/);
    expect(() => loadConfig({ ...env, DEV_ONLINE_COUNT_PLACEHOLDER: 'true' }, { readFile })).toThrow();
    expect(() => loadConfig({ ...env, ADMIN_ORIGINS: env.PUBLIC_ORIGINS as string }, { readFile })).toThrow(
      /ADMIN_ORIGINS/,
    );
    expect(() => loadConfig({ ...env, TURN_URLS: 'turn:turn.example.org:3478' }, { readFile })).toThrow(/TURN_URLS/);
  });
});

function fail(path: string): never {
  throw Object.assign(new Error(`missing ${path}`), { code: 'ENOENT' });
}
