import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkBoundaries } from './check-boundaries.mjs';

const realSrc = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'server', 'src');
const catalog = {
  modules: [
    { name: 'low', layer: 1, tables: ['identity.users'] },
    { name: 'mid', layer: 2, tables: ['social.blocked_users'] },
    { name: 'peer', layer: 2, tables: [] },
    { name: 'high', layer: 4, tables: [] },
  ],
  infrastructureTables: ['platform.outbox_events'],
  schemas: ['identity', 'social', 'platform'],
};

let root;
function tree(files) {
  root = mkdtempSync(join(tmpdir(), 'jingle-boundaries-'));
  const all = {
    'modules/modules.json': JSON.stringify(catalog),
    'modules/module.ts': 'export interface ModuleDescriptor {}',
    'modules/index.ts': "export * from './low/index.js';",
    'modules/low/index.ts': "export const low = 1;\nexport * from './impl.js';",
    'modules/low/impl.ts': 'export const impl = 1;',
    'modules/mid/index.ts': 'export const mid = 1;',
    'modules/peer/index.ts': 'export const peer = 1;',
    'modules/high/index.ts': 'export const high = 1;',
    'infra/db.ts': 'export const db = 1;',
    'roles/main.ts': "import '../modules/high/index.js';",
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return checkBoundaries(root);
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe('module-boundary check', () => {
  it('passes on the real backend tree', () => {
    expect(checkBoundaries(realSrc)).toEqual([]);
  });

  it('passes a legal tree: downward imports through index, infra, and gateways importing modules', () => {
    expect(
      tree({
        'modules/mid/a.ts':
          "import { low } from '../low/index.js';\nimport { db } from '../../infra/db.js';\nimport type { ModuleDescriptor } from '../module.js';",
        'modules/high/a.ts': "import { mid } from '../mid/index.js';",
      }),
    ).toEqual([]);
  });

  it('rejects a deliberately illegal upward import', () => {
    const v = tree({ 'modules/low/bad.ts': "import { high } from '../high/index.js';" });
    expect(v).toHaveLength(1);
    expect(v[0]).toMatch(/layer 1 module "low" may not call layer 4 module "high"/);
  });

  it('rejects a same-layer import', () => {
    expect(tree({ 'modules/mid/bad.ts': "export { peer } from '../peer/index.js';" })[0]).toMatch(
      /same or higher layer/,
    );
  });

  it('rejects a deep import into another module', () => {
    expect(tree({ 'modules/mid/bad.ts': "import { impl } from '../low/impl.js';" })[0]).toMatch(
      /deep import into "low"/,
    );
  });

  it('rejects dynamic imports, registry imports and gateway imports from modules', () => {
    const v = tree({
      'modules/mid/a.ts': "const m = await import('../high/index.js');",
      'modules/mid/b.ts': "import '../index.js';",
      'modules/mid/c.ts': "import '../../roles/main.js';",
    });
    expect(v).toHaveLength(3);
  });

  it('rejects layer 0 importing a module', () => {
    expect(tree({ 'infra/bad.ts': "import { low } from '../modules/low/index.js';" })[0]).toMatch(
      /layer 0 may not import/,
    );
  });

  it("rejects reading another module's storage", () => {
    const v = tree({ 'modules/mid/repo.ts': "const q = 'SELECT 1 FROM identity.users WHERE user_id = $1';" });
    expect(v[0]).toMatch(/module "mid" references storage "identity.users"/);
  });

  it('rejects layer 0 naming a module table, but allows infrastructure tables', () => {
    const v = tree({ 'infra/q.ts': "const a = 'platform.outbox_events';\nconst b = 'social.blocked_users';" });
    expect(v).toHaveLength(1);
    expect(v[0]).toMatch(/social\.blocked_users/);
  });

  it('rejects a module directory missing from the catalogue', () => {
    expect(tree({ 'modules/rogue/index.ts': 'export {}' })[0]).toMatch(/not in modules.json/);
  });

  it('ignores table names that appear only in comments', () => {
    expect(tree({ 'modules/mid/doc.ts': '// identity.users is read through low\nexport {};' })).toEqual([]);
  });
});
