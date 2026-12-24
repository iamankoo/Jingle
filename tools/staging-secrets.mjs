#!/usr/bin/env node
/**
 * `npm run staging:secrets`: creates random secrets and internal TLS material for the STAGING topology in
 * infra/staging/secrets (git-ignored, directory mode 0700). Existing files are kept, so running it again is safe. It never
 * prints a secret value.
 *
 * For a staging host the owner controls, with synthetic data only. It is not a production secrets process
 * (techstack.md §9.2: production secrets are provisioned on the host). It needs `openssl` for the internal certificates.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const secretsDir = join(root, 'infra', 'staging', 'secrets');

export const SECRET_FILES = [
  'postgres_superuser_password',
  'jingle_owner_password',
  'jingle_app_password',
  'edgeflow_db_password',
  'edgeflow_admin_token',
  'valkey_app_password',
  'valkey_healthcheck_password',
  'keyed_hash_secret',
  'turn_shared_secret',
  'admin_secret_key',
];

/** The Valkey ACL of the staging topology: the development ACL without the `test:*` keys and with a random health-check password. */
export function valkeyAcl(appPassword, healthPassword) {
  return [
    'user default off',
    [
      'user jingle_app on',
      `>${appPassword}`,
      'resetkeys',
      '~presence:*',
      '~session:*',
      '~connection:*',
      '~match:*',
      '~call:*',
      '~chat:*',
      '~rate_limit:*',
      '~notification:*',
      '~social:*',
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
      '+info',
      '+client|setname',
      '+client|getname',
      '+client|id',
    ].join(' '),
    `user healthcheck on >${healthPassword} resetkeys resetchannels -@all +ping`,
    '',
  ].join('\n');
}

function main() {
  mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
  chmodSync(secretsDir, 0o700);
  // Compose file secrets are bind mounts read by the postgres, valkey and node users, so the files are 0644 and the directory
  // stays 0700 (every other host user is kept out).
  const MODE = 0o644;
  const created = [];
  for (const name of SECRET_FILES) {
    const path = join(secretsDir, name);
    if (!existsSync(path)) {
      writeFileSync(path, randomBytes(32).toString('base64url'), { mode: MODE });
      created.push(name);
    }
    chmodSync(path, MODE);
  }
  const read = (name) => readFileSync(join(secretsDir, name), 'utf8').trim();
  writeFileSync(
    join(secretsDir, 'valkey-users.acl'),
    valkeyAcl(read('valkey_app_password'), read('valkey_healthcheck_password')),
    {
      mode: MODE,
    },
  );

  // Internal certificates: one private CA, and server certificates for postgres and valkey (names as on the private network).
  // The services trust the CA through NODE_EXTRA_CA_CERTS. A different cluster uses different material.
  const openssl = (args) => execFileSync('openssl', args, { cwd: secretsDir, stdio: 'ignore' });
  if (!existsSync(join(secretsDir, 'internal-ca.pem'))) {
    openssl([
      'req',
      '-x509',
      '-newkey',
      'rsa:3072',
      '-nodes',
      '-keyout',
      'internal-ca.key',
      '-out',
      'internal-ca.pem',
      '-days',
      '825',
      '-subj',
      '/CN=jingle-staging-internal-ca',
    ]);
    created.push('internal-ca');
  }
  for (const host of ['postgres', 'valkey']) {
    if (existsSync(join(secretsDir, `${host}-tls.pem`))) continue;
    openssl([
      'req',
      '-newkey',
      'rsa:3072',
      '-nodes',
      '-keyout',
      `${host}-tls.key`,
      '-out',
      `${host}.csr`,
      '-subj',
      `/CN=${host}`,
    ]);
    writeFileSync(join(secretsDir, `${host}.ext`), `subjectAltName=DNS:${host}\nextendedKeyUsage=serverAuth\n`);
    openssl([
      'x509',
      '-req',
      '-in',
      `${host}.csr`,
      '-CA',
      'internal-ca.pem',
      '-CAkey',
      'internal-ca.key',
      '-CAcreateserial',
      '-out',
      `${host}-tls.pem`,
      '-days',
      '825',
      '-extfile',
      `${host}.ext`,
    ]);
    created.push(`${host}-tls`);
  }
  for (const file of [
    'internal-ca.pem',
    'postgres-tls.pem',
    'postgres-tls.key',
    'valkey-tls.pem',
    'valkey-tls.key',
    'internal-ca.key',
  ])
    chmodSync(join(secretsDir, file), MODE);

  console.log(`secrets directory: ${secretsDir}`);
  console.log(created.length ? `created: ${created.join(', ')}` : 'all files already existed (kept)');
  console.log('valkey-users.acl written');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
