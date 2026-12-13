#!/usr/bin/env node
/**
 * Module-boundary check (Phase 1, task 1.2.2; AD-01, AD-02).
 *
 * Rules, for the backend source tree (default apps/server/src):
 *  1. A module may import another module only if that module is in a LOWER layer.
 *  2. A module may import another module only through its index.ts (no deep import).
 *  3. A module may not import the module registry (modules/index.ts) or a gateway
 *     (roles/, http/): gateways sit above all layers.
 *  4. Layer 0 (infra/, config/, observability/, lib/) may not import any module,
 *     the registry or a gateway.
 *  5. Storage: module code may name in SQL only the tables it owns; layer-0 code
 *     only the infrastructure tables (platform.*). Ownership is modules.json.
 *
 * Exit status 0 when clean, 1 when a violation is found.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LAYER0_DIRS = ['infra', 'config', 'observability', 'lib'];
const GATEWAY_DIRS = ['roles', 'http'];
const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function listSourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listSourceFiles(full));
    else if (/\.(ts|tsx|mts)$/.test(entry) && !/\.d\.ts$/.test(entry)) out.push(full);
  }
  return out;
}

/** Classifies a path relative to the source root. */
function classify(rel) {
  const parts = rel.split(sep);
  if (parts[0] === 'modules') {
    if (parts.length === 2) return { kind: 'module-root', file: parts[1] };
    return { kind: 'module', module: parts[1], isIndex: parts.length === 3 && /^index\.tsx?$/.test(parts[2]) };
  }
  if (LAYER0_DIRS.includes(parts[0])) return { kind: 'layer0' };
  if (GATEWAY_DIRS.includes(parts[0])) return { kind: 'gateway' };
  return { kind: 'other' };
}

function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null; // package import: not a boundary concern
  const base = resolve(dirname(fromFile), spec);
  const candidates = [
    base,
    base.replace(/\.js$/, '.ts'),
    base.replace(/\.js$/, '.tsx'),
    `${base}.ts`,
    join(base, 'index.ts'),
  ];
  return candidates.find((c) => existsSync(c) && statSync(c).isFile()) ?? base.replace(/\.js$/, '.ts');
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

export function checkBoundaries(srcRoot, catalogPath = join(srcRoot, 'modules', 'modules.json')) {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const layerOf = new Map(catalog.modules.map((m) => [m.name, m.layer]));
  const tablesOf = new Map(catalog.modules.map((m) => [m.name, new Set(m.tables)]));
  const infraTables = new Set(catalog.infrastructureTables);
  // Event-type names share the `identity.` spelling of the schema (identity.created); they are not tables.
  const eventTypes = new Set(catalog.eventTypeNames ?? []);
  const tableRe = new RegExp(`\\b(${catalog.schemas.join('|')})\\.([a-z_][a-z0-9_]*)\\b`, 'g');
  const violations = [];

  for (const file of listSourceFiles(srcRoot)) {
    const rel = relative(srcRoot, file);
    const from = classify(rel);
    const source = stripComments(readFileSync(file, 'utf8'));
    if (from.kind === 'module' && !layerOf.has(from.module)) {
      violations.push(`${rel}: module directory "${from.module}" is not in modules.json`);
      continue;
    }

    for (const match of source.matchAll(IMPORT_RE)) {
      const spec = match[1] ?? match[2];
      const target = resolveImport(file, spec);
      if (!target) continue;
      const targetRel = relative(srcRoot, target);
      if (targetRel.startsWith('..')) continue;
      const to = classify(targetRel);
      const where = `${rel}: import '${spec}'`;

      if (from.kind === 'module') {
        if (to.kind === 'module' && to.module !== from.module) {
          const fl = layerOf.get(from.module);
          const tl = layerOf.get(to.module);
          if (tl === undefined) violations.push(`${where} targets unknown module "${to.module}"`);
          else if (tl >= fl)
            violations.push(
              `${where}: layer ${fl} module "${from.module}" may not call layer ${tl} module "${to.module}" (same or higher layer)`,
            );
          else if (!to.isIndex) violations.push(`${where}: deep import into "${to.module}"; use its index.ts`);
        } else if (to.kind === 'module-root' && to.file !== 'module.ts') {
          violations.push(`${where}: modules may not import the module registry`);
        } else if (to.kind === 'gateway') {
          violations.push(`${where}: modules may not import gateways (roles/, http/)`);
        }
      } else if (from.kind === 'layer0') {
        if (to.kind === 'module' || to.kind === 'module-root' || to.kind === 'gateway')
          violations.push(`${where}: layer 0 may not import modules or gateways`);
      }
    }

    if (from.kind === 'module' || from.kind === 'layer0') {
      for (const m of source.matchAll(tableRe)) {
        const table = `${m[1]}.${m[2]}`;
        if (eventTypes.has(table)) continue;
        const allowed = from.kind === 'module' ? tablesOf.get(from.module).has(table) : infraTables.has(table);
        if (!allowed) {
          const owner = from.kind === 'module' ? `module "${from.module}"` : 'layer 0';
          violations.push(`${rel}: ${owner} references storage "${table}" that it does not own`);
        }
      }
    }
  }
  return violations;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const srcRoot = resolve(process.argv[2] ?? join(here, '..', 'apps', 'server', 'src'));
  const violations = checkBoundaries(srcRoot);
  if (violations.length > 0) {
    console.error(`Module-boundary check FAILED (${violations.length}):`);
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  console.log(`Module-boundary check passed (${srcRoot}).`);
}
