/**
 * OneFP&A Dimensional Profitability Analytics Repository (`/server/db/repositories/profitability.ts`)
 * SPEC.md §7.9, WI-0053B, DEC-032.
 */

import {
  evaluateDimensionalProfitability,
  matchAccountToPattern,
  ProfitabilityCoreError,
  type ResolvedAllocationRuleInput,
} from '../../../core/modules/profitability.js';
import {
  add,
  money,
  round,
  scaleForCurrency,
  serialize,
  STORAGE_SCALE,
  sub,
} from '../../../core/money/index.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import { AppError } from '../../../shared/errors.js';
import type {
  DimensionAllocationRuleInput,
  DimensionType,
  EvaluateProfitabilityRequest,
  ProfitabilityOverheadAccount,
  ProfitabilityReport,
  ProfitabilityWorkspaceResponse,
} from '../../../shared/profitability.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';
import { activeBatchPredicate } from './import.js';
import { getMemberRole } from './workflow.js';

interface CompanyRow extends Record<string, unknown> {
  base_currency: string;
}

interface PeriodRow extends Record<string, unknown> {
  code: string;
  fiscal_year: number;
  period_no: number;
}

interface YearRow extends Record<string, unknown> {
  fiscal_year: number | null;
}

interface AllocationRuleDbRow extends Record<string, unknown> {
  id: string;
  rule_key: string;
  dimension_type: DimensionType;
  source_account_pattern: string;
  allocation_method: DimensionAllocationRuleInput['allocationMethod'];
  pool_amount_override: string | null;
  active: boolean;
}

interface GlExpenseRow extends Record<string, unknown> {
  account_code: string;
  account_name: string;
  statement_line_key: string;
  debit: string;
  credit: string;
}

async function readCompanyCurrency(
  db: SqlExecutor,
  companyId: string,
): Promise<{ readonly baseCurrency: string; readonly currencyScale: 0 | 2 | 3 }> {
  const res = await db.query<CompanyRow>('SELECT base_currency FROM company WHERE id = $1', [
    companyId,
  ]);
  const row = res.rows[0];
  if (!row) {
    throw new AppError('NOT_FOUND', { userMessage: 'The company workspace no longer exists.' });
  }
  return {
    baseCurrency: row.base_currency,
    currencyScale: scaleForCurrency(row.base_currency),
  };
}

async function resolveFiscalYear(
  db: SqlExecutor,
  companyId: string,
  requestedYear?: number | null,
): Promise<number> {
  if (requestedYear !== undefined && requestedYear !== null) {
    return requestedYear;
  }
  const res = await db.query<YearRow>(
    `SELECT MIN(fiscal_year) AS fiscal_year
       FROM fiscal_period
      WHERE company_id = $1 AND is_adjustment = false`,
    [companyId],
  );
  const year = res.rows[0]?.fiscal_year;
  if (year === undefined || year === null) {
    throw new AppError('PERIOD_NOT_FOUND', {
      userMessage: 'No fiscal periods exist for this company calendar.',
    });
  }
  return year;
}

async function resolveThroughPeriod(
  db: SqlExecutor,
  companyId: string,
  fiscalYear: number,
  requestedPeriodCode?: string | null,
): Promise<PeriodRow> {
  if (
    requestedPeriodCode !== undefined &&
    requestedPeriodCode !== null &&
    requestedPeriodCode.trim().length > 0
  ) {
    const res = await db.query<PeriodRow>(
      `SELECT code, fiscal_year, period_no
         FROM fiscal_period
        WHERE company_id = $1 AND fiscal_year = $2 AND code = $3 AND is_adjustment = false
        LIMIT 1`,
      [companyId, fiscalYear, requestedPeriodCode.trim()],
    );
    const hit = res.rows[0];
    if (!hit) {
      throw new AppError('PERIOD_NOT_FOUND', {
        userMessage: `Period ${requestedPeriodCode} does not exist in fiscal year ${String(fiscalYear)}.`,
      });
    }
    return hit;
  }

  const latestGl = await db.query<PeriodRow>(
    `SELECT fp.code, fp.fiscal_year, fp.period_no
       FROM fiscal_period fp
       JOIN gl_line gl ON gl.company_id = fp.company_id AND gl.period_id = fp.id
       JOIN gl_entry ge ON ge.company_id = gl.company_id AND ge.id = gl.entry_id
      WHERE fp.company_id = $1 AND fp.fiscal_year = $2 AND fp.is_adjustment = false
        AND ${activeBatchPredicate('ge')}
      ORDER BY fp.period_no DESC
      LIMIT 1`,
    [companyId, fiscalYear],
  );
  if (latestGl.rows[0]) {
    return latestGl.rows[0];
  }

  const fallback = await db.query<PeriodRow>(
    `SELECT code, fiscal_year, period_no
       FROM fiscal_period
      WHERE company_id = $1 AND fiscal_year = $2 AND is_adjustment = false
      ORDER BY period_no DESC
      LIMIT 1`,
    [companyId, fiscalYear],
  );
  const hit = fallback.rows[0];
  if (!hit) {
    throw new AppError('PERIOD_NOT_FOUND', {
      userMessage: `No fiscal periods exist for fiscal year ${String(fiscalYear)}.`,
    });
  }
  return hit;
}

