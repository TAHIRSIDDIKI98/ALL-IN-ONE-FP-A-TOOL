import { createHash } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { computeEnvelopeSha256, type WorkspaceEnvelope } from '../../../core/ops/workspaceSync.js';

/**
 * Erasure cascade for Data Subject Rights (`WI-0067B`, audit F-01).
 *
 * The first implementation rewrote two columns (`app_user.display_name`, `comment.body`) and then
 * marked the request completed, while the subject's e-mail, Firebase uid, chat threads, copilot
 * sessions, notifications and every mention of the subject in company records stayed in place.
 *
 * The cascade below has three parts:
 *   1. rows that are the subject's own content are deleted (`SUBJECT_CONTENT_TABLES`);
 *   2. every other text/JSON column of the company (and of rows linked to the subject in tables
 *      without a company) is scrubbed of the subject's e-mail and display name;
 *   3. `findDsrResidue` re-scans the same surface and the caller refuses to complete the request
 *      while it returns anything.
 *
 * Append-only tables (`IMMUTABLE_TABLES`) are outside the cascade: their triggers forbid UPDATE and
 * DELETE. The audit ledger pseudonymises identifiers at write time instead
 * (`pseudonymiseAuditPayload` in `server/audit/index.ts`); whatever such a table still mentions is
 * counted and reported so the summary never claims more than was erased.
 */

export interface DsrIdentifier {
  readonly kind: 'email' | 'name';
  readonly value: string;
}

export interface DsrColumnHit {
  readonly table: string;
  readonly column: string;
  readonly rows: number;
}

export const SUBJECT_CONTENT_TABLES = [
  { table: 'ai_chat_thread', column: 'user_id', summaryKey: 'deletedChatThreads' },
  { table: 'ai_copilot_session', column: 'created_by', summaryKey: 'deletedCopilotSessions' },
  { table: 'notification', column: 'recipient_id', summaryKey: 'deletedNotifications' },
] as const;

/** Tables whose rows can never be updated or deleted (`trg_*_append_only` / `*_immutable`). */
export const IMMUTABLE_TABLES: readonly string[] = [
  'audit_log',
  'ai_egress_audit',
  'consolidation_run',
  'exception_finding_event',
  'period_lock_event',
];

/** Columns that can hold a subject id, used to scope tables that carry no `company_id`. */
const SUBJECT_ID_COLUMNS: readonly string[] = [
  'user_id',
  'created_by',
  'actor_id',
  'updated_by',
  'author_id',
  'recipient_id',
  'assignee_id',
  'submitted_by',
  'decided_by',
  'owner_user_id',
  'assigned_user_id',
  'signed_off_by',
  'applied_by',
  'approved_by',
  'executed_by',
  'imported_by',
  'installed_by',
  'attested_by',
  'triggered_by',
  'archived_by',
  'restored_by',
  'lock_updated_by',
  'consent_recorded_by',
  'requested_by',
];

const TEXT_TYPES: readonly string[] = ['text', 'character varying', 'jsonb', 'json'];

/** Names shorter than this are not distinctive enough to scrub without collateral damage. */
export const MIN_SCRUBBED_NAME_LENGTH = 3;

