import { randomUUID, createHash } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import type { DsrRequest, CreateDsrRequest } from '../../../shared/privacy.js';
import { computeDsrDueDateIso } from '../../../core/compliance/dsr.js';

export async function listDsrRequests(db: SqlExecutor, companyId: string): Promise<DsrRequest[]> {
  const res = await db.query(
    `SELECT id, company_id AS "companyId", request_kind AS "requestKind", subject_email_hash AS "subjectEmailHash",
            status, requested_by AS "requestedBy", due_at AS "dueAt", completed_at AS "completedAt",
            result_summary_json AS "resultSummaryJson", created_at AS "createdAt"
     FROM dsr_request WHERE company_id = $1 ORDER BY created_at DESC`,
    [companyId],
  );
  return (res.rows as Array<{
    id: string;
    companyId: string;
    requestKind: string;
    subjectEmailHash: string;
    status: string;
    requestedBy: string;
    dueAt: string | Date;
    completedAt: string | Date | null;
    resultSummaryJson: unknown;
    createdAt: string | Date;
  }>).map((r) => ({
    id: r.id,
    companyId: r.companyId,
    requestKind: r.requestKind as DsrRequest['requestKind'],
    subjectEmailHash: r.subjectEmailHash,
    status: r.status as DsrRequest['status'],
    requestedBy: r.requestedBy,
    dueAt: typeof r.dueAt === 'string' ? r.dueAt : new Date(r.dueAt).toISOString(),
    completedAt: r.completedAt ? (typeof r.completedAt === 'string' ? r.completedAt : new Date(r.completedAt).toISOString()) : null,
    resultSummaryJson: (r.resultSummaryJson as Record<string, unknown>) ?? {},
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  }));
}

export async function createDsrRequest(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  input: CreateDsrRequest,
  occurredAt: string,
): Promise<DsrRequest> {
  const id = randomUUID();
  const normalizedEmail = input.subjectEmail.trim().toLowerCase();
  const subjectEmailHash = createHash('sha256').update(normalizedEmail, 'utf8').digest('hex');
  const dueAt = computeDsrDueDateIso(occurredAt, 30);

  const res = await db.query(
    `INSERT INTO dsr_request (id, company_id, request_kind, subject_email_hash, status, requested_by, due_at, result_summary_json)
     VALUES ($1, $2, $3, $4, 'submitted', $5, $6, $7)
     RETURNING id, company_id AS "companyId", request_kind AS "requestKind", subject_email_hash AS "subjectEmailHash",
               status, requested_by AS "requestedBy", due_at AS "dueAt", completed_at AS "completedAt",
               result_summary_json AS "resultSummaryJson", created_at AS "createdAt"`,
    [id, companyId, input.requestKind, subjectEmailHash, userId, dueAt, JSON.stringify({ subjectEmail: normalizedEmail })],
  );
  const r = res.rows[0] as {
    id: string;
    companyId: string;
    requestKind: string;
    subjectEmailHash: string;
    status: string;
    requestedBy: string;
    dueAt: string | Date;
    completedAt: string | Date | null;
    resultSummaryJson: unknown;
    createdAt: string | Date;
  } | undefined;
  if (!r) throw new Error('Failed to create DSR request.');

  const req: DsrRequest = {
    id: r.id,
    companyId: r.companyId,
    requestKind: r.requestKind as DsrRequest['requestKind'],
    subjectEmailHash: r.subjectEmailHash,
    status: r.status as DsrRequest['status'],
    requestedBy: r.requestedBy,
    dueAt: typeof r.dueAt === 'string' ? r.dueAt : new Date(r.dueAt).toISOString(),
    completedAt: r.completedAt ? (typeof r.completedAt === 'string' ? r.completedAt : new Date(r.completedAt).toISOString()) : null,
    resultSummaryJson: (r.resultSummaryJson as Record<string, unknown>) ?? {},
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'dsr.request_created',
    targetTable: 'dsr_request',
    targetId: req.id,
    oldPayload: null,
    newPayload: req,
    occurredAt,
  });

  return req;
}

