// Ported from fp-A-betterversion/server/src/db/auditSchema.ts @ 86d785ca696c. Class B.
// Changes: Uses pure /core/audit SHA-256 canonical JSON hash chain + parameterized SQL inside caller transaction; verifies chain integrity against stored rows (MASTER_PROMPT §3.4, §4.4, D7). Oracle: server/db/schema.test.ts.

import {
  GENESIS_PREV_HASH,
  createAuditChainEntry,
  verifyAuditChain,
  type AuditChainRecord,
  type AuditEntryPayload,
  type AuditVerificationResult,
} from '../../core/audit/index.js';
import type { SqlExecutor } from '../db/migrate.js';
import { createHash } from 'node:crypto';

const EMAIL_KEY_RE = /email/i;
const NAME_KEY_RE = /^(?:display_?name|full_?name)$/i;
// A field that already holds a one-way digest (subjectEmailHash, firebaseUidSha256) is not an
// identifier: hashing it again would break the correlation the ledger relies on.
const DIGEST_KEY_RE = /(?:hash|sha256|digest)$/i;
// User-authored free text. The ledger proves what was written without keeping a second copy of the
// text in a table no erasure can reach.
const CONTENT_KEY_RE = /^(?:title|body|note|reason|decision_?reason|comment|message|text|prompt|description)$/i;
const EMAIL_IN_TEXT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function pseudonym(normalized: string): string {
  return `sha256:${createHash('sha256').update(normalized, 'utf8').digest('hex')}`;
}

function contentDigest(text: string): string {
  return `text-sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/** Replaces every e-mail address inside a string with its pseudonym; other text is kept. */
function pseudonymiseText(value: string): string {
  return value.replace(EMAIL_IN_TEXT_RE, (match) => pseudonym(match.toLowerCase()));
}

/**
 * Ledger pseudonymisation policy (`WI-0067B`, audit F-01).
 *
 * `audit_log` is append-only (`trg_audit_log_append_only`), so an erasure request can never rewrite
 * a row that already carries a subject's e-mail or display name. The ledger therefore stores a
 * pseudonym for those values from the moment they are written:
 *   1. declared identifier fields (`*email*`, `displayName`, `fullName`) become `sha256:<hex>` of
 *      their normalized value - the chain still proves who did what (`actor_id` is unchanged and
 *      the pseudonym is stable across rows);
 *   2. an e-mail address inside any other string becomes the same pseudonym;
 *   3. user-authored free text (`title`, `note`, `reason`, ...) is replaced by its digest.
 * A later erasure therefore has nothing to remove from the ledger. Text under a key that is not
 * declared here (a scenario or plan name, for instance) stays readable, and the erasure summary
 * reports how many ledger rows still mention the subject.
 */
export function pseudonymiseAuditPayload(value: unknown): unknown {
  if (typeof value === 'string') {
    return pseudonymiseText(value);
  }
  if (Array.isArray(value)) {
    return value.map(pseudonymiseAuditPayload);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) {
    // Date, Buffer and other non-plain objects are serialized by the chain hasher as they are.
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'string' && entry.length > 0 && !DIGEST_KEY_RE.test(key)) {
      if (EMAIL_KEY_RE.test(key)) {
        out[key] = pseudonym(entry.trim().toLowerCase());
        continue;
      }
      if (NAME_KEY_RE.test(key)) {
        out[key] = pseudonym(entry.trim());
        continue;
      }
      if (CONTENT_KEY_RE.test(key)) {
        out[key] = contentDigest(entry);
        continue;
      }
    }
    out[key] = pseudonymiseAuditPayload(entry);
  }
  return out;
}

interface AuditRowDb extends Record<string, unknown> {
  id: string;
  company_id: string;
  actor_id: string;
  action: string;
  target_table: string;
  target_id: string;
  old_payload: unknown;
  new_payload: unknown;
  occurred_at: Date | string;
  prev_hash: string;
  entry_hash: string;
}

function toIsoTimestamp(val: Date | string): string {
  if (val instanceof Date) {
    return val.toISOString();
  }
  return new Date(val).toISOString();
}

export async function appendAuditLog(
  tx: SqlExecutor,
  payload: AuditEntryPayload,
): Promise<AuditChainRecord> {
  try {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`audit:${payload.companyId}`]);
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? String((err as { code?: unknown }).code) : '';
    const msg = err instanceof Error ? err.message : '';
    if (code !== '42883' && !msg.includes('pg_advisory_xact_lock')) {
      throw err;
    }
  }

  const latest = await tx.query<{ entry_hash: string }>(
    `SELECT a.entry_hash
       FROM audit_log a
      WHERE a.company_id = $1
        AND NOT EXISTS (
          SELECT 1 FROM audit_log child
           WHERE child.company_id = $1
             AND child.prev_hash = a.entry_hash
        )
      ORDER BY a.occurred_at DESC, a.created_at DESC, a.id DESC
      LIMIT 1`,
    [payload.companyId],
  );

  const prevHash = latest.rows[0]?.entry_hash ?? GENESIS_PREV_HASH;
  const entry = createAuditChainEntry(prevHash, {
    ...payload,
    oldPayload: pseudonymiseAuditPayload(payload.oldPayload),
    newPayload: pseudonymiseAuditPayload(payload.newPayload),
  });

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO audit_log (
       company_id, actor_id, action, target_table, target_id,
       old_payload, new_payload, occurred_at, prev_hash, entry_hash
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::timestamptz, $9, $10)
     RETURNING id`,
    [
      entry.companyId,
      entry.actorId,
      entry.action,
      entry.targetTable,
      entry.targetId,
      entry.oldPayload === null ? null : JSON.stringify(entry.oldPayload),
      entry.newPayload === null ? null : JSON.stringify(entry.newPayload),
      entry.occurredAt,
      entry.prevHash,
      entry.entryHash,
    ],
  );

  const insertedId = inserted.rows[0]?.id;
  return {
    ...entry,
    ...(insertedId !== undefined ? { id: insertedId } : {}),
  };
}