interface ScrubTarget {
  readonly table: string;
  readonly column: string;
  readonly dataType: string;
  readonly scopeColumn: string;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * PostgreSQL regular expressions for the identifiers: an e-mail matches as a substring (case
 * insensitive); a name matches only as a whole word, so a short name never mangles unrelated text.
 * Both the raw and the JSON-escaped form are produced for JSON columns.
 */
export function buildIdentifierPatterns(identifiers: readonly DsrIdentifier[]): readonly string[] {
  const patterns = new Set<string>();
  for (const identifier of identifiers) {
    const value = identifier.value.trim();
    if (value.length === 0) continue;
    if (identifier.kind === 'name' && value.length < MIN_SCRUBBED_NAME_LENGTH) continue;
    for (const form of new Set([value, JSON.stringify(value).slice(1, -1)])) {
      const escaped = escapeRegex(form);
      patterns.add(identifier.kind === 'name' ? `(?<!\\w)(?:${escaped})(?!\\w)` : escaped);
    }
  }
  return [...patterns];
}

async function listTextColumns(
  db: SqlExecutor,
  included: readonly string[] | null,
  excluded: readonly string[],
): Promise<readonly ScrubTarget[]> {
  const res = await db.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    has_company: boolean;
    subject_col: string | null;
  }>(
    `SELECT c.table_name, c.column_name, c.data_type,
            EXISTS (
              SELECT 1 FROM information_schema.columns cc
               WHERE cc.table_schema = 'public' AND cc.table_name = c.table_name AND cc.column_name = 'company_id'
            ) AS has_company,
            (
              SELECT sc.column_name
                FROM information_schema.columns sc
               WHERE sc.table_schema = 'public' AND sc.table_name = c.table_name
                 AND sc.column_name = ANY($1::text[])
               ORDER BY array_position($1::text[], sc.column_name)
               LIMIT 1
            ) AS subject_col
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public'
        AND c.data_type = ANY($2::text[])
        AND c.table_name <> ALL($3::text[])
        AND ($4::text[] IS NULL OR c.table_name = ANY($4::text[]))
      ORDER BY c.table_name, c.ordinal_position`,
    [SUBJECT_ID_COLUMNS, TEXT_TYPES, excluded, included],
  );
  const targets: ScrubTarget[] = [];
  for (const row of res.rows) {
    const scopeColumn = row.has_company ? 'company_id' : row.subject_col;
    if (scopeColumn === null) continue;
    targets.push({
      table: row.table_name,
      column: row.column_name,
      dataType: row.data_type,
      scopeColumn,
    });
  }
  return targets;
}

/** Every text/JSON column the cascade may rewrite, with the scope to apply. */
export async function listScrubTargets(db: SqlExecutor): Promise<readonly ScrubTarget[]> {
  return listTextColumns(db, null, IMMUTABLE_TABLES);
}

function groupByTable(targets: readonly ScrubTarget[]): Map<string, ScrubTarget[]> {
  const grouped = new Map<string, ScrubTarget[]>();
  for (const target of targets) {
    const list = grouped.get(target.table);
    if (list) list.push(target);
    else grouped.set(target.table, [target]);
  }
  return grouped;
}

function scopeClause(
  target: ScrubTarget,
  params: unknown[],
  companyId: string,
  subjectUserIds: readonly string[],
): string {
  if (target.scopeColumn === 'company_id') {
    params.push(companyId);
    return `company_id = $${String(params.length)}`;
  }
  params.push(subjectUserIds);
  return `"${target.scopeColumn}" = ANY($${String(params.length)}::uuid[])`;
}

function sourceOf(target: ScrubTarget): string {
  const column = `"${target.column}"`;
  return target.dataType === 'jsonb' || target.dataType === 'json' ? `${column}::text` : column;
}

function pushPatterns(patterns: readonly string[], params: unknown[]): string[] {
  return patterns.map((pattern) => {
    params.push(pattern);
    return `$${String(params.length)}`;
  });
}

/** One round trip per table: the number of rows in which each column matches an identifier. */
async function countMatchingColumns(
  db: SqlExecutor,
  table: string,
  columns: readonly ScrubTarget[],
  patterns: readonly string[],
  companyId: string,
  subjectUserIds: readonly string[],
): Promise<readonly DsrColumnHit[]> {
  const params: unknown[] = [];
  const where = scopeClause(columns[0]!, params, companyId, subjectUserIds);
  const patternParams = pushPatterns(patterns, params);
  const counts = columns.map((column, index) => {
    const matches = patternParams.map((param) => `${sourceOf(column)} ~* ${param}`).join(' OR ');
    return `COUNT(*) FILTER (WHERE ${matches})::int AS "c${String(index)}"`;
  });
  const res = await db.query<Record<string, number>>(
    `SELECT ${counts.join(', ')} FROM "${table}" WHERE ${where}`,
    params,
  );
  const row = res.rows[0] ?? {};
  const hits: DsrColumnHit[] = [];
  columns.forEach((column, index) => {
    const rows = Number(row[`c${String(index)}`] ?? 0);
    if (rows > 0) hits.push({ table, column: column.column, rows });
  });
  return hits;
}

