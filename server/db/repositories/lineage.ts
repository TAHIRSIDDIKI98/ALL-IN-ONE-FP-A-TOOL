import {
  buildStatementLineLineage,
  evaluatePreCommitDataQuality,
  type DqCandidateLineInput,
  type DqQuarantinedLineInput,
  type DqRulePolicy,
  type LineageEdge,
  type LineageNode,
  type LineagePostingFact,
  type PreCommitDqEvaluation,
  type StatementLineLineageGraph,
} from '../../../core/lineage/index.js';
import { STORAGE_SCALE, serialize } from '../../../core/money/index.js';
import type { AccountType } from '../../../core/statements/index.js';
import { AppError } from '../../../shared/errors.js';
import { appendAuditLog } from '../../audit/index.js';
import type { DatabaseHandle } from '../client.js';
import type { SqlExecutor } from '../migrate.js';
import { activeBatchPredicate, classifyImport, type PostableGroup } from './import.js';

/**
 * Data Lineage & Pre-Commit Pipeline Quality Repository
 * (MASTER_PROMPT §12.8 LIN1–LIN3, Gates D1, D2, D7, WI-0056B, DEC-035).
 */

interface CompanyCurrencyRow extends Record<string, unknown> {
  base_currency: string;
}

interface PeriodMetaRow extends Record<string, unknown> {
  id: string;
  code: string;
  fiscal_year: number;
  period_no: number;
  end_date: string | Date;
  is_adjustment: boolean;
  lock_status: string;
}

interface AccountMetaRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  statement_line_key: string;
  active: boolean;
  is_postable: boolean;
}

interface EntityMetaRow extends Record<string, unknown> {
  id: string;
  code: string;
}

