/**
 * Loads the local environment for tooling: `.env` when present, otherwise the
 * tracked `.env.example` (which holds no secret values). Relative *_FILE paths
 * and ARIL_LEDGER_PATH are resolved against the repository root, so processes
 * may start from any directory.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

export function loadLocalEnv(base = process.env) {
  const file = existsSync(join(repoRoot, '.env')) ? '.env' : '.env.example';
  const fromFile = parseEnvFile(readFileSync(join(repoRoot, file), 'utf8'));
  const env = { ...fromFile, ...base };
  for (const [key, value] of Object.entries(env)) {
    if ((key.endsWith('_FILE') || key === 'ARIL_LEDGER_PATH') && value && !isAbsolute(value)) {
      env[key] = join(repoRoot, value);
    }
  }
  return { env, source: file };
}

/** Reads a secret through its *_FILE variable. Never logs the value. */
export function readSecret(env, name) {
  const path = env[`${name}_FILE`];
  if (!path) throw new Error(`${name}_FILE is not set`);
  if (!existsSync(path)) throw new Error(`${name}_FILE points to a missing file; run npm run dev:secrets`);
  return readFileSync(path, 'utf8').trim();
}
