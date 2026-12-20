import { describe, expect, it } from 'vitest';
import type { DurableStore } from '../../infra/durable/durable-store.js';
import { createSafetyService, SANCTION_TYPES } from './index.js';

/** A store that must never be reached: the input is refused before any database work. */
const untouched = {
  query: async () => {
    throw new Error('database must not be reached');
  },
  transaction: async () => {
    throw new Error('database must not be reached');
  },
} as unknown as DurableStore;
const service = createSafetyService({ durable: untouched });
const base = { userId: 1, reasonCode: 'spam', issuedBy: { kind: 'system' } as const };

describe('sanction input rules (task 4.5)', () => {
  it('knows the four sanction types of the design', () => {
    expect([...SANCTION_TYPES]).toEqual([
      'warning',
      'matchmaking_restriction',
      'temporary_suspension',
      'permanent_ban',
    ]);
  });
  it('needs an end for restrictions and suspensions, and refuses one for warnings and bans', async () => {
    const future = new Date(Date.now() + 1000);
    await expect(service.applySanction({ ...base, type: 'temporary_suspension' })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(service.applySanction({ ...base, type: 'matchmaking_restriction' })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(service.applySanction({ ...base, type: 'warning', endsAt: future })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(service.applySanction({ ...base, type: 'permanent_ban', endsAt: future })).rejects.toMatchObject({
      code: 'invalid',
    });
  });
  it('refuses a reason code that is not a lowercase code, and an unknown type', async () => {
    for (const reasonCode of ['', 'Spam', 'has space', '1abc', 'x'.repeat(65)]) {
      await expect(service.applySanction({ ...base, type: 'warning', reasonCode })).rejects.toMatchObject({
        code: 'invalid',
      });
    }
    await expect(service.applySanction({ ...base, type: 'forever' as never })).rejects.toMatchObject({
      code: 'invalid',
    });
  });
  it('lifting needs a reason', async () => {
    await expect(service.liftSanction(1, { adminId: 1, reason: '  ' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(service.liftSanction(1, { adminId: 1, reason: 'x'.repeat(501) })).rejects.toMatchObject({
      code: 'invalid',
    });
  });
});
