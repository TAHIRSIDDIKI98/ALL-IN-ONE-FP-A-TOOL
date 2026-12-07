import { AppError } from '../../../shared/errors.js';
import type {
  CreateEquityRoundRequest,
  CreateMaTransactionRequest,
  EquityRoundRecord,
  MaTransactionRecord,
} from '../../../shared/ma.js';
import {
  evaluateAcquisitionProForma,
  evaluateEquityRoundDilution,
  MaError,
} from '../../../core/modules/ma.js';
import { money, serialize } from '../../../core/money/index.js';
import { appendAuditLog } from '../../audit/index.js';
import { canActorCreateTask } from '../../../core/workflow/index.js';
import type { MembershipRole } from '../../../shared/workflow.js';
import type { SqlExecutor } from '../migrate.js';

/**
 * M&A purchase accounting & fundraising persistence (`WI-0089B`, `0033`).
 *
 * - Recomputes the accretion/dilution verdict in the pure `core/modules/ma.ts` engine and stores the
 *   engine's own numbers — the API never trusts client-computed EPS or goodwill.
 * - Read-only with respect to `gl_line` / `plan_line`: a deal is an analytical scenario, never a
 *   posting to closed actuals.
 * - Every write is chained into `audit_log`.
 */

interface RoleRow extends Record<string, unknown> {
  role: MembershipRole;
}

interface MaTransactionRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  deal_name: string;
  purchase_price: string;
  cash_consideration: string;
  stock_consideration: string;
  goodwill: string;
  pro_forma_eps: string;
  accretion_status: 'accretive' | 'dilutive' | 'neutral';
  created_at: Date | string;
}

interface EquityRoundRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  round_name: string;
  pre_money_valuation: string;
  new_money_invested: string;
  post_round_total_shares: string;
  founder_ownership_pct: string;
  created_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapMaTransaction(row: MaTransactionRow): MaTransactionRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    dealName: row.deal_name,
    purchasePrice: serialize(money(row.purchase_price), 2),
    cashConsideration: serialize(money(row.cash_consideration), 2),
    stockConsideration: serialize(money(row.stock_consideration), 2),
    goodwill: serialize(money(row.goodwill), 2),
    proFormaEps: serialize(money(row.pro_forma_eps), 2),
    accretionStatus: row.accretion_status,
    createdAt: toIso(row.created_at),
  };
}

function mapEquityRound(row: EquityRoundRow): EquityRoundRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    roundName: row.round_name,
    preMoneyValuation: serialize(money(row.pre_money_valuation), 2),
    newMoneyInvested: serialize(money(row.new_money_invested), 2),
    postRoundTotalShares: serialize(money(row.post_round_total_shares), 0),
    founderOwnershipPct: serialize(money(row.founder_ownership_pct), 2),
    createdAt: toIso(row.created_at),
  };
}

function requireWriterRole(role: MembershipRole | undefined): MembershipRole {
  if (role === undefined || !canActorCreateTask(role)) {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only workspace owners or editors may record M&A or fundraising analyses.',
    });
  }
  return role;
}

async function loadRole(db: SqlExecutor, companyId: string, actorId: string): Promise<MembershipRole | undefined> {
  const res = await db.query<RoleRow>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
    [companyId, actorId],
  );
  return res.rows[0]?.role;
}

/** Translates a pure-engine `MaError` into the typed API envelope (`422 VALIDATION_FAILED`). */
function asValidationError(error: unknown): AppError {
  if (error instanceof MaError) {
    return new AppError('VALIDATION_FAILED', {
      userMessage: error.message,
      details: { code: error.code },
    });
  }
  throw error;
}

