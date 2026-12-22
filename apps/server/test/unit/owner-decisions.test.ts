/**
 * Owner decisions of 2026-12-22 that can be checked without a database: OD-12 (underage findings), OD-29 (the small-group
 * threshold and the counters), OD-11 (nothing links a guest to an address or a device), OD-20 (what the retention
 * migration allows).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { guard, MIN_GROUP } from '../../src/modules/admin/metrics.js';
import { createStats, STAT_NAMES } from '../../src/modules/admin/stats.js';
import { findingAllowed, type Decision } from '../../src/modules/moderation/index.js';
import { createMemoryEphemeral } from '../support/memory-ephemeral.js';

describe('OD-12: an accusation is not a finding', () => {
  const all: Decision[] = [
    'dismiss',
    'escalate',
    'warning',
    'matchmaking_restriction',
    'temporary_suspension',
    'permanent_ban',
  ];
  it('lets a suspension or a ban on a suspected-underage report through only with a credible finding', () => {
    for (const d of ['temporary_suspension', 'permanent_ban'] as const) {
      expect(findingAllowed('suspected_underage', d, undefined)).toBe(false);
      expect(findingAllowed('suspected_underage', d, 'not_established')).toBe(false);
      expect(findingAllowed('suspected_underage', d, 'credible')).toBe(true);
    }
  });
  it('lets every lesser decision through on such a report without one, and never with a credible finding', () => {
    for (const d of all.filter((x) => x !== 'temporary_suspension' && x !== 'permanent_ban')) {
      expect(findingAllowed('suspected_underage', d, undefined), d).toBe(true);
      expect(findingAllowed('suspected_underage', d, 'not_established'), d).toBe(true);
      expect(findingAllowed('suspected_underage', d, 'credible'), d).toBe(false);
    }
  });
  it('refuses a finding on any other category', () => {
    for (const d of all) {
      expect(findingAllowed('harassment_bullying', d, undefined), d).toBe(true);
      expect(findingAllowed('harassment_bullying', d, 'credible'), d).toBe(false);
      expect(findingAllowed('scam', d, 'not_established'), d).toBe(false);
    }
  });
});

describe('OD-29: aggregates and small groups', () => {
  it('withholds one to four people, shows zero and five or more', () => {
    expect(MIN_GROUP).toBe(5);
    expect([0, 1, 4, 5, 6, 100].map(guard)).toEqual([0, null, null, 5, 6, 100]);
  });

  it('counts events and adds totals, per hour, with no key that could hold a person', async () => {
    const eph = createMemoryEphemeral();
    let now = Date.UTC(2026, 11, 22, 10, 30);
    const stats = createStats(eph, () => now);
    stats.count('calls_started');
    stats.count('calls_started');
    stats.add('call_seconds', 120);
    stats.add('call_seconds', 45);
    stats.add('call_seconds', 0); // ignored: not a count of anything
    await new Promise((r) => setTimeout(r, 0));
    now += 3_600_000;
    stats.count('calls_started');
    await new Promise((r) => setTimeout(r, 0));
    const hours = await stats.hourly(2);
    expect(hours.map((h) => h.values.calls_started)).toEqual([2, 1]);
    expect(hours.map((h) => h.values.call_seconds)).toEqual([165, 0]);
    for (const name of STAT_NAMES) expect(name).toMatch(/^[a-z_]+$/);
  });
});

describe('OD-11: nothing links a guest to an address or a device', () => {
  const dir = join(import.meta.dirname, '../../migrations');
  const sql = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n');
  const tableBody = (name: string): string => {
    const start = sql.indexOf(`CREATE TABLE ${name} (`);
    expect(start, name).toBeGreaterThanOrEqual(0);
    return sql.slice(start, sql.indexOf('\n);', start));
  };

  it('has no address, device, agent or fingerprint column in the identity tables', () => {
    for (const table of ['identity.guest_sessions', 'identity.sessions', 'identity.users']) {
      expect(tableBody(table), table).not.toMatch(
        /\b(ip|ip_address|client_ip|remote_addr|user_agent|device|fingerprint)\w*\s/i,
      );
    }
  });

  it('adds no such column to those tables later', () => {
    expect(sql).not.toMatch(
      /ALTER TABLE identity\.(guest_sessions|sessions|users)[^;]*ADD COLUMN\s+\w*(ip|device|fingerprint|agent)/i,
    );
  });
});

describe('OD-20: the retention migration', () => {
  const sql = readFileSync(
    join(import.meta.dirname, '../../migrations/0015_owner_decisions_retention_analytics.sql'),
    'utf8',
  );
  it('gives the application role no direct DELETE on the audit log, sanctions or reports', () => {
    expect(sql).not.toMatch(/GRANT[^;]*DELETE[^;]*(admin_audit_logs|user_sanctions|user_reports|report_reviews)/i);
  });
  it('lets only the two purge functions run, and only for the application role', () => {
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION administration\.purge_expired_audit\(integer\) FROM PUBLIC/);
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION moderation\.purge_expired_moderation\(integer\) TO jingle_application/,
    );
    expect(sql).toMatch(/SECURITY DEFINER SET search_path = pg_catalog, pg_temp/);
  });
  it('keeps the schedule of the policy: two years of audit log, one year after resolution or ending', () => {
    expect(sql).toMatch(/OLD\.occurred_at < now\(\) - interval '2 years'/);
    expect(sql.match(/interval '1 year'/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
