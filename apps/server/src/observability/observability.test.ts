// Phase 9.9: shape of structured logs, label cardinality of every metric, correlation id acceptance.
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { acceptOrCreateCorrelationId, withCorrelation } from './correlation.js';
import { createLogger } from './logger.js';
import { createMetrics } from './metrics.js';

/** The only label names any metric may carry. Every one has a small, fixed set of values; none identifies a person. */
const ALLOWED_LABELS = new Set([
  'role',
  'dependency',
  'method',
  'route',
  'status',
  'outcome',
  'operation',
  'kind',
  'reason',
  'event',
  'error',
  'range',
  'tier',
  'job',
  'path',
  'result',
  'stage',
]);
const FORBIDDEN_FRAGMENTS = [
  'user',
  'aril',
  'email',
  'session',
  'request_id',
  'correlation',
  'ip',
  'address',
  'token',
  'username',
];

describe('metric inventory', () => {
  const metrics = createMetrics('http-api');
  const registry = (
    metrics as unknown as { registry: { getMetricsAsJSON(): Promise<{ name: string; help: string; type: string }[]> } }
  ).registry;

  it('every metric is jingle_-prefixed, documented and unique', async () => {
    const all = await registry.getMetricsAsJSON();
    const own = all.filter((m) => m.name.startsWith('jingle_'));
    expect(own.length).toBeGreaterThan(40);
    expect(new Set(own.map((m) => m.name)).size).toBe(own.length);
    for (const m of own) expect(m.help.length, m.name).toBeGreaterThan(8);
  });

  it('no metric carries a label that could hold a person, an address or a request id', () => {
    const declared = (
      metrics.registry as unknown as { getMetricsAsArray(): { name: string; labelNames?: string[] }[] }
    ).getMetricsAsArray();
    let checked = 0;
    for (const d of declared.filter((m) => m.name.startsWith('jingle_'))) {
      for (const l of d.labelNames ?? []) {
        checked += 1;
        expect(
          FORBIDDEN_FRAGMENTS.some((f) => l.includes(f)),
          `${d.name} label ${l}`,
        ).toBe(false);
        expect(ALLOWED_LABELS.has(l), `${d.name} label ${l} is not in the reviewed allow-list`).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it('the outbox dead-event and blocked-aggregate gauges and the store-reset counter exist, with role as the only label', async () => {
    metrics.storeResets.inc({ role: 'workers' });
    const text = await (metrics as unknown as { registry: { metrics(): Promise<string> } }).registry.metrics();
    for (const n of ['jingle_outbox_dead ', 'jingle_outbox_blocked_events ', 'jingle_outbox_blocked_aggregates '])
      expect(text).toContain(n);
    expect(text).toMatch(/jingle_store_resets_detected_total\{[^}]*role="workers"[^}]*\} 1/);
  });
});

describe('structured log shape', () => {
  function capture() {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _e, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    return { lines, logger: createLogger({ level: 'info', role: 'workers', instanceId: 'i-1' }, stream) };
  }
  it('is one JSON object per line with UTC time, level, role, instance and message', () => {
    const { lines, logger } = capture();
    logger.info({ job: 'purge', outcome: 'ok', durationMs: 12 }, 'job finished');
    const rec = JSON.parse(lines[0] ?? '{}');
    expect(rec.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(rec).toMatchObject({
      level: 30,
      role: 'workers',
      instance: 'i-1',
      msg: 'job finished',
      job: 'purge',
      outcome: 'ok',
    });
  });
  it('carries the correlation id of the surrounding operation without being told', () => {
    const { lines, logger } = capture();
    withCorrelation('corr-12345678', () => logger.warn({ error: 'TimeoutError' }, 'dependency slow'));
    expect(JSON.parse(lines[0] ?? '{}').correlationId).toBe('corr-12345678');
  });
});

describe('correlation id acceptance (client-supplied values are not trusted)', () => {
  it('keeps a well-formed id and replaces anything else', () => {
    expect(acceptOrCreateCorrelationId('abcd1234-ef56')).toBe('abcd1234-ef56');
    for (const bad of [
      '',
      'short',
      'a'.repeat(129),
      'has space in it',
      'new\nline-injection',
      '<script>alert(1)</script>',
      undefined,
      42,
      ['x'],
    ]) {
      const made = acceptOrCreateCorrelationId(bad);
      expect(made).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});

describe('sensitive-log scan of the source', () => {
  it('no logging call in the server source puts a secret, a message body, a signalling payload or an address into a log field', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const root = join(import.meta.dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts') && !path.endsWith('.test.ts')) files.push(path);
      }
    };
    walk(root);
    // `log.info({ ... }, 'msg')`, `logger.warn({ ... })`, `this.log.error({ ... })`: the first-argument object literal on one or more lines.
    const call = /\b(?:log|logger)\.(?:info|warn|error|debug|fatal)\(\s*\{([^}]*)\}/g;
    const forbidden =
      /\b(email|password|passwordHash|token|secret|sdp|candidate|cookie|authorization|text|body|username|ip|remoteAddress|userId|arilId|sessionId)\b\s*[:,}]/;
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(call)) {
        if (forbidden.test(`${match[1]} }`)) offenders.push(`${file}: ${match[0].slice(0, 100)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
