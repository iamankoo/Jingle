#!/usr/bin/env node
/**
 * Runs a command with the local environment loaded (`.env`, or the tracked
 * `.env.example` when there is no `.env`), with relative secret-file paths made
 * absolute. Values already in the environment win. Used by `npm run db:migrate`.
 */
import { spawnSync } from 'node:child_process';
import { loadLocalEnv, repoRoot } from './lib/env.mjs';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error('usage: run-with-env <command> [args...]');
  process.exit(2);
}
const { env } = loadLocalEnv();
const result = spawnSync(command, args, { cwd: repoRoot, env, stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(result.status ?? 1);
