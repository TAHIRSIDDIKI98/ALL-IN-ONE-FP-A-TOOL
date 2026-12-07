/**
  * OneFP&A CapEx & Depreciation Repository (`/server/db/repositories/capex.ts`)
  * SPEC.md §7.5, DEC-028.
  */

import { add, money, serialize, STORAGE_SCALE } from '../../../core/money/index.js';
import { compileCapexToDrivers } from '../../../core/modules/capex.js';
import type { CapexAssetInput, CapexCommitResponse } from '../../../shared/capex.js';
import { AppError } from '../../../shared/errors.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';

interface PeriodRow extends Record<string, unknown> {
  id: string;
  code: string;
  fiscal_year: number;
  lock_status: string;
}

interface AccountRow extends Record<string, unknown> {
  id: string;
  code: string;
  statement_line_key: string;
}

interface ScenarioRow extends Record<string, unknown> {
  id: string;
  status: string;
}

interface PlanVersionRow extends Record<string, unknown> {
  id: string;
  locked_at: string | Date | null;
}

interface CapexAssetDbRow extends Record<string, unknown> {
  company_id: string;
  id: string;
  asset_code: string;
  description: string;
  asset_class: string;
  entity_code: string;
  department_code: string | null;
  in_service_period_code: string;
  useful_life_months: number;
  method: string;
  cost_gross: string;
  salvage_value: string;
  accum_depr_opening: string;
  disposal_period_code: string | null;
  disposal_proceeds: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

const CAPEX_ACCOUNT_LINE_KEY: Readonly<Record<string, string>> = {
  '6500': 'pl.da.depreciation',
  '1500': 'cf.investing.capex',
  '1510': 'bs.asset.ppe_gross',
  '1520': 'bs.asset.ppe_accum_depr',
};

export async function listCapexAssets(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly CapexAssetInput[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const result = await db.query<CapexAssetDbRow>(
    `SELECT * FROM capex_asset WHERE company_id = $1 ORDER BY asset_code ASC LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  return result.rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    assetCode: r.asset_code,
    description: r.description,
    assetClass: r.asset_class as CapexAssetInput['assetClass'],
    entityCode: r.entity_code,
    departmentCode: r.department_code,
    inServicePeriodCode: r.in_service_period_code,
    usefulLifeMonths: r.useful_life_months,
    method: r.method as CapexAssetInput['method'],
    costGross: r.cost_gross,
    salvageValue: r.salvage_value,
    accumDeprOpening: r.accum_depr_opening,
    disposalPeriodCode: r.disposal_period_code,
    disposalProceeds: r.disposal_proceeds,
  }));
}

export async function createCapexAsset(
  db: SqlExecutor,
  companyId: string,
  input: Omit<CapexAssetInput, 'companyId'> & { readonly id?: string },
): Promise<CapexAssetInput> {
  if (money(input.salvageValue).gt(money(input.costGross))) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Salvage value cannot exceed gross cost.',
    });
  }
  const assetId = input.id ?? crypto.randomUUID();
  await db.query(
    `INSERT INTO capex_asset (
       company_id, id, asset_code, description, asset_class, entity_code, department_code,
       in_service_period_code, useful_life_months, method, cost_gross, salvage_value,
       accum_depr_opening, disposal_period_code, disposal_proceeds
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (company_id, asset_code) DO UPDATE SET
       description = EXCLUDED.description,
       asset_class = EXCLUDED.asset_class,
       entity_code = EXCLUDED.entity_code,
       department_code = EXCLUDED.department_code,
       in_service_period_code = EXCLUDED.in_service_period_code,
       useful_life_months = EXCLUDED.useful_life_months,
       method = EXCLUDED.method,
       cost_gross = EXCLUDED.cost_gross,
       salvage_value = EXCLUDED.salvage_value,
       accum_depr_opening = EXCLUDED.accum_depr_opening,
       disposal_period_code = EXCLUDED.disposal_period_code,
       disposal_proceeds = EXCLUDED.disposal_proceeds,
       updated_at = clock_timestamp()`,
    [
      companyId,
      assetId,
      input.assetCode,
      input.description,
      input.assetClass,
      input.entityCode,
      input.departmentCode ?? null,
      input.inServicePeriodCode,
      input.usefulLifeMonths,
      input.method,
      input.costGross,
      input.salvageValue,
      input.accumDeprOpening ?? '0.00',
      input.disposalPeriodCode ?? null,
      input.disposalProceeds ?? null,
    ],
  );

  const assets = await listCapexAssets(db, companyId);
  const created = assets.find((a) => a.id === assetId || a.assetCode === input.assetCode);
  if (!created) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'Failed to create CapEx asset.' });
  }
  return created;
}

export async function commitCapexScheduleToPlan(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly scenarioId: string;
    readonly planVersionId?: string | null;
    readonly fiscalYear?: number | null;
    readonly actorId: string;
    readonly currencyDecimals?: number;
  },
): Promise<CapexCommitResponse> {
  const { companyId, scenarioId, actorId, currencyDecimals = 2 } = params;

  const scenRes = await tx.query<ScenarioRow>(
    `SELECT id, status FROM scenario WHERE company_id = $1 AND id = $2`,
    [companyId, scenarioId],
  );
  const scenario = scenRes.rows[0];
  if (!scenario) {
    throw new AppError('NOT_FOUND', {
      userMessage: 'Planning scenario not found for this company.',
    });
  }
  if (scenario.status === 'locked') {
    throw new AppError('MODEL_VERSION_LOCKED', {
      userMessage: 'Planning scenario is locked; cannot commit CapEx schedule.',
    });
  }

  let planVersionId = params.planVersionId ?? null;
  if (planVersionId) {
    const verRes = await tx.query<PlanVersionRow>(
      `SELECT id, locked_at FROM plan_version WHERE company_id = $1 AND scenario_id = $2 AND id = $3`,
      [companyId, scenarioId, planVersionId],
    );
    const ver = verRes.rows[0];
    if (!ver) {
      throw new AppError('NOT_FOUND', {
        userMessage: 'Plan version not found for the specified scenario.',
      });
    }
    if (ver.locked_at !== null) {
      throw new AppError('MODEL_VERSION_LOCKED', {
        userMessage: 'Target plan version is locked; create a new version before committing CapEx.',
      });
    }
  } else {
    const verRes = await tx.query<PlanVersionRow>(
      `SELECT id, locked_at
         FROM plan_version
        WHERE company_id = $1 AND scenario_id = $2 AND is_current = true
        ORDER BY version_no DESC
        LIMIT 1`,
      [companyId, scenarioId],
    );
    const ver = verRes.rows[0];
    if (!ver) {
      throw new AppError('NOT_FOUND', {
        userMessage: 'No active plan version exists for the selected scenario.',
      });
    }
    if (ver.locked_at !== null) {
      throw new AppError('MODEL_VERSION_LOCKED', {
        userMessage: 'Current plan version is locked.',
      });
    }
    planVersionId = ver.id;
  }

  const assets = await listCapexAssets(tx, companyId);
  if (assets.length === 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Register at least one CapEx asset before committing a schedule to the plan.',
    });
  }

  const periodResult = await tx.query<PeriodRow>(
    `SELECT id, code, fiscal_year, lock_status
       FROM fiscal_period
      WHERE company_id = $1 AND is_adjustment = false
      ORDER BY fiscal_year ASC, period_no ASC`,
    [companyId],
  );
  if (periodResult.rows.length === 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'No fiscal periods defined for this company. Complete setup first.',
    });
  }

  const targetFiscalYear = params.fiscalYear ?? periodResult.rows[0]!.fiscal_year;
  const targetPeriods = periodResult.rows.filter((r) => r.fiscal_year === targetFiscalYear);
  if (targetPeriods.length === 0) {
    throw new AppError('PERIOD_NOT_FOUND', {
      userMessage: `No fiscal periods found for fiscal year ${String(targetFiscalYear)}.`,
    });
  }

  const hardClosedPeriod = targetPeriods.find((p) => p.lock_status === 'hard_closed');
  if (hardClosedPeriod) {
    throw new AppError('PERIOD_LOCKED', {
      userMessage: `Period ${hardClosedPeriod.code} is hard-closed and cannot accept plan commits.`,
      details: { periodCode: hardClosedPeriod.code },
    });
  }

  const periodIdByCode = new Map<string, string>();
  const periodCodes: string[] = [];
  for (const p of targetPeriods) {
    periodIdByCode.set(p.code, p.id);
    periodCodes.push(p.code);
  }

  const entityRes = await tx.query<{ id: string }>(
    `SELECT id FROM entity WHERE company_id = $1 ORDER BY code ASC LIMIT 1`,
    [companyId],
  );
  const entityId = entityRes.rows[0]?.id;
  if (!entityId) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Company has no reporting entity configured.',
    });
  }

  const accountsRes = await tx.query<AccountRow>(
    `SELECT id, code, statement_line_key
       FROM account
      WHERE company_id = $1 AND active = true`,
    [companyId],
  );
  const accountByCode = new Map<string, string>();
  const accountByStatementKey = new Map<string, string>();
  for (const a of accountsRes.rows) {
    accountByCode.set(a.code, a.id);
    if (!accountByStatementKey.has(a.statement_line_key)) {
      accountByStatementKey.set(a.statement_line_key, a.id);
    }
  }

  const drivers = compileCapexToDrivers(assets, periodCodes, currencyDecimals, scenarioId);
  const resolvedAccounts = new Map<string, string>();
  const missingAccounts: string[] = [];
  for (const driver of drivers) {
    const lineKey = CAPEX_ACCOUNT_LINE_KEY[driver.accountCode] ?? 'pl.da.depreciation';
    const resolvedId = accountByCode.get(driver.accountCode) ?? accountByStatementKey.get(lineKey);
    if (!resolvedId) {
      missingAccounts.push(`${driver.accountCode} (${lineKey})`);
    } else {
      resolvedAccounts.set(driver.accountCode, resolvedId);
    }
  }
  if (missingAccounts.length > 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: `Chart of Accounts is missing active CapEx target accounts: ${missingAccounts.join(', ')}.`,
      details: { missingAccounts },
    });
  }

  let lineCount = 0;
  let totalDeprDec = money('0');

  for (const driver of drivers) {
    const accountId = resolvedAccounts.get(driver.accountCode)!;
    for (const [periodCode, amount] of Object.entries(driver.periodOverrides ?? {})) {
      const periodId = periodIdByCode.get(periodCode);
      if (!periodId) continue;

      if (driver.accountCode === '6500') {
        totalDeprDec = add(totalDeprDec, money(amount));
      }

      const storageAmount = serialize(money(amount), STORAGE_SCALE);
      await tx.query(
        `INSERT INTO plan_line (
           company_id, scenario_id, version_id, account_id, period_id, entity_id, department_id, amount
         )
         VALUES ($1, $2, $3, $4, $5, $6, NULL, $7)
         ON CONFLICT (company_id, scenario_id, version_id, account_id, period_id, entity_id, department_id)
         DO UPDATE SET amount = EXCLUDED.amount`,
        [companyId, scenarioId, planVersionId, accountId, periodId, entityId, storageAmount],
      );
      lineCount += 1;
    }
  }

  const totalDepr = serialize(totalDeprDec, currencyDecimals);
  const eventId = crypto.randomUUID();

  await tx.query(
    `INSERT INTO capex_schedule_event (company_id, id, scenario_id, plan_version_id, total_assets_count, total_depreciation)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [companyId, eventId, scenarioId, planVersionId, assets.length, totalDepr],
  );

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'capex.commit_schedule',
    targetTable: 'capex_schedule_event',
    targetId: eventId,
    oldPayload: null,
    newPayload: { assetsCount: assets.length, eventId, totalDepreciation: totalDepr, lineCount },
    occurredAt: new Date().toISOString(),
  });

  return {
    eventId,
    driversCount: drivers.length,
    lineCount,
    totalDepreciation: totalDepr,
    scenarioId,
    planVersionId,
  };
}