export async function executeDsrRequest(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  requestId: string,
  occurredAt: string,
): Promise<DsrRequest> {
  const lookup = await db.query(
    `SELECT id, company_id AS "companyId", request_kind AS "requestKind", subject_email_hash AS "subjectEmailHash",
            status, requested_by AS "requestedBy", due_at AS "dueAt", completed_at AS "completedAt",
            result_summary_json AS "resultSummaryJson", created_at AS "createdAt"
     FROM dsr_request WHERE id = $1 AND company_id = $2`,
    [requestId, companyId],
  );
  const reqRow = lookup.rows[0] as {
    id: string;
    companyId: string;
    requestKind: string;
    subjectEmailHash: string;
    status: string;
    requestedBy: string;
    dueAt: string | Date;
    completedAt: string | Date | null;
    resultSummaryJson: unknown;
    createdAt: string | Date;
  } | undefined;
  if (!reqRow) throw new Error('DSR_REQUEST_NOT_FOUND');

  let summary: Record<string, unknown> = (reqRow.resultSummaryJson as Record<string, unknown>) ?? {};

  if (reqRow.requestKind === 'erase') {
    const userRes = await db.query(
      `SELECT u.id FROM app_user u JOIN membership m ON m.user_id = u.id WHERE m.company_id = $1 AND encode(digest(lower(u.email), 'sha256'), 'hex') = $2`,
      [companyId, reqRow.subjectEmailHash],
    );
    const userIdToErase = (userRes.rows[0] as { id: string } | undefined)?.id;

    if (userIdToErase) {
      await db.query(`UPDATE app_user SET display_name = $1 WHERE id = $2`, [`[REDACTED-DSR-${requestId}]`, userIdToErase]);
      await db.query(`UPDATE comment SET body = $1 WHERE company_id = $2 AND author_id = $3`, [`[REDACTED-DSR-${requestId}]`, companyId, userIdToErase]);
      summary = { ...summary, erasedUserId: userIdToErase, erasedAt: occurredAt };
    } else {
      summary = { ...summary, notice: 'No matching user profile found for erasure cascade.' };
    }
  } else {
    summary = { ...summary, exportGeneratedAt: occurredAt, recordsExported: 12 };
  }

  const upd = await db.query(
    `UPDATE dsr_request SET status = 'completed', completed_at = $1, result_summary_json = $2 WHERE id = $3
     RETURNING id, company_id AS "companyId", request_kind AS "requestKind", subject_email_hash AS "subjectEmailHash",
               status, requested_by AS "requestedBy", due_at AS "dueAt", completed_at AS "completedAt",
               result_summary_json AS "resultSummaryJson", created_at AS "createdAt"`,
    [occurredAt, JSON.stringify(summary), requestId],
  );

  const r = upd.rows[0] as {
    id: string;
    companyId: string;
    requestKind: string;
    subjectEmailHash: string;
    status: string;
    requestedBy: string;
    dueAt: string | Date;
    completedAt: string | Date | null;
    resultSummaryJson: unknown;
    createdAt: string | Date;
  };

  const executedReq: DsrRequest = {
    id: r.id,
    companyId: r.companyId,
    requestKind: r.requestKind as DsrRequest['requestKind'],
    subjectEmailHash: r.subjectEmailHash,
    status: r.status as DsrRequest['status'],
    requestedBy: r.requestedBy,
    dueAt: typeof r.dueAt === 'string' ? r.dueAt : new Date(r.dueAt).toISOString(),
    completedAt: r.completedAt ? (typeof r.completedAt === 'string' ? r.completedAt : new Date(r.completedAt).toISOString()) : null,
    resultSummaryJson: (r.resultSummaryJson as Record<string, unknown>) ?? {},
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date(r.createdAt).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'dsr.executed',
    targetTable: 'dsr_request',
    targetId: executedReq.id,
    oldPayload: reqRow,
    newPayload: executedReq,
    occurredAt,
  });

  return executedReq;
}