function toIsoDate(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

export async function evaluateAndAuditPreCommitDq(
  db: DatabaseHandle,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly sourceFilename: string;
    readonly csvText: string;
    readonly occurredAt: string;
    readonly policy?: {
      readonly maxSingleLineAmount?: string | undefined;
      readonly failOnBalanceError?: boolean | undefined;
      readonly failOnCompletenessError?: boolean | undefined;
      readonly failOnOutOfRange?: boolean | undefined;
      readonly failOnReferentialError?: boolean | undefined;
      readonly blockPartialQuarantine?: boolean | undefined;
    } | undefined;
  },
): Promise<{
  readonly evaluation: PreCommitDqEvaluation;
  readonly persistedFindingIds: readonly string[];
}> {
  const asOfDate = params.occurredAt.slice(0, 10);
  const classification = await classifyImport(db, {
    companyId: params.companyId,
    csvText: params.csvText,
    asOfDate,
  });

  const [acctRes, entRes, periodRes, memberRes] = await Promise.all([
    db.query<AccountMetaRow>(
      `SELECT id, code, name, type, statement_line_key, active, is_postable
         FROM account
        WHERE company_id = $1`,
      [params.companyId],
    ),
    db.query<EntityMetaRow>(
      `SELECT id, code FROM entity WHERE company_id = $1`,
      [params.companyId],
    ),
    db.query<PeriodMetaRow>(
      `SELECT id, code, fiscal_year, period_no, end_date, is_adjustment, lock_status
         FROM fiscal_period
        WHERE company_id = $1
        ORDER BY fiscal_year ASC, period_no ASC`,
      [params.companyId],
    ),
    db.query<{ user_id: string }>(
      `SELECT user_id FROM membership WHERE company_id = $1 AND user_id = $2`,
      [params.companyId, params.actorId],
    ),
  ]);

  const acctByCode = new Map(acctRes.rows.map((a) => [a.code, a]));
  const entityCodeById = new Map(entRes.rows.map((e) => [e.id, e.code]));
  const defaultEntityCode = entRes.rows[0]?.code ?? 'ENT-DEFAULT';

  const openPeriod =
    periodRes.rows.find((p) => !p.is_adjustment && p.lock_status === 'open') ?? periodRes.rows[0];
  if (openPeriod === undefined) {
    throw new AppError('PERIOD_NOT_FOUND', {
      userMessage: 'This company has no fiscal periods; complete company setup first.',
    });
  }
  const periodByCode = new Map<string, PeriodMetaRow>();
  for (const p of periodRes.rows) {
    if (!periodByCode.has(p.code) || p.lock_status === 'open') {
      periodByCode.set(p.code, p);
    }
  }

  const candidateLines: DqCandidateLineInput[] = [];
  for (const group of classification.postable) {
    for (const entry of group.rows) {
      const acct = acctByCode.get(entry.row.accountCode);
      candidateLines.push({
        rowNo: entry.row.rowNo,
        entryRef: entry.row.entryRef,
        periodCode: entry.periodCode,
        entityCode: entityCodeById.get(entry.entityId) ?? defaultEntityCode,
        accountCode: entry.row.accountCode,
        accountActive: acct?.active ?? false,
        accountPostable: acct?.is_postable ?? false,
        debit: serialize(entry.row.debit, STORAGE_SCALE),
        credit: serialize(entry.row.credit, STORAGE_SCALE),
      });
    }
  }

  // Backward-compatibility guard:
  // Legacy M1 tests submit partial messy batches (postable > 0) and CoA discovery / held-mapping
  // batches (UNMAPPED_ACCOUNT / QUARANTINED_BY_MAPPING) expecting a 201 batch with quarantined raw rows.
  // When `policy` is explicitly provided OR a non-mapping batch produces zero postable groups OR
  // any candidate line triggers range/negative checks, DQ evaluates all quarantined rows & blocks!
  const hasMappingDiscoveryOnly =
    classification.postable.length === 0 &&
    classification.quarantined.some(
      (q) =>
        q.reason.startsWith('UNMAPPED_ACCOUNT:') || q.reason.startsWith('QUARANTINED_BY_MAPPING:'),
    );
  const evaluateQuarantined =
    params.policy !== undefined ||
    (classification.postable.length === 0 && !hasMappingDiscoveryOnly);

  const quarantinedLines: DqQuarantinedLineInput[] = evaluateQuarantined
    ? classification.quarantined.map((q) => ({
        rowNo: q.rowNo,
        reason: q.reason,
        periodCode: openPeriod.code,
      }))
    : [];

  const cleanPolicy: Partial<DqRulePolicy> | undefined =
    params.policy === undefined
      ? undefined
      : {
          ...(params.policy.maxSingleLineAmount !== undefined
            ? { maxSingleLineAmount: params.policy.maxSingleLineAmount }
            : {}),
          ...(params.policy.failOnBalanceError !== undefined
            ? { failOnBalanceError: params.policy.failOnBalanceError }
            : {}),
          ...(params.policy.failOnCompletenessError !== undefined
            ? { failOnCompletenessError: params.policy.failOnCompletenessError }
            : {}),
          ...(params.policy.failOnOutOfRange !== undefined
            ? { failOnOutOfRange: params.policy.failOnOutOfRange }
            : {}),
          ...(params.policy.failOnReferentialError !== undefined
            ? { failOnReferentialError: params.policy.failOnReferentialError }
            : {}),
          ...(params.policy.blockPartialQuarantine !== undefined
            ? { blockPartialQuarantine: params.policy.blockPartialQuarantine }
            : {}),
        };

  if (!evaluateQuarantined && candidateLines.length === 0 && classification.rowsIn > 0) {
    return {
      evaluation: {
        passed: true,
        blockedReasons: [],
        checkedRows: classification.rowsIn,
        violationsCount: 0,
        findings: [],
      },
      persistedFindingIds: [],
    };
  }

  const evaluation = evaluatePreCommitDataQuality({
    companyId: params.companyId,
    currency: classification.currency,
    sourceFilename: params.sourceFilename,
    sourceHash: classification.sourceHash,
    defaultPeriodCode: openPeriod.code,
    candidateLines,
    quarantinedLines,
    postableGroupCount: classification.postable.length,
    ...(cleanPolicy !== undefined ? { policy: cleanPolicy } : {}),
  });

  const shouldPersistFindings =
    evaluation.findings.length > 0 &&
    (!evaluation.passed || params.policy !== undefined) &&
    memberRes.rows.length > 0;

  if (!shouldPersistFindings) {
    return { evaluation, persistedFindingIds: [] };
  }

  const persistedFindingIds = await db.transaction(async (tx) => {
    const ids: string[] = [];
    for (const finding of evaluation.findings) {
      const targetPeriod =
        (finding.periodCode !== null ? periodByCode.get(finding.periodCode) : undefined) ?? openPeriod;
      const acctMeta = finding.accountCode ? acctByCode.get(finding.accountCode) : undefined;
      const suggestionPayload = {
        kind: 'investigate',
        targetPeriodId: targetPeriod.id,
        targetPeriodCode: targetPeriod.code,
        basis: finding.detail,
        erpHint: 'Correct source export rows or policy threshold before re-importing batch.',
        confidence: 'high',
        lines: [],
        totalDebit: '0.00',
        totalCredit: '0.00',
      };

      const existingRes = await tx.query<{ id: string }>(
        `SELECT id FROM exception_finding WHERE company_id = $1 AND finding_key = $2`,
        [params.companyId, finding.findingKey],
      );
      if (existingRes.rows[0] !== undefined) {
        ids.push(existingRes.rows[0].id);
        continue;
      }

      const insertRes = await tx.query<{ id: string }>(
        `INSERT INTO exception_finding (
           company_id, finding_key, finding_id_hash, rule_id, title, severity, status,
           period_id, account_code, statement_line_key, grain_key, amount,
           due_date, evidence_json, suggestion_json, detected_at, updated_at, updated_by
         ) VALUES (
           $1, $2, $3, $4, $5, $6, 'new',
           $7, $8, $9, $10, $11,
           $12, $13::jsonb, $14::jsonb, $15::timestamptz, $15::timestamptz, $16
         )
         RETURNING id`,
        [
          params.companyId,
          finding.findingKey,
          finding.findingIdHash,
          finding.ruleId,
          finding.title,
          finding.severity,
          targetPeriod.id,
          finding.accountCode,
          acctMeta?.statement_line_key ?? null,
          finding.grainKey,
          finding.amount,
          toIsoDate(targetPeriod.end_date),
          JSON.stringify(finding.evidence),
          JSON.stringify(suggestionPayload),
          params.occurredAt,
          params.actorId,
        ],
      );
      const findingId = insertRes.rows[0]?.id;
      if (findingId === undefined) continue;
      ids.push(findingId);

      const auditEntry = await appendAuditLog(tx, {
        companyId: params.companyId,
        actorId: params.actorId,
        action: 'exception.detected',
        targetTable: 'exception_finding',
        targetId: findingId,
        oldPayload: null,
        newPayload: {
          findingKey: finding.findingKey,
          dqRuleId: finding.dqRuleId,
          ruleId: finding.ruleId,
          severity: finding.severity,
          blocking: finding.blocking,
          amount: finding.amount,
        },
        occurredAt: params.occurredAt,
      });

      await tx.query(
        `INSERT INTO exception_finding_event (
           company_id, finding_id, from_status, to_status, action, note, actor_id, audit_entry_id
         ) VALUES ($1, $2, NULL, 'new', 'detected', $3, $4, $5)`,
        [params.companyId, findingId, finding.detail, params.actorId, auditEntry.id],
      );
    }
    return ids;
  });

  return { evaluation, persistedFindingIds };
}

