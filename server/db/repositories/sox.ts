import { randomUUID, createHash } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import type { ApprovalMatrixRule, ControlAttestation, CreateApprovalMatrixRuleRequest, CreateControlAttestationRequest } from '../../../shared/sox.js';

export async function listSoxRules(db: SqlExecutor, companyId: string): Promise<ApprovalMatrixRule[]> {
  const res = await db.query(
    `SELECT id, company_id AS "companyId", action_kind AS "actionKind", min_amount AS "minAmount",
            max_amount AS "maxAmount", required_role AS "requiredRole", created_by AS "createdBy", created_at AS "createdAt"
     FROM approval_matrix_rule WHERE company_id = $1 ORDER BY created_at ASC`,
    [companyId],
  );
  return (res.rows as Array<{
    id: string;
    companyId: string;
    actionKind: string;
    minAmount: string;
    maxAmount: string | null;
    requiredRole: string;
    createdBy: string;
    createdAt: string | Date;
  }>).map((r) => ({
    id: r.id,
    companyId: r.companyId,
    actionKind: r.actionKind as ApprovalMatrixRule['actionKind'],
    minAmount: String(r.minAmount),
    maxAmount: r.maxAmount !== null ? String(r.maxAmount) : null,
    requiredRole: r.requiredRole as ApprovalMatrixRule['requiredRole'],
    createdBy: r.createdBy,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  }));
}

export async function createSoxRule(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  input: CreateApprovalMatrixRuleRequest,
  occurredAt: string,
): Promise<ApprovalMatrixRule> {
  const id = randomUUID();
  const res = await db.query(
    `INSERT INTO approval_matrix_rule (id, company_id, action_kind, min_amount, max_amount, required_role, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, company_id AS "companyId", action_kind AS "actionKind", min_amount AS "minAmount",
               max_amount AS "maxAmount", required_role AS "requiredRole", created_by AS "createdBy", created_at AS "createdAt"`,
    [id, companyId, input.actionKind, input.minAmount, input.maxAmount ?? null, input.requiredRole, userId],
  );
  const r = res.rows[0] as {
    id: string;
    companyId: string;
    actionKind: string;
    minAmount: string;
    maxAmount: string | null;
    requiredRole: string;
    createdBy: string;
    createdAt: string | Date;
  } | undefined;
  if (!r) throw new Error('Failed to create approval matrix rule.');

  const rule: ApprovalMatrixRule = {
    id: r.id,
    companyId: r.companyId,
    actionKind: r.actionKind as ApprovalMatrixRule['actionKind'],
    minAmount: String(r.minAmount),
    maxAmount: r.maxAmount !== null ? String(r.maxAmount) : null,
    requiredRole: r.requiredRole as ApprovalMatrixRule['requiredRole'],
    createdBy: r.createdBy,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'sox.rule_created',
    targetTable: 'approval_matrix_rule',
    targetId: rule.id,
    oldPayload: null,
    newPayload: rule,
    occurredAt,
  });

  return rule;
}

export async function listControlAttestations(db: SqlExecutor, companyId: string): Promise<ControlAttestation[]> {
  const res = await db.query(
    `SELECT id, company_id AS "companyId", fiscal_period_code AS "fiscalPeriodCode", control_key AS "controlKey",
            statement_text AS "statementText", attested_by AS "attestedBy", attested_at AS "attestedAt",
            sha256_digest, created_at AS "createdAt"
     FROM control_attestation WHERE company_id = $1 ORDER BY attested_at DESC`,
    [companyId],
  );
  return (res.rows as Array<{
    id: string;
    companyId: string;
    fiscalPeriodCode: string;
    controlKey: string;
    statementText: string;
    attestedBy: string;
    attestedAt: string | Date;
    sha256_digest: string;
    createdAt: string | Date;
  }>).map((r) => ({
    id: r.id,
    companyId: r.companyId,
    fiscalPeriodCode: r.fiscalPeriodCode,
    controlKey: r.controlKey,
    statementText: r.statementText,
    attestedBy: r.attestedBy,
    attestedAt: typeof r.attestedAt === 'string' ? r.attestedAt : new Date(r.attestedAt).toISOString(),
    sha256_digest: r.sha256_digest,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  }));
}

export async function createControlAttestation(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  input: CreateControlAttestationRequest,
  occurredAt: string,
): Promise<ControlAttestation> {
  const id = randomUUID();
  const rawDigestInput = `${companyId}:${input.fiscalPeriodCode}:${input.controlKey}:${input.statementText}:${userId}:${input.attestedAt}`;
  const sha256Digest = createHash('sha256').update(rawDigestInput, 'utf8').digest('hex');

  const res = await db.query(
    `INSERT INTO control_attestation (id, company_id, fiscal_period_code, control_key, statement_text, attested_by, attested_at, sha256_digest)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, company_id AS "companyId", fiscal_period_code AS "fiscalPeriodCode", control_key AS "controlKey",
               statement_text AS "statementText", attested_by AS "attestedBy", attested_at AS "attestedAt",
               sha256_digest, created_at AS "createdAt"`,
    [id, companyId, input.fiscalPeriodCode, input.controlKey, input.statementText, userId, input.attestedAt, sha256Digest],
  );
  const r = res.rows[0] as {
    id: string;
    companyId: string;
    fiscalPeriodCode: string;
    controlKey: string;
    statementText: string;
    attestedBy: string;
    attestedAt: string | Date;
    sha256_digest: string;
    createdAt: string | Date;
  } | undefined;
  if (!r) throw new Error('Failed to create control attestation.');

  const attestation: ControlAttestation = {
    id: r.id,
    companyId: r.companyId,
    fiscalPeriodCode: r.fiscalPeriodCode,
    controlKey: r.controlKey,
    statementText: r.statementText,
    attestedBy: r.attestedBy,
    attestedAt: typeof r.attestedAt === 'string' ? r.attestedAt : new Date(r.attestedAt).toISOString(),
    sha256_digest: r.sha256_digest,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'sox.attestation_created',
    targetTable: 'control_attestation',
    targetId: attestation.id,
    oldPayload: null,
    newPayload: attestation,
    occurredAt,
  });

  return attestation;
}
