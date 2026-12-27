/**
 * Phase 9.4: the image-scan gate is tested as a program, with synthetic scan reports and exception files, so that the
 * exception's expiry, its exact scope and the strictness of the gate are proven and do not depend on today's scan results.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..', '..', '..', '..');
const gate = join(root, 'tools', 'check-image-scan.mjs');
const dir = mkdtempSync(join(tmpdir(), 'scan-gate-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const day = 86_400_000;
const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString().slice(0, 10);
const freshDb = () => ({ Version: 2, UpdatedAt: new Date(Date.now() - day).toISOString() });
let counter = 0;
const write = (value: unknown): string => {
  const file = join(dir, `f${++counter}.json`);
  writeFileSync(file, JSON.stringify(value));
  return file;
};
const finding = (id: string, pkg: string, severity = 'HIGH', fixed?: string) => ({
  VulnerabilityID: id,
  PkgName: pkg,
  InstalledVersion: '1.0.0',
  Severity: severity,
  ...(fixed ? { FixedVersion: fixed } : {}),
});
const report = (image: string, vulns: unknown[]) => ({
  ArtifactName: image,
  Metadata: { OS: { Family: 'alpine', Name: '3.25' } },
  Results: [{ Target: image, Class: 'os-pkgs', Packages: [{ Name: 'a' }], Vulnerabilities: vulns }],
});
const exception = (over: Record<string, unknown> = {}) => ({
  exceptions: [
    {
      id: 'CVE-X-1',
      package: 'github.com/go-jose/go-jose/v3',
      reason: 'test',
      approvedBy: 'test owner',
      expires: isoDay(10),
      images: ['jingle-staging/caddy:test'],
      ...over,
    },
  ],
});
const run = (scan: unknown, exceptions: unknown, extra: string[] = [], db: unknown = freshDb()): number => {
  try {
    execFileSync(
      process.execPath,
      [gate, write(scan), '--db', write(db), '--exceptions', write(exceptions), '--expect-os', ...extra],
      { stdio: 'pipe' },
    );
    return 0;
  } catch (error) {
    return (error as { status: number }).status;
  }
};
const jose = finding('CVE-X-1', 'github.com/go-jose/go-jose/v3');

describe('image scan gate (tools/check-image-scan.mjs)', () => {
  it('passes a clean image and fails any unexcepted HIGH or CRITICAL finding, fixable or not', () => {
    expect(run(report('img:1', []), { exceptions: [] })).toBe(0);
    expect(run(report('img:1', [finding('CVE-A', 'openssl', 'HIGH', '3.0.1')]), { exceptions: [] })).toBe(1);
    expect(run(report('img:1', [finding('CVE-A', 'openssl', 'CRITICAL')]), { exceptions: [] })).toBe(1);
    expect(run(report('img:1', [finding('CVE-A', 'openssl', 'MEDIUM')]), { exceptions: [] })).toBe(0);
  });

  it('accepts exactly the excepted finding in the named image while the exception has not expired', () => {
    expect(run(report('jingle-staging/caddy:test', [jose]), exception())).toBe(0);
  });

  it('fails once the exception has expired, even when the finding is otherwise identical', () => {
    expect(run(report('jingle-staging/caddy:test', [jose]), exception({ expires: isoDay(-1) }))).toBe(1);
  });

  it('does not extend to another image, another package or another vulnerability', () => {
    expect(run(report('jingle-staging/server:local', [jose]), exception())).toBe(1); // another image
    expect(run(report('jingle-staging/caddy:test', [finding('CVE-X-1', 'other/pkg')]), exception())).toBe(1);
    expect(
      run(report('jingle-staging/caddy:test', [finding('CVE-X-2', 'github.com/go-jose/go-jose/v3')]), exception()),
    ).toBe(1);
    expect(
      run(report('jingle-staging/caddy:test', [jose, finding('CVE-B', 'openssl', 'HIGH', '9')]), exception()),
    ).toBe(1);
  });

  it('refuses an incomplete exception, a stale vulnerability database and a scan that covered no operating-system package', () => {
    expect(run(report('jingle-staging/caddy:test', []), exception({ approvedBy: '' }))).toBe(1);
    expect(
      run(report('img:1', []), { exceptions: [] }, [], {
        ...freshDb(),
        UpdatedAt: new Date(Date.now() - 10 * day).toISOString(),
      }),
    ).toBe(1);
    const noOs = { ArtifactName: 'img:1', Results: [] };
    expect(run(noOs, { exceptions: [] })).toBe(1);
  });
});

describe('the recorded exception (infra/staging/image-scan-exceptions.json)', () => {
  const file = JSON.parse(readFileSync(join(root, 'infra', 'staging', 'image-scan-exceptions.json'), 'utf8')) as {
    exceptions: { id: string; package: string; approvedBy: string; expires: string; images?: string[] }[];
  };

  it('is the single approved go-jose/v3 exception, expires on 2027-01-25 and is limited to the entry proxy images', () => {
    expect(file.exceptions).toHaveLength(1);
    const [e] = file.exceptions;
    expect(e?.id).toBe('CVE-2026-116587');
    expect(e?.package).toBe('github.com/go-jose/go-jose/v3');
    expect(e?.expires).toBe('2027-01-25');
    expect(e?.approvedBy).toContain('PR #9');
    expect(e?.images).toEqual(['jingle-staging/caddy:test', 'jingle-staging/edge:local']);
  });
});
