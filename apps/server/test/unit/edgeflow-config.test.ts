/**
 * The version-controlled EdgeFlow configuration must carry every mandatory
 * setting of techstack.md §5A (AD-26) and no secret.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
const text = readFileSync(join(repoRoot, 'infra', 'edgeflow', 'config.yaml'), 'utf8');

/** Flattens the simple YAML used here (nested maps, scalars, inline lists) to dotted keys. */
function flatten(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  const stack: { indent: number; key: string }[] = [];
  for (const raw of source.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
    if (line.trim() === '') continue;
    const indent = line.length - line.trimStart().length;
    const match = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line.trim());
    if (!match) throw new Error(`unparsed line: ${raw}`);
    while (stack.length > 0 && (stack.at(-1) as { indent: number }).indent >= indent) stack.pop();
    const key = [...stack.map((s) => s.key), match[1]].join('.');
    if (match[2] === '') stack.push({ indent, key: match[1] as string });
    else out[key] = (match[2] as string).replace(/^"(.*)"$/, '$1');
  }
  return out;
}

const config = flatten(text);

describe('EdgeFlow configuration (techstack.md §5A mandatory settings)', () => {
  it.each([
    ['routing.strategy', 'round_robin'],
    ['proxy.enabled', 'true'],
    ['proxy.connection_counting', 'never'],
    ['reliability.enabled', 'true'],
    ['reliability.retry.retryable_methods', '[GET, HEAD, OPTIONS]'],
    ['reliability.circuit_breaker.enabled', 'true'],
    ['cache.enabled', 'false'],
    ['rate_limit.enabled', 'false'],
    ['redis.enabled', 'false'],
    ['metrics.enabled', 'true'],
    ['admin.token_env', 'EDGEFLOW_ADMIN_TOKEN'],
    ['health_check.enabled', 'true'],
    ['health_check.type', 'http'],
    ['health_check.http_path', '/readyz'],
    ['server.host', '127.0.0.1'],
    ['database.name', 'edgeflow'],
    ['database.user', 'edgeflow'],
    ['database.password_env', 'EDGEFLOW_DB_PASSWORD'],
  ])('%s = %s', (key, value) => {
    expect(config[key]).toBe(value);
  });

  it('uses a separate registry database, never the application database', () => {
    expect(config['database.name']).not.toMatch(/^jingle/);
    expect(config['database.user']).not.toMatch(/^jingle/);
  });

  it('contains no secret value, only environment-variable names', () => {
    for (const [key, value] of Object.entries(config)) {
      if (/password|token|secret/i.test(key)) expect(key, key).toMatch(/_env$/);
      expect(value).not.toMatch(/^[A-Za-z0-9_-]{24,}$/);
    }
  });
});