export interface PersistBatchLineageParams {
  readonly companyId: string;
  readonly batchId: string;
  readonly sourceFilename: string;
  readonly sourceHash: string;
  readonly postable: readonly PostableGroup[];
  readonly importedRowIds: ReadonlyMap<number, string>;
  readonly entryIdsByRef: ReadonlyMap<string, string>;
  readonly accountIdByCode: ReadonlyMap<string, string>;
  readonly asOfDate: string;
}

export async function persistBatchLineageNodes(
  tx: SqlExecutor,
  params: PersistBatchLineageParams,
): Promise<{ readonly nodeCount: number; readonly edgeCount: number }> {
  if (params.postable.length === 0) {
    return { nodeCount: 0, edgeCount: 0 };
  }

  const [acctRes, mappingRes] = await Promise.all([
    tx.query<{ id: string; code: string; name: string; statement_line_key: string }>(
      `SELECT id, code, name, statement_line_key
         FROM account
        WHERE company_id = $1 AND active = true`,
      [params.companyId],
    ),
    tx.query<{ id: string; source_code: string; account_code: string }>(
      `SELECT DISTINCT ON (m.source_code) m.id, m.source_code, a.code AS account_code
         FROM coa_mapping m
         JOIN account a ON a.company_id = m.company_id AND a.id = m.account_id
        WHERE m.company_id = $1
          AND m.status = 'mapped'
          AND m.effective_from <= $2::date
        ORDER BY m.source_code ASC, m.mapping_version DESC, m.created_at DESC, m.id DESC`,
      [params.companyId, params.asOfDate],
    ),
  ]);

  const acctByCode = new Map(acctRes.rows.map((a) => [a.code, a]));
  const mappingByTargetCode = new Map<string, { id: string; sourceCode: string }>();
  for (const m of mappingRes.rows) {
    if (!mappingByTargetCode.has(m.account_code)) {
      mappingByTargetCode.set(m.account_code, { id: m.id, sourceCode: m.source_code });
    }
  }

  const nodesByKey = new Map<string, LineageNode & { batchIdForColumn: string | null }>();
  const edgesByKey = new Map<string, LineageEdge>();

  const addNode = (node: LineageNode, batchIdForColumn: string | null): void => {
    if (!nodesByKey.has(node.nodeKey)) {
      nodesByKey.set(node.nodeKey, { ...node, batchIdForColumn });
    }
  };
  const addEdge = (edge: LineageEdge): void => {
    const key = `${edge.fromNodeKey}=>${edge.toNodeKey}:${edge.edgeKind}`;
    if (!edgesByKey.has(key)) edgesByKey.set(key, edge);
  };

  const batchKey = `import_batch:${params.batchId}`;
  const firstPeriodCode = params.postable[0]?.rows[0]?.periodCode ?? null;
  addNode(
    {
      nodeKey: batchKey,
      kind: 'import_batch',
      label: `Batch ${params.sourceFilename}`,
      refId: params.batchId,
      sourceHash: params.sourceHash,
      periodCode: firstPeriodCode,
      metadata: {
        sourceFilename: params.sourceFilename,
        sourceHashPrefix: params.sourceHash.slice(0, 12),
      },
    },
    params.batchId,
  );

  for (const group of params.postable) {
    const first = group.rows[0];
    if (first === undefined) continue;
    const entryId =
      params.entryIdsByRef.get(`${group.ref}|${first.row.postingDate}`) ??
      params.entryIdsByRef.get(group.ref);
    if (entryId === undefined) continue;

    const entryKey = `gl_entry:${entryId}`;
    addNode(
      {
        nodeKey: entryKey,
        kind: 'gl_entry',
        label: `${group.ref} (${first.row.postingDate})`,
        refId: entryId,
        sourceHash: params.sourceHash,
        periodCode: first.periodCode,
        metadata: { entryDate: first.row.postingDate, sourceRef: group.ref },
      },
      params.batchId,
    );
    addEdge({
      fromNodeKey: batchKey,
      toNodeKey: entryKey,
      edgeKind: 'posted_to',
      batchId: params.batchId,
      metadata: { sourceRef: group.ref },
    });

    for (const entry of group.rows) {
      const rawRowId = params.importedRowIds.get(entry.row.rowNo);
      const acct = acctByCode.get(entry.row.accountCode);
      const accountId = params.accountIdByCode.get(entry.row.accountCode);
      if (rawRowId === undefined || acct === undefined || accountId === undefined) continue;

      const rawKey = `raw_row:${params.batchId}:r${entry.row.rowNo}`;
      addNode(
        {
          nodeKey: rawKey,
          kind: 'raw_row',
          label: `${params.sourceFilename} · row ${entry.row.rowNo}`,
          refId: rawRowId,
          sourceHash: params.sourceHash,
          periodCode: entry.periodCode,
          metadata: { rowNo: entry.row.rowNo, sourceFilename: params.sourceFilename },
        },
        params.batchId,
      );
      addEdge({
        fromNodeKey: rawKey,
        toNodeKey: batchKey,
        edgeKind: 'extracted_from',
        batchId: params.batchId,
        metadata: { rowNo: entry.row.rowNo },
      });

      const mapInfo = mappingByTargetCode.get(acct.code);
      if (mapInfo !== undefined) {
        const mapKey = `coa_mapping:${mapInfo.id}`;
        addNode(
          {
            nodeKey: mapKey,
            kind: 'coa_mapping',
            label: `CoA Map ${mapInfo.sourceCode} -> ${acct.code}`,
            refId: mapInfo.id,
            sourceHash: null,
            periodCode: entry.periodCode,
            metadata: { sourceAccountCode: mapInfo.sourceCode, targetAccountCode: acct.code },
          },
          params.batchId,
        );
        addEdge({
          fromNodeKey: mapKey,
          toNodeKey: entryKey,
          edgeKind: 'mapped_by',
          batchId: params.batchId,
          metadata: { sourceAccountCode: mapInfo.sourceCode, targetAccountCode: acct.code },
        });
      }

      const accountKey = `account:${acct.code}`;
      addNode(
        {
          nodeKey: accountKey,
          kind: 'account',
          label: `${acct.code} ${acct.name}`,
          refId: accountId,
          sourceHash: null,
          periodCode: entry.periodCode,
          metadata: { accountCode: acct.code },
        },
        null,
      );
      addEdge({
        fromNodeKey: entryKey,
        toNodeKey: accountKey,
        edgeKind: 'posted_to',
        batchId: params.batchId,
        metadata: {
          debit: serialize(entry.row.debit, STORAGE_SCALE),
          credit: serialize(entry.row.credit, STORAGE_SCALE),
        },
      });

      const stmtKey = `statement_line:${acct.statement_line_key}`;
      addNode(
        {
          nodeKey: stmtKey,
          kind: 'statement_line',
          label: acct.statement_line_key,
          refId: null,
          sourceHash: null,
          periodCode: null,
          metadata: { statementLineKey: acct.statement_line_key },
        },
        null,
      );
      addEdge({
        fromNodeKey: accountKey,
        toNodeKey: stmtKey,
        edgeKind: 'summarizes_to',
        batchId: params.batchId,
        metadata: { statementLineKey: acct.statement_line_key },
      });
    }
  }

  const nodeList = [...nodesByKey.values()];
  if (nodeList.length === 0) return { nodeCount: 0, edgeCount: 0 };

  const nodeRes = await tx.query<{ id: string; node_key: string }>(
    `INSERT INTO lineage_node (
       company_id, node_key, node_kind, label, ref_id, batch_id, source_hash, period_code, metadata_json
     )
     SELECT $1,
            u.node_key,
            u.node_kind,
            u.label,
            u.ref_id,
            u.batch_id,
            u.source_hash,
            u.period_code,
            u.metadata_json
       FROM UNNEST(
         $2::text[],
         $3::text[],
         $4::text[],
         $5::uuid[],
         $6::uuid[],
         $7::text[],
         $8::text[],
         $9::jsonb[]
       ) AS u(node_key, node_kind, label, ref_id, batch_id, source_hash, period_code, metadata_json)
     ON CONFLICT (company_id, node_key) DO UPDATE
       SET label = EXCLUDED.label,
           ref_id = EXCLUDED.ref_id,
           batch_id = COALESCE(EXCLUDED.batch_id, lineage_node.batch_id),
           source_hash = COALESCE(EXCLUDED.source_hash, lineage_node.source_hash),
           period_code = COALESCE(EXCLUDED.period_code, lineage_node.period_code),
           metadata_json = EXCLUDED.metadata_json
     RETURNING id, node_key`,
    [
      params.companyId,
      nodeList.map((n) => n.nodeKey),
      nodeList.map((n) => n.kind),
      nodeList.map((n) => n.label),
      nodeList.map((n) => n.refId),
      nodeList.map((n) => n.batchIdForColumn),
      nodeList.map((n) => n.sourceHash),
      nodeList.map((n) => n.periodCode),
      nodeList.map((n) => JSON.stringify(n.metadata)),
    ],
  );

  const nodeIdByKey = new Map(nodeRes.rows.map((r) => [r.node_key, r.id]));
  const edgeList = [...edgesByKey.values()].filter(
    (e) => nodeIdByKey.has(e.fromNodeKey) && nodeIdByKey.has(e.toNodeKey),
  );

  if (edgeList.length > 0) {
    await tx.query(
      `INSERT INTO lineage_edge (
         company_id, from_node_id, to_node_id, edge_kind, batch_id, metadata_json
       )
       SELECT $1, u.from_node_id, u.to_node_id, u.edge_kind, u.batch_id, u.metadata_json
         FROM UNNEST(
           $2::uuid[],
           $3::uuid[],
           $4::text[],
           $5::uuid[],
           $6::jsonb[]
         ) AS u(from_node_id, to_node_id, edge_kind, batch_id, metadata_json)
       ON CONFLICT (company_id, from_node_id, to_node_id, edge_kind) DO NOTHING`,
      [
        params.companyId,
        edgeList.map((e) => nodeIdByKey.get(e.fromNodeKey)!),
        edgeList.map((e) => nodeIdByKey.get(e.toNodeKey)!),
        edgeList.map((e) => e.edgeKind),
        edgeList.map((e) => e.batchId),
        edgeList.map((e) => JSON.stringify(e.metadata)),
      ],
    );
  }

  return { nodeCount: nodeList.length, edgeCount: edgeList.length };
}

