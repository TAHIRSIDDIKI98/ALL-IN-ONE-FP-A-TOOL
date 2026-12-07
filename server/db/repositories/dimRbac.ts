import { randomUUID } from 'node:crypto';
import type { DimensionAccessPolicy, DimensionKind, PolicyEffect } from '../../../shared/dimRbac.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';

export async function listDimensionPolicies(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<DimensionAccessPolicy[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<Record<string, unknown> & { id: string; companyId: string; userId: string; dimensionKind: DimensionKind; dimensionCode: string; effect: PolicyEffect; createdBy: string; createdAt: string | Date }>(
    `SELECT id, company_id AS "companyId", user_id AS "userId", dimension_kind AS "dimensionKind",
            dimension_code AS "dimensionCode", effect, created_by AS "createdBy", created_at AS "createdAt"
     FROM dimension_access_policy
     WHERE company_id = $1
     ORDER BY created_at ASC
     LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  return res.rows.map((r) => ({
    id: r.id,
    companyId: r.companyId,
    userId: r.userId,
    dimensionKind: r.dimensionKind,
    dimensionCode: r.dimensionCode,
    effect: r.effect,
    createdBy: r.createdBy,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  }));
}

export async function listDimensionPoliciesForUser(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<DimensionAccessPolicy[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<Record<string, unknown> & { id: string; companyId: string; userId: string; dimensionKind: DimensionKind; dimensionCode: string; effect: PolicyEffect; createdBy: string; createdAt: string | Date }>(
    `SELECT id, company_id AS "companyId", user_id AS "userId", dimension_kind AS "dimensionKind",
            dimension_code AS "dimensionCode", effect, created_by AS "createdBy", created_at AS "createdAt"
     FROM dimension_access_policy
     WHERE company_id = $1 AND user_id = $2
     ORDER BY created_at ASC
     LIMIT $3 OFFSET $4`,
    [companyId, userId, limit, offset],
  );
  return res.rows.map((r) => ({
    id: r.id,
    companyId: r.companyId,
    userId: r.userId,
    dimensionKind: r.dimensionKind,
    dimensionCode: r.dimensionCode,
    effect: r.effect,
    createdBy: r.createdBy,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  }));
}

export async function createDimensionPolicy(
  db: SqlExecutor,
  data: {
    companyId: string;
    userId: string;
    dimensionKind: DimensionKind;
    dimensionCode: string;
    effect: PolicyEffect;
    createdBy: string;
    occurredAt: string;
  },
): Promise<DimensionAccessPolicy> {
  const id = randomUUID();
  const res = await db.query<Record<string, unknown> & { id: string; companyId: string; userId: string; dimensionKind: DimensionKind; dimensionCode: string; effect: PolicyEffect; createdBy: string; createdAt: string | Date }>(
    `INSERT INTO dimension_access_policy (id, company_id, user_id, dimension_kind, dimension_code, effect, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, company_id AS "companyId", user_id AS "userId", dimension_kind AS "dimensionKind",
               dimension_code AS "dimensionCode", effect, created_by AS "createdBy", created_at AS "createdAt"`,
    [id, data.companyId, data.userId, data.dimensionKind, data.dimensionCode, data.effect, data.createdBy],
  );
  const r = res.rows[0];
  if (!r) {
    throw new Error('Failed to create dimension access policy');
  }
  const policy: DimensionAccessPolicy = {
    id: r.id,
    companyId: r.companyId,
    userId: r.userId,
    dimensionKind: r.dimensionKind,
    dimensionCode: r.dimensionCode,
    effect: r.effect,
    createdBy: r.createdBy,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  };

  await appendAuditLog(db, {
    companyId: data.companyId,
    actorId: data.createdBy,
    action: 'dimension_policy.created',
    targetTable: 'dimension_access_policy',
    targetId: policy.id,
    oldPayload: null,
    newPayload: policy,
    occurredAt: data.occurredAt,
  });

  return policy;
}

export async function deleteDimensionPolicy(
  db: SqlExecutor,
  companyId: string,
  id: string,
  actorId: string,
  occurredAt: string,
): Promise<boolean> {
  const res = await db.query(
    `DELETE FROM dimension_access_policy WHERE company_id = $1 AND id = $2 RETURNING id`,
    [companyId, id],
  );
  if (res.rows.length === 0) {
    return false;
  }
  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'dimension_policy.deleted',
    targetTable: 'dimension_access_policy',
    targetId: id,
    oldPayload: { id },
    newPayload: null,
    occurredAt,
  });
  return true;
}
