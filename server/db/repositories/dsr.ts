import { randomUUID, createHash } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import { AppError } from '../../../shared/errors.js';
import type { DsrRequest, CreateDsrRequest, ExecuteDsrRequest } from '../../../shared/privacy.js';
import { computeDsrDueDateIso } from '../../../core/compliance/dsr.js';
import {
  MIN_SCRUBBED_NAME_LENGTH,
  capturePayloadDigests,
  countImmutableReferences,
  deleteSubjectContent,
  findDsrResidue,
  refreshScrubbedDigests,
  scrubDsrIdentifiers,
  type DsrIdentifier,
} from './dsrErasure.js';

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

/** The masked e-mail and the rectification payload still identify the subject once the name changes. */
function withoutIdentifiers(summary: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...summary };
  delete copy['emailMasked'];
  delete copy['rectification'];
  return copy;
}

function toIsoString(val: string | Date): string {
  return typeof val === 'string' ? val : new Date(val).toISOString();
}

type DsrRequestRow = {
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

const DSR_REQUEST_COLUMNS = `id, company_id AS "companyId", request_kind AS "requestKind", subject_email_hash AS "subjectEmailHash",
            status, requested_by AS "requestedBy", due_at AS "dueAt", completed_at AS "completedAt",
            result_summary_json AS "resultSummaryJson", created_at AS "createdAt"`;

function mapDsrRow(r: DsrRequestRow): DsrRequest {
  return {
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
}

export async function listDsrRequests(db: SqlExecutor, companyId: string): Promise<DsrRequest[]> {
  const res = await db.query<DsrRequestRow>(
    `SELECT ${DSR_REQUEST_COLUMNS}
     FROM dsr_request WHERE company_id = $1 ORDER BY created_at DESC LIMIT 200`,
    [companyId],
  );
  return res.rows.map(mapDsrRow);
}

export async function getDsrRequest(db: SqlExecutor, companyId: string, requestId: string): Promise<DsrRequest | null> {
  const res = await db.query<DsrRequestRow>(
    `SELECT ${DSR_REQUEST_COLUMNS}
     FROM dsr_request WHERE id = $1 AND company_id = $2`,
    [requestId, companyId],
  );
  const row = res.rows[0] as DsrRequestRow | undefined;
  return row ? mapDsrRow(row) : null;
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

  const res = await db.query<DsrRequestRow>(
    `INSERT INTO dsr_request (id, company_id, request_kind, subject_email_hash, status, requested_by, due_at, result_summary_json)
     VALUES ($1, $2, $3, $4, 'submitted', $5, $6, $7)
     RETURNING ${DSR_REQUEST_COLUMNS}`,
    [id, companyId, input.requestKind, subjectEmailHash, userId, dueAt, JSON.stringify(initialSummary)],
  );
  const r = res.rows[0] as DsrRequestRow | undefined;
  if (!r) throw new AppError('INTERNAL_ERROR', { userMessage: 'Failed to create DSR request.' });

  const req = mapDsrRow(r);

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

export interface DsrSubjectUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: string;
  readonly createdAt: string | Date;
}

/** Members of the company whose e-mail hashes to the request's subject hash. */
export async function findDsrSubjectUsers(
  db: SqlExecutor,
  companyId: string,
  subjectEmailHash: string,
): Promise<readonly DsrSubjectUser[]> {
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
  return membersRes.rows
    .filter((member) => sha256Hex(member.email.trim()) === subjectEmailHash)
    .map((member) => ({
      id: member.id,
      email: member.email,
      displayName: member.display_name,
      role: member.role,
      createdAt: member.created_at,
    }));
}

export interface DsrExportBundle {
  readonly profiles: ReadonlyArray<{
    readonly userId: string;
    readonly displayName: string;
    readonly role: string;
    readonly emailMasked: string;
    readonly createdAt: string;
  }>;
  readonly comments: ReadonlyArray<{
    readonly id: string;
    readonly planVersionId: string;
    readonly anchorKind: string;
    readonly anchorKey: string;
    readonly body: string;
    readonly createdAt: string;
  }>;
  readonly approvalTasks: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly createdBy: string;
    readonly assigneeId: string | null;
    readonly submittedBy: string | null;
    readonly decidedBy: string | null;
    readonly createdAt: string;
  }>;
  readonly dsrRequests: ReadonlyArray<{
    readonly id: string;
    readonly requestKind: string;
    readonly status: string;
    readonly dueAt: string;
    readonly createdAt: string;
  }>;
  readonly recordsExported: number;
}

/**
 * Builds the access/portability bundle from the data as it stands (`WI-0067B`, audit F-02).
 *
 * The bundle is never persisted: storing it in `dsr_request.result_summary_json` and copying it into
 * the append-only ledger created a second, unerasable copy of the subject's personal data. Callers
 * store its digest and counts only, and the owner downloads it through the export endpoint.
 */
export async function buildDsrExportBundle(
  db: SqlExecutor,
  companyId: string,
  subjectEmailHash: string,
  matchedUsers: readonly DsrSubjectUser[],
): Promise<DsrExportBundle> {
  const matchedUserIds = matchedUsers.map((u) => u.id);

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
    [companyId, subjectEmailHash],
  );

  const profiles = matchedUsers.map((u) => ({
    userId: u.id,
    displayName: u.displayName,
    role: u.role,
    emailMasked: maskEmail(u.email.trim()),
    createdAt: toIsoString(u.createdAt),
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
  const dsrRequests = dsrHistoryRes.rows.map((d) => ({
    id: d.id,
    requestKind: d.request_kind,
    status: d.status,
    dueAt: toIsoString(d.due_at),
    createdAt: toIsoString(d.created_at),
  }));

  return {
    profiles,
    comments,
    approvalTasks,
    dsrRequests,
    recordsExported: profiles.length + comments.length + approvalTasks.length + dsrRequests.length,
  };
}

export interface DsrExportDownload {
  readonly request: DsrRequest;
  readonly generatedAt: string;
  readonly recordsExported: number;
  readonly exportBundleSha256: string;
  readonly exportBundle: DsrExportBundle;
}

/** Regenerates the bundle for an access/portability request and records the download (counts only). */
export async function downloadDsrExport(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  requestId: string,
  occurredAt: string,
): Promise<DsrExportDownload> {
  const request = await getDsrRequest(db, companyId, requestId);
  if (!request) {
    throw new AppError('NOT_FOUND', { userMessage: 'DSR request not found.' });
  }
  if (request.requestKind !== 'access' && request.requestKind !== 'port') {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'Only access and portability requests have an export.',
    });
  }
  const matchedUsers = await findDsrSubjectUsers(db, companyId, request.subjectEmailHash);
  const exportBundle = await buildDsrExportBundle(db, companyId, request.subjectEmailHash, matchedUsers);
  const exportBundleSha256 = sha256Hex(JSON.stringify(exportBundle));

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'dsr.export_downloaded',
    targetTable: 'dsr_request',
    targetId: requestId,
    oldPayload: null,
    newPayload: {
      requestKind: request.requestKind,
      recordsExported: exportBundle.recordsExported,
      exportBundleSha256,
    },
    occurredAt,
  });

  return {
    request,
    generatedAt: occurredAt,
    recordsExported: exportBundle.recordsExported,
    exportBundleSha256,
    exportBundle,
  };
}

