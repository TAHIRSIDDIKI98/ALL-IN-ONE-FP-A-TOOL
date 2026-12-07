import { randomUUID, createHash } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import { AppError } from '../../../shared/errors.js';
import type { DsrRequest, CreateDsrRequest, ExecuteDsrRequest } from '../../../shared/privacy.js';
import { computeDsrDueDateIso } from '../../../core/compliance/dsr.js';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function maskEmail(normalizedEmail: string): string {
  const atIndex = normalizedEmail.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = normalizedEmail.slice(0, atIndex);
  const domain = normalizedEmail.slice(atIndex + 1);
  return `${local[0]}***@${domain}`;
}

function sanitizeSummary(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const copy = { ...(raw as Record<string, unknown>) };
  delete copy['subjectEmail'];
  return copy;
}

function toIsoString(val: string | Date): string {
  return typeof val === 'string' ? val : new Date(val).toISOString();
}

export async function listDsrRequests(db: SqlExecutor, companyId: string): Promise<DsrRequest[]> {
  const res = await db.query(
    `SELECT id, company_id AS "companyId", request_kind AS "requestKind", subject_email_hash AS "subjectEmailHash",
            status, requested_by AS "requestedBy", due_at AS "dueAt", completed_at AS "completedAt",
            result_summary_json AS "resultSummaryJson", created_at AS "createdAt"
     FROM dsr_request WHERE company_id = $1 ORDER BY created_at DESC LIMIT 200`,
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
    dueAt: toIsoString(r.dueAt),
    completedAt: r.completedAt ? toIsoString(r.completedAt) : null,
    resultSummaryJson: sanitizeSummary(r.resultSummaryJson),
    createdAt: toIsoString(r.createdAt),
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
  const subjectEmailHash = sha256Hex(normalizedEmail);
  const emailMasked = maskEmail(normalizedEmail);
  const dueAt = computeDsrDueDateIso(occurredAt, 30);

  const initialSummary: Record<string, unknown> = {
    subjectEmailHash,
    emailMasked,
    ...(input.rectification ? { rectification: input.rectification } : {}),
  };

  const res = await db.query(
    `INSERT INTO dsr_request (id, company_id, request_kind, subject_email_hash, status, requested_by, due_at, result_summary_json)
     VALUES ($1, $2, $3, $4, 'submitted', $5, $6, $7)
     RETURNING id, company_id AS "companyId", request_kind AS "requestKind", subject_email_hash AS "subjectEmailHash",
               status, requested_by AS "requestedBy", due_at AS "dueAt", completed_at AS "completedAt",
               result_summary_json AS "resultSummaryJson", created_at AS "createdAt"`,
    [id, companyId, input.requestKind, subjectEmailHash, userId, dueAt, JSON.stringify(initialSummary)],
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
  if (!r) throw new AppError('INTERNAL_ERROR', { userMessage: 'Failed to create DSR request.' });

  const req: DsrRequest = {
    id: r.id,
    companyId: r.companyId,
    requestKind: r.requestKind as DsrRequest['requestKind'],
    subjectEmailHash: r.subjectEmailHash,
    status: r.status as DsrRequest['status'],
    requestedBy: r.requestedBy,
    dueAt: toIsoString(r.dueAt),
    completedAt: r.completedAt ? toIsoString(r.completedAt) : null,
    resultSummaryJson: sanitizeSummary(r.resultSummaryJson),
    createdAt: toIsoString(r.createdAt),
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
  executionPayload?: ExecuteDsrRequest,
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
  if (!reqRow) {
    throw new AppError('NOT_FOUND', { userMessage: 'DSR request not found.' });
  }

  const baseSummary = sanitizeSummary(reqRow.resultSummaryJson);

  const membersRes = await db.query<{
    id: string;
    email: string;
    display_name: string;
    role: string;
    created_at: string | Date;
  }>(
    `SELECT u.id, lower(u.email) AS email, u.display_name, m.role, u.created_at
       FROM app_user u
       JOIN membership m ON m.user_id = u.id
      WHERE m.company_id = $1
      ORDER BY u.created_at ASC, u.id ASC`,
    [companyId],
  );

  const matchedUsers = membersRes.rows.filter(
    (member) => sha256Hex(member.email.trim()) === reqRow.subjectEmailHash,
  );
  const matchedUserIds = matchedUsers.map((u) => u.id);

  let summary: Record<string, unknown>;

  if (reqRow.requestKind === 'erase') {
    if (matchedUserIds.length > 0) {
      const redactedLabel = `[REDACTED-DSR-${requestId}]`;
      await db.query(
        `UPDATE app_user SET display_name = $1 WHERE id = ANY($2::uuid[])`,
        [redactedLabel, matchedUserIds],
      );
      const commentRedactionRes = await db.query<{ id: string }>(
        `UPDATE comment SET body = $1 WHERE company_id = $2 AND author_id = ANY($3::uuid[]) RETURNING id`,
        [redactedLabel, companyId, matchedUserIds],
      );
      summary = {
        ...baseSummary,
        matchedUsers: matchedUserIds.length,
        erasedUserIds: matchedUserIds,
        redactedComments: commentRedactionRes.rows.length,
        erasedAt: occurredAt,
      };
    } else {
      summary = {
        ...baseSummary,
        matchedUsers: 0,
        redactedComments: 0,
        notice: 'No matching user profile found for erasure cascade.',
      };
    }
  } else if (reqRow.requestKind === 'rectify') {
    const requestedDisplayName =
      executionPayload?.rectification?.displayName ??
      executionPayload?.displayName ??
      (baseSummary['rectification'] as { displayName?: string } | undefined)?.displayName;

    if (!requestedDisplayName || requestedDisplayName.trim().length === 0) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: 'Rectification request requires a non-empty displayName payload.',
      });
    }
    if (matchedUserIds.length === 0) {
      throw new AppError('NOT_FOUND', {
        userMessage: 'No matching user profile found in this company to rectify.',
      });
    }
    const cleanName = requestedDisplayName.trim();
    await db.query(
      `UPDATE app_user SET display_name = $1 WHERE id = ANY($2::uuid[])`,
      [cleanName, matchedUserIds],
    );
    summary = {
      ...baseSummary,
      matchedUsers: matchedUserIds.length,
      rectifiedUserIds: matchedUserIds,
      updatedFields: ['displayName'],
      rectifiedAt: occurredAt,
    };
  } else {
    // 'access' | 'port'
    const commentsRows =
      matchedUserIds.length > 0
        ? (
            await db.query<{
              id: string;
              plan_version_id: string;
              anchor_kind: string;
              anchor_key: string;
              body: string;
              created_at: string | Date;
            }>(
              `SELECT id, plan_version_id, anchor_kind, anchor_key, body, created_at
                 FROM comment
                WHERE company_id = $1 AND author_id = ANY($2::uuid[])
                ORDER BY created_at ASC`,
              [companyId, matchedUserIds],
            )
          ).rows
        : [];

    const tasksRows =
      matchedUserIds.length > 0
        ? (
            await db.query<{
              id: string;
              title: string;
              status: string;
              created_by: string;
              assignee_id: string | null;
              submitted_by: string | null;
              decided_by: string | null;
              created_at: string | Date;
            }>(
              `SELECT id, title, status, created_by, assignee_id, submitted_by, decided_by, created_at
                 FROM approval_task
                WHERE company_id = $1
                  AND (
                    created_by = ANY($2::uuid[])
                    OR assignee_id = ANY($2::uuid[])
                    OR submitted_by = ANY($2::uuid[])
                    OR decided_by = ANY($2::uuid[])
                  )
                ORDER BY created_at ASC`,
              [companyId, matchedUserIds],
            )
          ).rows
        : [];

    const dsrHistoryRes = await db.query<{
      id: string;
      request_kind: string;
      status: string;
      due_at: string | Date;
      created_at: string | Date;
    }>(
      `SELECT id, request_kind, status, due_at, created_at
         FROM dsr_request
        WHERE company_id = $1 AND subject_email_hash = $2
        ORDER BY created_at ASC`,
      [companyId, reqRow.subjectEmailHash],
    );

    const profiles = matchedUsers.map((u) => ({
      userId: u.id,
      displayName: u.display_name,
      role: u.role,
      emailMasked: maskEmail(u.email.trim()),
      createdAt: toIsoString(u.created_at),
    }));
    const comments = commentsRows.map((c) => ({
      id: c.id,
      planVersionId: c.plan_version_id,
      anchorKind: c.anchor_kind,
      anchorKey: c.anchor_key,
      body: c.body,
      createdAt: toIsoString(c.created_at),
    }));
    const approvalTasks = tasksRows.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      createdBy: t.created_by,
      assigneeId: t.assignee_id,
      submittedBy: t.submitted_by,
      decidedBy: t.decided_by,
      createdAt: toIsoString(t.created_at),
    }));
    const dsrHistory = dsrHistoryRes.rows.map((d) => ({
      id: d.id,
      requestKind: d.request_kind,
      status: d.status,
      dueAt: toIsoString(d.due_at),
      createdAt: toIsoString(d.created_at),
    }));

    const recordsExported =
      profiles.length + comments.length + approvalTasks.length + dsrHistory.length;

    summary = {
      ...baseSummary,
      subjectEmailHash: reqRow.subjectEmailHash,
      matchedUsers: matchedUserIds.length,
      exportGeneratedAt: occurredAt,
      recordsExported,
      exportBundle: {
        profiles,
        comments,
        approvalTasks,
        dsrRequests: dsrHistory,
      },
    };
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
    dueAt: toIsoString(r.dueAt),
    completedAt: r.completedAt ? toIsoString(r.completedAt) : null,
    resultSummaryJson: sanitizeSummary(r.resultSummaryJson),
    createdAt: toIsoString(r.createdAt),
  };

  const sanitizedOldRow = {
    ...reqRow,
    dueAt: toIsoString(reqRow.dueAt),
    completedAt: reqRow.completedAt ? toIsoString(reqRow.completedAt) : null,
    createdAt: toIsoString(reqRow.createdAt),
    resultSummaryJson: baseSummary,
  };

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'dsr.executed',
    targetTable: 'dsr_request',
    targetId: executedReq.id,
    oldPayload: sanitizedOldRow,
    newPayload: executedReq,
    occurredAt,
  });

  return executedReq;
}