export async function listAllocationRules(
  db: SqlExecutor,
  companyId: string,
  currencyScale?: 0 | 2 | 3,
): Promise<readonly DimensionAllocationRuleInput[]> {
  const scale = currencyScale ?? (await readCompanyCurrency(db, companyId)).currencyScale;
  const res = await db.query<AllocationRuleDbRow>(
    `SELECT id, rule_key, dimension_type, source_account_pattern, allocation_method,
            pool_amount_override::text AS pool_amount_override, active
       FROM dimension_allocation_rule
      WHERE company_id = $1
      ORDER BY dimension_type ASC, rule_key ASC`,
    [companyId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    ruleKey: r.rule_key,
    dimensionType: r.dimension_type,
    sourceAccountPattern: r.source_account_pattern,
    allocationMethod: r.allocation_method,
    poolAmountOverride:
      r.pool_amount_override !== null
        ? serialize(round(money(r.pool_amount_override), scale, 'HALF_UP'), scale)
        : null,
    active: r.active,
  }));
}

export async function upsertAllocationRules(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly rules: readonly DimensionAllocationRuleInput[];
    readonly occurredAt: string;
  },
): Promise<readonly DimensionAllocationRuleInput[]> {
  const actorRole = await getMemberRole(tx, params.companyId, params.actorId);
  if (!canActorCreateTask(actorRole)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: `Role "${actorRole}" is read-only for profitability allocation rules; owner or editor access is required.`,
    });
  }

  const { currencyScale } = await readCompanyCurrency(tx, params.companyId);

  const seenKeys = new Set<string>();
  const issues: string[] = [];
  for (const r of params.rules) {
    const k = `${r.dimensionType}::${r.ruleKey.trim()}`;
    if (seenKeys.has(k)) {
      issues.push(`DUPLICATE_RULE:${k}`);
    }
    seenKeys.add(k);
    if (r.poolAmountOverride !== undefined && r.poolAmountOverride !== null) {
      const ov = money(r.poolAmountOverride);
      if (ov.isNegative()) {
        issues.push(`NEGATIVE_POOL_OVERRIDE:${r.ruleKey}`);
      }
    }
  }
  if (issues.length > 0) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Allocation rule validation failed; no changes were saved.',
      details: { issues },
    });
  }

  await tx.query('DELETE FROM dimension_allocation_rule WHERE company_id = $1', [
    params.companyId,
  ]);

  for (const rule of params.rules) {
    const overrideStr =
      rule.poolAmountOverride !== undefined && rule.poolAmountOverride !== null
        ? serialize(round(money(rule.poolAmountOverride), currencyScale, 'HALF_UP'), STORAGE_SCALE)
        : null;
    await tx.query(
      `INSERT INTO dimension_allocation_rule (
         company_id, rule_key, dimension_type, source_account_pattern,
         allocation_method, pool_amount_override, active, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        params.companyId,
        rule.ruleKey.trim(),
        rule.dimensionType,
        rule.sourceAccountPattern.trim(),
        rule.allocationMethod,
        overrideStr,
        rule.active ?? true,
        params.actorId,
      ],
    );
  }

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'profitability.rules_save',
    targetTable: 'dimension_allocation_rule',
    targetId: params.companyId,
    oldPayload: null,
    newPayload: {
      ruleCount: params.rules.length,
    },
    occurredAt: params.occurredAt,
  });

  return listAllocationRules(tx, params.companyId, currencyScale);
}

async function readGlOverheadBalances(
  db: SqlExecutor,
  companyId: string,
  fiscalYear: number,
  throughPeriodNo: number,
  scale: 0 | 2 | 3,
): Promise<{
  readonly accounts: readonly ProfitabilityOverheadAccount[];
  readonly totalGlOverheadPool: string;
}> {
  const glRes = await db.query<GlExpenseRow>(
    `SELECT a.code AS account_code,
            a.name AS account_name,
            a.statement_line_key AS statement_line_key,
            gl.debit::text AS debit,
            gl.credit::text AS credit
       FROM gl_line gl
       JOIN gl_entry ge ON ge.company_id = gl.company_id AND ge.id = gl.entry_id
       JOIN fiscal_period fp ON fp.company_id = gl.company_id AND fp.id = gl.period_id
       JOIN account a ON a.company_id = gl.company_id AND a.id = gl.account_id
      WHERE gl.company_id = $1
        AND ${activeBatchPredicate('ge')}
        AND fp.is_adjustment = false
        AND fp.fiscal_year = $2
        AND fp.period_no <= $3
        AND a.active = true
        AND (a.type = 'expense' OR a.statement_line_key LIKE 'pl.opex.%')`,
    [companyId, fiscalYear, throughPeriodNo],
  );

  const byCode = new Map<
    string,
    {
      readonly code: string;
      readonly name: string;
      readonly statementLineKey: string;
      balance: ReturnType<typeof money>;
    }
  >();

  for (const row of glRes.rows) {
    const netDebit = sub(money(row.debit), money(row.credit));
    const existing = byCode.get(row.account_code);
    if (existing) {
      existing.balance = add(existing.balance, netDebit);
    } else {
      byCode.set(row.account_code, {
        code: row.account_code,
        name: row.account_name,
        statementLineKey: row.statement_line_key,
        balance: netDebit,
      });
    }
  }

  let totalPool = money('0');
  const accounts: ProfitabilityOverheadAccount[] = [...byCode.values()]
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
    .map((entry) => {
      const rounded = round(entry.balance, scale, 'HALF_UP');
      totalPool = add(totalPool, rounded);
      return {
        code: entry.code,
        name: entry.name,
        statementLineKey: entry.statementLineKey,
        balance: serialize(rounded, scale),
      };
    });

  return {
    accounts,
    totalGlOverheadPool: serialize(round(totalPool, scale, 'HALF_UP'), scale),
  };
}

export async function getProfitabilityWorkspace(
  db: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly fiscalYear?: number | null;
    readonly throughPeriodCode?: string | null;
  },
): Promise<ProfitabilityWorkspaceResponse> {
  const actorRole = await getMemberRole(db, params.companyId, params.actorId);
  const { baseCurrency, currencyScale } = await readCompanyCurrency(db, params.companyId);
  const fiscalYear = await resolveFiscalYear(db, params.companyId, params.fiscalYear);
  const through = await resolveThroughPeriod(
    db,
    params.companyId,
    fiscalYear,
    params.throughPeriodCode,
  );
  const [rules, glOverhead] = await Promise.all([
    listAllocationRules(db, params.companyId, currencyScale),
    readGlOverheadBalances(db, params.companyId, fiscalYear, through.period_no, currencyScale),
  ]);

  return {
    companyId: params.companyId,
    baseCurrency,
    currencyScale,
    fiscalYear,
    throughPeriodCode: through.code,
    actorRole,
    rules: [...rules],
    availableOverheadAccounts: [...glOverhead.accounts],
    totalGlOverheadPool: glOverhead.totalGlOverheadPool,
  };
}

export async function evaluateCompanyProfitability(
  db: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly request: EvaluateProfitabilityRequest;
  },
): Promise<ProfitabilityReport> {
  await getMemberRole(db, params.companyId, params.actorId);
  const { currencyScale } = await readCompanyCurrency(db, params.companyId);
  const fiscalYear = await resolveFiscalYear(db, params.companyId, params.request.fiscalYear);
  const through = await resolveThroughPeriod(
    db,
    params.companyId,
    fiscalYear,
    params.request.throughPeriodCode,
  );

  const [storedRules, glOverhead] = await Promise.all([
    listAllocationRules(db, params.companyId, currencyScale),
    readGlOverheadBalances(db, params.companyId, fiscalYear, through.period_no, currencyScale),
  ]);

  const effectiveRules = params.request.rulesOverride ?? storedRules;
  const resolvedRules: ResolvedAllocationRuleInput[] = effectiveRules
    .filter((r) => r.active !== false && r.dimensionType === params.request.dimensionType)
    .map((rule) => {
      let poolAmount: string;
      if (rule.poolAmountOverride !== undefined && rule.poolAmountOverride !== null) {
        poolAmount = serialize(
          round(money(rule.poolAmountOverride), currencyScale, 'HALF_UP'),
          currencyScale,
        );
      } else {
        let matched = money('0');
        for (const acct of glOverhead.accounts) {
          if (matchAccountToPattern(acct.code, acct.statementLineKey, rule.sourceAccountPattern)) {
            matched = add(matched, money(acct.balance));
          }
        }
        poolAmount = serialize(round(matched, currencyScale, 'HALF_UP'), currencyScale);
      }

      return {
        ruleKey: rule.ruleKey,
        dimensionType: rule.dimensionType,
        sourceAccountPattern: rule.sourceAccountPattern,
        allocationMethod: rule.allocationMethod,
        poolAmount,
        active: rule.active,
      };
    });

  try {
    const report = evaluateDimensionalProfitability({
      dimensionType: params.request.dimensionType,
      currencyScale,
      slices: params.request.slices,
      rules: resolvedRules,
      glOverheadPoolTotal: glOverhead.totalGlOverheadPool,
    });
    return {
      ...report,
      poolBreakdowns: [...report.poolBreakdowns],
      rows: report.rows.map((r) => ({ ...r, allocatedByRule: { ...r.allocatedByRule } })),
    };
  } catch (error) {
    if (error instanceof ProfitabilityCoreError) {
      throw new AppError(error.code, { userMessage: error.message });
    }
    throw error;
  }
}