export async function executeDsrRequest(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  requestId: string,
  occurredAt: string,
  executionPayload?: ExecuteDsrRequest,
): Promise<DsrRequest> {
  const lookup = await db.query<DsrRequestRow>(
    `SELECT ${DSR_REQUEST_COLUMNS}
     FROM dsr_request WHERE id = $1 AND company_id = $2`,
    [requestId, companyId],
  );
  const reqRow = lookup.rows[0] as DsrRequestRow | undefined;
  if (!reqRow) {
    throw new AppError('NOT_FOUND', { userMessage: 'DSR request not found.' });
  }

  const baseSummary = sanitizeSummary(reqRow.resultSummaryJson);
  const matchedUsers = await findDsrSubjectUsers(db, companyId, reqRow.subjectEmailHash);
  const matchedUserIds = matchedUsers.map((u) => u.id);

  let summary: Record<string, unknown>;

  if (reqRow.requestKind === 'erase') {
    if (matchedUserIds.length > 0) {
      const redactedLabel = `[REDACTED-DSR-${requestId}]`;
      const identifiers: DsrIdentifier[] = [];
      for (const email of new Set(matchedUsers.map((u) => u.email.trim()))) {
        identifiers.push({ kind: 'email', value: email });
      }
      for (const name of new Set(matchedUsers.map((u) => u.displayName.trim()).filter((n) => n.length > 0))) {
        identifiers.push({ kind: 'name', value: name });
      }

      // 1. The subject's own content goes first, then credentials, then every mention in company
      //    records, and only then the identity row itself (the scrub needs the original values).
      const deleted = await deleteSubjectContent(db, companyId, matchedUserIds);
      const commentRedactionRes = await db.query<{ id: string }>(
        `UPDATE comment SET body = $1 WHERE company_id = $2 AND author_id = ANY($3::uuid[]) RETURNING id`,
        [redactedLabel, companyId, matchedUserIds],
      );
      const revokedRes = await db.query<{ id: string }>(
        `UPDATE api_key SET revoked_at = $3
          WHERE company_id = $1 AND created_by = ANY($2::uuid[]) AND revoked_at IS NULL
          RETURNING id`,
        [companyId, matchedUserIds, occurredAt],
      );
      const digestsBefore = await capturePayloadDigests(db, companyId);
      const scrubbed = await scrubDsrIdentifiers(db, companyId, matchedUserIds, identifiers, redactedLabel);
      const digests = await refreshScrubbedDigests(db, companyId, digestsBefore);
      await db.query(
        `UPDATE app_user
            SET email = 'erased+' || gen_random_uuid()::text || '@erased.invalid',
                display_name = $2,
                firebase_uid = 'erased:' || gen_random_uuid()::text
          WHERE id = ANY($1::uuid[])`,
        [matchedUserIds, redactedLabel],
      );
      await db.query(
        `UPDATE dsr_request
            SET result_summary_json = result_summary_json - 'emailMasked' - 'rectification'
          WHERE company_id = $1 AND subject_email_hash = $2`,
        [companyId, reqRow.subjectEmailHash],
      );

      // 2. A request is never completed while anything linked to the subject is still readable.
      const residue = await findDsrResidue(db, companyId, matchedUserIds, identifiers, reqRow.subjectEmailHash);
      if (residue.length > 0) {
        throw new AppError('DSR_RESIDUE_REMAINS', {
          details: { residue: residue.map((r) => `${r.table}.${r.column}:${String(r.rows)}`) },
        });
      }

      const immutableRowsRetained = await countImmutableReferences(db, companyId, identifiers);
      summary = {
        ...withoutIdentifiers(baseSummary),
        matchedUsers: matchedUserIds.length,
        erasedUserIds: matchedUserIds,
        redactedComments: commentRedactionRes.rows.length,
        ...deleted,
        revokedApiKeys: revokedRes.rows.length,
        scrubbedColumns: scrubbed.map((h) => `${h.table}.${h.column}:${String(h.rows)}`),
        digestsRefreshed: digests,
        shortNamesSkipped: identifiers.filter(
          (i) => i.kind === 'name' && i.value.trim().length < MIN_SCRUBBED_NAME_LENGTH,
        ).length,
        immutableRowsRetained,
        immutablePolicy: 'append-only tables are retained; audit identifiers are pseudonymised at write',
        residueCheck: 'passed',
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
    // 'access' | 'port': counts and a digest only; the bundle itself is downloaded on demand.
    const exportBundle = await buildDsrExportBundle(db, companyId, reqRow.subjectEmailHash, matchedUsers);
    summary = {
      ...baseSummary,
      subjectEmailHash: reqRow.subjectEmailHash,
      matchedUsers: matchedUsers.length,
      exportGeneratedAt: occurredAt,
      recordsExported: exportBundle.recordsExported,
      exportBundleSha256: sha256Hex(JSON.stringify(exportBundle)),
      exportDownloadPath: `/api/companies/${companyId}/dsr/${requestId}/export`,
    };
  }

  const upd = await db.query<DsrRequestRow>(
    `UPDATE dsr_request SET status = 'completed', completed_at = $1, result_summary_json = $2 WHERE id = $3
     RETURNING ${DSR_REQUEST_COLUMNS}`,
    [occurredAt, JSON.stringify(summary), requestId],
  );

  const r = upd.rows[0] as DsrRequestRow;
  const executedReq = mapDsrRow(r);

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
