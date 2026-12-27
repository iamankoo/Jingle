#!/usr/bin/env node
/**
 * Gate and report for a Trivy JSON image scan (Phase 9.1, staging entry proxy).
 *
 *   node tools/check-image-scan.mjs <trivy-report.json> --db <trivy-db-metadata.json> [options]
 *     --max-db-age-days N       fail when the vulnerability database is older than N days (default 3)
 *     --exceptions <file>       documented exceptions (default infra/staging/image-scan-exceptions.json)
 *     --expect-go-binary PATH   fail unless the scan covered this Go binary (for example usr/bin/caddy)
 *     --expect-package NAME@VER fail unless that Go module (name and version prefix) was found inside the binary (repeatable)
 *     --expect-os               fail unless operating-system packages were scanned
 *     --fixture-expect PKG      test-fixture mode: exit 0 only when a CRITICAL or HIGH finding exists in module/package PKG
 *     --summary <file>          write a Markdown summary (for the job summary)
 *
 * Exit 1 when the scan is not usable (stale or missing database, expected coverage missing) or when any CRITICAL or HIGH
 * finding remains that is not covered by a valid, unexpired exception. Fixable and unfixed findings are counted separately.
 * Nothing is suppressed silently: every exception is printed with its justification.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const report = args.find((a) => !a.startsWith('--'));
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const fail = (message) => {
  console.error(`SCAN GATE FAILED: ${message}`);
  process.exit(1);
};
if (!report || !opt('--db')) fail('usage: check-image-scan.mjs <report.json> --db <metadata.json> [options]');

const data = JSON.parse(readFileSync(report, 'utf8'));
const db = JSON.parse(readFileSync(opt('--db'), 'utf8'));
const lines = [];
const out = (line = '') => {
  lines.push(line);
  console.log(line);
};

// 1. A fresh database is mandatory.
const updated = new Date(db.UpdatedAt);
if (Number.isNaN(updated.getTime())) fail('the vulnerability database metadata has no UpdatedAt');
const maxAge = Number(opt('--max-db-age-days') ?? 3);
const ageDays = (Date.now() - updated.getTime()) / 86_400_000;
if (ageDays > maxAge) fail(`the vulnerability database is ${ageDays.toFixed(1)} days old (limit ${maxAge})`);

const results = data.Results ?? [];
const image = data.Metadata?.ImageID ?? data.ArtifactName ?? 'unknown';
out(`## Image scan: ${data.ArtifactName ?? 'image'}`);
out(`- Image id: \`${image}\``);
out(
  `- Operating system: ${data.Metadata?.OS ? `${data.Metadata.OS.Family} ${data.Metadata.OS.Name}` : 'not detected'}`,
);
out(`- Vulnerability database: updated ${db.UpdatedAt} (${ageDays.toFixed(1)} days ago), version ${db.Version}`);

// 2. Coverage: verify, do not assume.
const gaps = [];
const os = results.filter((r) => r.Class === 'os-pkgs');
const osPackages = os.flatMap((r) => r.Packages ?? []);
out(`- Operating-system packages scanned: ${osPackages.length}`);
if (args.includes('--expect-os') && osPackages.length === 0) gaps.push('no operating-system packages were scanned');
const goBinaries = results.filter((r) => r.Type === 'gobinary');
for (const r of goBinaries) out(`- Go binary scanned: \`${r.Target}\` (${(r.Packages ?? []).length} modules)`);
const wantBinary = opt('--expect-go-binary');
if (wantBinary) {
  const binary = goBinaries.find((r) => r.Target === wantBinary);
  if (!binary) gaps.push(`the Go binary ${wantBinary} was not scanned`);
  else
    for (const want of all('--expect-package')) {
      const at = want.lastIndexOf('@');
      const [name, version] = [want.slice(0, at), want.slice(at + 1)];
      const found = (binary.Packages ?? []).find((p) => p.Name === name && String(p.Version).startsWith(version));
      out(`- Coverage ${name}@${version}: ${found ? `found (${found.Version})` : 'NOT FOUND'}`);
      if (!found) gaps.push(`${name}@${version} was not found in ${wantBinary}`);
    }
}
if (gaps.length) fail(`scanner coverage gap: ${gaps.join('; ')}`);

// 3. Findings.
const exceptionsFile = opt('--exceptions') ?? join(root, 'infra', 'staging', 'image-scan-exceptions.json');
let exceptions = [];
try {
  exceptions = JSON.parse(readFileSync(exceptionsFile, 'utf8')).exceptions ?? [];
} catch {
  if (opt('--exceptions')) fail(`cannot read the exceptions file ${exceptionsFile}`);
}
for (const e of exceptions) {
  if (!e.id || !e.package || !e.reason || !e.approvedBy || !e.expires || Number.isNaN(Date.parse(e.expires)))
    fail(`an exception needs id, package, reason, approvedBy and expires: ${JSON.stringify(e)}`);
  if (Date.parse(e.expires) < Date.now()) fail(`the exception for ${e.id} expired on ${e.expires}`);
}
// An exception covers one finding (id and package) and, when it names images, only in those images (Phase 9.4: an exception
// for the entry proxy must not excuse the same package in another component).
const artifact = data.ArtifactName ?? '';
const accepted = (v) =>
  exceptions.find(
    (e) =>
      e.id === v.VulnerabilityID &&
      e.package === v.PkgName &&
      (!Array.isArray(e.images) || e.images.includes(artifact)),
  );

const counts = {};
const blocking = [];
const excepted = [];
for (const r of results)
  for (const v of r.Vulnerabilities ?? []) {
    const fixable = Boolean(v.FixedVersion);
    const key = `${v.Severity}/${fixable ? 'fixable' : 'unfixed'}`;
    counts[key] = (counts[key] ?? 0) + 1;
    if (v.Severity !== 'CRITICAL' && v.Severity !== 'HIGH') continue;
    const row = { ...v, target: r.Target, fixable };
    (accepted(v) ? excepted : blocking).push(row);
  }
out('');
out('| Severity | Fixable | Unfixed |');
out('|---|---|---|');
for (const s of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'])
  out(`| ${s} | ${counts[`${s}/fixable`] ?? 0} | ${counts[`${s}/unfixed`] ?? 0} |`);
const list = (title, rows) => {
  if (!rows.length) return;
  out('');
  out(`### ${title}`);
  for (const v of rows)
    out(
      `- ${v.Severity} ${v.VulnerabilityID} in ${v.PkgName} ${v.InstalledVersion} (${v.target}); ${v.fixable ? `fixed in ${v.FixedVersion}` : 'no fix available yet'}`,
    );
};
list('Accepted by a documented exception', excepted);
for (const e of exceptions)
  out(`  - ${e.id} ${e.package}: ${e.reason} (approved by ${e.approvedBy}, expires ${e.expires})`);
list('Unresolved CRITICAL and HIGH findings (these fail the gate)', blocking);
const wantFixture = opt('--fixture-expect');
if (wantFixture) {
  const hit = blocking.filter((v) => v.PkgName === wantFixture);
  out('');
  out(
    `Fixture check: ${hit.length} CRITICAL/HIGH finding(s) in ${wantFixture}${hit.length ? ` (for example ${hit[0].VulnerabilityID})` : ''}`,
  );
  process.exit(hit.length ? 0 : 1);
}
if (opt('--summary')) writeFileSync(opt('--summary'), `${lines.join('\n')}\n`);
if (blocking.length) fail(`${blocking.length} unresolved CRITICAL or HIGH finding(s)`);
out('');
out('Gate passed: no unresolved CRITICAL or HIGH finding.');
