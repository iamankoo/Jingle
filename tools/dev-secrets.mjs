#!/usr/bin/env node
/**
 * `npm run dev:secrets`: creates random local secrets in .data/secrets
 * (git-ignored), readable only by the current user. Existing files are kept, so
 * running it again is safe. Never prints a secret value.
 *
 * For local development and Codespaces only. Staging and production secrets are
 * provisioned on the host (techstack.md §9.2), never by this script.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, '.data', 'secrets');
mkdirSync(dir, { recursive: true, mode: 0o700 });

const NAMES = [
  'postgres_superuser_password',
  'jingle_owner_password',
  'jingle_app_password',
  'edgeflow_db_password',
  'edgeflow_admin_token',
  'valkey_app_password',
];

const created = [];
for (const name of NAMES) {
  const path = join(dir, name);
  if (!existsSync(path)) {
    writeFileSync(path, randomBytes(32).toString('base64url'), { mode: 0o600 });
    created.push(name);
  }
  chmodSync(path, 0o600);
}

// Valkey ACL (valkey-design.md §2): default user off; the application user is
// limited to the documented key groups and Pub/Sub channels and denied
// administrative and dangerous commands (FLUSHALL, FLUSHDB, KEYS, CONFIG, DEBUG).
// `test:*` keys exist only in this local ACL, for the integration tests.
// The `healthcheck` user can only PING (container health probe).
const valkeyPassword = readFileSync(join(dir, 'valkey_app_password'), 'utf8');
const acl = [
  'user default off',
  [
    'user jingle_app on',
    `>${valkeyPassword}`,
    'resetkeys',
    '~presence:*',
    '~session:*',
    '~connection:*',
    '~match:*',
    '~call:*',
    '~chat:*',
    '~rate_limit:*',
    '~notification:*',
    '~test:*',
    'resetchannels',
    '&bus:*',
    '-@all',
    '+@read',
    '+@write',
    '+@string',
    '+@hash',
    '+@set',
    '+@sortedset',
    '+@list',
    '+@keyspace',
    '+@pubsub',
    '+@scripting',
    '+@transaction',
    '+@connection',
    '-@admin',
    '-@dangerous',
    '-keys',
    '-flushall',
    '-flushdb',
    '-config',
    '-debug',
    // Re-allowed after -@dangerous: the client's ready check needs INFO.
    '+info',
    '+client|setname',
    '+client|getname',
    '+client|id',
  ].join(' '),
  'user healthcheck on >healthcheck resetkeys resetchannels -@all +ping',
  '',
].join('\n');
writeFileSync(join(dir, 'valkey-users.acl'), acl, { mode: 0o600 });
chmodSync(join(dir, 'valkey-users.acl'), 0o600);

console.log(`secrets directory: ${dir}`);
console.log(created.length ? `created: ${created.join(', ')}` : 'all secrets already existed (kept)');
console.log('valkey-users.acl written');