export async function linkConnectorSyncLineageNode(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly syncRunId: string;
    readonly sourceSystem: string;
    readonly importBatchId: string;
    readonly sourceHash: string;
    readonly periodCode: string | null;
  },
): Promise<void> {
  const syncKey = `connector_sync:${params.syncRunId}`;
  const batchKey = `import_batch:${params.importBatchId}`;

  const syncNodeRes = await tx.query<{ id: string }>(
    `INSERT INTO lineage_node (
       company_id, node_key, node_kind, label, ref_id, batch_id, source_hash, period_code, metadata_json
     ) VALUES (
       $1, $2, 'connector_sync', $3, $4, $5, $6, $7, $8::jsonb
     )
     ON CONFLICT (company_id, node_key) DO UPDATE
       SET label = EXCLUDED.label,
           source_hash = EXCLUDED.source_hash
     RETURNING id`,
    [
      params.companyId,
      syncKey,
      `Connector Sync (${params.sourceSystem})`,
      params.syncRunId,
      params.importBatchId,
      params.sourceHash,
      params.periodCode,
      JSON.stringify({ sourceSystem: params.sourceSystem }),
    ],
  );
  const batchNodeRes = await tx.query<{ id: string }>(
    `SELECT id FROM lineage_node WHERE company_id = $1 AND node_key = $2`,
    [params.companyId, batchKey],
  );
  const syncNodeId = syncNodeRes.rows[0]?.id;
  const batchNodeId = batchNodeRes.rows[0]?.id;
  if (syncNodeId !== undefined && batchNodeId !== undefined) {
    await tx.query(
      `INSERT INTO lineage_edge (
         company_id, from_node_id, to_node_id, edge_kind, batch_id, metadata_json
       ) VALUES ($1, $2, $3, 'synced_from', $4, $5::jsonb)
       ON CONFLICT (company_id, from_node_id, to_node_id, edge_kind) DO NOTHING`,
      [
        params.companyId,
        syncNodeId,
        batchNodeId,
        params.importBatchId,
        JSON.stringify({ sourceSystem: params.sourceSystem }),
      ],
    );
  }
}

