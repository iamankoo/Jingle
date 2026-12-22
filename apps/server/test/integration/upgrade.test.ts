/** A database as Phases 1 to 7 left it (migrations 0001 to 0013, with data) upgrades to Phase 8 without losing it. */
import { describe, expect, it } from 'vitest';
import { migrate, readMigrations } from '../../src/infra/durable/migrate.js';
import { migrationsDir, ownerStore, resetDatabase } from './helpers.js';

describe('upgrade from the Phase 7 schema', () => {
  it('applies only the new migrations and keeps existing identities and sanctions', async () => {
    const all = readMigrations(migrationsDir);
    const owner = ownerStore();
    try {
      await owner.query(
        'DROP SCHEMA IF EXISTS identity, profiles, social, matching, moderation, administration, platform, jingle_migrations CASCADE',
      );
      await migrate(
        owner,
        all.filter((m) => m.version <= 13),
      );
      await owner.query('UPDATE identity.aril_allocation_ceiling SET committed_ceiling = 1000');
      const user = await owner.query<{ user_id: string }>(
        `INSERT INTO identity.users (aril_id, identity_kind) VALUES ('ARIL00000011', 'guest') RETURNING user_id::text`,
      );
      const userId = user.rows[0]?.user_id;
      await owner.query(
        `INSERT INTO moderation.user_sanctions (user_id, sanction_type, reason_code, issued_by_kind)
         VALUES ($1, 'permanent_ban', 'before_upgrade', 'system')`,
        [userId],
      );

      const upgraded = await migrate(owner, all);
      expect(upgraded.applied).toEqual(all.filter((m) => m.version > 13).map((m) => m.version));

      const kept = await owner.query<{ reason_code: string }>(
        'SELECT reason_code FROM moderation.user_sanctions WHERE user_id = $1',
        [userId],
      );
      expect(kept.rows).toEqual([{ reason_code: 'before_upgrade' }]);
    } finally {
      await owner.close();
      await resetDatabase();
    }
  });
});
