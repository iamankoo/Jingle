/**
 * The upgrade path to migration 0016 (OD-18 departments, OD-19 reporter anonymity): a database that already holds
 * migrations 1 to 15 and real report data upgrades without loss, and the new constraints hold.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { migrate, readMigrations } from '../../src/infra/durable/migrate.js';
import { migrationsDir, ownerStore, resetDatabase } from './helpers.js';

afterAll(resetDatabase); // leave the full schema for the next file

describe('upgrade from migration 0015 to 0016', () => {
  it('keeps existing reports and their reporters, adds the new objects, and enforces the new constraints', async () => {
    const owner = ownerStore();
    try {
      await owner.query(
        'DROP SCHEMA IF EXISTS identity, profiles, social, matching, moderation, administration, platform, jingle_migrations CASCADE',
      );
      const all = readMigrations(migrationsDir);
      const first = await migrate(
        owner,
        all.filter((m) => m.version <= 15),
      );
      expect(first.applied.at(-1)).toBe(15);

      await owner.query('UPDATE identity.aril_allocation_ceiling SET committed_ceiling = 1000 WHERE ceiling_id = 1');
      // Two guests and a report between them, written the way version 15 wrote it.
      await owner.query(
        `INSERT INTO identity.users (user_id, aril_id, identity_kind) VALUES
           (11, 'ARIL00000011', 'guest'), (12, 'ARIL00000012', 'guest')`,
      );
      await owner.query(
        `INSERT INTO moderation.user_reports (reporter_user_id, reported_user_id, category, priority)
         VALUES (11, 12, 'scam', 1)`,
      );

      const second = await migrate(owner, all);
      expect(second.applied).toEqual([16]);

      const kept = await owner.query<{ reporter_user_id: string; reporter_anonymized_at: Date | null }>(
        'SELECT reporter_user_id::text, reporter_anonymized_at FROM moderation.user_reports',
      );
      expect(kept.rows).toEqual([{ reporter_user_id: '11', reporter_anonymized_at: null }]);

      // A NULL reporter needs the marker, and the marker needs a NULL reporter.
      await expect(owner.query('UPDATE moderation.user_reports SET reporter_user_id = NULL')).rejects.toThrow();
      await expect(owner.query('UPDATE moderation.user_reports SET reporter_anonymized_at = now()')).rejects.toThrow();
      await owner.query('UPDATE moderation.user_reports SET reporter_user_id = NULL, reporter_anonymized_at = now()');

      // The ten departments, a unique code, a checked code, and foreign keys on the membership table.
      const codes = (await owner.query<{ code: string }>('SELECT code FROM administration.departments ORDER BY code'))
        .rows;
      expect(codes.map((r) => r.code)).toEqual([
        'ai',
        'backend',
        'business-development',
        'full-stack',
        'hr',
        'planning',
        'social-media',
        'support',
        'system-design',
        'web-design',
      ]);
      await expect(
        owner.query("INSERT INTO administration.departments (code, name) VALUES ('ai', 'Again')"),
      ).rejects.toThrow();
      await expect(
        owner.query("INSERT INTO administration.departments (code, name) VALUES ('Bad Code', 'Bad')"),
      ).rejects.toThrow();
      await expect(
        owner.query('INSERT INTO administration.staff_departments (admin_id, department_id) VALUES (1, 1)'),
      ).rejects.toThrow();

      // Least privilege: the application role can read and add, not alter or remove, a department.
      const grants = await owner.query<{ privilege_type: string }>(
        `SELECT privilege_type FROM information_schema.role_table_grants
          WHERE grantee = 'jingle_application' AND table_schema = 'administration' AND table_name = 'departments'
          ORDER BY privilege_type`,
      );
      expect(grants.rows.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);
    } finally {
      await owner.close();
    }
  });
});
