/**
 * Departments (OD-18, decided 2026-12-22). A department is an organisation label. Membership gives a person their
 * team and their DEFAULT dashboard focus; it is never consulted by an authorization check: the founders hold every
 * permission whatever their departments are. A person with no department sees the whole platform.
 */
import type { Queryable } from '../../infra/durable/durable-store.js';
import { AdminError } from './staff.js';

export const DEPARTMENT_CODE_RE = /^[a-z][a-z0-9-]{1,39}$/;

export interface Department {
  readonly code: string;
  readonly name: string;
  readonly members: number;
}

export async function listDepartments(db: Queryable): Promise<readonly Department[]> {
  const rows = (
    await db.query<{ code: string; name: string; members: string }>(
      `SELECT d.code, d.name, count(s.admin_id)::text AS members
         FROM administration.departments d
         LEFT JOIN administration.staff_departments s USING (department_id)
        GROUP BY d.department_id ORDER BY d.department_id`,
    )
  ).rows;
  return rows.map((r) => ({ code: r.code, name: r.name, members: Number(r.members) }));
}

/** The department codes a person starts on (empty: the whole platform). */
export async function departmentsOf(db: Queryable, adminId: number): Promise<readonly string[]> {
  const rows = (
    await db.query<{ code: string }>(
      `SELECT d.code FROM administration.staff_departments s
         JOIN administration.departments d USING (department_id)
        WHERE s.admin_id = $1 ORDER BY d.department_id`,
      [adminId],
    )
  ).rows;
  return rows.map((r) => r.code);
}

export async function createDepartmentIn(
  tx: Queryable,
  input: { code: string; name: string },
  by: number,
): Promise<void> {
  const code = input.code.trim().toLowerCase();
  const name = input.name.trim();
  if (!DEPARTMENT_CODE_RE.test(code) || name.length < 2 || name.length > 60) {
    throw new AdminError('invalid', { department: 'invalid' });
  }
  const done = await tx.query(
    `INSERT INTO administration.departments (code, name, created_by_admin_id) VALUES ($1, $2, $3)
     ON CONFLICT (code) DO NOTHING`,
    [code, name, by],
  );
  if (done.rowCount !== 1) throw new AdminError('conflict', { department: 'taken' });
}

/** Replaces a person's departments. An unknown code is refused; nothing here changes any permission. */
export async function setDepartmentsIn(
  tx: Queryable,
  adminId: number,
  codes: readonly string[],
  by: number | null,
): Promise<void> {
  const wanted = [...new Set(codes.map((c) => c.trim().toLowerCase()))];
  const found = (
    await tx.query<{ department_id: number }>(
      'SELECT department_id FROM administration.departments WHERE code = ANY ($1::text[])',
      [wanted],
    )
  ).rows;
  if (found.length !== wanted.length) throw new AdminError('invalid', { departments: 'unknown' });
  await tx.query('DELETE FROM administration.staff_departments WHERE admin_id = $1', [adminId]);
  for (const row of found) {
    await tx.query(
      'INSERT INTO administration.staff_departments (admin_id, department_id, assigned_by_admin_id) VALUES ($1, $2, $3)',
      [adminId, row.department_id, by],
    );
  }
}
