/** Phase 9.6: readiness reflects dependency state, never hangs on a black-holed dependency, and records outages in metrics. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMetrics } from '../observability/metrics.js';
import { READINESS_CHECK_TIMEOUT_MS, Readiness } from './runtime.js';

type Ping = () => Promise<void>;
const deps = (pg: Ping, vk: Ping) =>
  ({ durable: { ping: pg }, ephemeral: { ping: vk }, metrics: createMetrics('http-api') }) as never;

afterEach(() => vi.useRealTimers());

describe('Readiness', () => {
  it('is ready when both dependencies answer and not ready when either fails, naming only the dependency', async () => {
    const ok: Ping = async () => undefined;
    const bad: Ping = async () => {
      throw new Error('secret-looking detail must not leak');
    };
    expect((await new Readiness('http-api', deps(ok, ok)).report()).status).toBe('ready');
    const down = await new Readiness('http-api', deps(bad, ok)).report();
    expect(down.status).toBe('not_ready');
    expect(down.checks.find((c) => c.name === 'postgresql')?.ok).toBe(false);
    expect(JSON.stringify(down)).not.toContain('secret-looking');
  });

  it('answers within the probe timeout when a dependency never answers (a black-holed connection)', async () => {
    vi.useFakeTimers();
    const never: Ping = () => new Promise(() => undefined);
    const ok: Ping = async () => undefined;
    const pending = new Readiness('workers', deps(never, ok)).report();
    await vi.advanceTimersByTimeAsync(READINESS_CHECK_TIMEOUT_MS + 10);
    const report = await pending;
    expect(report.status).toBe('not_ready');
    expect(report.checks.find((c) => c.name === 'postgresql')).toMatchObject({ ok: false, error: 'ProbeTimeout' });
  });

  it('is draining once draining starts, whatever the dependencies say', async () => {
    const ok: Ping = async () => undefined;
    const r = new Readiness('http-api', deps(ok, ok));
    r.startDraining();
    expect((await r.report()).status).toBe('draining');
  });

  it('records availability, recovery and outage duration per dependency (labels: dependency name only)', async () => {
    let fail = true;
    const metrics = createMetrics('http-api');
    const readiness = new Readiness('http-api', {
      durable: {
        ping: async () => {
          if (fail) throw new Error('down');
        },
      },
      ephemeral: { ping: async () => undefined },
      metrics,
    } as never);
    await readiness.report();
    fail = false;
    await readiness.report();
    const text = await metrics.registry.metrics();
    expect(text).toMatch(/jingle_dependency_up\{[^}]*dependency="postgresql"[^}]*\} 1/);
    expect(text).toMatch(/jingle_dependency_recoveries_total\{[^}]*dependency="postgresql"[^}]*\} 1/);
    expect(text).toMatch(/jingle_dependency_outage_seconds_count\{[^}]*dependency="postgresql"[^}]*\} 1/);
    expect(text).not.toMatch(/dependency="[^"]*(@|ARIL|session)/i);
  });
});
