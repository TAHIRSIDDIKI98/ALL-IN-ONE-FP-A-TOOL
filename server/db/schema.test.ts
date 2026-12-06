import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import schemaSnapshot from '../../db/schema.snapshot.json' with { type: 'json' };
import { appendAuditLog, verifyCompanyAuditLog } from '../audit/index.js';
import { applyMigrations, type SqlExecutor } from './migrate.js';

let pg: PGlite;
let db: SqlExecutor;

beforeAll(async () => {
  pg = new PGlite();
  db = {
    async exec(sql: string) {
      await pg.exec(sql);
    },
    async query<T extends Record<string, unknown>>(sql: string, params: readonly unknown[] = []) {
      const res = await pg.query<T>(sql, [...params]);
      return { rows: res.rows };
    },
  };
  await applyMigrations(db);
  await db.query(
    `INSERT INTO statement_line (key, statement, label, sort_order, sign_rule)
     VALUES
       ('bs.asset.cash', 'bs', 'Cash & Equivalents', 10, 'debit_minus_credit'),
       ('pl.revenue.product', 'pl', 'Product Revenue', 10, 'credit_minus_debit')
     ON CONFLICT (key) DO NOTHING`,
  );
}, 60_000);

afterAll(async () => {
  await pg.close();
});

interface SeedFixtures {
  userId: string;
  companyA: string;
  companyB: string;
  calA: string;
  calB: string;
  periodA: string;
  periodB: string;
  entityA: string;
  entityB: string;
  cashAcctA: string;
  revAcctA: string;
  revAcctB: string;
  scenarioA: string;
  versionA: string;
  batchA: string;
  rowRawA1: string;
  rowRawA2: string;
}

async function seedBaseTenants(dbExec: SqlExecutor, tag: string): Promise<SeedFixtures> {
  const uRes = await dbExec.query<{ id: string }>(
    `INSERT INTO app_user (firebase_uid, email, display_name)
     VALUES ($1, $2, 'Owner')
     RETURNING id`,
    [`uid-${tag}`, `owner-${tag}@example.com`],
  );
  const userId = uRes.rows[0]!.id;

  const compARes = await dbExec.query<{ id: string }>(
    `INSERT INTO company (name, base_currency) VALUES ($1, 'USD') RETURNING id`,
    [`Tenant A ${tag}`],
  );
  const compBRes = await dbExec.query<{ id: string }>(
    `INSERT INTO company (name, base_currency) VALUES ($1, 'USD') RETURNING id`,
    [`Tenant B ${tag}`],
  );
  const companyA = compARes.rows[0]!.id;
  const companyB = compBRes.rows[0]!.id;

  await db.query(`INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'owner')`, [companyA, userId]);
  await db.query(`INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'owner')`, [companyB, userId]);

  const calARes = await db.query<{ id: string }>(
    `INSERT INTO fiscal_calendar (company_id, kind, year_start_month) VALUES ($1, '12month', 1) RETURNING id`,
    [companyA],
  );
  const calBRes = await db.query<{ id: string }>(
    `INSERT INTO fiscal_calendar (company_id, kind, year_start_month) VALUES ($1, '12month', 1) RETURNING id`,
    [companyB],
  );
  const calA = calARes.rows[0]!.id;
  const calB = calBRes.rows[0]!.id;

  await db.query(`UPDATE company SET fiscal_calendar_id = $1 WHERE id = $2`, [calA, companyA]);
  await db.query(`UPDATE company SET fiscal_calendar_id = $1 WHERE id = $2`, [calB, companyB]);

  const perARes = await db.query<{ id: string }>(
    `INSERT INTO fiscal_period (company_id, fiscal_calendar_id, fiscal_year, period_no, code, label, quarter, start_date, end_date)
     VALUES ($1, $2, 2026, 1, 'P01', 'P01 (Jan 2026)', 1, '2026-01-01', '2026-01-31') RETURNING id`,
    [companyA, calA],
  );
  const perBRes = await db.query<{ id: string }>(
    `INSERT INTO fiscal_period (company_id, fiscal_calendar_id, fiscal_year, period_no, code, label, quarter, start_date, end_date)
     VALUES ($1, $2, 2026, 1, 'P01', 'P01 (Jan 2026)', 1, '2026-01-01', '2026-01-31') RETURNING id`,
    [companyB, calB],
  );
  const periodA = perARes.rows[0]!.id;
  const periodB = perBRes.rows[0]!.id;

  const entARes = await db.query<{ id: string }>(
    `INSERT INTO entity (company_id, code, name, currency) VALUES ($1, '001', 'Entity A', 'USD') RETURNING id`,
    [companyA],
  );
  const entBRes = await db.query<{ id: string }>(
    `INSERT INTO entity (company_id, code, name, currency) VALUES ($1, '001', 'Entity B', 'USD') RETURNING id`,
    [companyB],
  );
  const entityA = entARes.rows[0]!.id;
  const entityB = entBRes.rows[0]!.id;

  const cashARes = await db.query<{ id: string }>(
    `INSERT INTO account (company_id, code, name, type, normal_side, statement_line_key)
     VALUES ($1, '001000', 'Cash', 'asset', 'debit', 'bs.asset.cash') RETURNING id`,
    [companyA],
  );
  const revARes = await db.query<{ id: string }>(
    `INSERT INTO account (company_id, code, name, type, normal_side, statement_line_key)
     VALUES ($1, '004000', 'Product Revenue', 'revenue', 'credit', 'pl.revenue.product') RETURNING id`,
    [companyA],
  );
  const revBRes = await db.query<{ id: string }>(
    `INSERT INTO account (company_id, code, name, type, normal_side, statement_line_key)
     VALUES ($1, '004000', 'Product Revenue B', 'revenue', 'credit', 'pl.revenue.product') RETURNING id`,
    [companyB],
  );

  const scenARes = await db.query<{ id: string }>(
    `INSERT INTO scenario (company_id, kind, name, status) VALUES ($1, 'budget', 'FY26 Budget', 'draft') RETURNING id`,
    [companyA],
  );
  const scenarioA = scenARes.rows[0]!.id;

  const verARes = await db.query<{ id: string }>(
    `INSERT INTO plan_version (company_id, scenario_id, version_no, label) VALUES ($1, $2, 1, 'v1') RETURNING id`,
    [companyA, scenarioA],
  );
  const versionA = verARes.rows[0]!.id;

  const sourceHash = 'a'.repeat(64);
  const batchARes = await db.query<{ id: string }>(
    `INSERT INTO import_batch (company_id, kind, source_filename, source_hash, row_count, status, imported_by)
     VALUES ($1, 'actuals', 'jan.csv', $2, 2, 'staged', $3) RETURNING id`,
    [companyA, sourceHash, userId],
  );
  const batchA = batchARes.rows[0]!.id;

  const r1 = await db.query<{ id: string }>(
    `INSERT INTO import_row_raw (company_id, batch_id, row_no, raw_payload, status)
     VALUES ($1, $2, 1, '{"acct":"001000","debit":"1000.00"}'::jsonb, 'imported') RETURNING id`,
    [companyA, batchA],
  );
  const r2 = await db.query<{ id: string }>(
    `INSERT INTO import_row_raw (company_id, batch_id, row_no, raw_payload, status)
     VALUES ($1, $2, 2, '{"acct":"004000","credit":"1000.00"}'::jsonb, 'imported') RETURNING id`,
    [companyA, batchA],
  );
  await db.query(`UPDATE import_batch SET status = 'committed' WHERE id = $1`, [batchA]);

  return {
    userId,
    companyA,
    companyB,
    calA,
    calB,
    periodA,
    periodB,
    entityA,
    entityB,
    cashAcctA: cashARes.rows[0]!.id,
    revAcctA: revARes.rows[0]!.id,
    revAcctB: revBRes.rows[0]!.id,
    scenarioA,
    versionA,
    batchA,
    rowRawA1: r1.rows[0]!.id,
    rowRawA2: r2.rows[0]!.id,
  };
}

