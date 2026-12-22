/**
 * `npm run admin:bootstrap -- --file <people.json>` (task 8.6): creates the first staff accounts, once.
 *
 * The file is a list of {"login", "displayName", "role": "super_admin" | "admin", "password"}. It is supplied by the
 * operator, never committed, and should be deleted afterwards. The command prints each account's authenticator link
 * ONCE to the terminal (it is not logged or stored in readable form) and refuses to run while any staff account
 * exists. It needs the server configuration and the ADMIN_SECRET_KEY secret.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { loadConfig } from '../config/config.js';
import { createDurableStore } from '../infra/durable/durable-store.js';
import { createStaffService, ROLES } from '../modules/admin/index.js';
import { createArgon2Hasher } from '../modules/identity-access/index.js';
import { poolSettings } from './runtime.js';

const people = z
  .array(
    z.strictObject({
      login: z.string(),
      displayName: z.string(),
      role: z.enum(ROLES),
      password: z.string(),
      /** Optional default dashboard focus (department codes); never an access limit. */
      departments: z.array(z.string().max(40)).max(10).optional(),
    }),
  )
  .min(1)
  .max(20);

const at = process.argv.indexOf('--file');
const path = at >= 0 ? process.argv[at + 1] : undefined;
if (!path) {
  process.stderr.write('usage: npm run admin:bootstrap -- --file <people.json>\n');
  process.exit(2);
}
const config = loadConfig(process.env, {
  requiredSecrets: ['DATABASE_PASSWORD', 'ADMIN_SECRET_KEY'],
});
if (config.secrets.ADMIN_SECRET_KEY.length < 32) {
  process.stderr.write('ADMIN_SECRET_KEY must be at least 32 characters\n');
  process.exit(2);
}
const parsed = people.safeParse(JSON.parse(readFileSync(path, 'utf8')));
if (!parsed.success) {
  process.stderr.write('the file is not a list of {login, displayName, role, password}\n');
  process.exit(2);
}
const durable = createDurableStore(poolSettings(config, 'jingle-admin-bootstrap'));
try {
  const staff = createStaffService({
    durable,
    // Bootstrap writes no session and reads no counter.
    ephemeral: undefined as never,
    hasher: createArgon2Hasher({
      memoryKiB: config.ARGON2_MEMORY_KIB,
      timeCost: config.ARGON2_TIME_COST,
      parallelism: config.ARGON2_PARALLELISM,
      maxConcurrency: 1,
    }),
    secretKey: config.secrets.ADMIN_SECRET_KEY,
  });
  const made = await staff.bootstrap(parsed.data);
  process.stdout.write("Staff accounts created. Add each link to that person's authenticator app. Shown only once.\n");
  for (const m of made) process.stdout.write(`${m.login} (${m.role}): ${m.otpauth}\n`);
  process.stdout.write('Now delete the input file.\n');
} catch (error) {
  process.stderr.write(
    `bootstrap refused: ${(error as { fields?: unknown }).fields ? JSON.stringify((error as { fields: unknown }).fields) : (error as Error).message}\n`,
  );
  process.exitCode = 1;
} finally {
  await durable.close();
}