export async function verifyCompanyAuditLog(
  db: SqlExecutor,
  companyId: string,
): Promise<AuditVerificationResult> {
  const res = await db.query<AuditRowDb>(
    `SELECT id, company_id, actor_id, action, target_table, target_id,
            old_payload, new_payload, occurred_at, prev_hash, entry_hash
       FROM audit_log
      WHERE company_id = $1
      ORDER BY occurred_at ASC, created_at ASC, id ASC`,
    [companyId],
  );

  const rawRecords: AuditChainRecord[] = res.rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    actorId: r.actor_id,
    action: r.action,
    targetTable: r.target_table,
    targetId: r.target_id,
    oldPayload: r.old_payload,
    newPayload: r.new_payload,
    occurredAt: toIsoTimestamp(r.occurred_at),
    prevHash: r.prev_hash,
    entryHash: r.entry_hash,
  }));

  // Walk the hash-linked chain from GENESIS_PREV_HASH so rows committed in the same transaction
  // or millisecond are verified in true link order rather than arbitrary UUIDv4 tie-break order.
  const byPrev = new Map<string, AuditChainRecord[]>();
  for (const rec of rawRecords) {
    const bucket = byPrev.get(rec.prevHash);
    if (bucket === undefined) {
      byPrev.set(rec.prevHash, [rec]);
    } else {
      bucket.push(rec);
    }
  }

  const ordered: AuditChainRecord[] = [];
  const visited = new Set<AuditChainRecord>();
  let cursor = GENESIS_PREV_HASH;
  while (true) {
    const candidates = byPrev.get(cursor);
    if (candidates === undefined || candidates.length !== 1) {
      break;
    }
    const next = candidates[0]!;
    if (visited.has(next)) {
      break;
    }
    visited.add(next);
    ordered.push(next);
    cursor = next.entryHash;
  }
  for (const rec of rawRecords) {
    if (!visited.has(rec)) {
      ordered.push(rec);
    }
  }

  return verifyAuditChain(ordered);
}