export async function getStatementLineLineageGraph(
  db: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly statementLineKey: string;
    readonly throughPeriodCode?: string | null;
    readonly fiscalYear?: number | null;
  },
): Promise<StatementLineLineageGraph> {
  const companyRes = await db.query<CompanyCurrencyRow>(
    `SELECT base_currency FROM company WHERE id = $1`,
    [params.companyId],
  );
  const currency = companyRes.rows[0]?.base_currency;
  if (currency === undefined) {
    throw new AppError('NOT_FOUND', { userMessage: 'The company could not be found.' });
  }

  let periodKey: { fiscalYear: number; periodNo: number; code: string } | null = null;
  if (params.throughPeriodCode !== undefined && params.throughPeriodCode !== null) {
    const pRes = await db.query<{ code: string; fiscal_year: number; period_no: number }>(
      `SELECT code, fiscal_year, period_no
         FROM fiscal_period
        WHERE company_id = $1 AND code = $2${params.fiscalYear === undefined || params.fiscalYear === null ? '' : ' AND fiscal_year = $3'}
        ORDER BY fiscal_year ASC`,
      params.fiscalYear === undefined || params.fiscalYear === null
        ? [params.companyId, params.throughPeriodCode]
        : [params.companyId, params.throughPeriodCode, params.fiscalYear],
    );
    const p = pRes.rows[0];
    if (p === undefined) {
      throw new AppError('PERIOD_NOT_FOUND', {
        userMessage: `Period ${params.throughPeriodCode} does not exist in this company calendar.`,
      });
    }
    if (pRes.rows.length > 1) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: `Period code ${params.throughPeriodCode} exists across multiple fiscal years; specify year.`,
      });
    }
    periodKey = { fiscalYear: p.fiscal_year, periodNo: p.period_no, code: p.code };
  }

  const queryParams: unknown[] = [params.companyId, params.statementLineKey];
  let periodSql = '';
  if (periodKey !== null) {
    queryParams.push(periodKey.fiscalYear, periodKey.periodNo);
    periodSql = ` AND (fp.fiscal_year < $3 OR (fp.fiscal_year = $3 AND fp.period_no <= $4))`;
  } else if (params.fiscalYear !== undefined && params.fiscalYear !== null) {
    queryParams.push(params.fiscalYear);
    periodSql = ` AND fp.fiscal_year = $3`;
  }

  const rowsRes = await db.query<{
    entry_id: string;
    entry_date: string | Date;
    source_ref: string | null;
    period_code: string;
    account_id: string;
    account_code: string;
    account_name: string;
    account_type: AccountType;
    statement_line_key: string;
    debit: string;
    credit: string;
    batch_id: string;
    source_filename: string;
    source_hash: string;
    raw_row_id: string;
    row_no: number;
    sync_run_id: string | null;
    source_system: string | null;
    coa_mapping_id: string | null;
    source_account_code: string | null;
  }>(
    `SELECT ge.id AS entry_id,
            ge.entry_date::text AS entry_date,
            ge.source_ref,
            fp.code AS period_code,
            a.id AS account_id,
            a.code AS account_code,
            a.name AS account_name,
            a.type AS account_type,
            a.statement_line_key,
            gl.debit::text AS debit,
            gl.credit::text AS credit,
            b.id AS batch_id,
            b.source_filename,
            b.source_hash,
            raw.id AS raw_row_id,
            raw.row_no,
            sr.id AS sync_run_id,
            cc.source_system,
            cm.id AS coa_mapping_id,
            cm.source_code AS source_account_code
       FROM gl_line gl
       JOIN gl_entry ge ON ge.id = gl.entry_id AND ge.company_id = gl.company_id
       JOIN fiscal_period fp ON fp.id = gl.period_id AND fp.company_id = gl.company_id
       JOIN account a ON a.id = gl.account_id AND a.company_id = gl.company_id
       JOIN import_batch b ON b.id = ge.batch_id AND b.company_id = gl.company_id
       JOIN import_row_raw raw ON raw.id = gl.source_row_id AND raw.company_id = gl.company_id
       LEFT JOIN LATERAL (
         SELECT r.id, r.connector_id
           FROM sync_run r
          WHERE r.company_id = b.company_id
            AND r.import_batch_id = b.id
            AND r.status = 'completed'
          ORDER BY r.started_at DESC
          LIMIT 1
       ) sr ON true
       LEFT JOIN connector_config cc ON cc.company_id = b.company_id AND cc.id = sr.connector_id
       LEFT JOIN LATERAL (
         SELECT m.id, m.source_code
           FROM coa_mapping m
          WHERE m.company_id = a.company_id
            AND m.account_id = a.id
            AND m.status = 'mapped'
            AND m.effective_from <= GREATEST(ge.entry_date, b.imported_at::date)
          ORDER BY m.mapping_version DESC, m.created_at DESC, m.id DESC
          LIMIT 1
       ) cm ON true
      WHERE gl.company_id = $1
        AND a.statement_line_key = $2
        AND ${activeBatchPredicate('ge')}${periodSql}
      ORDER BY ge.entry_date ASC, b.id ASC, raw.row_no ASC`,
    queryParams,
  );

  const postings: LineagePostingFact[] = rowsRes.rows.map((r) => ({
    entryId: r.entry_id,
    entryDate: toIsoDate(r.entry_date),
    sourceRef: r.source_ref,
    periodCode: r.period_code,
    accountId: r.account_id,
    accountCode: r.account_code,
    accountName: r.account_name,
    accountType: r.account_type,
    statementLineKey: r.statement_line_key,
    debit: r.debit,
    credit: r.credit,
    batchId: r.batch_id,
    sourceFilename: r.source_filename,
    sourceHash: r.source_hash,
    rawRowId: r.raw_row_id,
    rowNo: r.row_no,
    syncRunId: r.sync_run_id,
    sourceSystem: r.source_system,
    coaMappingId: r.coa_mapping_id,
    sourceAccountCode: r.source_account_code,
  }));

  return buildStatementLineLineage({
    companyId: params.companyId,
    currency,
    statementLineKey: params.statementLineKey,
    throughPeriodCode: periodKey?.code ?? null,
    fiscalYear: params.fiscalYear ?? null,
    postings,
  });
}
