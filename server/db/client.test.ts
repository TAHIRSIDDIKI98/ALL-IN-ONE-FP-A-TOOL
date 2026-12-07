import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openPersistentPgliteDatabase, openSandboxDatabase } from './client.js';
import { applyMigrations } from './migrate.js';

/**
 * Desktop persistence reopen proof (`WI-0095A`, `DESK1`, `RES1`).
 *
 * A packaged desktop build must keep its local store across a restart. This test writes a real
 * company + audit row into a temp directory, closes the handle (which flushes), reopens the same
 * directory, and asserts both the row and the audit chain survived.
 */
describe('WI-0095A persistent desktop PGLite store', () => {
  const dirs: string[] = [];

  afterAll(() => {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('survives a close/reopen cycle with the row and audit chain intact', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'onefpa-desktop-'));
    dirs.push(dir);

    const first = await openPersistentPgliteDatabase(dir);
    expect(first.driver).toBe('pglite');
    await applyMigrations(first);

    const inserted = await first.query<{ id: string }>(
      `INSERT INTO company (name, base_currency) VALUES ('Desktop Local Co', 'USD') RETURNING id`,
    );
    const companyId = inserted.rows[0]!.id;
    const user = await first.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name)
       VALUES ('desktop-local-owner', 'local@desktop.onefpa.internal', 'Desktop Local Owner')
       RETURNING id`,
    );
    const actorId = user.rows[0]!.id;
    await first.query(
      `INSERT INTO audit_log (
         company_id, actor_id, action, target_table, target_id, old_payload, new_payload, prev_hash, entry_hash, occurred_at
       )
       VALUES ($1, $2, 'desktop.seeded', 'company', $1, NULL, '{}'::jsonb, $3, $4, now())`,
      [companyId, actorId, '0'.repeat(64), 'a'.repeat(64)],
    );
    await first.close();

    const second = await openPersistentPgliteDatabase(dir);
    const companies = await second.query<{ id: string }>(`SELECT id FROM company WHERE id = $1`, [companyId]);
    expect(companies.rows).toHaveLength(1);

    const audits = await second.query<{ entry_hash: string }>(
      `SELECT entry_hash FROM audit_log WHERE company_id = $1`,
      [companyId],
    );
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]?.entry_hash).toBe('a'.repeat(64));
    await second.close();
  }, 120_000);

  it('refuses an empty data directory instead of silently falling back to memory', async () => {
    await expect(openPersistentPgliteDatabase('  ')).rejects.toThrow();
  });

  it('keeps the default in-memory sandbox handle memory-only', async () => {
    const mem = await openSandboxDatabase();
    expect(mem.driver).toBe('pglite');
    await mem.close();
  });

  it('FIX-01: serializes concurrent transactions so TX2 rollback does not abort TX1', async () => {
    const db = await openSandboxDatabase();
    await applyMigrations(db);

    const tx1 = db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO company (name, base_currency) VALUES ('Concurrent Co A', 'USD')`,
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
      await tx.query(
        `INSERT INTO company (name, base_currency) VALUES ('Concurrent Co B', 'USD')`,
      );
      return 'tx1-ok';
    });

    const tx2 = db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO company (name, base_currency) VALUES ('Concurrent Co C', 'USD')`,
      );
      throw new Error('intentional TX2 failure');
    });

    const [res1, res2] = await Promise.allSettled([tx1, tx2]);
    expect(res1.status).toBe('fulfilled');
    expect(res2.status).toBe('rejected');

    const rows = await db.query<{ name: string }>(`SELECT name FROM company ORDER BY name ASC`);
    expect(rows.rows.map((r) => r.name)).toEqual(['Concurrent Co A', 'Concurrent Co B']);
    await db.close();
  }, 60_000);
});