/** Replaces every occurrence of the subject's identifiers with `replacement`. */
export async function scrubDsrIdentifiers(
  db: SqlExecutor,
  companyId: string,
  subjectUserIds: readonly string[],
  identifiers: readonly DsrIdentifier[],
  replacement: string,
): Promise<readonly DsrColumnHit[]> {
  const patterns = buildIdentifierPatterns(identifiers);
  if (patterns.length === 0) return [];
  const grouped = groupByTable(await listScrubTargets(db));
  const hits: DsrColumnHit[] = [];
  for (const [table, columns] of grouped) {
    const matched = await countMatchingColumns(db, table, columns, patterns, companyId, subjectUserIds);
    if (matched.length === 0) continue;

    const params: unknown[] = [];
    const where = scopeClause(columns[0]!, params, companyId, subjectUserIds);
    params.push(replacement);
    const replacementParam = `$${String(params.length)}`;
    const patternParams = pushPatterns(patterns, params);
    const assignments = columns.map((column) => {
      let expression = sourceOf(column);
      for (const param of patternParams) {
        expression = `regexp_replace(${expression}, ${param}, ${replacementParam}, 'gi')`;
      }
      const isJson = column.dataType === 'jsonb' || column.dataType === 'json';
      return `"${column.column}" = ${isJson ? `(${expression})::${column.dataType}` : expression}`;
    });
    const matchClauses = columns.flatMap((column) =>
      patternParams.map((param) => `${sourceOf(column)} ~* ${param}`),
    );
    await db.query(
      `UPDATE "${table}" SET ${assignments.join(', ')} WHERE ${where} AND (${matchClauses.join(' OR ')})`,
      params,
    );
    hits.push(...matched);
  }
  return hits;
}

/** Deletes the rows that are the subject's own content. */
export async function deleteSubjectContent(
  db: SqlExecutor,
  companyId: string,
  subjectUserIds: readonly string[],
): Promise<Readonly<Record<string, number>>> {
  const counts: Record<string, number> = {};
  for (const content of SUBJECT_CONTENT_TABLES) {
    const res = await db.query<{ id: string }>(
      `DELETE FROM "${content.table}" WHERE company_id = $1 AND "${content.column}" = ANY($2::uuid[]) RETURNING id`,
      [companyId, subjectUserIds],
    );
    counts[content.summaryKey] = res.rows.length;
  }
  return counts;
}

/**
 * Re-scans the whole scrub surface. A non-empty result means the erasure is incomplete and the
 * request must not be marked completed.
 */
export async function findDsrResidue(
  db: SqlExecutor,
  companyId: string,
  subjectUserIds: readonly string[],
  identifiers: readonly DsrIdentifier[],
  subjectEmailHash: string,
): Promise<readonly DsrColumnHit[]> {
  const residue: DsrColumnHit[] = [];
  const patterns = buildIdentifierPatterns(identifiers);

  if (patterns.length > 0) {
    for (const [table, columns] of groupByTable(await listScrubTargets(db))) {
      residue.push(...(await countMatchingColumns(db, table, columns, patterns, companyId, subjectUserIds)));
    }
  }

  for (const content of SUBJECT_CONTENT_TABLES) {
    const res = await db.query<{ rows: number }>(
      `SELECT COUNT(*)::int AS rows FROM "${content.table}" WHERE company_id = $1 AND "${content.column}" = ANY($2::uuid[])`,
      [companyId, subjectUserIds],
    );
    const rows = Number(res.rows[0]?.rows ?? 0);
    if (rows > 0) {
      residue.push({ table: content.table, column: content.column, rows });
    }
  }

  const names = identifiers.filter((i) => i.kind === 'name').map((i) => i.value.trim());
  const users = await db.query<{ email: string; display_name: string }>(
    `SELECT lower(email) AS email, display_name FROM app_user WHERE id = ANY($1::uuid[])`,
    [subjectUserIds],
  );
  const stillIdentifiable = users.rows.filter(
    (user) => sha256Hex(user.email.trim()) === subjectEmailHash || names.includes(user.display_name),
  );
  if (stillIdentifiable.length > 0) {
    residue.push({ table: 'app_user', column: 'email/display_name', rows: stillIdentifiable.length });
  }

  return residue;
}

/**
 * Rows of the append-only tables that still mention the identifiers. They are retained by policy
 * and reported so the erasure summary never claims more than was erased.
 */
