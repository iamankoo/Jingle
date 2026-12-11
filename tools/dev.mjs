#!/usr/bin/env node
/**
 * `npm run dev`: one-command local startup (Phase 1, task 1.10). Codespaces only.
 *
 *  1. creates local secrets if missing (dev:secrets);
 *  2. starts PostgreSQL, Valkey and EdgeFlow (Docker Compose) and waits for health;
 *  3. applies migrations as the schema owner;
 *  4. starts the HTTP API, Realtime Gateway and Background Workers (tsx watch);
 *  5. registers the HTTP API instance with EdgeFlow once it is ready.
 * Ctrl+C drains and deregisters the instance, then stops the roles. The
 * containers keep running (`npm run dev:deps:down` stops them).
 * Data starts empty: no seed data exists.
 */
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { loadLocalEnv, repoRoot } from './lib/env.mjs';
import { registryFromEnv } from './edgeflow-registry.mjs';

const INSTANCE_ID = 'api-local-1';

function runStep(label, command, args, env) {
  console.log(`\n> ${label}`);
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    console.error(`step failed: ${label}`);
    process.exit(result.status ?? 1);
  }
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

const { env, source } = loadLocalEnv();
console.log(`environment: ${source}`);

runStep('create local secrets', process.execPath, ['tools/dev-secrets.mjs'], env);
runStep(
  'start PostgreSQL, Valkey, EdgeFlow',
  'docker',
  ['compose', '-f', 'infra/local/docker-compose.yml', 'up', '-d', '--build', '--wait'],
  env,
);
runStep('apply migrations', 'npm', ['run', 'db:migrate'], env); // env already loaded

const tsx = join(repoRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
const roles = ['http-api', 'realtime-gateway', 'workers'].map((role) => {
  const child = spawn(tsx, ['watch', `apps/server/src/roles/${role}/main.ts`], {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  child.on('exit', (code) => console.log(`${role} exited (${code})`));
  return child;
});

const registry = registryFromEnv(env);
try {
  await waitFor(`http://${env.HTTP_API_HOST}:${env.HTTP_API_PORT}/readyz`, 60_000);
  await registry.deregister(INSTANCE_ID);
  await registry.register({ id: INSTANCE_ID, host: env.HTTP_API_HOST, port: env.HTTP_API_PORT });
  console.log(`\nHTTP API registered with EdgeFlow as ${INSTANCE_ID}. Try: curl ${env.EDGEFLOW_URL}/proxy/api/v1/meta`);
} catch (error) {
  console.error(`EdgeFlow registration failed: ${error.message}`);
}

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  console.log('\nstopping: draining and deregistering the HTTP API instance');
  await registry.drain(INSTANCE_ID).catch(() => undefined);
  await registry.deregister(INSTANCE_ID).catch(() => undefined);
  for (const child of roles) child.kill('SIGTERM');
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