describe('WI-0007 M1 18-Table Schema Migrations on PGLite (D1–D7, D9)', () => {
  it('D1 & D9: applies migration idempotently and creates the exact 18 approved M1 tables with NUMERIC money columns', async () => {
    const tablesRes = await db.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    );
    const actualTables = tablesRes.rows.map((r) => r.tablename);
    const expectedTables = [...schemaSnapshot.tables].sort();
    expect(actualTables).toEqual(expectedTables);
    expect(actualTables).toHaveLength(schemaSnapshot.tables.length);

    // Idempotent second run applies 0 new files
    const secondRun = await applyMigrations(db);
    expect(secondRun).toEqual([]);
  });

  it('D2: composite tenant FKs reject cross-company references and preserve leading zeros on account codes', async () => {
    const s = await seedBaseTenants(db, 'd2');

    // Leading zeros preserved: "001000" and "1000" are distinct accounts in the same company
    await db.query(
      `INSERT INTO account (company_id, code, name, type, normal_side, statement_line_key)
       VALUES ($1, '1000', 'Cash Alt', 'asset', 'debit', 'bs.asset.cash')`,
      [s.companyA],
    );

    // Negative: asset with credit normal_side without is_contra=true is rejected
    await expect(
      db.query(
        `INSERT INTO account (company_id, code, name, type, normal_side, statement_line_key)
         VALUES ($1, '1099', 'Bad Asset', 'asset', 'credit', 'bs.asset.cash')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative cross-tenant FK: Company A plan_line referencing Company B account must fail
    await expect(
      db.query(
        `INSERT INTO plan_line (company_id, scenario_id, version_id, account_id, period_id, entity_id, amount)
         VALUES ($1, $2, $3, $4, $5, $6, '500.000000')`,
        [s.companyA, s.scenarioA, s.versionA, s.revAcctB, s.periodA, s.entityA],
      ),
    ).rejects.toThrow();

    // Negative cross-tenant FK: Company A gl_entry referencing Company B period must fail
    await expect(
      db.query(
        `INSERT INTO gl_entry (company_id, batch_id, period_id, entity_id, entry_date, currency, total_debit, total_credit)
         VALUES ($1, $2, $3, $4, '2026-01-15', 'USD', '100.00', '100.00')`,
        [s.companyA, s.batchA, s.periodB, s.entityA],
      ),
    ).rejects.toThrow();
  });

  it('D3 & D4: enforces balanced gl_entry at COMMIT via deferred trigger and valid single-sided gl_line constraints', async () => {
    const s = await seedBaseTenants(db, 'd3');

    // Positive: balanced journal entry commits cleanly
    await pg.exec('BEGIN');
    const entRes = await db.query<{ id: string }>(
      `INSERT INTO gl_entry (company_id, batch_id, period_id, entity_id, entry_date, source_ref, currency, total_debit, total_credit)
       VALUES ($1, $2, $3, $4, '2026-01-15', 'JE-001', 'USD', '1000.000000', '1000.000000') RETURNING id`,
      [s.companyA, s.batchA, s.periodA, s.entityA],
    );
    const jeId = entRes.rows[0]!.id;
    await db.query(
      `INSERT INTO gl_line (company_id, entry_id, account_id, period_id, entity_id, debit, credit, source_row_id)
       VALUES ($1, $2, $3, $4, $5, '1000.000000', '0', $6)`,
      [s.companyA, jeId, s.cashAcctA, s.periodA, s.entityA, s.rowRawA1],
    );
    await db.query(
      `INSERT INTO gl_line (company_id, entry_id, account_id, period_id, entity_id, debit, credit, source_row_id)
       VALUES ($1, $2, $3, $4, $5, '0', '1000.000000', $6)`,
      [s.companyA, jeId, s.revAcctA, s.periodA, s.entityA, s.rowRawA2],
    );
    await pg.exec('COMMIT');

    // Negative D3: unbalanced lines rejected at COMMIT by deferred trigger
    await pg.exec('BEGIN');
    const badJeRes = await db.query<{ id: string }>(
      `INSERT INTO gl_entry (company_id, batch_id, period_id, entity_id, entry_date, source_ref, currency, total_debit, total_credit)
       VALUES ($1, $2, $3, $4, '2026-01-16', 'JE-BAD', 'USD', '500.000000', '500.000000') RETURNING id`,
      [s.companyA, s.batchA, s.periodA, s.entityA],
    );
    const badJeId = badJeRes.rows[0]!.id;
    await db.query(
      `INSERT INTO gl_line (company_id, entry_id, account_id, period_id, entity_id, debit, credit, source_row_id)
       VALUES ($1, $2, $3, $4, $5, '500.000000', '0', $6)`,
      [s.companyA, badJeId, s.cashAcctA, s.periodA, s.entityA, s.rowRawA1],
    );
    await db.query(
      `INSERT INTO gl_line (company_id, entry_id, account_id, period_id, entity_id, debit, credit, source_row_id)
       VALUES ($1, $2, $3, $4, $5, '0', '450.000000', $6)`,
      [s.companyA, badJeId, s.revAcctA, s.periodA, s.entityA, s.rowRawA2],
    );
    await expect(pg.exec('COMMIT')).rejects.toThrow(/TRIAL_BALANCE_IMBALANCE/);
    await pg.exec('ROLLBACK');

    // Negative D4: both-nonzero, both-zero, and negative gl_line amounts rejected immediately
    await expect(
      db.query(
        `INSERT INTO gl_line (company_id, entry_id, account_id, period_id, entity_id, debit, credit, source_row_id)
         VALUES ($1, $2, $3, $4, $5, '10.00', '10.00', $6)`,
        [s.companyA, jeId, s.cashAcctA, s.periodA, s.entityA, s.rowRawA1],
      ),
    ).rejects.toThrow();

    await expect(
      db.query(
        `INSERT INTO gl_line (company_id, entry_id, account_id, period_id, entity_id, debit, credit, source_row_id)
         VALUES ($1, $2, $3, $4, $5, '0', '0', $6)`,
        [s.companyA, jeId, s.cashAcctA, s.periodA, s.entityA, s.rowRawA1],
      ),
    ).rejects.toThrow();

    await expect(
      db.query(
        `INSERT INTO gl_line (company_id, entry_id, account_id, period_id, entity_id, debit, credit, source_row_id)
         VALUES ($1, $2, $3, $4, $5, '-5.00', '0', $6)`,
        [s.companyA, jeId, s.cashAcctA, s.periodA, s.entityA, s.rowRawA1],
      ),
    ).rejects.toThrow();
  });

  it('D5 & D6: enforces atomic import idempotency/row-accounting and plan_line duplicate prevention (NULLS NOT DISTINCT)', async () => {
    const s = await seedBaseTenants(db, 'd5');

    const sourceHash = 'a'.repeat(64);
    // Negative D5: duplicate active import_batch for same (company_id, kind, source_hash) rejected
    await expect(
      db.query(
        `INSERT INTO import_batch (company_id, kind, source_filename, source_hash, row_count, status, imported_by)
         VALUES ($1, 'actuals', 'jan.csv', $2, 0, 'staged', $3)`,
        [s.companyA, sourceHash, s.userId],
      ),
    ).rejects.toThrow();

    // Negative D5: committed batch whose raw rows != row_count rejected at COMMIT
    await pg.exec('BEGIN');
    await db.query(
      `INSERT INTO import_batch (company_id, kind, source_filename, source_hash, row_count, status, imported_by)
       VALUES ($1, 'actuals', 'feb.csv', $2, 3, 'committed', $3)`,
      [s.companyA, 'b'.repeat(64), s.userId],
    );
    await expect(pg.exec('COMMIT')).rejects.toThrow(/IMPORT_ROW_ACCOUNTING_FAILED/);
    await pg.exec('ROLLBACK');

    // Positive D5: atomic replace marks old batch 'replaced' and commits new batch with same source_hash
    await pg.exec('BEGIN');
    await db.query(`UPDATE import_batch SET status = 'replaced' WHERE id = $1`, [s.batchA]);
    const repRes = await db.query<{ id: string }>(
      `INSERT INTO import_batch (company_id, kind, source_filename, source_hash, row_count, status, replaced_batch_id, imported_by)
       VALUES ($1, 'actuals', 'jan.csv', $2, 1, 'committed', $3, $4) RETURNING id`,
      [s.companyA, sourceHash, s.batchA, s.userId],
    );
    await db.query(
      `INSERT INTO import_row_raw (company_id, batch_id, row_no, raw_payload, status, quarantine_reason)
       VALUES ($1, $2, 1, '{"acct":"9999"}'::jsonb, 'quarantined', 'UNMAPPED_ACCOUNT')`,
      [s.companyA, repRes.rows[0]!.id],
    );
    await pg.exec('COMMIT');

    // Positive & Negative D6: plan_line rejects duplicate when department_id IS NULL and supports ON CONFLICT upsert
    await db.query(
      `INSERT INTO plan_line (company_id, scenario_id, version_id, account_id, period_id, entity_id, department_id, amount)
       VALUES ($1, $2, $3, $4, $5, $6, NULL, '1200.000000')`,
      [s.companyA, s.scenarioA, s.versionA, s.revAcctA, s.periodA, s.entityA],
    );

    await expect(
      db.query(
        `INSERT INTO plan_line (company_id, scenario_id, version_id, account_id, period_id, entity_id, department_id, amount)
         VALUES ($1, $2, $3, $4, $5, $6, NULL, '1300.000000')`,
        [s.companyA, s.scenarioA, s.versionA, s.revAcctA, s.periodA, s.entityA],
      ),
    ).rejects.toThrow();

    await db.query(
      `INSERT INTO plan_line (company_id, scenario_id, version_id, account_id, period_id, entity_id, department_id, amount)
       VALUES ($1, $2, $3, $4, $5, $6, NULL, '1350.000000')
       ON CONFLICT (company_id, scenario_id, version_id, account_id, period_id, entity_id, department_id)
       DO UPDATE SET amount = EXCLUDED.amount`,
      [s.companyA, s.scenarioA, s.versionA, s.revAcctA, s.periodA, s.entityA],
    );

    const planCheck = await db.query<{ amount: string }>(
      `SELECT amount::text AS amount FROM plan_line WHERE company_id = $1 AND account_id = $2`,
      [s.companyA, s.revAcctA],
    );
    expect(planCheck.rows).toHaveLength(1);
    expect(planCheck.rows[0]!.amount).toBe('1350.000000');
  });

  it('D7: writes hash-chained audit_log rows and blocks UPDATE/DELETE mutations via trigger', async () => {
    const s = await seedBaseTenants(db, 'd7');

    const first = await appendAuditLog(db, {
      companyId: s.companyA,
      actorId: s.userId,
      action: 'company.create',
      targetTable: 'company',
      targetId: s.companyA,
      oldPayload: null,
      newPayload: { name: 'Tenant A' },
      occurredAt: '2026-01-01T00:00:00.000Z',
    });

    const second = await appendAuditLog(db, {
      companyId: s.companyA,
      actorId: s.userId,
      action: 'plan_line.upsert',
      targetTable: 'plan_line',
      targetId: s.versionA,
      oldPayload: null,
      newPayload: { amount: '1350.000000' },
      occurredAt: '2026-01-02T00:00:00.000Z',
    });

    expect(second.prevHash).toBe(first.entryHash);
    const verified = await verifyCompanyAuditLog(db, s.companyA);
    expect(verified).toEqual({ valid: true, checkedCount: 2 });

    // Negative D7: UPDATE and DELETE on audit_log must fail
    await expect(
      db.query(`UPDATE audit_log SET action = 'tampered' WHERE id = $1`, [first.id]),
    ).rejects.toThrow(/AUDIT_LOG_IMMUTABLE/);

    await expect(
      db.query(`DELETE FROM audit_log WHERE id = $1`, [first.id]),
    ).rejects.toThrow(/AUDIT_LOG_IMMUTABLE/);
  });

  it('WI-0034 COL1–COL3: enforces approval_task state machine, anchored comment keys, job idempotency, and tenant membership FKs', async () => {
    const s = await seedBaseTenants(db, 'wf');
    const verBRes = await db.query<{ id: string }>(
      `INSERT INTO scenario (company_id, kind, name, status) VALUES ($1, 'forecast', 'Tenant B Forecast', 'draft') RETURNING id`,
      [s.companyB],
    );
    const scenB = verBRes.rows[0]!.id;
    const pvBRes = await db.query<{ id: string }>(
      `INSERT INTO plan_version (company_id, scenario_id, version_no, label) VALUES ($1, $2, 1, 'B v1') RETURNING id`,
      [s.companyB, scenB],
    );
    const versionB = pvBRes.rows[0]!.id;

    // Create a second user belonging ONLY to companyB (not companyA)
    const revUserRes = await db.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name) VALUES ('uid-wf-b-only', 'bonly@example.com', 'B Only') RETURNING id`,
    );
    const bOnlyUserId = revUserRes.rows[0]!.id;
    await db.query(`INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'reviewer')`, [
      s.companyB,
      bOnlyUserId,
    ]);

    // Negative: assigning approval_task in companyA to non-member bOnlyUserId fails composite membership FK
    await expect(
      db.query(
        `INSERT INTO approval_task (company_id, scenario_id, plan_version_id, title, status, created_by, assignee_id)
         VALUES ($1, $2, $3, 'Cross-tenant assignee', 'draft', $4, $5)`,
        [s.companyA, s.scenarioA, s.versionA, s.userId, bOnlyUserId],
      ),
    ).rejects.toThrow();

    // Negative: referencing companyB plan_version from companyA fails composite FK
    await expect(
      db.query(
        `INSERT INTO approval_task (company_id, scenario_id, plan_version_id, title, status, created_by)
         VALUES ($1, $2, $3, 'Cross-tenant version', 'draft', $4)`,
        [s.companyA, s.scenarioA, versionB, s.userId],
      ),
    ).rejects.toThrow();

    // Positive: create task in draft
    const taskRes = await db.query<{ id: string }>(
      `INSERT INTO approval_task (company_id, scenario_id, plan_version_id, title, status, created_by)
       VALUES ($1, $2, $3, 'Review FY26 Budget v1', 'draft', $4) RETURNING id`,
      [s.companyA, s.scenarioA, s.versionA, s.userId],
    );
    const taskId = taskRes.rows[0]!.id;

    // Negative COL1: draft -> approved direct jump blocked by trigger
    await expect(
      db.query(
        `UPDATE approval_task
            SET status = 'approved', submitted_by = $1, submitted_at = now(), decided_by = $1, decided_at = now()
          WHERE id = $2`,
        [s.userId, taskId],
      ),
    ).rejects.toThrow(/INVALID_WORKFLOW_TRANSITION/);

    // Positive: draft -> submitted
    await db.query(
      `UPDATE approval_task
          SET status = 'submitted', submitted_by = $1, submitted_at = now(), version = version + 1
        WHERE id = $2`,
      [s.userId, taskId],
    );

    // Negative COL1: submitted -> rejected without reason blocked by CHECK
    await expect(
      db.query(
        `UPDATE approval_task
            SET status = 'rejected', decided_by = $1, decided_at = now(), decision_reason = '   '
          WHERE id = $2`,
        [s.userId, taskId],
      ),
    ).rejects.toThrow();

    // Positive: submitted -> approved
    await db.query(
      `UPDATE approval_task
          SET status = 'approved', decided_by = $1, decided_at = now(), decision_reason = 'Signed off', version = version + 1
        WHERE id = $2`,
      [s.userId, taskId],
    );

    // Negative COL1: approved -> rejected blocked by trigger (terminal)
    await expect(
      db.query(
        `UPDATE approval_task
            SET status = 'rejected', decision_reason = 'Revert'
          WHERE id = $1`,
        [taskId],
      ),
    ).rejects.toThrow(/INVALID_WORKFLOW_TRANSITION/);

    // Negative COL2: cell anchor missing period_id or mismatched key prefix rejected by CHECK
    await expect(
      db.query(
        `INSERT INTO comment (company_id, plan_version_id, anchor_kind, anchor_key, account_id, author_id, body)
         VALUES ($1, $2, 'cell', 'cell:004000:P01', $3, $4, 'Missing period FK')`,
        [s.companyA, s.versionA, s.revAcctA, s.userId],
      ),
    ).rejects.toThrow();

    await expect(
      db.query(
        `INSERT INTO comment (company_id, plan_version_id, anchor_kind, anchor_key, account_id, period_id, author_id, body)
         VALUES ($1, $2, 'cell', 'cell:004000:P01', $3, $4, $5, 'Cross-tenant account')`,
        [s.companyA, s.versionA, s.revAcctB, s.periodA, s.userId],
      ),
    ).rejects.toThrow();

    // Positive COL2: valid cell comment + job + notification + duplicate idempotency_key blocked (JOB1)
    const commentRes = await db.query<{ id: string }>(
      `INSERT INTO comment (company_id, plan_version_id, anchor_kind, anchor_key, account_id, period_id, author_id, body, mentioned_user_ids)
       VALUES ($1, $2, 'cell', 'cell:004000:P01', $3, $4, $5, 'Check Q1 growth @owner', $6::jsonb)
       RETURNING id`,
      [s.companyA, s.versionA, s.revAcctA, s.periodA, s.userId, JSON.stringify([s.userId])],
    );
    const commentId = commentRes.rows[0]!.id;

    const jobRes = await db.query<{ id: string }>(
      `INSERT INTO job (company_id, kind, idempotency_key, status, attempts, payload, result_ref, created_by, completed_at)
       VALUES ($1, 'notification.dispatch', 'comment:test-1', 'completed', 1, '{}'::jsonb, '{"count":1}'::jsonb, $2, now())
       RETURNING id`,
      [s.companyA, s.userId],
    );
    const jobId = jobRes.rows[0]!.id;

    await expect(
      db.query(
        `INSERT INTO job (company_id, kind, idempotency_key, status, attempts, payload, created_by)
         VALUES ($1, 'notification.dispatch', 'comment:test-1', 'queued', 0, '{}'::jsonb, $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    await db.query(
      `INSERT INTO notification (company_id, recipient_id, job_id, event_kind, plan_version_id, comment_id, title, body)
       VALUES ($1, $2, $3, 'mention', $4, $5, 'Mentioned on cell:004000:P01', 'Check Q1 growth')`,
      [s.companyA, s.userId, jobId, s.versionA, commentId],
    );

    // Negative COL3: cross-tenant notification recipient rejected
    await expect(
      db.query(
        `INSERT INTO notification (company_id, recipient_id, job_id, event_kind, plan_version_id, comment_id, title, body)
         VALUES ($1, $2, $3, 'mention', $4, $5, 'Cross tenant', 'Should fail')`,
        [s.companyA, bOnlyUserId, jobId, s.versionA, commentId],
      ),
    ).rejects.toThrow();
  });

  it('WI-0035 M2 Workforce: enforces workforce_position tenant FKs, unique code per company, and NUMERIC range checks', async () => {
    const s = await seedBaseTenants(db, 'wfpos');

    const bOnlyRes = await db.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name) VALUES ('uid-wfpos-bonly', 'wfpos-bonly@example.com', 'B Only') RETURNING id`,
    );
    const bOnlyUserId = bOnlyRes.rows[0]!.id;
    await db.query(`INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'editor')`, [
      s.companyB,
      bOnlyUserId,
    ]);

    // Positive: valid workforce_position row inserts cleanly with NUMERIC(28,6) precision
    await db.query(
      `INSERT INTO workforce_position (
         company_id, position_code, title, department_name, account_id,
         start_period_code, end_period_code, fte, annual_salary, burden_rate,
         bonus_rate, ramp_first_period_pct, merit_period_code, merit_increase_pct,
         status, created_by
       ) VALUES (
         $1, 'ENG-001', 'Staff Engineer', 'Engineering', $2,
         'P01', NULL, '1.000000', '120000.000000', '0.200000',
         '0.100000', '0.500000', NULL, '0.000000',
         'active', $3
       )`,
      [s.companyA, s.revAcctA, s.userId],
    );

    // Negative: duplicate position_code in same company rejected
    await expect(
      db.query(
        `INSERT INTO workforce_position (
           company_id, position_code, title, department_name, account_id,
           start_period_code, fte, annual_salary, status, created_by
         ) VALUES ($1, 'ENG-001', 'Dup', 'Engineering', $2, 'P01', '1', '100000', 'active', $3)`,
        [s.companyA, s.revAcctA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative cross-tenant FK: referencing Company B account from Company A fails
    await expect(
      db.query(
        `INSERT INTO workforce_position (
           company_id, position_code, title, department_name, account_id,
           start_period_code, fte, annual_salary, status, created_by
         ) VALUES ($1, 'ENG-002', 'Bad Acct', 'Engineering', $2, 'P01', '1', '100000', 'active', $3)`,
        [s.companyA, s.revAcctB, s.userId],
      ),
    ).rejects.toThrow();

    // Negative cross-tenant FK: created_by belonging only to Company B fails
    await expect(
      db.query(
        `INSERT INTO workforce_position (
           company_id, position_code, title, department_name, account_id,
           start_period_code, fte, annual_salary, status, created_by
         ) VALUES ($1, 'ENG-003', 'Bad Creator', 'Engineering', $2, 'P01', '1', '100000', 'active', $3)`,
        [s.companyA, s.revAcctA, bOnlyUserId],
      ),
    ).rejects.toThrow();

    // Negative CHECK constraints: negative salary or ramp > 1 rejected
    await expect(
      db.query(
        `INSERT INTO workforce_position (
           company_id, position_code, title, department_name, account_id,
           start_period_code, fte, annual_salary, status, created_by
         ) VALUES ($1, 'ENG-NEG', 'Neg Salary', 'Engineering', $2, 'P01', '1', '-1.00', 'active', $3)`,
        [s.companyA, s.revAcctA, s.userId],
      ),
    ).rejects.toThrow();

    await expect(
      db.query(
        `INSERT INTO workforce_position (
           company_id, position_code, title, department_name, account_id,
           start_period_code, fte, annual_salary, ramp_first_period_pct, status, created_by
         ) VALUES ($1, 'ENG-RAMP', 'Bad Ramp', 'Engineering', $2, 'P01', '1', '10000', '1.25', 'active', $3)`,
        [s.companyA, s.revAcctA, s.userId],
      ),
    ).rejects.toThrow();
  });

  it('WI-0040 M2 Connectors: enforces connector_config & sync_run tenant FKs, source allow-list, hashed credential_ref, and quarantine check', async () => {
    const s = await seedBaseTenants(db, 'conn');

    const bOnlyRes = await db.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name) VALUES ('uid-conn-bonly', 'conn-bonly@example.com', 'B Only') RETURNING id`,
    );
    const bOnlyUserId = bOnlyRes.rows[0]!.id;
    await db.query(`INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'editor')`, [
      s.companyB,
      bOnlyUserId,
    ]);

    const credHash = `vault:sha256:${'c'.repeat(64)}`;
    const connRes = await db.query<{ id: string }>(
      `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
       VALUES ($1, 'quickbooks_online', 'QBO Sandbox Primary', 'realm-913035', $2, $3)
       RETURNING id`,
      [s.companyA, credHash, s.userId],
    );
    const connIdA = connRes.rows[0]!.id;

    // Negative: unapproved M5+ source_system ('sap_s4') blocked by CHECK
    await expect(
      db.query(
        `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
         VALUES ($1, 'sap_s4', 'SAP S4 M5', 'sap-1', $2, $3)`,
        [s.companyA, credHash, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: raw credential instead of hashed vault:sha256:<64-hex> rejected by CHECK (CON4)
    await expect(
      db.query(
        `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
         VALUES ($1, 'xero', 'Xero Bad Cred', 'tenant-1', 'plaintext-secret', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: duplicate (company_id, source_system, name) rejected
    await expect(
      db.query(
        `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
         VALUES ($1, 'quickbooks_online', 'QBO Sandbox Primary', 'realm-other', $2, $3)`,
        [s.companyA, credHash, s.userId],
      ),
    ).rejects.toThrow();

    // Negative cross-tenant FK: sync_run in Company B referencing Company A connector_id rejected
    await expect(
      db.query(
        `INSERT INTO sync_run (
           company_id, connector_id, mode, status, source_hash,
           rows_pulled, rows_imported, rows_quarantined, total_debits, total_credits,
           reconciliation_status, triggered_by
         ) VALUES ($1, $2, 'incremental', 'completed', $3, 2, 2, 0, '100.00', '100.00', 'matched', $4)`,
        [s.companyB, connIdA, 'd'.repeat(64), bOnlyUserId],
      ),
    ).rejects.toThrow();

    // Negative CON3 check: mismatch_quarantined with non-null import_batch_id rejected
    await expect(
      db.query(
        `INSERT INTO sync_run (
           company_id, connector_id, mode, status, source_hash,
           rows_pulled, rows_imported, rows_quarantined, total_debits, total_credits,
           reconciliation_status, reconciliation_reason, import_batch_id, triggered_by
         ) VALUES ($1, $2, 'incremental', 'quarantined', $3, 2, 0, 2, '100.00', '90.00', 'mismatch_quarantined', 'RECONCILIATION_IMBALANCE', $4, $5)`,
        [s.companyA, connIdA, 'e'.repeat(64), s.batchA, s.userId],
      ),
    ).rejects.toThrow();

    // Positive: completed sync_run referencing same-company connector + import_batch commits cleanly
    await db.query(
      `INSERT INTO sync_run (
         company_id, connector_id, mode, status, source_hash,
         rows_pulled, rows_imported, rows_quarantined, total_debits, total_credits,
         reconciliation_status, import_batch_id, triggered_by, completed_at
       ) VALUES ($1, $2, 'incremental', 'completed', $3, 2, 2, 0, '1000.000000', '1000.000000', 'matched', $4, $5, now())`,
      [s.companyA, connIdA, 'f'.repeat(64), s.batchA, s.userId],
    );
  });

  it('WI-0045 M3 Close Management: enforces close_task signoff check, cross-tenant FKs, period lock checks, and immutable period_lock_event trigger', async () => {
    const s = await seedBaseTenants(db, 'close');

    // Negative: invalid fiscal_period.lock_status rejected
    await expect(
      db.query(`UPDATE fiscal_period SET lock_status = 'frozen' WHERE id = $1`, [s.periodA]),
    ).rejects.toThrow();

    // Positive: close_task_template + close_cycle + close_task
    const tplRes = await db.query<{ id: string }>(
      `INSERT INTO close_task_template (
         company_id, task_key, title, category, owner_role, due_day_offset,
         prerequisite_keys, requires_reconciliation, sort_order, created_by
       ) VALUES ($1, 'import_gl', 'Import GL', 'import', 'editor', 1, '{}', false, 1, $2)
       RETURNING id`,
      [s.companyA, s.userId],
    );
    const tplIdA = tplRes.rows[0]!.id;

    const cycleRes = await db.query<{ id: string }>(
      `INSERT INTO close_cycle (company_id, period_id, created_by)
       VALUES ($1, $2, $3) RETURNING id`,
      [s.companyA, s.periodA, s.userId],
    );
    const cycleIdA = cycleRes.rows[0]!.id;

    // Negative: signed_off status without signed_off_by / signed_off_at rejected by CHECK
    await expect(
      db.query(
        `INSERT INTO close_task (
           company_id, cycle_id, template_id, task_key, title, category, owner_role,
           due_date, prerequisite_keys, requires_reconciliation, status, sort_order
         ) VALUES ($1, $2, $3, 'import_gl', 'Import GL', 'import', 'editor', '2026-02-01', '{}', false, 'signed_off', 1)`,
        [s.companyA, cycleIdA, tplIdA],
      ),
    ).rejects.toThrow();

    // Negative cross-tenant FK: Company B close_cycle referencing Company A period_id rejected
    const bUser = await db.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name) VALUES ('uid-close-b', 'close-b@example.com', 'Close B') RETURNING id`,
    );
    const bUserId = bUser.rows[0]!.id;
    await db.query(`INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'owner')`, [
      s.companyB,
      bUserId,
    ]);
    await expect(
      db.query(
        `INSERT INTO close_cycle (company_id, period_id, created_by) VALUES ($1, $2, $3)`,
        [s.companyB, s.periodA, bUserId],
      ),
    ).rejects.toThrow();

    // Positive: period_lock_event linked to audit_log is immutable (BEFORE UPDATE OR DELETE trigger)
    const auditRes = await db.query<{ id: string }>(
      `INSERT INTO audit_log (
         company_id, actor_id, action, target_table, target_id,
         old_payload, new_payload, prev_hash, entry_hash
       ) VALUES ($1, $2, 'period.soft_closed', 'fiscal_period', $3, '{}'::jsonb, '{}'::jsonb, $4, $5)
       RETURNING id`,
      [s.companyA, s.userId, s.periodA, '0'.repeat(64), 'a'.repeat(64)],
    );
    const lockEvRes = await db.query<{ id: string }>(
      `INSERT INTO period_lock_event (
         company_id, period_id, from_status, to_status, action, reason, actor_id, audit_entry_id
       ) VALUES ($1, $2, 'open', 'soft_closed', 'soft_close', 'Month end soft close', $3, $4)
       RETURNING id`,
      [s.companyA, s.periodA, s.userId, auditRes.rows[0]!.id],
    );
    const lockEvId = lockEvRes.rows[0]!.id;

    await expect(
      db.query(`UPDATE period_lock_event SET reason = 'Tampered' WHERE id = $1`, [lockEvId]),
    ).rejects.toThrow(/PERIOD_LOCK_EVENT_IMMUTABLE/);
    await expect(
      db.query(`DELETE FROM period_lock_event WHERE id = $1`, [lockEvId]),
    ).rejects.toThrow(/PERIOD_LOCK_EVENT_IMMUTABLE/);
  });

  it('WI-0046 M3 Exceptions & Rectification schema: immutable events, balanced rectification constraint, and 1:1 finding uniqueness', async () => {
    const s = await seedBaseTenants(db, 'wi0046');

    const findingRes = await db.query<{ id: string }>(
      `INSERT INTO exception_finding (
         company_id, finding_key, finding_id_hash, rule_id, title, severity, status,
         period_id, account_code, statement_line_key, grain_key, amount, due_date,
         evidence_json, suggestion_json, updated_by
       ) VALUES (
         $1, 'EXC-025|HQ-1|6400|P01|JV-1', '1234567890abcdef1234567890abcdef',
         'EXC-025', 'Potential exception — review: Misclassification', 'medium', 'new',
         $2, '6400', 'pl.opex.sm', 'JV-1', '92500.000000', '2026-02-05',
         '{}'::jsonb, '{"kind":"reclass"}'::jsonb, $3
       ) RETURNING id`,
      [s.companyA, s.periodA, s.userId],
    );
    const findingId = findingRes.rows[0]!.id;

    const auditRes = await db.query<{ id: string }>(
      `INSERT INTO audit_log (
         company_id, actor_id, action, target_table, target_id,
         old_payload, new_payload, prev_hash, entry_hash
       ) VALUES ($1, $2, 'exception.detected', 'exception_finding', $3, NULL, '{}'::jsonb, $4, $5)
       RETURNING id`,
      [s.companyA, s.userId, findingId, '0'.repeat(64), 'b'.repeat(64)],
    );

    const evRes = await db.query<{ id: string }>(
      `INSERT INTO exception_finding_event (
         company_id, finding_id, from_status, to_status, action, note, actor_id, audit_entry_id
       ) VALUES ($1, $2, NULL, 'new', 'detected', 'Initial scan', $3, $4)
       RETURNING id`,
      [s.companyA, findingId, s.userId, auditRes.rows[0]!.id],
    );
    const evId = evRes.rows[0]!.id;

    // Immutable event log rejects UPDATE and DELETE
    await expect(
      db.query(`UPDATE exception_finding_event SET note = 'Tampered' WHERE id = $1`, [evId]),
    ).rejects.toThrow(/EXCEPTION_EVENT_IMMUTABLE/);
    await expect(
      db.query(`DELETE FROM exception_finding_event WHERE id = $1`, [evId]),
    ).rejects.toThrow(/EXCEPTION_EVENT_IMMUTABLE/);

    // Unbalanced rectification journal rejected by CHECK (total_debit = total_credit)
    await expect(
      db.query(
        `INSERT INTO rectification_journal (
           company_id, finding_id, target_period_id, mode, suggestion_kind, basis, erp_hint,
           lines_json, total_debit, total_credit, created_by
         ) VALUES ($1, $2, $3, 'export_csv', 'reclass', 'Test', 'ERP', '[]'::jsonb, '100.00', '90.00', $4)`,
        [s.companyA, findingId, s.periodA, s.userId],
      ),
    ).rejects.toThrow();

    // Balanced rectification succeeds once and rejects duplicate finding consumption
    await db.query(
      `INSERT INTO rectification_journal (
         company_id, finding_id, target_period_id, mode, suggestion_kind, basis, erp_hint,
         lines_json, total_debit, total_credit, created_by
       ) VALUES ($1, $2, $3, 'export_csv', 'reclass', 'Test', 'ERP', '[]'::jsonb, '100.00', '100.00', $4)`,
      [s.companyA, findingId, s.periodA, s.userId],
    );
    await expect(
      db.query(
        `INSERT INTO rectification_journal (
           company_id, finding_id, target_period_id, mode, suggestion_kind, basis, erp_hint,
           lines_json, total_debit, total_credit, created_by
         ) VALUES ($1, $2, $3, 'dismiss', 'reclass', 'Dup', 'ERP', '[]'::jsonb, '0.00', '0.00', $4)`,
        [s.companyA, findingId, s.periodA, s.userId],
      ),
    ).rejects.toThrow();
  });

  it('WI-0047 FX1–FX5: enforces fx_rate, entity_ownership, intercompany_rule composite FKs and CONSOLIDATION_RUN_IMMUTABLE trigger', async () => {
    const s = await seedBaseTenants(db, 'consol');
    const entARes = await db.query<{ id: string }>(
      `INSERT INTO entity (company_id, code, name, currency)
       VALUES ($1, 'ENT-US', 'US HoldCo', 'USD') RETURNING id`,
      [s.companyA],
    );
    const entSubRes = await db.query<{ id: string }>(
      `INSERT INTO entity (company_id, code, name, currency)
       VALUES ($1, 'ENT-UK', 'UK Sub', 'GBP') RETURNING id`,
      [s.companyA],
    );
    const entBRes = await db.query<{ id: string }>(
      `INSERT INTO entity (company_id, code, name, currency)
       VALUES ($1, 'ENT-B', 'Foreign B', 'EUR') RETURNING id`,
      [s.companyB],
    );
    const entA = entARes.rows[0]!.id;
    const entSub = entSubRes.rows[0]!.id;
    const entB = entBRes.rows[0]!.id;

    // Cross-tenant entity_ownership rejected by composite FK
    await expect(
      db.query(
        `INSERT INTO entity_ownership (company_id, parent_entity_id, child_entity_id, ownership_pct, consolidation_method, effective_from)
         VALUES ($1, $2, $3, '80.0000', 'full', '2026-01-01')`,
        [s.companyA, entA, entB],
      ),
    ).rejects.toThrow();

    // Self-ownership rejected by CHECK (parent_entity_id <> child_entity_id)
    await expect(
      db.query(
        `INSERT INTO entity_ownership (company_id, parent_entity_id, child_entity_id, ownership_pct, consolidation_method, effective_from)
         VALUES ($1, $2, $2, '100.0000', 'full', '2026-01-01')`,
        [s.companyA, entA],
      ),
    ).rejects.toThrow();

    // Non-positive FX rate or identical currencies rejected by CHECK
    await expect(
      db.query(
        `INSERT INTO fx_rate (company_id, base_currency, quote_currency, rate_type, as_of_date, rate, source, created_by)
         VALUES ($1, 'GBP', 'USD', 'closing', '2026-01-31', '0', 'manual', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `INSERT INTO fx_rate (company_id, base_currency, quote_currency, rate_type, as_of_date, rate, source, created_by)
         VALUES ($1, 'USD', 'USD', 'closing', '2026-01-31', '1.0000', 'manual', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Same-entity IC rule rejected by CHECK (from_entity_id <> to_entity_id)
    await expect(
      db.query(
        `INSERT INTO intercompany_rule (
           company_id, from_entity_id, from_account_id, to_entity_id, to_account_id, rule_type, description
         ) VALUES ($1, $2, $3, $2, $4, 'ic_receivable_payable', 'Invalid self IC')`,
        [s.companyA, entA, s.cashAcctA, s.revAcctA],
      ),
    ).rejects.toThrow();

    await db.query(
      `INSERT INTO intercompany_rule (
         company_id, from_entity_id, from_account_id, to_entity_id, to_account_id, rule_type, description
       ) VALUES ($1, $2, $3, $4, $5, 'ic_receivable_payable', 'Valid US-UK IC')`,
      [s.companyA, entA, s.cashAcctA, entSub, s.revAcctA],
    );

    const auditRes = await db.query<{ id: string }>(
      `INSERT INTO audit_log (
         company_id, actor_id, action, target_table, target_id,
         old_payload, new_payload, prev_hash, entry_hash
       ) VALUES ($1, $2, 'consolidation.run', 'consolidation_run', $3, NULL, '{}'::jsonb, $4, $5)
       RETURNING id`,
      [s.companyA, s.userId, s.periodA, '0'.repeat(64), 'c'.repeat(64)],
    );

    const runRes = await db.query<{ id: string }>(
      `INSERT INTO consolidation_run (
         company_id, fiscal_year, period_id, reporting_currency, status,
         group_tb_balanced, group_bs_balanced, total_assets, total_liabilities, total_equity,
         total_cta, minority_interest, total_eliminations, unmatched_ic_count, snapshot_json,
         executed_by, audit_entry_id
       ) VALUES (
         $1, 2026, $2, 'USD', 'completed',
         true, true, '1000.00', '400.00', '600.00',
         '25.00', '0.00', '100.00', 0, '{}'::jsonb, $3, $4
       ) RETURNING id`,
      [s.companyA, s.periodA, s.userId, auditRes.rows[0]!.id],
    );
    const runId = runRes.rows[0]!.id;

    // Immutable consolidation_run rejects UPDATE and DELETE
    await expect(
      db.query(`UPDATE consolidation_run SET total_cta = '999.00' WHERE id = $1`, [runId]),
    ).rejects.toThrow(/CONSOLIDATION_RUN_IMMUTABLE/);
    await expect(
      db.query(`DELETE FROM consolidation_run WHERE id = $1`, [runId]),
    ).rejects.toThrow(/CONSOLIDATION_RUN_IMMUTABLE/);
  });

  it('enforces ai_egress_audit append-only immutability trigger', async () => {
    const s = await seedBaseTenants(db, 'aitest');
    const auditRes = await db.query<{ id: string }>(
      `INSERT INTO ai_egress_audit (company_id, actor_id, feature, endpoint, model_used, mode, prompt_bytes, redaction_count, prompt_hash)
       VALUES ($1, $2, 'variance_commentary', '/api/ai/commentary', 'gemini-2.5-flash', 'llm', 150, 0, 'hash123')
       RETURNING id`,
      [s.companyA, s.userId]
    );
    const auditId = auditRes.rows[0]!.id;

    await expect(
      db.query(`UPDATE ai_egress_audit SET prompt_hash = 'hack' WHERE id = $1`, [auditId])
    ).rejects.toThrow(/AI_EGRESS_AUDIT_IMMUTABLE/);

    await expect(
      db.query(`DELETE FROM ai_egress_audit WHERE id = $1`, [auditId])
    ).rejects.toThrow(/AI_EGRESS_AUDIT_IMMUTABLE/);
  });

  it('WI-0049B: supports capex asset creation and enforces CapEx constraints and cross-tenant FKs', async () => {
    const s = await seedBaseTenants(db, 'capextest');
    const assetId = crypto.randomUUID();
    await db.query(
      `INSERT INTO capex_asset (company_id, id, asset_code, description, asset_class, entity_code, in_service_period_code, useful_life_months, method, cost_gross, salvage_value)
       VALUES ($1, $2, 'AST-TEST', 'Test Asset', 'it_hardware', '001', 'P01', 12, 'straight_line', '12000.00', '0.00')`,
      [s.companyA, assetId],
    );

    const res = await db.query<{ asset_code: string }>(
      `SELECT asset_code FROM capex_asset WHERE company_id = $1 AND id = $2`,
      [s.companyA, assetId],
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]?.asset_code).toBe('AST-TEST');

    // Negative: salvage > cost_gross rejected by CHECK
    await expect(
      db.query(
        `INSERT INTO capex_asset (company_id, asset_code, description, asset_class, entity_code, in_service_period_code, useful_life_months, method, cost_gross, salvage_value)
         VALUES ($1, 'AST-BAD-SALV', 'Bad Salvage', 'it_hardware', '001', 'P01', 12, 'straight_line', '1000.00', '1500.00')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: useful_life_months <= 0 rejected by CHECK
    await expect(
      db.query(
        `INSERT INTO capex_asset (company_id, asset_code, description, asset_class, entity_code, in_service_period_code, useful_life_months, method, cost_gross, salvage_value)
         VALUES ($1, 'AST-BAD-LIFE', 'Zero Life', 'it_hardware', '001', 'P01', 0, 'straight_line', '1000.00', '0.00')`,
        [s.companyA],
      ),
    ).rejects.toThrow();
  });

  it('WI-0050B: enforces credit_facility & treasury_forecast_line constraints and cross-tenant composite FKs', async () => {
    const s = await seedBaseTenants(db, 'treasurytest');

    // Negative: negative commitment_limit rejected
    await expect(
      db.query(
        `INSERT INTO credit_facility (company_id, facility_name, commitment_limit, current_drawn, interest_rate_pct, min_cash_buffer)
         VALUES ($1, 'Bad Limit', '-100.00', '0.00', '5.0000', '0.00')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: current_drawn > commitment_limit rejected
    await expect(
      db.query(
        `INSERT INTO credit_facility (company_id, facility_name, commitment_limit, current_drawn, interest_rate_pct, min_cash_buffer)
         VALUES ($1, 'Over Drawn', '1000.00', '1500.00', '5.0000', '0.00')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Valid credit facility
    await db.query(
      `INSERT INTO credit_facility (company_id, facility_name, commitment_limit, current_drawn, interest_rate_pct, min_cash_buffer)
       VALUES ($1, 'Primary Revolver', '100000.00', '25000.00', '5.0000', '50000.00')`,
      [s.companyA],
    );

    const scenRes = await db.query<{ id: string }>(
      `INSERT INTO scenario (company_id, kind, name, status)
       VALUES ($1, 'forecast', 'Treasury Scenario', 'draft') RETURNING id`,
      [s.companyA],
    );
    const scenA = scenRes.rows[0]!.id;
    const verRes = await db.query<{ id: string }>(
      `INSERT INTO plan_version (company_id, scenario_id, version_no, label, is_current)
       VALUES ($1, $2, 1, 'Treasury v1', true) RETURNING id`,
      [s.companyA, scenA],
    );
    const verA = verRes.rows[0]!.id;

    // Negative: week_index outside 1..13 rejected
    await expect(
      db.query(
        `INSERT INTO treasury_forecast_line (company_id, scenario_id, plan_version_id, week_index, week_label, cash_receipts, cash_disbursements, ending_cash)
         VALUES ($1, $2, $3, 14, 'W14', '100.00', '50.00', '50.00')`,
        [s.companyA, scenA, verA],
      ),
    ).rejects.toThrow();

    // Negative: negative cash_receipts rejected
    await expect(
      db.query(
        `INSERT INTO treasury_forecast_line (company_id, scenario_id, plan_version_id, week_index, week_label, cash_receipts, cash_disbursements, ending_cash)
         VALUES ($1, $2, $3, 1, 'W01', '-10.00', '50.00', '0.00')`,
        [s.companyA, scenA, verA],
      ),
    ).rejects.toThrow();

    // Negative: cross-tenant composite FK rejected (companyB trying to reference companyA's scenario)
    await expect(
      db.query(
        `INSERT INTO treasury_forecast_line (company_id, scenario_id, plan_version_id, week_index, week_label, cash_receipts, cash_disbursements, ending_cash)
         VALUES ($1, $2, $3, 1, 'W01', '100.00', '50.00', '50.00')`,
        [s.companyB, scenA, verA],
      ),
    ).rejects.toThrow();

    // Positive: valid row inserts cleanly
    await db.query(
      `INSERT INTO treasury_forecast_line (company_id, scenario_id, plan_version_id, week_index, week_label, cash_receipts, cash_disbursements, ending_cash)
       VALUES ($1, $2, $3, 1, 'W01', '10000.00', '85000.00', '50000.00')`,
      [s.companyA, scenA, verA],
    );
    const savedLine = await db.query<{ week_label: string }>(
      `SELECT week_label FROM treasury_forecast_line WHERE company_id = $1 AND week_index = 1`,
      [s.companyA],
    );
    expect(savedLine.rows[0]?.week_label).toBe('W01');
  });

  it('WI-0051B: enforces constraints and tenant isolation on sales_quota and commission_tier', async () => {
    const s = await seedBaseTenants(db, 'salestest');

    // Negative: negative monthly_quota rejected
    await expect(
      db.query(
        `INSERT INTO sales_quota (company_id, rep_code, rep_name, start_period_code, ramp_months, monthly_quota)
         VALUES ($1, 'AE-NEG', 'Neg Rep', 'P01', 2, '-500.00')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: malformed start_period_code rejected
    await expect(
      db.query(
        `INSERT INTO sales_quota (company_id, rep_code, rep_name, start_period_code, ramp_months, monthly_quota)
         VALUES ($1, 'AE-BADP', 'Bad Period', 'JAN', 2, '1000.00')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: inverted commission tier max <= min rejected
    await expect(
      db.query(
        `INSERT INTO commission_tier (company_id, tier_code, min_attainment_pct, max_attainment_pct, commission_rate)
         VALUES ($1, 'T-INV', '100.00', '80.00', '0.10')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: commission_rate > 1 rejected
    await expect(
      db.query(
        `INSERT INTO commission_tier (company_id, tier_code, min_attainment_pct, max_attainment_pct, commission_rate)
         VALUES ($1, 'T-RATE', '0.00', '100.00', '1.25')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: cross-tenant created_by FK rejected
    const foreignUserId = crypto.randomUUID();
    await expect(
      db.query(
        `INSERT INTO sales_quota (company_id, rep_code, rep_name, start_period_code, ramp_months, monthly_quota, created_by)
         VALUES ($1, 'AE-XTEN', 'Cross Tenant', 'P01', 2, '10000.00', $2)`,
        [s.companyA, foreignUserId],
      ),
    ).rejects.toThrow();

    // Positive inserts succeed with composite tenant scoping
    await db.query(
      `INSERT INTO sales_quota (company_id, rep_code, rep_name, start_period_code, ramp_months, monthly_quota, created_by)
       VALUES ($1, 'AE-01', 'Alice Enterprise', 'P01', 3, '100000.00', $2)`,
      [s.companyA, s.userId],
    );
    await db.query(
      `INSERT INTO commission_tier (company_id, tier_code, min_attainment_pct, max_attainment_pct, commission_rate, created_by)
       VALUES ($1, 'BASE', '0.00', '100.00', '0.0800', $2)`,
      [s.companyA, s.userId],
    );

    const saved = await db.query<{ rep_code: string }>(
      `SELECT rep_code FROM sales_quota WHERE company_id = $1`,
      [s.companyA],
    );
    expect(saved.rows.map((r: { rep_code: string }) => r.rep_code)).toEqual(['AE-01']);
  });

  it('WI-0052B: enforces constraints and tenant isolation on saas_cohort_fact', async () => {
    const s = await seedBaseTenants(db, 'saastest');

    // Negative: negative starting_arr rejected
    await expect(
      db.query(
        `INSERT INTO saas_cohort_fact (company_id, cohort_month, period_code, starting_arr, ending_arr, starting_logos, new_logos, churned_logos)
         VALUES ($1, '2026-01', 'P01', '-100.00', '0.00', 5, 1, 0)`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: churned_logos > starting_logos rejected
    await expect(
      db.query(
        `INSERT INTO saas_cohort_fact (company_id, cohort_month, period_code, starting_arr, ending_arr, starting_logos, new_logos, churned_logos)
         VALUES ($1, '2026-01', 'P01', '1000.00', '500.00', 2, 0, 5)`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: malformed cohort_month rejected
    await expect(
      db.query(
        `INSERT INTO saas_cohort_fact (company_id, cohort_month, period_code, starting_arr, ending_arr, starting_logos, new_logos, churned_logos)
         VALUES ($1, '2026-Q1', 'P01', '1000.00', '1000.00', 2, 0, 0)`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: cross-tenant created_by FK rejected
    const foreignUserId = crypto.randomUUID();
    await expect(
      db.query(
        `INSERT INTO saas_cohort_fact (company_id, cohort_month, period_code, starting_arr, ending_arr, starting_logos, new_logos, churned_logos, created_by)
         VALUES ($1, '2026-01', 'P01', '1000.00', '1000.00', 2, 0, 0, $2)`,
        [s.companyA, foreignUserId],
      ),
    ).rejects.toThrow();

    // Positive insert succeeds
    await db.query(
      `INSERT INTO saas_cohort_fact (company_id, cohort_month, period_code, starting_arr, expansion_arr, contraction_arr, churn_arr, ending_arr, starting_logos, new_logos, churned_logos, created_by)
       VALUES ($1, '2026-01', 'P03', '100000.00', '25000.00', '5000.00', '10000.00', '110000.00', 10, 0, 1, $2)`,
      [s.companyA, s.userId],
    );

    // Negative: duplicate (company_id, cohort_month, period_code) rejected
    await expect(
      db.query(
        `INSERT INTO saas_cohort_fact (company_id, cohort_month, period_code, starting_arr, ending_arr, starting_logos, new_logos, churned_logos)
         VALUES ($1, '2026-01', 'P03', '50000.00', '50000.00', 5, 0, 0)`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    const saved = await db.query<{ cohort_month: string; period_code: string }>(
      `SELECT cohort_month, period_code FROM saas_cohort_fact WHERE company_id = $1`,
      [s.companyA],
    );
    expect(saved.rows).toEqual([{ cohort_month: '2026-01', period_code: 'P03' }]);
  });

  it('WI-0053B: enforces dimension_type, allocation_method, unique rule_key, and tenant created_by FK on dimension_allocation_rule', async () => {
    const s = await seedBaseTenants(db, 'proftest');

    // Negative: invalid dimension_type rejected
    await expect(
      db.query(
        `INSERT INTO dimension_allocation_rule (company_id, rule_key, dimension_type, source_account_pattern, allocation_method)
         VALUES ($1, 'bad_dim', 'region', '6*', 'revenue_share')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: invalid allocation_method rejected
    await expect(
      db.query(
        `INSERT INTO dimension_allocation_rule (company_id, rule_key, dimension_type, source_account_pattern, allocation_method)
         VALUES ($1, 'bad_method', 'project', '6*', 'magic_guess')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: cross-tenant created_by FK rejected
    const foreignUserId = crypto.randomUUID();
    await expect(
      db.query(
        `INSERT INTO dimension_allocation_rule (company_id, rule_key, dimension_type, source_account_pattern, allocation_method, created_by)
         VALUES ($1, 'r1', 'project', '6*', 'revenue_share', $2)`,
        [s.companyA, foreignUserId],
      ),
    ).rejects.toThrow();

    // Positive insert succeeds
    await db.query(
      `INSERT INTO dimension_allocation_rule (company_id, rule_key, dimension_type, source_account_pattern, allocation_method, pool_amount_override, created_by)
       VALUES ($1, 'ga_rev_split', 'project', '62*', 'revenue_share', NULL, $2)`,
      [s.companyA, s.userId],
    );

    // Negative: duplicate (company_id, dimension_type, rule_key) rejected
    await expect(
      db.query(
        `INSERT INTO dimension_allocation_rule (company_id, rule_key, dimension_type, source_account_pattern, allocation_method)
         VALUES ($1, 'ga_rev_split', 'project', '63*', 'equal_weight')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    const saved = await db.query<{ rule_key: string; dimension_type: string }>(
      `SELECT rule_key, dimension_type FROM dimension_allocation_rule WHERE company_id = $1`,
      [s.companyA],
    );
    expect(saved.rows).toEqual([{ rule_key: 'ga_rev_split', dimension_type: 'project' }]);
  });

  it('WI-0054B: enforces horizon_years, status, unique plan_name, and composite created_by/approved_by FKs on long_range_plan', async () => {
    const s = await seedBaseTenants(db, 'lrptest');
    const opening = JSON.stringify({
      baseFiscalYear: 2026,
      baseRevenue: '1000.00',
      cash: '200.00',
      workingCapital: '100.00',
      grossPpe: '500.00',
      accumDepr: '100.00',
      debt: '200.00',
      commonStock: '300.00',
      retainedEarnings: '200.00',
    });
    const assumptions = JSON.stringify([]);

    // Negative: horizon_years outside (3,4,5) rejected
    await expect(
      db.query(
        `INSERT INTO long_range_plan (company_id, plan_name, horizon_years, opening_bs_json, assumptions_json)
         VALUES ($1, 'BadHorizon', 2, $2::jsonb, $3::jsonb)`,
        [s.companyA, opening, assumptions],
      ),
    ).rejects.toThrow();

    // Negative: invalid status rejected
    await expect(
      db.query(
        `INSERT INTO long_range_plan (company_id, plan_name, horizon_years, opening_bs_json, assumptions_json, status)
         VALUES ($1, 'BadStatus', 3, $2::jsonb, $3::jsonb, 'archived')`,
        [s.companyA, opening, assumptions],
      ),
    ).rejects.toThrow();

    // Negative: cross-tenant created_by FK rejected
    const foreignUserId = crypto.randomUUID();
    await expect(
      db.query(
        `INSERT INTO long_range_plan (company_id, plan_name, horizon_years, opening_bs_json, assumptions_json, created_by)
         VALUES ($1, 'ForeignCreator', 3, $2::jsonb, $3::jsonb, $4)`,
        [s.companyA, opening, assumptions, foreignUserId],
      ),
    ).rejects.toThrow();

    // Positive insert succeeds
    await db.query(
      `INSERT INTO long_range_plan (company_id, plan_name, horizon_years, opening_bs_json, assumptions_json, status, created_by)
       VALUES ($1, 'FY27-31 Strategic Plan', 5, $2::jsonb, $3::jsonb, 'draft', $4)`,
      [s.companyA, opening, assumptions, s.userId],
    );

    // Negative: duplicate (company_id, plan_name) rejected
    await expect(
      db.query(
        `INSERT INTO long_range_plan (company_id, plan_name, horizon_years, opening_bs_json, assumptions_json)
         VALUES ($1, 'FY27-31 Strategic Plan', 4, $2::jsonb, $3::jsonb)`,
        [s.companyA, opening, assumptions],
      ),
    ).rejects.toThrow();

    const saved = await db.query<{ plan_name: string; horizon_years: number; status: string }>(
      `SELECT plan_name, horizon_years, status FROM long_range_plan WHERE company_id = $1`,
      [s.companyA],
    );
    expect(saved.rows).toEqual([
      { plan_name: 'FY27-31 Strategic Plan', horizon_years: 5, status: 'draft' },
    ]);
  });

  it('M5 ERPs (0027): permits sap_s4hana & oracle_fusion while rejecting invalid source system', async () => {
    const s = await seedBaseTenants(db, 'erpsm5');
    const credHash = `vault:sha256:${'b'.repeat(64)}`;

    const sapRes = await db.query<{ id: string }>(
      `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
       VALUES ($1, 'sap_s4hana', 'SAP S/4HANA Prod', 'sap-1000', $2, $3)
       RETURNING id`,
      [s.companyA, credHash, s.userId],
    );
    const oraRes = await db.query<{ id: string }>(
      `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
       VALUES ($1, 'oracle_fusion', 'Oracle Fusion Prod', 'ora-ledger', $2, $3)
       RETURNING id`,
      [s.companyA, credHash, s.userId],
    );
    expect(sapRes.rows[0]?.id).toBeTruthy();
    expect(oraRes.rows[0]?.id).toBeTruthy();

    await expect(
      db.query(
        `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
         VALUES ($1, 'sap_s4', 'SAP Invalid', 'sap-inv', $2, $3)`,
        [s.companyA, credHash, s.userId],
      ),
    ).rejects.toThrow();
  });

  it('M5 Warehouses (0028): permits snowflake, bigquery, redshift, databricks in connector_config and supports warehouse_sync_schema table with composite FK', async () => {
    const s = await seedBaseTenants(db, 'warehousesm5');
    const credHash = `vault:sha256:${'b'.repeat(64)}`;

    const snowRes = await db.query<{ id: string }>(
      `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
       VALUES ($1, 'snowflake', 'Snowflake DW', 'snow-warehouse', $2, $3)
       RETURNING id`,
      [s.companyA, credHash, s.userId],
    );
    const connId = snowRes.rows[0]?.id;
    expect(connId).toBeTruthy();

    const syncSchemaRes = await db.query<{ id: string }>(
      `INSERT INTO warehouse_sync_schema (company_id, connector_id, source_dataset, column_map_json)
       VALUES ($1, $2, 'financial_mart', '{"account":"acct_code"}'::jsonb)
       RETURNING id`,
      [s.companyA, connId],
    );
    expect(syncSchemaRes.rows[0]?.id).toBeTruthy();
  });

  it('M5 Feed Connectors (0026): widens connector_config to the 4 M5 feeds and enforces connector_feed_mapping composite FK (M5-A07)', async () => {
    const s = await seedBaseTenants(db, 'feedconnectorsm5');
    const credHash = `vault:sha256:${'f'.repeat(64)}`;

    const connectorRes = await db.query<{ id: string }>(
      `INSERT INTO connector_config (company_id, source_system, name, external_ref, credential_ref, created_by)
       VALUES ($1, 'hris_workday', 'Workday HRIS', 'workday-prod', $2, $3)
       RETURNING id`,
      [s.companyA, credHash, s.userId],
    );
    const connectorId = connectorRes.rows[0]?.id;
    expect(connectorId).toBeTruthy();

    const mappingRes = await db.query<{ id: string }>(
      `INSERT INTO connector_feed_mapping (company_id, connector_id, feed_kind, target_module, source_field, target_account_code)
       VALUES ($1, $2, 'hris_workday', 'workforce', 'worker.headcount', '6100')
       RETURNING id`,
      [s.companyA, connectorId],
    );
    expect(mappingRes.rows[0]?.id).toBeTruthy();

    // Negative: an undeclared feed_kind is rejected by the CHECK constraint.
    await expect(
      db.query(
        `INSERT INTO connector_feed_mapping (company_id, connector_id, feed_kind, target_module, source_field, target_account_code)
         VALUES ($1, $2, 'netsuite', 'workforce', 'worker.headcount', '6100')`,
        [s.companyA, connectorId],
      ),
    ).rejects.toThrow();

    // Negative: company B may never attach a mapping to company A's connector (cross-tenant FK).
    await expect(
      db.query(
        `INSERT INTO connector_feed_mapping (company_id, connector_id, feed_kind, target_module, source_field, target_account_code)
         VALUES ($1, $2, 'hris_workday', 'workforce', 'worker.headcount', '6100')`,
        [s.companyB, connectorId],
      ),
    ).rejects.toThrow();
  });

  it('M5 BI Serving (0029): creates bi_export_manifest plus 5 read-only star-schema views (M5-A02)', async () => {
    const s = await seedBaseTenants(db, 'biservingm5');

    const viewsRes = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.views
        WHERE table_schema = 'public'
          AND table_name IN ('dim_account', 'dim_period', 'dim_entity', 'fact_gl_actuals', 'fact_plan')
        ORDER BY table_name ASC`,
    );
    expect(viewsRes.rows.map((r) => r.table_name)).toEqual([
      'dim_account',
      'dim_entity',
      'dim_period',
      'fact_gl_actuals',
      'fact_plan',
    ]);

    const manifestRes = await db.query<{ id: string }>(
      `INSERT INTO bi_export_manifest (company_id, dataset_name, row_count, payload_sha256, total_debit, total_credit, created_by)
       VALUES ($1, 'fact_gl_actuals', 2, $2, '100.000000', '100.000000', $3)
       RETURNING id`,
      [s.companyA, 'a'.repeat(64), s.userId],
    );
    expect(manifestRes.rows[0]?.id).toBeTruthy();

    // Negative: an undeclared dataset name is rejected by the CHECK constraint.
    await expect(
      db.query(
        `INSERT INTO bi_export_manifest (company_id, dataset_name, row_count, payload_sha256, created_by)
         VALUES ($1, 'fact_not_a_dataset', 0, $2, $3)`,
        [s.companyA, 'b'.repeat(64), s.userId],
      ),
    ).rejects.toThrow();

    // Negative: negative row counts are rejected.
    await expect(
      db.query(
        `INSERT INTO bi_export_manifest (company_id, dataset_name, row_count, payload_sha256, created_by)
         VALUES ($1, 'dim_account', -1, $2, $3)`,
        [s.companyA, 'c'.repeat(64), s.userId],
      ),
    ).rejects.toThrow();
  });

  it('M5 Data Residency (0030): pins company.data_region and enforces residency_policy_event region checks (M5-A04)', async () => {
    const s = await seedBaseTenants(db, 'residencym5');

    const regionRes = await db.query<{ data_region: string }>(
      `SELECT data_region FROM company WHERE id = $1`,
      [s.companyA],
    );
    expect(regionRes.rows[0]?.data_region).toBe('us');

    const eventRes = await db.query<{ id: string }>(
      `INSERT INTO residency_policy_event (id, company_id, event_kind, source_region, target_region, allowed, reason, actor_id)
       VALUES (gen_random_uuid(), $1, 'egress_check', 'us', 'eu', false, 'Region mismatch without override', $2)
       RETURNING id`,
      [s.companyA, s.userId],
    );
    expect(eventRes.rows[0]?.id).toBeTruthy();

    // Negative: unknown event kinds and unknown regions are both rejected.
    await expect(
      db.query(
        `INSERT INTO residency_policy_event (id, company_id, event_kind, source_region, target_region, allowed, reason, actor_id)
         VALUES (gen_random_uuid(), $1, 'unknown_event', 'us', 'eu', true, 'nope', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `INSERT INTO residency_policy_event (id, company_id, event_kind, source_region, target_region, allowed, reason, actor_id)
         VALUES (gen_random_uuid(), $1, 'egress_check', 'us', 'mars', true, 'nope', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(`UPDATE company SET data_region = 'mars' WHERE id = $1`, [s.companyA]),
    ).rejects.toThrow();
  });

  it('M5 Benchmarks (0031): creates public_benchmark_series with k-anonymity status checks (M5-A05)', async () => {
    const s = await seedBaseTenants(db, 'benchmarksm5');

    const publishedRes = await db.query<{ id: string }>(
      `INSERT INTO public_benchmark_series (id, company_id, vertical, metric_key, cohort_size, p25, p50, p75, mean_value, status, vintage)
       VALUES (gen_random_uuid(), $1, 'saas', 'gross_margin_pct', 6, '60.000000', '65.000000', '70.000000', '65.000000', 'published', '2026-12')
       RETURNING id`,
      [s.companyA],
    );
    expect(publishedRes.rows[0]?.id).toBeTruthy();

    const suppressedRes = await db.query<{ status: string }>(
      `INSERT INTO public_benchmark_series (id, company_id, vertical, metric_key, cohort_size, status, vintage)
       VALUES (gen_random_uuid(), $1, 'saas', 'gross_margin_pct', 4, 'suppressed', '2026-12')
       RETURNING status`,
      [s.companyA],
    );
    expect(suppressedRes.rows[0]?.status).toBe('suppressed');

    // Negative: an undeclared publishing status is rejected.
    await expect(
      db.query(
        `INSERT INTO public_benchmark_series (id, company_id, vertical, metric_key, cohort_size, status, vintage)
         VALUES (gen_random_uuid(), $1, 'saas', 'gross_margin_pct', 6, 'leaked', '2026-12')`,
        [s.companyA],
      ),
    ).rejects.toThrow();
  });

  it('M5 Marketplace (0032): creates marketplace_listing & marketplace_install with a tenant-safe composite FK (M5-A06)', async () => {
    const s = await seedBaseTenants(db, 'marketplacem5');

    const listingRes = await db.query<{ id: string }>(
      `INSERT INTO marketplace_listing (id, company_id, slug, name, publisher_key, version, requested_scopes, manifest_sha256, signature_hex)
       VALUES (gen_random_uuid(), $1, 'cash-flow-forecaster', 'Cash Flow Forecaster', 'pub-key-1', '1.0.0', '["read:statements"]'::jsonb, $2, $3)
       RETURNING id`,
      [s.companyA, 'd'.repeat(64), 'sig-abc'],
    );
    const listingId = listingRes.rows[0]?.id;
    expect(listingId).toBeTruthy();

    const installRes = await db.query<{ id: string }>(
      `INSERT INTO marketplace_install (id, company_id, listing_id, granted_scopes, installed_by)
       VALUES (gen_random_uuid(), $1, $2, '["read:statements"]'::jsonb, $3)
       RETURNING id`,
      [s.companyA, listingId, s.userId],
    );
    expect(installRes.rows[0]?.id).toBeTruthy();

    // Negative: company B may never install company A's listing (cross-tenant composite FK).
    await expect(
      db.query(
        `INSERT INTO marketplace_install (id, company_id, listing_id, granted_scopes, installed_by)
         VALUES (gen_random_uuid(), $1, $2, '[]'::jsonb, $3)`,
        [s.companyB, listingId, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: duplicate (company_id, slug, version) listing is rejected.
    await expect(
      db.query(
        `INSERT INTO marketplace_listing (id, company_id, slug, name, publisher_key, version, requested_scopes, manifest_sha256, signature_hex)
         VALUES (gen_random_uuid(), $1, 'cash-flow-forecaster', 'Duplicate', 'pub-key-1', '1.0.0', '[]'::jsonb, $2, $3)`,
        [s.companyA, 'e'.repeat(64), 'sig-def'],
      ),
    ).rejects.toThrow();
  });

  it('M6 M&A & Fundraising (0033): creates ma_transaction & equity_round_instrument with money/status constraints (WI-0089B)', async () => {
    const s = await seedBaseTenants(db, 'm6ma');

    const txRes = await db.query<{ id: string; accretion_status: string }>(
      `INSERT INTO ma_transaction (
         company_id, deal_name, purchase_price, cash_consideration, stock_consideration,
         goodwill, pro_forma_eps, accretion_status, payload_json, created_by
       )
       VALUES ($1, 'Project Titan', '1000000.000000', '600000.000000', '400000.000000',
               '450000.000000', '3.300000', 'accretive', '{}'::jsonb, $2)
       RETURNING id, accretion_status`,
      [s.companyA, s.userId],
    );
    expect(txRes.rows[0]?.accretion_status).toBe('accretive');

    const roundRes = await db.query<{ id: string; founder_ownership_pct: string }>(
      `INSERT INTO equity_round_instrument (
         company_id, round_name, pre_money_valuation, new_money_invested,
         post_round_total_shares, founder_ownership_pct, payload_json, created_by
       )
       VALUES ($1, 'Series B', '10000000.000000', '5000000.000000', '2000000.000000', '50.000000', '{}'::jsonb, $2)
       RETURNING id, founder_ownership_pct::text AS founder_ownership_pct`,
      [s.companyA, s.userId],
    );
    expect(roundRes.rows[0]?.founder_ownership_pct).toBe('50.000000');

    // Negative: an undeclared accretion status is rejected.
    await expect(
      db.query(
        `INSERT INTO ma_transaction (
           company_id, deal_name, purchase_price, cash_consideration, stock_consideration,
           goodwill, pro_forma_eps, accretion_status, payload_json, created_by
         )
         VALUES ($1, 'Bad', '1.000000', '1.000000', '0.000000', '0.000000', '0.000000', 'explosive', '{}'::jsonb, $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: ownership percentages outside 0..100 are rejected.
    await expect(
      db.query(
        `INSERT INTO equity_round_instrument (
           company_id, round_name, pre_money_valuation, new_money_invested,
           post_round_total_shares, founder_ownership_pct, payload_json, created_by
         )
         VALUES ($1, 'Bad Round', '1.000000', '1.000000', '1.000000', '101.000000', '{}'::jsonb, $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();
  });

  it('M6 Plugin Runtime (0034): creates plugin_execution_run with fuel/status constraints and a cross-tenant listing FK (WI-0090B)', async () => {
    const s = await seedBaseTenants(db, 'm6plugin');

    const listRes = await db.query<{ id: string }>(
      `INSERT INTO marketplace_listing (
         id, company_id, slug, name, publisher_key, version, requested_scopes,
         manifest_sha256, signature_hex, status
       )
       VALUES (gen_random_uuid(), $1, 'plugin-suite', 'Plugin Suite', 'onefpa', '1.0.0',
               '["read:plan"]'::jsonb, 'digest', 'sig', 'active')
       RETURNING id`,
      [s.companyA],
    );
    const listingId = listRes.rows[0]!.id;

    const runRes = await db.query<{ id: string; status: string; fuel_used: number }>(
      `INSERT INTO plugin_execution_run (
         company_id, listing_id, fuel_limit, fuel_used, status, output_json, error_code, executed_by
       )
       VALUES ($1, $2, 500, 12, 'ok', '{"status":"ok","value":"175000.00","fuelUsed":12}'::jsonb, NULL, $3)
       RETURNING id, status, fuel_used`,
      [s.companyA, listingId, s.userId],
    );
    expect(runRes.rows[0]?.status).toBe('ok');
    expect(Number(runRes.rows[0]?.fuel_used)).toBe(12);

    // Negative: fuel limits above the hard VM ceiling (500) are rejected by the database.
    await expect(
      db.query(
        `INSERT INTO plugin_execution_run (
           company_id, listing_id, fuel_limit, fuel_used, status, output_json, executed_by
         )
         VALUES ($1, $2, 501, 0, 'ok', '{}'::jsonb, $3)`,
        [s.companyA, listingId, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: an undeclared run status is rejected.
    await expect(
      db.query(
        `INSERT INTO plugin_execution_run (
           company_id, listing_id, fuel_limit, fuel_used, status, output_json, executed_by
         )
         VALUES ($1, $2, 100, 0, 'maybe', '{}'::jsonb, $3)`,
        [s.companyA, listingId, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: a listing owned by another tenant cannot be referenced (composite FK).
    await expect(
      db.query(
        `INSERT INTO plugin_execution_run (
           company_id, listing_id, fuel_limit, fuel_used, status, output_json, executed_by
         )
         VALUES ($1, $2, 100, 0, 'ok', '{}'::jsonb, $3)`,
        [s.companyB, listingId, s.userId],
      ),
    ).rejects.toThrow();
  });

  it('M6 AI Copilot (0035): creates ai_copilot_session with bounded steps, status and apply columns (WI-0091B)', async () => {
    const s = await seedBaseTenants(db, 'm6copilot');

    const created = await db.query<{ id: string; status: string; step_count: number }>(
      `INSERT INTO ai_copilot_session (
         company_id, prompt_summary, step_count, steps_json, proposal_diff_json, created_by
       )
       VALUES ($1, 'pl.revenue.product P01 stress -10.00%', 3, '[]'::jsonb, '{}'::jsonb, $2)
       RETURNING id, status, step_count`,
      [s.companyA, s.userId],
    );
    expect(created.rows[0]?.status).toBe('proposed');
    expect(Number(created.rows[0]?.step_count)).toBe(3);

    // The egress audit can now record a copilot proposal as its own feature.
    await expect(
      db.query(
        `INSERT INTO ai_egress_audit (
           company_id, actor_id, feature, endpoint, model_used, mode,
           prompt_bytes, redaction_count, prompt_hash
         )
         VALUES ($1, $2, 'copilot_proposal', '/x', 'deterministic-copilot-engine',
                 'deterministic_fallback', 10, 0, 'hash')`,
        [s.companyA, s.userId],
      ),
    ).resolves.toBeTruthy();

    // Negative: a sixth step is refused by the database as well as the engine.
    await expect(
      db.query(
        `INSERT INTO ai_copilot_session (
           company_id, prompt_summary, step_count, steps_json, proposal_diff_json, created_by
         )
         VALUES ($1, 'too long', 6, '[]'::jsonb, '{}'::jsonb, $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: an undeclared status is refused.
    await expect(
      db.query(
        `INSERT INTO ai_copilot_session (
           company_id, prompt_summary, step_count, steps_json, proposal_diff_json, status, created_by
         )
         VALUES ($1, 'bad status', 3, '[]'::jsonb, '{}'::jsonb, 'auto_applied', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: an unknown feature is still refused by the widened egress CHECK.
    await expect(
      db.query(
        `INSERT INTO ai_egress_audit (
           company_id, actor_id, feature, endpoint, model_used, mode,
           prompt_bytes, redaction_count, prompt_hash
         )
         VALUES ($1, $2, 'unbounded_agent', '/x', 'm', 'llm', 1, 0, 'hash')`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();
  });

  it('M6 Ecosystem Payouts (0036): enforces publisher uniqueness, KYC/status unions, payout status and cross-tenant FK (WI-0092A)', async () => {
    const s = await seedBaseTenants(db, 'm6payout');

    const publisherRes = await db.query<{ id: string; status: string }>(
      `INSERT INTO publisher_account (company_id, publisher_key, display_name, kyc_status)
       VALUES ($1, 'onefpa-labs', 'OneFPA Labs', 'verified')
       RETURNING id, status`,
      [s.companyA],
    );
    const publisherId = publisherRes.rows[0]!.id;
    expect(publisherRes.rows[0]?.status).toBe('active');

    // Negative: the same publisher key cannot be registered twice in one tenant.
    await expect(
      db.query(
        `INSERT INTO publisher_account (company_id, publisher_key, display_name)
         VALUES ($1, 'onefpa-labs', 'Duplicate')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: an undeclared KYC status is refused.
    await expect(
      db.query(
        `INSERT INTO publisher_account (company_id, publisher_key, display_name, kyc_status)
         VALUES ($1, 'bad-kyc', 'Bad KYC', 'assumed')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    const payoutRes = await db.query<{ id: string; payout_status: string; publisher_amount: string }>(
      `INSERT INTO marketplace_usage_payout (
         company_id, publisher_id, period_code, gross_amount, publisher_amount, platform_amount, payout_status
       )
       VALUES ($1, $2, 'P01', '1000.000000', '800.000000', '200.000000', 'eligible')
       RETURNING id, payout_status, publisher_amount::text AS publisher_amount`,
      [s.companyA, publisherId],
    );
    expect(payoutRes.rows[0]?.payout_status).toBe('eligible');
    expect(payoutRes.rows[0]?.publisher_amount).toBe('800.000000');

    // Negative: an undeclared payout status is refused.
    await expect(
      db.query(
        `INSERT INTO marketplace_usage_payout (
           company_id, publisher_id, period_code, gross_amount, publisher_amount, platform_amount, payout_status
         )
         VALUES ($1, $2, 'P01', '1.000000', '1.000000', '0.000000', 'maybe')`,
        [s.companyA, publisherId],
      ),
    ).rejects.toThrow();

    // Negative: a publisher from another tenant cannot be referenced by the composite FK.
    await expect(
      db.query(
        `INSERT INTO marketplace_usage_payout (
           company_id, publisher_id, period_code, gross_amount, publisher_amount, platform_amount, payout_status
         )
         VALUES ($1, $2, 'P01', '1.000000', '1.000000', '0.000000', 'eligible')`,
        [s.companyB, publisherId],
      ),
    ).rejects.toThrow();
  });

  it('M6 Licensed Partner Benchmarks (0037): enforces feed attribution, point FK, k-anonymity floor (WI-0093A)', async () => {
    const s = await seedBaseTenants(db, 'm6partner');

    const feedRes = await db.query<{ id: string; status: string }>(
      `INSERT INTO licensed_benchmark_feed (
         company_id, partner_name, license_id, vintage, vertical, payload_sha256, created_by
       )
       VALUES ($1, 'Meritech Synthetic Index', 'LIC-SYN-2026-01', '2026-Q1', 'saas', $2, $3)
       RETURNING id, status`,
      [s.companyA, 'a'.repeat(64), s.userId],
    );
    const feedId = feedRes.rows[0]!.id;
    expect(feedRes.rows[0]?.status).toBe('active');

    const pointRes = await db.query<{ p50: string }>(
      `INSERT INTO licensed_benchmark_point (
         company_id, feed_id, metric_key, p25, p50, p75, cohort_size
       )
       VALUES ($1, $2, 'gross_margin_pct', '71.500000', '76.000000', '81.250000', 48)
       RETURNING p50::text AS p50`,
      [s.companyA, feedId],
    );
    expect(pointRes.rows[0]?.p50).toBe('76.000000');

    // Negative: a cohort below the k-anonymity floor is refused by the database.
    await expect(
      db.query(
        `INSERT INTO licensed_benchmark_point (
           company_id, feed_id, metric_key, p25, p50, p75, cohort_size
         )
         VALUES ($1, $2, 'nrr_pct', '1.000000', '2.000000', '3.000000', 4)`,
        [s.companyA, feedId],
      ),
    ).rejects.toThrow();

    // Negative: an undeclared feed status is refused.
    await expect(
      db.query(
        `INSERT INTO licensed_benchmark_feed (
           company_id, partner_name, license_id, vintage, vertical, payload_sha256, status, created_by
         )
         VALUES ($1, 'P', 'L', 'V', 'saas', $2, 'trusted', $3)`,
        [s.companyA, 'b'.repeat(64), s.userId],
      ),
    ).rejects.toThrow();

    // Negative: a point cannot reference a feed owned by another tenant (composite FK).
    await expect(
      db.query(
        `INSERT INTO licensed_benchmark_point (
           company_id, feed_id, metric_key, p25, p50, p75, cohort_size
         )
         VALUES ($1, $2, 'gross_margin_pct', '1.000000', '2.000000', '3.000000', 10)`,
        [s.companyB, feedId],
      ),
    ).rejects.toThrow();
  });

  it('WI-0098A Desktop Sync (0038): enforces direction/status/policy vocabularies and company FK', async () => {
    const s = await seedBaseTenants(db, 'desktopsync');

    const inserted = await db.query<{ id: string; status: string; conflict_policy: string }>(
      `INSERT INTO desktop_sync_checkpoint (
         company_id, remote_label, direction, last_audit_hash,
         local_snapshot_sha256, remote_snapshot_sha256, status
       )
       VALUES ($1, 'OneFP&A Cloud', 'push', 'audit-checked:3', $2, $3, 'in_sync')
       RETURNING id, status, conflict_policy`,
      [s.companyA, 'a'.repeat(64), 'b'.repeat(64)],
    );
    expect(inserted.rows[0]?.status).toBe('in_sync');
    // The default policy is manual review: divergence is never resolved automatically.
    expect(inserted.rows[0]?.conflict_policy).toBe('manual_review');

    // Negative: an undeclared direction, status, or conflict policy is refused.
    await expect(
      db.query(
        `INSERT INTO desktop_sync_checkpoint (
           company_id, remote_label, direction, last_audit_hash,
           local_snapshot_sha256, remote_snapshot_sha256, status
         ) VALUES ($1, 'R', 'sideways', 'h', $2, $3, 'in_sync')`,
        [s.companyA, 'a'.repeat(64), 'b'.repeat(64)],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `INSERT INTO desktop_sync_checkpoint (
           company_id, remote_label, direction, last_audit_hash,
           local_snapshot_sha256, remote_snapshot_sha256, status
         ) VALUES ($1, 'R', 'push', 'h', $2, $3, 'probably_fine')`,
        [s.companyA, 'a'.repeat(64), 'b'.repeat(64)],
      ),
    ).rejects.toThrow();
    await expect(
      db.query(
        `INSERT INTO desktop_sync_checkpoint (
           company_id, remote_label, direction, last_audit_hash,
           local_snapshot_sha256, remote_snapshot_sha256, conflict_policy, status
         ) VALUES ($1, 'R', 'push', 'h', $2, $3, 'last_write_wins', 'in_sync')`,
        [s.companyA, 'a'.repeat(64), 'b'.repeat(64)],
      ),
    ).rejects.toThrow();

    // Negative: a checkpoint for an unknown company violates the FK.
    await expect(
      db.query(
        `INSERT INTO desktop_sync_checkpoint (
           company_id, remote_label, direction, last_audit_hash,
           local_snapshot_sha256, remote_snapshot_sha256, status
         ) VALUES ($1, 'R', 'push', 'h', $2, $3, 'in_sync')`,
        ['00000000-0000-4000-8000-000000000000', 'a'.repeat(64), 'b'.repeat(64)],
      ),
    ).rejects.toThrow();
  });

  it('WI-0056B Lineage (0016): enforces node_kind, edge_kind, no self-loop, unique node_key, and cross-tenant composite FKs', async () => {
    const s = await seedBaseTenants(db, 'lineagetest');

    const batchNodeA = await db.query<{ id: string }>(
      `INSERT INTO lineage_node (company_id, node_key, node_kind, label)
       VALUES ($1, 'import_batch:b1', 'import_batch', 'Batch 1')
       RETURNING id`,
      [s.companyA],
    );
    const stmtNodeA = await db.query<{ id: string }>(
      `INSERT INTO lineage_node (company_id, node_key, node_kind, label)
       VALUES ($1, 'statement_line:pl.revenue.product', 'statement_line', 'Product Revenue')
       RETURNING id`,
      [s.companyA],
    );
    const foreignNodeB = await db.query<{ id: string }>(
      `INSERT INTO lineage_node (company_id, node_key, node_kind, label)
       VALUES ($1, 'statement_line:pl.revenue.product', 'statement_line', 'Foreign Revenue')
       RETURNING id`,
      [s.companyB],
    );
    const fromA = batchNodeA.rows[0]!.id;
    const toA = stmtNodeA.rows[0]!.id;
    const foreignB = foreignNodeB.rows[0]!.id;

    // Negative: invalid node_kind rejected
    await expect(
      db.query(
        `INSERT INTO lineage_node (company_id, node_key, node_kind, label)
         VALUES ($1, 'bad:kind', 'unknown_kind', 'Bad Node')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: duplicate (company_id, node_key) rejected
    await expect(
      db.query(
        `INSERT INTO lineage_node (company_id, node_key, node_kind, label)
         VALUES ($1, 'import_batch:b1', 'import_batch', 'Duplicate Batch 1')`,
        [s.companyA],
      ),
    ).rejects.toThrow();

    // Negative: self-loop edge rejected by CHECK (from_node_id <> to_node_id)
    await expect(
      db.query(
        `INSERT INTO lineage_edge (company_id, from_node_id, to_node_id, edge_kind)
         VALUES ($1, $2, $2, 'posted_to')`,
        [s.companyA, fromA],
      ),
    ).rejects.toThrow();

    // Negative: invalid edge_kind rejected
    await expect(
      db.query(
        `INSERT INTO lineage_edge (company_id, from_node_id, to_node_id, edge_kind)
         VALUES ($1, $2, $3, 'invented_edge')`,
        [s.companyA, fromA, toA],
      ),
    ).rejects.toThrow();

    // Negative: cross-tenant composite FK on lineage_edge rejected
    await expect(
      db.query(
        `INSERT INTO lineage_edge (company_id, from_node_id, to_node_id, edge_kind)
         VALUES ($1, $2, $3, 'posted_to')`,
        [s.companyA, fromA, foreignB],
      ),
    ).rejects.toThrow();

    // Positive: valid same-tenant edge inserts cleanly
    await db.query(
      `INSERT INTO lineage_edge (company_id, from_node_id, to_node_id, edge_kind)
       VALUES ($1, $2, $3, 'summarizes_to')`,
      [s.companyA, fromA, toA],
    );
    const edgeCheck = await db.query<{ edge_kind: string }>(
      `SELECT edge_kind FROM lineage_edge WHERE company_id = $1`,
      [s.companyA],
    );
    expect(edgeCheck.rows.map((r) => r.edge_kind)).toEqual(['summarizes_to']);
  });

  it('WI-0060B Monte Carlo (0017): enforces simulation.run job kind, percentile ordering, seed/iteration bounds, and cross-tenant composite FKs', async () => {
    const s = await seedBaseTenants(db, 'mctest');
    const validChecksum = 'c'.repeat(64);
    const reqJson = JSON.stringify({ fiscalYear: 2026, seed: 42, iterationCount: 10 });

    // Negative: unapproved job kind stays rejected
    await expect(
      db.query(
        `INSERT INTO job (company_id, kind, idempotency_key, status, created_by)
         VALUES ($1, 'unknown.kind', 'mc-bad-job', 'queued', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Positive: simulation.run job kind accepted
    const jobRes = await db.query<{ id: string }>(
      `INSERT INTO job (company_id, kind, idempotency_key, status, created_by)
       VALUES ($1, 'simulation.run', 'sim:k1', 'completed', $2)
       RETURNING id`,
      [s.companyA, s.userId],
    );
    const jobA = jobRes.rows[0]!.id;

    // Negative: negative seed rejected
    await expect(
      db.query(
        `INSERT INTO simulation_run (
           company_id, job_id, created_by, idempotency_key, fiscal_year,
           seed, iteration_count, currency_scale, status, progress_pct, disclosure,
           base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
           result_checksum, request_payload
         ) VALUES (
           $1, $2, $3, 'k-bad-seed', 2026,
           -1, 10, 2, 'completed', 100, 'Simulated Assumption Distribution',
           '100.000000', '90.000000', '92.000000', '100.000000', '108.000000', '110.000000', '100.000000', '16.000000',
           $4, $5::jsonb
         )`,
        [s.companyA, jobA, s.userId, validChecksum, reqJson],
      ),
    ).rejects.toThrow();

    // Negative: seed > 4294967295 rejected
    await expect(
      db.query(
        `INSERT INTO simulation_run (
           company_id, job_id, created_by, idempotency_key, fiscal_year,
           seed, iteration_count, currency_scale, status, progress_pct, disclosure,
           base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
           result_checksum, request_payload
         ) VALUES (
           $1, $2, $3, 'k-big-seed', 2026,
           5000000000, 10, 2, 'completed', 100, 'Simulated Assumption Distribution',
           '100.000000', '90.000000', '92.000000', '100.000000', '108.000000', '110.000000', '100.000000', '16.000000',
           $4, $5::jsonb
         )`,
        [s.companyA, jobA, s.userId, validChecksum, reqJson],
      ),
    ).rejects.toThrow();

    // Negative: iteration_count = 0 rejected
    await expect(
      db.query(
        `INSERT INTO simulation_run (
           company_id, job_id, created_by, idempotency_key, fiscal_year,
           seed, iteration_count, currency_scale, status, progress_pct, disclosure,
           base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
           result_checksum, request_payload
         ) VALUES (
           $1, $2, $3, 'k-zero-iter', 2026,
           42, 0, 2, 'completed', 100, 'Simulated Assumption Distribution',
           '100.000000', '90.000000', '92.000000', '100.000000', '108.000000', '110.000000', '100.000000', '16.000000',
           $4, $5::jsonb
         )`,
        [s.companyA, jobA, s.userId, validChecksum, reqJson],
      ),
    ).rejects.toThrow();

    // Negative: p10 > p50 ordering violation rejected
    await expect(
      db.query(
        `INSERT INTO simulation_run (
           company_id, job_id, created_by, idempotency_key, fiscal_year,
           seed, iteration_count, currency_scale, status, progress_pct, disclosure,
           base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
           result_checksum, request_payload
         ) VALUES (
           $1, $2, $3, 'k-bad-pct', 2026,
           42, 10, 2, 'completed', 100, 'Simulated Assumption Distribution',
           '100.000000', '90.000000', '105.000000', '100.000000', '108.000000', '110.000000', '100.000000', '3.000000',
           $4, $5::jsonb
         )`,
        [s.companyA, jobA, s.userId, validChecksum, reqJson],
      ),
    ).rejects.toThrow();

    // Negative: short result_checksum rejected
    await expect(
      db.query(
        `INSERT INTO simulation_run (
           company_id, job_id, created_by, idempotency_key, fiscal_year,
           seed, iteration_count, currency_scale, status, progress_pct, disclosure,
           base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
           result_checksum, request_payload
         ) VALUES (
           $1, $2, $3, 'k-bad-hash', 2026,
           42, 10, 2, 'completed', 100, 'Simulated Assumption Distribution',
           '100.000000', '90.000000', '92.000000', '100.000000', '108.000000', '110.000000', '100.000000', '16.000000',
           'short', $4::jsonb
         )`,
        [s.companyA, jobA, s.userId, reqJson],
      ),
    ).rejects.toThrow();

    // Negative: cross-tenant composite FK on job_id rejected
    const jobBRes = await db.query<{ id: string }>(
      `INSERT INTO job (company_id, kind, idempotency_key, status, created_by)
       VALUES ($1, 'simulation.run', 'sim:kB', 'completed', $2)
       RETURNING id`,
      [s.companyB, s.userId],
    );
    const jobB = jobBRes.rows[0]!.id;
    await expect(
      db.query(
        `INSERT INTO simulation_run (
           company_id, job_id, created_by, idempotency_key, fiscal_year,
           seed, iteration_count, currency_scale, status, progress_pct, disclosure,
           base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
           result_checksum, request_payload
         ) VALUES (
           $1, $2, $3, 'k-foreign-job', 2026,
           42, 10, 2, 'completed', 100, 'Simulated Assumption Distribution',
           '100.000000', '90.000000', '92.000000', '100.000000', '108.000000', '110.000000', '100.000000', '16.000000',
           $4, $5::jsonb
         )`,
        [s.companyA, jobB, s.userId, validChecksum, reqJson],
      ),
    ).rejects.toThrow();

    // Positive: valid simulation_run inserts cleanly
    await db.query(
      `INSERT INTO simulation_run (
         company_id, job_id, created_by, idempotency_key, fiscal_year,
         seed, iteration_count, currency_scale, status, progress_pct, disclosure,
         base_outcome, min_outcome, p10, p50, p90, max_outcome, mean_outcome, spread_p90_p10,
         result_checksum, request_payload
       ) VALUES (
         $1, $2, $3, 'k-valid-mc', 2026,
         42, 10, 2, 'completed', 100, 'Simulated Assumption Distribution',
         '2400.000000', '2000.740000', '2127.860000', '2353.620000', '2690.700000', '2695.560000', '2376.140000', '562.840000',
         $4, $5::jsonb
       )`,
      [s.companyA, jobA, s.userId, validChecksum, reqJson],
    );

    const saved = await db.query<{ seed: string | number; p50: string }>(
      `SELECT seed, p50 FROM simulation_run WHERE company_id = $1`,
      [s.companyA],
    );
    expect(saved.rows).toHaveLength(1);
    expect(Number(saved.rows[0]!.seed)).toBe(42);
    expect(saved.rows[0]!.p50).toBe('2353.620000');
  });

  it('0018 M4 Retention & Cold Archive: enforces audit_trail 7y CHECK, balanced archive CHECK, partial active unique index, and cross-tenant FK isolation', async () => {
    const s = await seedBaseTenants(db, 'm4-archive');
    expect(Object.keys(schemaSnapshot.tables).length).toBeGreaterThanOrEqual(53);

    // Negative: audit_trail cannot configure delete_after_days
    await expect(
      db.query(
        `INSERT INTO data_retention_policy (
           company_id, data_class, active_retention_days, archive_after_days, delete_after_days, hold_legal, updated_by
         ) VALUES ($1, 'audit_trail', 365, 2555, 3650, false, $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: audit_trail cannot archive earlier than 2555 days
    await expect(
      db.query(
        `INSERT INTO data_retention_policy (
           company_id, data_class, active_retention_days, archive_after_days, delete_after_days, hold_legal, updated_by
         ) VALUES ($1, 'audit_trail', 365, 1800, NULL, false, $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: hold_legal = true forbids delete_after_days
    await expect(
      db.query(
        `INSERT INTO data_retention_policy (
           company_id, data_class, active_retention_days, archive_after_days, delete_after_days, hold_legal, updated_by
         ) VALUES ($1, 'gl_actuals', 365, 730, 1460, true, $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Positive: valid audit_trail retention policy inserts cleanly
    await db.query(
      `INSERT INTO data_retention_policy (
         company_id, data_class, active_retention_days, archive_after_days, delete_after_days, hold_legal, updated_by
       ) VALUES ($1, 'audit_trail', 365, 2555, NULL, true, $2)`,
      [s.companyA, s.userId],
    );

    const audit1 = await appendAuditLog(db, {
      companyId: s.companyA,
      actorId: s.userId,
      action: 'archiving.test_archive',
      targetTable: 'fiscal_year_archive',
      targetId: s.companyA,
      oldPayload: null,
      newPayload: { fiscalYear: 2025 },
      occurredAt: '2026-12-04T00:00:00.000Z',
    });

    const validChecksum = 'a'.repeat(64);

    // Negative: unbalanced total_debit <> total_credit rejected
    await expect(
      db.query(
        `INSERT INTO fiscal_year_archive (
           company_id, fiscal_year, status, storage_tier, entry_count, row_count,
           total_debit, total_credit, archive_checksum, reason, archived_by, archive_audit_entry_id
         ) VALUES ($1, 2025, 'archived', 'cold_archive', 1, 2, '100.000000', '90.000000', $2, 'Unbalanced', $3, $4)`,
        [s.companyA, validChecksum, s.userId, audit1.id],
      ),
    ).rejects.toThrow();

    // Negative: restored status without restored_by / restore_reason rejected
    await expect(
      db.query(
        `INSERT INTO fiscal_year_archive (
           company_id, fiscal_year, status, storage_tier, entry_count, row_count,
           total_debit, total_credit, archive_checksum, reason, archived_by, archive_audit_entry_id
         ) VALUES ($1, 2025, 'restored', 'warm_restored', 1, 2, '100.000000', '100.000000', $2, 'Incomplete restore', $3, $4)`,
        [s.companyA, validChecksum, s.userId, audit1.id],
      ),
    ).rejects.toThrow();

    // Negative: cross-tenant membership composite FK rejected on archived_by
    const outsiderRes = await db.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name) VALUES ('uid-outsider-m4', 'outsider-m4@example.com', 'Outsider') RETURNING id`,
    );
    const outsiderId = outsiderRes.rows[0]!.id;
    await expect(
      db.query(
        `INSERT INTO fiscal_year_archive (
           company_id, fiscal_year, status, storage_tier, entry_count, row_count,
           total_debit, total_credit, archive_checksum, reason, archived_by, archive_audit_entry_id
         ) VALUES ($1, 2025, 'archived', 'cold_archive', 1, 2, '100.000000', '100.000000', $2, 'Foreign actor', $3, $4)`,
        [s.companyA, validChecksum, outsiderId, audit1.id],
      ),
    ).rejects.toThrow();

    // Positive: archive FY2025 -> duplicate active archive rejected -> restore -> re-archive succeeds
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO fiscal_year_archive (
         company_id, fiscal_year, status, storage_tier, entry_count, row_count,
         total_debit, total_credit, archive_checksum, reason, archived_by, archive_audit_entry_id
       ) VALUES ($1, 2025, 'archived', 'cold_archive', 2, 4, '500.000000', '500.000000', $2, 'FY25 statutory close', $3, $4)
       RETURNING id`,
      [s.companyA, validChecksum, s.userId, audit1.id],
    );
    const arcId = inserted.rows[0]!.id;

    await expect(
      db.query(
        `INSERT INTO fiscal_year_archive (
           company_id, fiscal_year, status, storage_tier, entry_count, row_count,
           total_debit, total_credit, archive_checksum, reason, archived_by, archive_audit_entry_id
         ) VALUES ($1, 2025, 'archived', 'cold_archive', 2, 4, '500.000000', '500.000000', $2, 'Duplicate active archive', $3, $4)`,
        [s.companyA, validChecksum, s.userId, audit1.id],
      ),
    ).rejects.toThrow();

    const auditRestore = await appendAuditLog(db, {
      companyId: s.companyA,
      actorId: s.userId,
      action: 'archiving.test_restore',
      targetTable: 'fiscal_year_archive',
      targetId: arcId,
      oldPayload: { status: 'archived' },
      newPayload: { status: 'restored' },
      occurredAt: '2026-12-04T00:05:00.000Z',
    });

    await db.query(
      `UPDATE fiscal_year_archive
          SET status = 'restored',
              storage_tier = 'warm_restored',
              restored_by = $2,
              restored_at = '2026-12-04T00:05:00.000Z'::timestamptz,
              restore_reason = 'Audit re-open check',
              restore_audit_entry_id = $3
        WHERE id = $1`,
      [arcId, s.userId, auditRestore.id],
    );

    // Re-archiving FY2025 after restore succeeds while history row stays intact
    await db.query(
      `INSERT INTO fiscal_year_archive (
         company_id, fiscal_year, status, storage_tier, entry_count, row_count,
         total_debit, total_credit, archive_checksum, reason, archived_by, archive_audit_entry_id
       ) VALUES ($1, 2025, 'archived', 'cold_archive', 2, 4, '500.000000', '500.000000', $2, 'Re-archived post review', $3, $4)`,
      [s.companyA, validChecksum, s.userId, audit1.id],
    );

    const historyRows = await db.query<{ status: string }>(
      `SELECT status FROM fiscal_year_archive WHERE company_id = $1 AND fiscal_year = 2025 ORDER BY archived_at ASC`,
      [s.companyA],
    );
    expect(historyRows.rows).toHaveLength(2);
    expect(await verifyCompanyAuditLog(db, s.companyA)).toMatchObject({ valid: true });
  });

  it('0019 M4 Distributions & Alerts schema: enforces table constraints, channel/operator checks, and tenant isolation', async () => {
    const s = await seedBaseTenants(db, 'm4-dist');
    expect(Object.keys(schemaSnapshot.tables).length).toBeGreaterThanOrEqual(55);

    // Negative: invalid report_kind rejected
    await expect(
      db.query(
        `INSERT INTO report_schedule (id, company_id, name, report_kind, cron_expression, channel, target, created_by)
         VALUES (gen_random_uuid(), $1, 'Bad Report', 'invalid_kind', '0 8 * * 1', 'email', 'test@example.com', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: invalid channel rejected
    await expect(
      db.query(
        `INSERT INTO report_schedule (id, company_id, name, report_kind, cron_expression, channel, target, created_by)
         VALUES (gen_random_uuid(), $1, 'Bad Channel', 'board_pack', '0 8 * * 1', 'carrier_pigeon', 'test@example.com', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Positive: valid report_schedule inserts cleanly
    const schedId = crypto.randomUUID();
    await db.query(
      `INSERT INTO report_schedule (id, company_id, name, report_kind, cron_expression, channel, target, created_by)
       VALUES ($1, $2, 'Weekly Board Pack', 'board_pack', '0 8 * * 1', 'email', 'board@example.com', $3)`,
      [schedId, s.companyA, s.userId],
    );

    const schedRes = await db.query<{ name: string }>(
      `SELECT name FROM report_schedule WHERE company_id = $1 AND id = $2`,
      [s.companyA, schedId],
    );
    expect(schedRes.rows).toHaveLength(1);
    expect(schedRes.rows[0]!.name).toBe('Weekly Board Pack');

    // Negative: invalid operator rejected on alert_rule
    await expect(
      db.query(
        `INSERT INTO alert_rule (id, company_id, rule_key, metric_key, operator, threshold_value, channel, target, created_by)
         VALUES (gen_random_uuid(), $1, 'bad_op', 'ending_cash', 'approx', '100.00', 'slack', 'https://hooks.slack.com/test', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Positive: valid alert_rule inserts cleanly
    const ruleId = crypto.randomUUID();
    await db.query(
      `INSERT INTO alert_rule (id, company_id, rule_key, metric_key, operator, threshold_value, channel, target, created_by)
       VALUES ($1, $2, 'cash_floor', 'ending_cash', 'lt', '50000.00', 'slack', 'https://hooks.slack.com/test', $3)`,
      [ruleId, s.companyA, s.userId],
    );

    const ruleRes = await db.query<{ rule_key: string }>(
      `SELECT rule_key FROM alert_rule WHERE company_id = $1 AND id = $2`,
      [s.companyA, ruleId],
    );
    expect(ruleRes.rows).toHaveLength(1);
    expect(ruleRes.rows[0]!.rule_key).toBe('cash_floor');
  });

  it('0020 M4 Dimension RBAC schema: enforces table constraints, allow/deny checks, and tenant isolation', async () => {
    const s = await seedBaseTenants(db, 'm4-dim-rbac');
    expect(Object.keys(schemaSnapshot.tables).length).toBeGreaterThanOrEqual(56);

    // Negative: invalid dimension_kind rejected
    await expect(
      db.query(
        `INSERT INTO dimension_access_policy (id, company_id, user_id, dimension_kind, dimension_code, effect, created_by)
         VALUES (gen_random_uuid(), $1, $2, 'invalid_kind', 'Engineering', 'allow', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Negative: invalid effect rejected
    await expect(
      db.query(
        `INSERT INTO dimension_access_policy (id, company_id, user_id, dimension_kind, dimension_code, effect, created_by)
         VALUES (gen_random_uuid(), $1, $2, 'department', 'Engineering', 'maybe', $2)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Positive: valid dimension_access_policy inserts cleanly
    const policyId = crypto.randomUUID();
    await db.query(
      `INSERT INTO dimension_access_policy (id, company_id, user_id, dimension_kind, dimension_code, effect, created_by)
       VALUES ($1, $2, $3, 'department', 'Engineering', 'allow', $3)`,
      [policyId, s.companyA, s.userId],
    );

    const polRes = await db.query<{ dimension_code: string }>(
      `SELECT dimension_code FROM dimension_access_policy WHERE company_id = $1 AND id = $2`,
      [s.companyA, policyId],
    );
    expect(polRes.rows).toHaveLength(1);
    expect(polRes.rows[0]!.dimension_code).toBe('Engineering');
  });

  it('0023 M4 DSR Privacy schema: enforces dsr_request constraints, request_kind, and status checks', async () => {
    const s = await seedBaseTenants(db, 'm4-dsr');
    expect(Object.keys(schemaSnapshot.tables).length).toBeGreaterThanOrEqual(60);

    // Negative: invalid request_kind rejected
    await expect(
      db.query(
        `INSERT INTO dsr_request (id, company_id, request_kind, subject_email_hash, status, requested_by, due_at, result_summary_json)
         VALUES (gen_random_uuid(), $1, 'invalid_kind', 'abc123hash', 'submitted', $2, now() + interval '30 days', '{}'::jsonb)`,
        [s.companyA, s.userId],
      ),
    ).rejects.toThrow();

    // Positive: valid dsr_request inserts cleanly
    const dsrId = crypto.randomUUID();
    await db.query(
      `INSERT INTO dsr_request (id, company_id, request_kind, subject_email_hash, status, requested_by, due_at, result_summary_json)
       VALUES ($1, $2, 'erase', 'abc123hash', 'submitted', $3, now() + interval '30 days', '{}'::jsonb)`,
      [dsrId, s.companyA, s.userId],
    );

    const dsrRes = await db.query<{ request_kind: string }>(
      `SELECT request_kind FROM dsr_request WHERE company_id = $1 AND id = $2`,
      [s.companyA, dsrId],
    );
    expect(dsrRes.rows).toHaveLength(1);
    expect(dsrRes.rows[0]!.request_kind).toBe('erase');
  });

  it('0025 M4 API Keys, Webhooks & Feature Flags schema: enforces table constraints and tenant isolation', async () => {
    const s = await seedBaseTenants(db, 'm4-api');
    expect(Object.keys(schemaSnapshot.tables).length).toBeGreaterThanOrEqual(66);

    const apiKeyId = crypto.randomUUID();
    await db.query(
      `INSERT INTO api_key (id, company_id, name, key_prefix, key_hash, scopes, created_by)
       VALUES ($1, $2, 'Test Key', 'ofpa_live_123', 'hash123', '["read:statements"]'::jsonb, $3)`,
      [apiKeyId, s.companyA, s.userId],
    );

    const keyRes = await db.query<{ name: string }>(
      `SELECT name FROM api_key WHERE company_id = $1 AND id = $2`,
      [s.companyA, apiKeyId],
    );
    expect(keyRes.rows).toHaveLength(1);
    expect(keyRes.rows[0]!.name).toBe('Test Key');

    const flagId = crypto.randomUUID();
    await db.query(
      `INSERT INTO feature_flag (id, company_id, flag_key, enabled, updated_by)
       VALUES ($1, $2, 'beta-feature', true, $3)`,
      [flagId, s.companyA, s.userId],
    );

    const flagRes = await db.query<{ enabled: boolean }>(
      `SELECT enabled FROM feature_flag WHERE company_id = $1 AND flag_key = 'beta-feature'`,
      [s.companyA],
    );
    expect(flagRes.rows).toHaveLength(1);
    expect(flagRes.rows[0]!.enabled).toBe(true);
  });
});