export async function countImmutableReferences(
  db: SqlExecutor,
  companyId: string,
  identifiers: readonly DsrIdentifier[],
): Promise<number> {
  const patterns = buildIdentifierPatterns(identifiers);
  if (patterns.length === 0) return 0;
  const targets = await listTextColumns(db, IMMUTABLE_TABLES, []);
  let total = 0;
  for (const [table, columns] of groupByTable(targets)) {
    const params: unknown[] = [companyId];
    const patternParams = pushPatterns(patterns, params);
    const matches = columns.flatMap((column) => patternParams.map((param) => `${sourceOf(column)} ~* ${param}`));
    const res = await db.query<{ rows: number }>(
      `SELECT COUNT(*)::int AS rows FROM "${table}" WHERE company_id = $1 AND (${matches.join(' OR ')})`,
      params,
    );
    total += Number(res.rows[0]?.rows ?? 0);
  }
  return total;
}

/**
 * A scrubbed payload no longer hashes to its stored digest. Recompute the digests of the rows whose
 * payload the scrub changed so the integrity checks (`payload_sha256`, `snapshot_sha256`) keep
 * holding. `before` holds the digests captured before the scrub.
 */
export async function refreshScrubbedDigests(
  db: SqlExecutor,
  companyId: string,
  before: ReadonlyMap<string, string>,
): Promise<{ readonly envelopes: number; readonly backups: number }> {
  let envelopes = 0;
  let backups = 0;

  const envelopeRows = await db.query<{ id: string; encrypted_payload: string }>(
    `SELECT id, encrypted_payload FROM workspace_sync_envelope WHERE company_id = $1`,
    [companyId],
  );
  for (const row of envelopeRows.rows) {
    const sha256 = digestEnvelope(row.encrypted_payload);
    const previous = before.get(`envelope:${row.id}`);
    if (sha256 === null || previous === undefined || sha256 === previous) continue;
    const updated = await db.query<{ id: string }>(
      `UPDATE workspace_sync_envelope SET payload_sha256 = $3 WHERE company_id = $1 AND id = $2 AND payload_sha256 = $4 RETURNING id`,
      [companyId, row.id, sha256, previous],
    );
    envelopes += updated.rows.length;
  }

  const backupRows = await db.query<{ id: string; snapshot_json: string }>(
    `SELECT id, snapshot_json FROM workspace_backup_snapshot WHERE company_id = $1`,
    [companyId],
  );
  for (const row of backupRows.rows) {
    const sha256 = digestEnvelope(row.snapshot_json);
    const previous = before.get(`backup:${row.id}`);
    if (sha256 === null || previous === undefined || sha256 === previous) continue;
    const updated = await db.query<{ id: string }>(
      `UPDATE workspace_backup_snapshot SET snapshot_sha256 = $3 WHERE company_id = $1 AND id = $2 AND snapshot_sha256 = $4 RETURNING id`,
      [companyId, row.id, sha256, previous],
    );
    backups += updated.rows.length;
  }

  return { envelopes, backups };
}

/** Digests of the envelope and backup payloads before a scrub, keyed for `refreshScrubbedDigests`. */
export async function capturePayloadDigests(db: SqlExecutor, companyId: string): Promise<Map<string, string>> {
  const digests = new Map<string, string>();
  const envelopes = await db.query<{ id: string; payload_sha256: string }>(
    `SELECT id, payload_sha256 FROM workspace_sync_envelope WHERE company_id = $1`,
    [companyId],
  );
  for (const row of envelopes.rows) digests.set(`envelope:${row.id}`, row.payload_sha256);
  const backups = await db.query<{ id: string; snapshot_sha256: string }>(
    `SELECT id, snapshot_sha256 FROM workspace_backup_snapshot WHERE company_id = $1`,
    [companyId],
  );
  for (const row of backups.rows) digests.set(`backup:${row.id}`, row.snapshot_sha256);
  return digests;
}

function digestEnvelope(json: string): string | null {
  try {
    const parsed = JSON.parse(json) as WorkspaceEnvelope;
    return computeEnvelopeSha256(parsed).sha256;
  } catch {
    // Not a workspace envelope (or not valid JSON): the stored digest is left untouched.
    return null;
  }
}
