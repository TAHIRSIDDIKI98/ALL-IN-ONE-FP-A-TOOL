import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { openSandboxDatabase, type DatabaseHandle } from '../client.js';
import { applyMigrations } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import { computeEnvelopeSha256, type WorkspaceEnvelope } from '../../../core/ops/workspaceSync.js';
import {
  IMMUTABLE_TABLES,
  MIN_SCRUBBED_NAME_LENGTH,
  buildIdentifierPatterns,
  capturePayloadDigests,
  countImmutableReferences,
  deleteSubjectContent,
  findDsrResidue,
  listScrubTargets,
  refreshScrubbedDigests,
  scrubDsrIdentifiers,
  type DsrIdentifier,
} from './dsrErasure.js';

const SUBJECT_EMAIL = 'carol.probe@onefpa.test';
const SUBJECT_NAME = 'Carol Probe';
const SUBJECT_HASH = 'a'.repeat(64);
const LABEL = '[REDACTED-DSR-test]';
const IDENTIFIERS: readonly DsrIdentifier[] = [
  { kind: 'email', value: SUBJECT_EMAIL },
  { kind: 'name', value: SUBJECT_NAME },
];

describe('WI-0067B erasure cascade primitives', () => {
  let db: DatabaseHandle;
  let companyId: string;
  let ownerId: string;
  let subjectId: string;
  let scenarioId: string;
  let planVersionId: string;
  let jobId: string;

  beforeAll(async () => {
    // The sandbox store is migrated already when the suite preloads its tarball; every query below
    // is scoped to this test's own company.
    db = await openSandboxDatabase();
    await applyMigrations(db);
    companyId = randomUUID();
    ownerId = randomUUID();
    subjectId = randomUUID();
    scenarioId = randomUUID();
    planVersionId = randomUUID();
    jobId = randomUUID();
    await db.query(`INSERT INTO company (id, name, base_currency) VALUES ($1, 'DSR Erasure Test', 'USD')`, [companyId]);
    await db.query(
      `INSERT INTO app_user (id, firebase_uid, email, display_name)
       VALUES ($1, 'fb-dsr-owner', 'dsr-owner@onefpa.test', 'DSR Owner'), ($2, 'fb-dsr-subject', $3, $4)`,
      [ownerId, subjectId, SUBJECT_EMAIL, SUBJECT_NAME],
    );
    await db.query(
      `INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'editor')`,
      [companyId, ownerId, subjectId],
    );
    await db.query(
      `INSERT INTO scenario (id, company_id, kind, name, status) VALUES ($1, $2, 'budget', 'Base', 'draft')`,
      [scenarioId, companyId],
    );
    await db.query(
      `INSERT INTO plan_version (id, company_id, scenario_id, version_no, label, is_current)
       VALUES ($1, $2, $3, 1, 'v1', true)`,
      [planVersionId, companyId, scenarioId],
    );
    await db.query(
      `INSERT INTO job (id, company_id, kind, idempotency_key, status, attempts, payload, created_by)
       VALUES ($1, $2, 'notification.dispatch', 'k1', 'queued', 0, $3::jsonb, $4)`,
      [jobId, companyId, JSON.stringify({ recipient: SUBJECT_EMAIL, note: `Ping ${SUBJECT_NAME} about Aliceville` }), subjectId],
    );
    await db.query(
      `INSERT INTO notification (company_id, recipient_id, job_id, event_kind, plan_version_id, title, body)
       VALUES ($1, $2, $3, 'mention', $4, $5, $6)`,
      [companyId, subjectId, jobId, planVersionId, `Task for ${SUBJECT_EMAIL}`, `Please review, ${SUBJECT_NAME}.`],
    );
    await db.query(
      `INSERT INTO ai_chat_thread (thread_id, company_id, user_id, messages_json) VALUES ('t1', $1, $2, $3)`,
      [companyId, subjectId, JSON.stringify([{ role: 'user', text: `My salary is private (${SUBJECT_EMAIL})` }])],
    );
    await db.query(
      `INSERT INTO ai_copilot_session (company_id, prompt_summary, step_count, steps_json, proposal_diff_json, created_by)
       VALUES ($1, $2, 1, '[]'::jsonb, '{}'::jsonb, $3)`,
      [companyId, `Draft for ${SUBJECT_NAME}`, subjectId],
    );
    await db.query(
      `INSERT INTO approval_task (company_id, scenario_id, plan_version_id, title, created_by, decision_reason)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [companyId, scenarioId, planVersionId, `Sign-off for ${SUBJECT_EMAIL}`, subjectId, `Prepared by ${SUBJECT_NAME}`],
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it('builds e-mail and whole-word name patterns and skips names too short to be distinctive', () => {
    const patterns = buildIdentifierPatterns([
      { kind: 'email', value: 'Carol.Probe+dsr@onefpa.test' },
      { kind: 'name', value: 'Carol "Probe"' },
      { kind: 'name', value: 'Al' },
      { kind: 'email', value: '   ' },
    ]);
    expect(patterns).toContain('Carol\\.Probe\\+dsr@onefpa\\.test');
    expect(patterns).toContain('(?<!\\w)(?:Carol "Probe")(?!\\w)');
    expect(patterns).toContain(String.raw`(?<!\w)(?:Carol \\"Probe\\")(?!\w)`);
    expect(patterns.some((p) => p.includes('Al'))).toBe(false);
    expect(MIN_SCRUBBED_NAME_LENGTH).toBe(3);
  });

  it('lists every scrubbable column of base tables and leaves the append-only ledger out', async () => {
    const targets = await listScrubTargets(db);
    const keys = targets.map((t) => `${t.table}.${t.column}`);
    expect(keys).toContain('job.payload');
    expect(keys).toContain('notification.title');
    expect(keys).toContain('notification.body');
    expect(keys).toContain('ai_chat_thread.messages_json');
    expect(keys).toContain('approval_task.title');
    // Append-only tables are never rewritten by the cascade.
    expect(IMMUTABLE_TABLES).toEqual([
      'audit_log',
      'ai_egress_audit',
      'consolidation_run',
      'exception_finding_event',
      'period_lock_event',
    ]);
    for (const immutable of IMMUTABLE_TABLES) {
      expect(keys.some((k) => k.startsWith(`${immutable}.`))).toBe(false);
    }
    // `company` is keyed by `id` and links to no subject column: it is outside the cascade.
    expect(keys.some((k) => k.startsWith('company.'))).toBe(false);
    // app_user carries neither company_id nor a subject-id column: it is handled explicitly.
    expect(keys.some((k) => k.startsWith('app_user.'))).toBe(false);
    for (const target of targets) {
      expect(target.scopeColumn === 'company_id' || /_(id|by)$/.test(target.scopeColumn)).toBe(true);
    }
  });

  it('reports residue before the cascade and none after it', async () => {
    const before = await findDsrResidue(db, companyId, [subjectId], IDENTIFIERS, SUBJECT_HASH);
    const beforeKeys = before.map((r) => `${r.table}.${r.column}`);
    expect(beforeKeys).toContain('job.payload');
    expect(beforeKeys).toContain('notification.title');
    expect(beforeKeys).toContain('ai_chat_thread.messages_json');
    expect(beforeKeys).toContain('ai_copilot_session.prompt_summary');
    expect(beforeKeys).toContain('approval_task.title');
    expect(beforeKeys).toContain('app_user.email/display_name');

    const deleted = await deleteSubjectContent(db, companyId, [subjectId]);
    expect(deleted).toEqual({ deletedChatThreads: 1, deletedCopilotSessions: 1, deletedNotifications: 1 });

    const hits = await scrubDsrIdentifiers(db, companyId, [subjectId], IDENTIFIERS, LABEL);
    const hitKeys = hits.map((h) => `${h.table}.${h.column}`);
    expect(hitKeys).toContain('job.payload');
    expect(hitKeys).toContain('approval_task.title');
    expect(hitKeys).toContain('approval_task.decision_reason');
    // The subject's own content was deleted in the previous step, so it is not scrubbed.
    expect(hitKeys.some((k) => k.startsWith('notification.'))).toBe(false);

    const job = await db.query<{ payload: { recipient: string; note: string } }>(
      `SELECT payload FROM job WHERE id = $1`,
      [jobId],
    );
    expect(job.rows[0]?.payload.recipient).toBe(LABEL);
    // Whole-word matching: the name is replaced, an unrelated longer word is untouched.
    expect(job.rows[0]?.payload.note).toBe(`Ping ${LABEL} about Aliceville`);

    await db.query(
      `UPDATE app_user SET email = 'erased+' || gen_random_uuid()::text || '@erased.invalid', display_name = $2 WHERE id = $1`,
      [subjectId, LABEL],
    );

    expect(await findDsrResidue(db, companyId, [subjectId], IDENTIFIERS, SUBJECT_HASH)).toEqual([]);
  });

  it('detects a row planted after the cascade and clears it on a second pass', async () => {
    await db.query(
      `INSERT INTO job (company_id, kind, idempotency_key, status, attempts, payload, created_by)
       VALUES ($1, 'notification.dispatch', 'k2', 'queued', 0, $2::jsonb, $3)`,
      [companyId, JSON.stringify({ recipient: SUBJECT_EMAIL.toUpperCase() }), ownerId],
    );
    const residue = await findDsrResidue(db, companyId, [subjectId], IDENTIFIERS, SUBJECT_HASH);
    expect(residue).toEqual([{ table: 'job', column: 'payload', rows: 1 }]);

    await scrubDsrIdentifiers(db, companyId, [subjectId], IDENTIFIERS, LABEL);
    expect(await findDsrResidue(db, companyId, [subjectId], IDENTIFIERS, SUBJECT_HASH)).toEqual([]);
  });

  it('counts append-only rows that still mention the subject without ever rewriting them', async () => {
    expect(await countImmutableReferences(db, companyId, IDENTIFIERS)).toBe(0);
    await appendAuditLog(db, {
      companyId,
      actorId: ownerId,
      action: 'test.business_label',
      targetTable: 'company',
      targetId: companyId,
      oldPayload: null,
      // A business label is not a declared identifier or free-text field, so the ledger keeps it
      // verbatim. The row is reported by the erasure summary instead of being rewritten.
      newPayload: { scenarioName: `Plan owned by ${SUBJECT_NAME}` },
      occurredAt: new Date().toISOString(),
    });
    await appendAuditLog(db, {
      companyId,
      actorId: ownerId,
      action: 'test.free_text_note',
      targetTable: 'company',
      targetId: companyId,
      oldPayload: null,
      // Declared free text and e-mail addresses are pseudonymised at write time.
      newPayload: { note: `escalation from ${SUBJECT_EMAIL}`, contact: SUBJECT_EMAIL },
      occurredAt: new Date().toISOString(),
    });
    expect(await countImmutableReferences(db, companyId, IDENTIFIERS)).toBe(1);
    await expect(
      db.query(`UPDATE audit_log SET new_payload = '{}'::jsonb WHERE company_id = $1`, [companyId]),
    ).rejects.toThrow();
  });

  it('recomputes the digest of a scrubbed envelope and backup so integrity checks keep holding', async () => {
    const envelope = {
      companyId,
      schemaVersion: 1,
      currency: 'USD',
      periodCount: 12,
      accounts: [{ code: '4000', amount: '100.00' }],
      uploadedBy: SUBJECT_EMAIL,
    } as unknown as WorkspaceEnvelope;
    const original = computeEnvelopeSha256(envelope).sha256;
    const envelopeId = randomUUID();
    const backupId = randomUUID();
    await db.query(
      `INSERT INTO workspace_sync_envelope (id, company_id, user_id, schema_version, payload_sha256, manifest_json, encrypted_payload)
       VALUES ($1, $2, $3, 1, $4, '[]', $5)`,
      [envelopeId, companyId, subjectId, original, JSON.stringify(envelope)],
    );
    await db.query(
      `INSERT INTO workspace_backup_snapshot (id, company_id, user_id, snapshot_sha256, snapshot_json, label)
       VALUES ($1, $2, $3, $4, $5, 'nightly')`,
      [backupId, companyId, subjectId, original, JSON.stringify(envelope)],
    );

    const digestsBefore = await capturePayloadDigests(db, companyId);
    const hits = await scrubDsrIdentifiers(db, companyId, [subjectId], IDENTIFIERS, LABEL);
    expect(hits.map((h) => `${h.table}.${h.column}`)).toEqual(
      expect.arrayContaining(['workspace_sync_envelope.encrypted_payload', 'workspace_backup_snapshot.snapshot_json']),
    );
    const refreshed = await refreshScrubbedDigests(db, companyId, digestsBefore);
    expect(refreshed).toEqual({ envelopes: 1, backups: 1 });

    const stored = await db.query<{ payload_sha256: string; encrypted_payload: string }>(
      `SELECT payload_sha256, encrypted_payload FROM workspace_sync_envelope WHERE id = $1`,
      [envelopeId],
    );
    const row = stored.rows[0]!;
    expect(row.encrypted_payload).not.toContain(SUBJECT_EMAIL);
    expect(row.payload_sha256).toBe(computeEnvelopeSha256(JSON.parse(row.encrypted_payload) as WorkspaceEnvelope).sha256);
    expect(row.payload_sha256).not.toBe(original);

    const backup = await db.query<{ snapshot_sha256: string; snapshot_json: string }>(
      `SELECT snapshot_sha256, snapshot_json FROM workspace_backup_snapshot WHERE id = $1`,
      [backupId],
    );
    expect(backup.rows[0]?.snapshot_json).not.toContain(SUBJECT_EMAIL);
    expect(backup.rows[0]?.snapshot_sha256).toBe(
      computeEnvelopeSha256(JSON.parse(backup.rows[0]?.snapshot_json ?? '{}') as WorkspaceEnvelope).sha256,
    );
  });
});
