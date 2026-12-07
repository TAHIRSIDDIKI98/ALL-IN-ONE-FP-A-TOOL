import { canonicalJson, sha256Hex } from '../../../core/audit/index.js';
import { money, serialize, sum } from '../../../core/money/index.js';
import { AppError } from '../../../shared/errors.js';
import type { BiDatasetName, BiManifest } from '../../../shared/biServing.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';

export function assertBiReadOnlyMethod(method: string): void {
  const upper = method.trim().toUpperCase();
  if (upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS') {
    throw new AppError('BI_READONLY_VIOLATION', {
      userMessage: 'BI serving datasets are read-only and block modifications.',
    });
  }
}

interface BiRow extends Record<string, unknown> {
  debit?: string | number;
  credit?: string | number;
}

function clampPageLimit(limit: number | undefined, fallback: number, max: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(limit)));
}

function clampPageOffset(offset: number | undefined): number {
  if (offset === undefined || !Number.isFinite(offset)) return 0;
  return Math.max(0, Math.trunc(offset));
}

export async function exportBiDataset(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly datasetName: BiDatasetName;
    readonly limit?: number;
    readonly offset?: number;
  },
): Promise<{ readonly manifest: BiManifest; readonly rows: readonly BiRow[] }> {
  const { companyId, actorId, datasetName } = params;
  const limit = clampPageLimit(params.limit, 1000, 1000);
  const offset = clampPageOffset(params.offset);

  let queryText = '';
  switch (datasetName) {
    case 'dim_account':
      queryText = 'SELECT * FROM dim_account WHERE company_id = $1 ORDER BY code ASC, account_id ASC LIMIT $2 OFFSET $3';
      break;
    case 'dim_period':
      queryText = 'SELECT * FROM dim_period WHERE company_id = $1 ORDER BY start_date ASC, period_id ASC LIMIT $2 OFFSET $3';
      break;
    case 'dim_entity':
      queryText = 'SELECT * FROM dim_entity WHERE company_id = $1 ORDER BY code ASC, entity_id ASC LIMIT $2 OFFSET $3';
      break;
    case 'fact_gl_actuals':
      queryText = 'SELECT * FROM fact_gl_actuals WHERE company_id = $1 ORDER BY entry_date ASC, gl_line_id ASC LIMIT $2 OFFSET $3';
      break;
    case 'fact_plan':
      queryText = 'SELECT * FROM fact_plan WHERE company_id = $1 ORDER BY plan_line_id ASC LIMIT $2 OFFSET $3';
      break;
    default:
      throw new AppError('VALIDATION_FAILED', { userMessage: `Unknown BI dataset: ${datasetName}` });
  }

  const res = await tx.query<BiRow>(queryText, [companyId, limit, offset]);
  const rows = res.rows;
  const rowCount = rows.length;

  let totalDebit = money('0');
  let totalCredit = money('0');

  for (const row of rows) {
    if (row.debit !== undefined && row.debit !== null) {
      totalDebit = sum([totalDebit, money(String(row.debit))]);
    }
    if (row.credit !== undefined && row.credit !== null) {
      totalCredit = sum([totalCredit, money(String(row.credit))]);
    }
  }

  const payloadSha256 = sha256Hex(canonicalJson(rows));
  const totalDebitStr = serialize(totalDebit);
  const totalCreditStr = serialize(totalCredit);

  const manifestRes = await tx.query<{
    id: string;
    company_id: string;
    dataset_name: BiDatasetName;
    row_count: number;
    payload_sha256: string;
    total_debit: string;
    total_credit: string;
    created_at: Date | string;
  }>(
    `INSERT INTO bi_export_manifest (company_id, dataset_name, row_count, payload_sha256, total_debit, total_credit, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, company_id, dataset_name, row_count, payload_sha256, total_debit, total_credit, created_at`,
    [companyId, datasetName, rowCount, payloadSha256, totalDebitStr, totalCreditStr, actorId],
  );

  const row = manifestRes.rows[0]!;
  const manifest: BiManifest = {
    id: row.id,
    companyId: row.company_id,
    datasetName: row.dataset_name,
    rowCount: row.row_count,
    payloadSha256: row.payload_sha256,
    totalDebit: row.total_debit,
    totalCredit: row.total_credit,
    createdAt: new Date(row.created_at).toISOString(),
  };

  await appendAuditLog(tx, {
    companyId,
    actorId,
    action: 'EXPORT_BI_DATASET',
    targetTable: 'bi_export_manifest',
    targetId: manifest.id,
    oldPayload: null,
    newPayload: { datasetName, rowCount, payloadSha256 },
    occurredAt: new Date().toISOString(),
  });

  return { manifest, rows };
}

export async function listBiManifests(
  tx: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly BiManifest[]> {
  const limit = clampPageLimit(options?.limit, 200, 500);
  const offset = clampPageOffset(options?.offset);
  const res = await tx.query<{
    id: string;
    company_id: string;
    dataset_name: BiDatasetName;
    row_count: number;
    payload_sha256: string;
    total_debit: string;
    total_credit: string;
    created_at: Date | string;
  }>(
    `SELECT id, company_id, dataset_name, row_count, payload_sha256, total_debit, total_credit, created_at
     FROM bi_export_manifest
     WHERE company_id = $1
     ORDER BY created_at DESC
     LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );

  return res.rows.map((row) => ({
    id: row.id,
    companyId: row.company_id,
    datasetName: row.dataset_name,
    rowCount: row.row_count,
    payloadSha256: row.payload_sha256,
    totalDebit: row.total_debit,
    totalCredit: row.total_credit,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}
