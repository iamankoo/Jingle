/**
 * A disposable PostgreSQL container for restore targets and drills: labelled `jingle.restore-target=disposable`, bound to
 * loopback on a random port, with the roles of the real provisioning script and SYNTHETIC random passwords. Nothing here
 * can reach any other database.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { repoRoot } from '../lib/env.mjs';

export const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export const postgresImage = () =>
  /image: (postgres@sha256:[0-9a-f]{64})/.exec(
    readFileSync(join(repoRoot, 'infra/local/docker-compose.yml'), 'utf8'),
  )?.[1];

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
      .once('error', reject)
      .listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        server.close(() => resolve(port));
      });
  });
}

export function makeSecrets(dir) {
  mkdirSync(dir, { recursive: true });
  for (const n of [
    'postgres_superuser_password',
    'jingle_owner_password',
    'jingle_app_password',
    'edgeflow_db_password',
  ])
    writeFileSync(join(dir, n), randomBytes(18).toString('hex'), { mode: 0o644 }); // container-readable, synthetic, disposable
  return dir;
}

export async function startDisposablePostgres({ name, secretsDir, label = 'disposable' }) {
  const image = postgresImage();
  if (!image) throw new Error('could not read the PostgreSQL image from infra/local/docker-compose.yml');
  const port = await freePort();
  docker(
    'run',
    '-d',
    '--name',
    name,
    '--label',
    `jingle.restore-target=${label}`,
    '-p',
    `127.0.0.1:${port}:5432`,
    '-e',
    'POSTGRES_PASSWORD_FILE=/run/secrets/postgres_superuser_password',
    '-v',
    `${secretsDir}:/run/secrets:ro`,
    '-v',
    `${join(repoRoot, 'infra/local/postgres-init')}:/docker-entrypoint-initdb.d:ro`,
    image,
  );
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'jingle');
      return { name, port };
    } catch {
      if (Date.now() > deadline) throw new Error(`${name} did not become ready`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
export const removeContainer = (name) => {
  try {
    docker('rm', '-f', '-v', name);
  } catch {
    /* already gone */
  }
};
