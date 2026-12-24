/**
 * One-shot: registers the HTTP API instance with EdgeFlow's registry (the only registered service is `api`; Background
 * Workers and the Realtime Gateway are never registered, AD-26). Idempotent. The admin token comes from
 * EDGEFLOW_ADMIN_TOKEN_FILE and is never printed. Runs inside the private network (docker compose `register` service).
 */
import { readFileSync } from 'node:fs';
import { createRegistryClient } from '../../tools/edgeflow-registry.mjs';

const baseUrl = process.env.EDGEFLOW_URL ?? 'http://edgeflow:8080';
const token = readFileSync(process.env.EDGEFLOW_ADMIN_TOKEN_FILE ?? '/run/secrets/edgeflow_admin_token', 'utf8').trim();
const id = process.env.API_INSTANCE_ID ?? 'api-1';
const host = process.env.API_INSTANCE_HOST ?? 'http-api';
const port = Number(process.env.API_INSTANCE_PORT ?? 3000);

const client = createRegistryClient({ baseUrl, token });
let lastError;
for (let attempt = 0; attempt < 30; attempt += 1) {
  try {
    const existing = await client.list();
    if (existing.some((instance) => instance.instance_id === id || instance.id === id)) {
      console.log(`instance ${id} already registered`);
    } else {
      await client.register({ id, host, port });
      console.log(`registered ${id} at ${host}:${port}`);
    }
    process.exit(0);
  } catch (error) {
    lastError = error;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
console.error(`registration failed: ${lastError?.message ?? 'unknown error'}`);
process.exit(1);