export async function listMaTransactions(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly MaTransactionRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<MaTransactionRow>(
    `SELECT id, company_id, deal_name, purchase_price::text AS purchase_price,
            cash_consideration::text AS cash_consideration,
            stock_consideration::text AS stock_consideration,
            goodwill::text AS goodwill, pro_forma_eps::text AS pro_forma_eps,
            accretion_status, created_at
       FROM ma_transaction
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  return res.rows.map(mapMaTransaction);
}

export async function createMaTransaction(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly request: CreateMaTransactionRequest;
    readonly occurredAt: string;
  },
): Promise<{ readonly record: MaTransactionRecord; readonly result: ReturnType<typeof evaluateAcquisitionProForma> }> {
  requireWriterRole(await loadRole(tx, params.companyId, params.actorId));

  let result: ReturnType<typeof evaluateAcquisitionProForma>;
  try {
    result = evaluateAcquisitionProForma(params.request.input);
  } catch (error) {
    throw asValidationError(error);
  }

  const res = await tx.query<MaTransactionRow>(
    `INSERT INTO ma_transaction (
       company_id, deal_name, purchase_price, cash_consideration, stock_consideration,
       goodwill, pro_forma_eps, accretion_status, payload_json, created_by, created_at
     )
     VALUES ($1, $2, $3::numeric, $4::numeric, $5::numeric, $6::numeric, $7::numeric, $8, $9::jsonb, $10, $11::timestamptz)
     RETURNING id, company_id, deal_name, purchase_price::text AS purchase_price,
               cash_consideration::text AS cash_consideration,
               stock_consideration::text AS stock_consideration,
               goodwill::text AS goodwill, pro_forma_eps::text AS pro_forma_eps,
               accretion_status, created_at`,
    [
      params.companyId,
      params.request.dealName,
      params.request.input.purchasePrice,
      params.request.input.cashConsideration,
      params.request.input.stockConsideration,
      result.goodwill,
      result.proFormaEps,
      result.accretionStatus,
      JSON.stringify({ input: params.request.input, result }),
      params.actorId,
      params.occurredAt,
    ],
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'The M&A transaction could not be saved.' });
  }
  const record = mapMaTransaction(row);

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'ma.transaction_created',
    targetTable: 'ma_transaction',
    targetId: record.id,
    oldPayload: null,
    newPayload: {
      dealName: record.dealName,
      goodwill: record.goodwill,
      proFormaEps: record.proFormaEps,
      accretionStatus: record.accretionStatus,
    },
    occurredAt: params.occurredAt,
  });

  return { record, result };
}

export async function listEquityRounds(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly EquityRoundRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<EquityRoundRow>(
    `SELECT id, company_id, round_name, pre_money_valuation::text AS pre_money_valuation,
            new_money_invested::text AS new_money_invested,
            post_round_total_shares::text AS post_round_total_shares,
            founder_ownership_pct::text AS founder_ownership_pct, created_at
       FROM equity_round_instrument
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  return res.rows.map(mapEquityRound);
}

export async function createEquityRound(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly request: CreateEquityRoundRequest;
    readonly occurredAt: string;
  },
): Promise<{ readonly record: EquityRoundRecord; readonly result: ReturnType<typeof evaluateEquityRoundDilution> }> {
  requireWriterRole(await loadRole(tx, params.companyId, params.actorId));

  let result: ReturnType<typeof evaluateEquityRoundDilution>;
  try {
    result = evaluateEquityRoundDilution(params.request.input);
  } catch (error) {
    throw asValidationError(error);
  }

  const res = await tx.query<EquityRoundRow>(
    `INSERT INTO equity_round_instrument (
       company_id, round_name, pre_money_valuation, new_money_invested,
       post_round_total_shares, founder_ownership_pct, payload_json, created_by, created_at
     )
     VALUES ($1, $2, $3::numeric, $4::numeric, $5::numeric, $6::numeric, $7::jsonb, $8, $9::timestamptz)
     RETURNING id, company_id, round_name, pre_money_valuation::text AS pre_money_valuation,
               new_money_invested::text AS new_money_invested,
               post_round_total_shares::text AS post_round_total_shares,
               founder_ownership_pct::text AS founder_ownership_pct, created_at`,
    [
      params.companyId,
      params.request.roundName,
      params.request.input.preMoneyValuation,
      params.request.input.newMoneyInvested,
      result.postRoundTotalShares,
      result.founderOwnershipPct,
      JSON.stringify({ input: params.request.input, result }),
      params.actorId,
      params.occurredAt,
    ],
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'The equity round could not be saved.' });
  }
  const record = mapEquityRound(row);

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'ma.equity_round_created',
    targetTable: 'equity_round_instrument',
    targetId: record.id,
    oldPayload: null,
    newPayload: {
      roundName: record.roundName,
      postRoundTotalShares: record.postRoundTotalShares,
      founderOwnershipPct: record.founderOwnershipPct,
    },
    occurredAt: params.occurredAt,
  });

  return { record, result };
}
