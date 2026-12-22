/**
 * Versioned runtime configuration (task 8.8; postgresql-schema.md §7.4). Each key has a validated shape, one active
 * version, and its history; a rollback is a new version that repeats an old value. A key with no active version uses
 * the values the service was started with.
 */
import { z } from 'zod';
import type { Queryable } from '../../infra/durable/durable-store.js';
import { writeOutboxEvent } from '../../infra/outbox/outbox-writer.js';
import type { Permission } from './permissions.js';

const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const CONFIG_SCHEMAS = {
  matching: z
    .strictObject({
      keywordWeight: int(1, 100_000),
      genderMax: int(0, 10_000),
      languageMax: int(0, 10_000),
      geographyMax: int(0, 10_000),
      waitMax: int(0, 10_000),
      rematchCooldownSeconds: int(1, 86_400),
    })
    .refine((v) => v.genderMax + v.languageMax + v.geographyMax + v.waitMax < v.keywordWeight, {
      message: 'one shared keyword must outrank the other four weights together',
    }),
  /** The finalized product values: a change is a product decision. */
  product: z.strictObject({ relaxAfterSeconds: int(5, 600), genderMajorShare: z.number().min(0.5).max(0.9) }),
  limits: z
    .strictObject({
      chatMessagesPerWindow: int(1, 15),
      requestsPerSenderPerHour: int(1, 1_000),
      requestsPerPairPerHour: int(1, 100),
      reportsPer10Min: int(1, 100),
      reportsPerDay: int(1, 1_000),
    })
    .refine((v) => v.requestsPerPairPerHour <= v.requestsPerSenderPerHour, {
      message: 'the per-pair limit cannot exceed the per-sender limit',
    }),
  features: z.strictObject({ connectionRequests: z.boolean() }),
  safety: z.strictObject({ matchmakingPaused: z.boolean() }),
  keywords: z.strictObject({ blocked: z.array(z.string().min(1).max(60)).max(500) }),
  announcement: z.strictObject({ active: z.boolean(), message: z.string().max(300) }),
} as const;

export type ConfigKey = keyof typeof CONFIG_SCHEMAS;
export type ConfigValue<K extends ConfigKey> = z.infer<(typeof CONFIG_SCHEMAS)[K]>;
export type ConfigValues = { [K in ConfigKey]: ConfigValue<K> };
export const CONFIG_KEYS = Object.keys(CONFIG_SCHEMAS) as ConfigKey[];
export const isConfigKey = (value: string): value is ConfigKey => (CONFIG_KEYS as string[]).includes(value);

export const CONFIG_PERMISSION: Readonly<Record<ConfigKey, Permission>> = {
  matching: 'config.update',
  features: 'config.update',
  product: 'config.update_safety',
  limits: 'config.update_safety',
  safety: 'safety.emergency',
  keywords: 'safety.keywords',
  announcement: 'announcements.send',
};

export class ConfigValidationError extends Error {
  override readonly name = 'ConfigValidationError';
  constructor(readonly code: 'invalid' | 'conflict' | 'not_found') {
    super(code);
  }
}

/** The active value of every key that has one and still passes validation. */
export async function readActiveConfig(
  db: Queryable,
): Promise<{ readonly values: Partial<ConfigValues>; readonly versions: Partial<Record<ConfigKey, number>> }> {
  const rows = (
    await db.query<{ config_key: string; version: number; value: unknown }>(
      'SELECT config_key, version, value FROM administration.configuration_versions WHERE is_active',
    )
  ).rows;
  const values: Partial<Record<ConfigKey, unknown>> = {};
  const versions: Partial<Record<ConfigKey, number>> = {};
  for (const r of rows) {
    if (!isConfigKey(r.config_key)) continue;
    const parsed = CONFIG_SCHEMAS[r.config_key].safeParse(r.value);
    if (!parsed.success) continue; // never apply an invalid value
    values[r.config_key] = parsed.data;
    versions[r.config_key] = r.version;
  }
  return { values: values as Partial<ConfigValues>, versions };
}

export async function configHistory(db: Queryable, key: ConfigKey) {
  const rows = (
    await db.query<{
      version: number;
      value: unknown;
      is_active: boolean;
      created_at: Date;
      login_name: string | null;
    }>(
      `SELECT c.version, c.value, c.is_active, c.created_at, a.login_name
         FROM administration.configuration_versions c
         LEFT JOIN administration.admin_users a ON a.admin_id = c.created_by_admin_id
        WHERE c.config_key = $1 ORDER BY c.version DESC LIMIT 50`,
      [key],
    )
  ).rows;
  return rows.map((r) => ({
    version: r.version,
    value: r.value,
    active: r.is_active,
    at: r.created_at,
    by: r.login_name,
  }));
}

export async function versionValue(db: Queryable, key: ConfigKey, version: number): Promise<unknown> {
  const row = (
    await db.query<{ value: unknown }>(
      'SELECT value FROM administration.configuration_versions WHERE config_key = $1 AND version = $2',
      [key, version],
    )
  ).rows[0];
  if (!row) throw new ConfigValidationError('not_found');
  return row.value;
}

/**
 * Validates and activates a new version on the caller's transaction. `expectedVersion` is the version the staff member
 * was looking at (0 when none), so two concurrent edits cannot overwrite each other.
 */
export async function writeConfigIn(
  tx: Queryable,
  input: { key: ConfigKey; value: unknown; expectedVersion: number; adminId: number },
): Promise<{ readonly version: number; readonly before: unknown; readonly after: unknown }> {
  const parsed = CONFIG_SCHEMAS[input.key].safeParse(input.value);
  if (!parsed.success) throw new ConfigValidationError('invalid');
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`config:${input.key}`]);
  const current = (
    await tx.query<{ version: number; value: unknown }>(
      'SELECT version, value FROM administration.configuration_versions WHERE config_key = $1 AND is_active',
      [input.key],
    )
  ).rows[0];
  if ((current?.version ?? 0) !== input.expectedVersion) throw new ConfigValidationError('conflict');
  const version = input.expectedVersion + 1;
  await tx.query(
    'UPDATE administration.configuration_versions SET is_active = false WHERE config_key = $1 AND is_active',
    [input.key],
  );
  await tx.query(
    `INSERT INTO administration.configuration_versions (config_key, version, value, is_active, created_by_admin_id)
     VALUES ($1, $2, $3::jsonb, true, $4)`,
    [input.key, version, JSON.stringify(parsed.data), input.adminId],
  );
  await writeOutboxEvent(tx, {
    aggregateType: 'config',
    aggregateId: input.key,
    eventType: 'config.changed',
    payload: { config_key: input.key, row_version: version },
  });
  return { version, before: current?.value ?? null, after: parsed.data };
}
