import { sha256Hex } from '../audit/sha256.js';
import {
  add,
  compare,
  eq,
  money,
  negate,
  scaleForCurrency,
  serialize,
  sub,
} from '../money/index.js';
import { computeSheetContribution, normalizeCode, type AccountType } from '../statements/index.js';

export type LineageNodeKind =
  | 'raw_row'
  | 'import_batch'
  | 'connector_sync'
  | 'coa_mapping'
  | 'gl_entry'
  | 'gl_line'
  | 'plan_line'
  | 'account'
  | 'statement_line';

export type LineageEdgeKind =
  | 'extracted_from'
  | 'synced_from'
  | 'mapped_by'
  | 'posted_to'
  | 'summarizes_to';

export interface LineageNode {
  readonly nodeKey: string;
  readonly kind: LineageNodeKind;
  readonly label: string;
  readonly refId: string | null;
  readonly sourceHash: string | null;
  readonly periodCode: string | null;
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export interface LineageEdge {
  readonly fromNodeKey: string;
  readonly toNodeKey: string;
  readonly edgeKind: LineageEdgeKind;
  readonly batchId: string | null;
  readonly metadata: Readonly<Record<string, string | number | boolean | null>>;
}

export interface LineageBreadcrumbHop {
  readonly depth: number;
  readonly kind: LineageNodeKind;
  readonly nodeKey: string;
  readonly label: string;
  readonly sourceHash: string | null;
  readonly connectorSystem: string | null;
  readonly batchId: string | null;
  readonly periodCode: string | null;
  readonly accountCode: string | null;
  readonly amount: string | null;
  readonly detail: string;
}

export interface StatementLineLineageGraph {
  readonly companyId: string;
  readonly statementLineKey: string;
  readonly throughPeriodCode: string | null;
  readonly fiscalYear: number | null;
  readonly currency: string;
  readonly totalAmount: string;
  readonly lineageMatched: boolean;
  readonly nodes: readonly LineageNode[];
  readonly edges: readonly LineageEdge[];
  readonly breadcrumbs: readonly LineageBreadcrumbHop[];
  readonly upstreamBatches: readonly {
    readonly batchId: string;
    readonly sourceFilename: string;
    readonly sourceHash: string;
    readonly syncRunId: string | null;
    readonly sourceSystem: string | null;
  }[];
}

export type DqRuleId = 'DQ-BAL-001' | 'DQ-COMP-001' | 'DQ-RNG-001' | 'DQ-REF-001';
export type DqRuleSeverity = 'high' | 'medium' | 'low';

export interface DqRulePolicy {
  readonly maxSingleLineAmount: string;
  readonly failOnBalanceError: boolean;
  readonly failOnCompletenessError: boolean;
  readonly failOnOutOfRange: boolean;
  readonly failOnReferentialError: boolean;
  readonly blockPartialQuarantine: boolean;
}

export interface DqFindingCandidate {
  readonly dqRuleId: DqRuleId;
  readonly ruleId: 'EXC-003' | 'EXC-004' | 'EXC-024' | 'EXC-026';
  readonly severity: DqRuleSeverity;
  readonly blocking: boolean;
  readonly findingKey: string;
  readonly findingIdHash: string;
  readonly title: string;
  readonly periodCode: string | null;
  readonly accountCode: string | null;
  readonly grainKey: string;
  readonly amount: string;
  readonly detail: string;
  readonly evidence: Readonly<Record<string, string | number | boolean | null>>;
}

export interface PreCommitDqEvaluation {
  readonly passed: boolean;
  readonly blockedReasons: readonly string[];
  readonly checkedRows: number;
  readonly violationsCount: number;
  readonly findings: readonly DqFindingCandidate[];
}

/**
 * Pure Data Lineage & Pre-Commit Pipeline Quality Kernel
 * (MASTER_PROMPT §12.8 LIN1–LIN3, WI-0056A, DEC-035).
 *
 * Pure deterministic graph construction and pre-commit data quality rules
 * with Decimal.js arithmetic and SHA-256 audit hashes (zero DB/HTTP/env).
 */

export class LineageCoreError extends Error {
  readonly code: 'VALIDATION_FAILED';
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: 'VALIDATION_FAILED', message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'LineageCoreError';
    this.code = code;
    this.details = details;
  }
}

export interface DqCandidateLineInput {
  readonly rowNo: number;
  readonly entryRef: string;
  readonly periodCode: string;
  readonly entityCode: string;
  readonly accountCode: string;
  readonly accountActive: boolean;
  readonly accountPostable: boolean;
  readonly debit: string;
  readonly credit: string;
  readonly mappingApplied?: boolean;
  readonly sourceAccountCode?: string | null;
}

export interface DqQuarantinedLineInput {
  readonly rowNo: number;
  readonly reason: string;
  readonly entryRef?: string | null;
  readonly periodCode?: string | null;
  readonly accountCode?: string | null;
}

export interface EvaluatePreCommitDqParams {
  readonly companyId: string;
  readonly currency: string;
  readonly sourceFilename: string;
  readonly sourceHash: string;
  readonly defaultPeriodCode: string;
  readonly candidateLines: readonly DqCandidateLineInput[];
  readonly quarantinedLines: readonly DqQuarantinedLineInput[];
  readonly postableGroupCount: number;
  readonly policy?: Partial<DqRulePolicy>;
}

const DEFAULT_DQ_POLICY: DqRulePolicy = {
  maxSingleLineAmount: '1000000000.00',
  failOnBalanceError: true,
  failOnCompletenessError: true,
  failOnOutOfRange: true,
  failOnReferentialError: true,
  blockPartialQuarantine: false,
};

function makeFinding(params: {
  dqRuleId: DqFindingCandidate['dqRuleId'];
  ruleId: DqFindingCandidate['ruleId'];
  severity: DqFindingCandidate['severity'];
  blocking: boolean;
  entityCode: string;
  accountCode: string | null;
  periodCode: string | null;
  grainKey: string;
  title: string;
  amount: string;
  detail: string;
  evidence: Record<string, string | number | boolean | null>;
}): DqFindingCandidate {
  const safeAccount = params.accountCode && params.accountCode.length > 0 ? params.accountCode : 'MULTI';
  const safePeriod = params.periodCode && params.periodCode.length > 0 ? params.periodCode : 'ALL';
  const findingKey = `${params.ruleId}|${params.entityCode}|${safeAccount}|${safePeriod}|${params.grainKey}`;
  const findingIdHash = sha256Hex(findingKey).slice(0, 32);
  return {
    dqRuleId: params.dqRuleId,
    ruleId: params.ruleId,
    severity: params.severity,
    blocking: params.blocking,
    findingKey,
    findingIdHash,
    title: params.title,
    periodCode: params.periodCode,
    accountCode: params.accountCode,
    grainKey: params.grainKey,
    amount: params.amount,
    detail: params.detail,
    evidence: params.evidence,
  };
}

function magnitude(amount: ReturnType<typeof money>): ReturnType<typeof money> {
  return compare(amount, money('0')) < 0 ? negate(amount) : amount;
}

export function evaluatePreCommitDataQuality(
  params: EvaluatePreCommitDqParams,
): PreCommitDqEvaluation {
  const scale = scaleForCurrency(params.currency);
  const policy: DqRulePolicy = {
    ...DEFAULT_DQ_POLICY,
    ...(params.policy ?? {}),
  };

  let maxAllowed: ReturnType<typeof money>;
  try {
    maxAllowed = money(policy.maxSingleLineAmount);
  } catch {
    throw new LineageCoreError('VALIDATION_FAILED', 'Invalid maxSingleLineAmount in DQ policy.', {
      maxSingleLineAmount: policy.maxSingleLineAmount,
    });
  }
  if (compare(maxAllowed, money('0')) < 0) {
    throw new LineageCoreError('VALIDATION_FAILED', 'maxSingleLineAmount must be non-negative.', {
      maxSingleLineAmount: policy.maxSingleLineAmount,
    });
  }

  const findingsByKey = new Map<string, DqFindingCandidate>();
  const blockedReasons: string[] = [];

  const recordFinding = (finding: DqFindingCandidate): void => {
    if (!findingsByKey.has(finding.findingKey)) {
      findingsByKey.set(finding.findingKey, finding);
    }
    if (finding.blocking) {
      blockedReasons.push(`${finding.dqRuleId}: ${finding.detail}`);
    }
  };

  const totalInputRows = params.candidateLines.length + params.quarantinedLines.length;
  if (totalInputRows === 0) {
    recordFinding(
      makeFinding({
        dqRuleId: 'DQ-COMP-001',
        ruleId: 'EXC-003',
        severity: 'high',
        blocking: policy.failOnCompletenessError,
        entityCode: 'ENT-DEFAULT',
        accountCode: null,
        periodCode: params.defaultPeriodCode,
        grainKey: `batch_${params.sourceHash.slice(0, 12)}_empty`,
        title: 'Potential exception — review empty pre-commit batch',
        amount: serialize(money('0'), scale),
        detail: `Import source "${params.sourceFilename}" contains 0 data rows.`,
        evidence: { sourceFilename: params.sourceFilename, sourceHash: params.sourceHash, rowsIn: 0 },
      }),
    );
  }

  // Group candidate lines by voucher ref to check DQ-BAL-001 independently before DB triggers.
  const linesByRef = new Map<string, DqCandidateLineInput[]>();
  const invalidAmountRowNos = new Set<number>();
  for (const line of params.candidateLines) {
    const bucket = linesByRef.get(line.entryRef);
    if (bucket === undefined) linesByRef.set(line.entryRef, [line]);
    else bucket.push(line);

    let debitDec: ReturnType<typeof money>;
    let creditDec: ReturnType<typeof money>;
    try {
      debitDec = money(line.debit);
      creditDec = money(line.credit);
    } catch {
      invalidAmountRowNos.add(line.rowNo);
      recordFinding(
        makeFinding({
          dqRuleId: 'DQ-COMP-001',
          ruleId: 'EXC-003',
          severity: 'high',
          blocking: policy.failOnCompletenessError,
          entityCode: line.entityCode,
          accountCode: normalizeCode(line.accountCode) || null,
          periodCode: line.periodCode,
          grainKey: `dq_row_${line.rowNo}_${params.sourceHash.slice(0, 8)}`,
          title: 'Potential exception — review invalid decimal amount pre-commit',
          amount: serialize(money('0'), scale),
          detail: `Row ${line.rowNo} contains non-numeric debit/credit text.`,
          evidence: { rowNo: line.rowNo, sourceFilename: params.sourceFilename },
        }),
      );
      continue;
    }

    // DQ-RNG-001: Negative amounts or range ceiling violation
    const zero = money('0');
    const debitAbs = magnitude(debitDec);
    const creditAbs = magnitude(creditDec);
    const maxLineDec = compare(debitAbs, creditAbs) >= 0 ? debitAbs : creditAbs;
    if (
      compare(debitDec, zero) < 0 ||
      compare(creditDec, zero) < 0 ||
      compare(maxLineDec, maxAllowed) > 0
    ) {
      const amountText = serialize(maxLineDec, scale);
      const isNegative = compare(debitDec, zero) < 0 || compare(creditDec, zero) < 0;
      recordFinding(
        makeFinding({
          dqRuleId: 'DQ-RNG-001',
          ruleId: 'EXC-026',
          severity: 'high',
          blocking: policy.failOnOutOfRange,
          entityCode: line.entityCode,
          accountCode: normalizeCode(line.accountCode),
          periodCode: line.periodCode,
          grainKey: `dq_range_${line.entryRef}_r${line.rowNo}_${params.sourceHash.slice(0, 8)}`,
          title: isNegative
            ? 'Potential exception — review negative debit/credit pre-commit'
            : 'Potential exception — review out-of-range amount pre-commit',
          amount: amountText,
          detail: isNegative
            ? `Row ${line.rowNo} (${line.entryRef}) contains negative debit/credit amount.`
            : `Row ${line.rowNo} (${line.entryRef}) amount ${amountText} exceeds policy max ${serialize(maxAllowed, scale)}.`,
          evidence: {
            rowNo: line.rowNo,
            entryRef: line.entryRef,
            maxAllowed: serialize(maxAllowed, scale),
            amount: amountText,
            sourceHash: params.sourceHash,
          },
        }),
      );
    }

    // DQ-REF-001: Inactive or non-postable account guard
    if (!line.accountActive || !line.accountPostable) {
      const lineAmount = compare(debitAbs, zero) > 0 ? debitAbs : creditAbs;
      recordFinding(
        makeFinding({
          dqRuleId: 'DQ-REF-001',
          ruleId: 'EXC-024',
          severity: 'medium',
          blocking: policy.failOnReferentialError && policy.blockPartialQuarantine,
          entityCode: line.entityCode,
          accountCode: normalizeCode(line.accountCode),
          periodCode: line.periodCode,
          grainKey: `dq_ref_${line.entryRef}_r${line.rowNo}_${params.sourceHash.slice(0, 8)}`,
          title: 'Potential exception — review inactive/header account pre-commit',
          amount: serialize(lineAmount, scale),
          detail: `Row ${line.rowNo} references inactive or non-postable account ${line.accountCode}.`,
          evidence: {
            rowNo: line.rowNo,
            accountCode: line.accountCode,
            accountActive: line.accountActive,
            accountPostable: line.accountPostable,
          },
        }),
      );
    }
  }

  for (const [entryRef, refLines] of linesByRef.entries()) {
    let debits = money('0');
    let credits = money('0');
    for (const item of refLines) {
      if (invalidAmountRowNos.has(item.rowNo)) {
        continue;
      }
      debits = add(debits, money(item.debit));
      credits = add(credits, money(item.credit));
    }
    if (!eq(debits, credits)) {
      const first = refLines[0]!;
      const imbalance = magnitude(sub(debits, credits));
      const blocking =
        policy.failOnBalanceError && (params.postableGroupCount === 0 || policy.blockPartialQuarantine);
      recordFinding(
        makeFinding({
          dqRuleId: 'DQ-BAL-001',
          ruleId: 'EXC-004',
          severity: 'high',
          blocking,
          entityCode: first.entityCode,
          accountCode: normalizeCode(first.accountCode) || null,
          periodCode: first.periodCode,
          grainKey: `dq_bal_${entryRef}_${params.sourceHash.slice(0, 8)}`,
          title: `Potential exception — review unbalanced voucher ${entryRef}`,
          amount: serialize(imbalance, scale),
          detail: `Voucher ${entryRef} is out of balance by ${serialize(imbalance, scale)} (debit ${serialize(debits, scale)} vs credit ${serialize(credits, scale)}).`,
          evidence: {
            entryRef,
            totalDebit: serialize(debits, scale),
            totalCredit: serialize(credits, scale),
            imbalance: serialize(imbalance, scale),
          },
        }),
      );
    }
  }

  // Flag pre-classified quarantine reasons deterministically into DQ completeness / balance findings
  for (const q of params.quarantinedLines) {
    const isBalance = q.reason.startsWith('UNBALANCED_ENTRY');
    const dqRuleId = isBalance ? 'DQ-BAL-001' : 'DQ-COMP-001';
    const ruleId = isBalance ? 'EXC-004' : 'EXC-003';
    const shouldBlock = isBalance
      ? policy.failOnBalanceError && (params.postableGroupCount === 0 || policy.blockPartialQuarantine)
      : policy.failOnCompletenessError &&
        (params.postableGroupCount === 0 || policy.blockPartialQuarantine);
    recordFinding(
      makeFinding({
        dqRuleId,
        ruleId,
        severity: 'high',
        blocking: shouldBlock,
        entityCode: 'ENT-DEFAULT',
        accountCode: q.accountCode ? normalizeCode(q.accountCode) : null,
        periodCode: q.periodCode ?? params.defaultPeriodCode,
        grainKey: `dq_q_r${q.rowNo}_${params.sourceHash.slice(0, 8)}`,
        title: `Potential exception — review pre-commit ${isBalance ? 'unbalanced' : 'incomplete'} row ${q.rowNo}`,
        amount: serialize(money('0'), scale),
        detail: `Row ${q.rowNo} failed pre-commit validation (${q.reason}).`,
        evidence: {
          rowNo: q.rowNo,
          reason: q.reason,
          sourceFilename: params.sourceFilename,
          sourceHash: params.sourceHash,
        },
      }),
    );
  }

  const findings = [...findingsByKey.values()].sort((a, b) =>
    a.findingKey.localeCompare(b.findingKey),
  );

  return {
    passed: blockedReasons.length === 0,
    blockedReasons,
    checkedRows: totalInputRows,
    violationsCount: findings.length,
    findings,
  };
}

export interface LineagePostingFact {
  readonly entryId: string;
  readonly entryDate: string;
  readonly sourceRef: string | null;
  readonly periodCode: string;
  readonly accountId: string;
  readonly accountCode: string;
  readonly accountName: string;
  readonly accountType: AccountType;
  readonly statementLineKey: string;
  readonly debit: string;
  readonly credit: string;
  readonly batchId: string;
  readonly sourceFilename: string;
  readonly sourceHash: string;
  readonly rawRowId: string;
  readonly rowNo: number;
  readonly syncRunId: string | null;
  readonly sourceSystem: string | null;
  readonly coaMappingId: string | null;
  readonly sourceAccountCode: string | null;
}

export interface BuildStatementLineLineageParams {
  readonly companyId: string;
  readonly currency: string;
  readonly statementLineKey: string;
  readonly throughPeriodCode: string | null;
  readonly fiscalYear: number | null;
  readonly postings: readonly LineagePostingFact[];
}

export function buildStatementLineLineage(
  params: BuildStatementLineLineageParams,
): StatementLineLineageGraph {
  const lineKey = params.statementLineKey.trim();
  if (lineKey.length === 0) {
    throw new LineageCoreError('VALIDATION_FAILED', 'statementLineKey is required for lineage lookup.');
  }
  const scale = scaleForCurrency(params.currency);

  const relevant = params.postings.filter((p) => p.statementLineKey === lineKey);
  const nodesByKey = new Map<string, LineageNode>();
  const edgesByKey = new Map<string, LineageEdge>();
  const upstreamByBatch = new Map<
    string,
    {
      batchId: string;
      sourceFilename: string;
      sourceHash: string;
      syncRunId: string | null;
      sourceSystem: string | null;
    }
  >();

  const addNode = (node: LineageNode): void => {
    if (!nodesByKey.has(node.nodeKey)) nodesByKey.set(node.nodeKey, node);
  };
  const addEdge = (edge: LineageEdge): void => {
    const key = `${edge.fromNodeKey}=>${edge.toNodeKey}:${edge.edgeKind}`;
    if (!edgesByKey.has(key)) edgesByKey.set(key, edge);
  };

  let lineTotal = money('0');
  const sorted = [...relevant].sort((a, b) => {
    const dateCmp = a.entryDate.localeCompare(b.entryDate);
    if (dateCmp !== 0) return dateCmp;
    const batchCmp = a.batchId.localeCompare(b.batchId);
    if (batchCmp !== 0) return batchCmp;
    return a.rowNo - b.rowNo;
  });

  const stmtNodeKey = `statement_line:${lineKey}`;

  for (const row of sorted) {
    const contribution = computeSheetContribution(
      row.accountType,
      money(row.debit),
      money(row.credit),
    );
    lineTotal = add(lineTotal, contribution);

    const rawKey = `raw_row:${row.batchId}:r${row.rowNo}`;
    const batchKey = `import_batch:${row.batchId}`;
    const acctCode = normalizeCode(row.accountCode);
    const accountKey = `account:${acctCode}`;
    const entryKey = `gl_entry:${row.entryId}`;

    addNode({
      nodeKey: rawKey,
      kind: 'raw_row',
      label: `${row.sourceFilename} · row ${row.rowNo}`,
      refId: row.rawRowId,
      sourceHash: row.sourceHash,
      periodCode: row.periodCode,
      metadata: {
        rowNo: row.rowNo,
        sourceFilename: row.sourceFilename,
      },
    });

    addNode({
      nodeKey: batchKey,
      kind: 'import_batch',
      label: `Batch ${row.sourceFilename}`,
      refId: row.batchId,
      sourceHash: row.sourceHash,
      periodCode: row.periodCode,
      metadata: {
        sourceFilename: row.sourceFilename,
        sourceHashPrefix: row.sourceHash.slice(0, 12),
      },
    });

    addEdge({
      fromNodeKey: rawKey,
      toNodeKey: batchKey,
      edgeKind: 'extracted_from',
      batchId: row.batchId,
      metadata: { rowNo: row.rowNo },
    });

    if (row.syncRunId !== null) {
      const syncKey = `connector_sync:${row.syncRunId}`;
      addNode({
        nodeKey: syncKey,
        kind: 'connector_sync',
        label: `Connector Sync (${row.sourceSystem ?? 'external'})`,
        refId: row.syncRunId,
        sourceHash: row.sourceHash,
        periodCode: row.periodCode,
        metadata: {
          sourceSystem: row.sourceSystem,
        },
      });
      addEdge({
        fromNodeKey: syncKey,
        toNodeKey: batchKey,
        edgeKind: 'synced_from',
        batchId: row.batchId,
        metadata: { sourceSystem: row.sourceSystem },
      });
    }

    addNode({
      nodeKey: entryKey,
      kind: 'gl_entry',
      label: `${row.sourceRef ?? row.entryId} (${row.entryDate})`,
      refId: row.entryId,
      sourceHash: row.sourceHash,
      periodCode: row.periodCode,
      metadata: {
        entryDate: row.entryDate,
        sourceRef: row.sourceRef,
      },
    });

    addEdge({
      fromNodeKey: batchKey,
      toNodeKey: entryKey,
      edgeKind: 'posted_to',
      batchId: row.batchId,
      metadata: { sourceRef: row.sourceRef },
    });

    if (row.coaMappingId !== null && row.sourceAccountCode !== null) {
      const mappingKey = `coa_mapping:${row.coaMappingId}`;
      addNode({
        nodeKey: mappingKey,
        kind: 'coa_mapping',
        label: `CoA Map ${row.sourceAccountCode} -> ${acctCode}`,
        refId: row.coaMappingId,
        sourceHash: null,
        periodCode: row.periodCode,
        metadata: {
          sourceAccountCode: row.sourceAccountCode,
          targetAccountCode: acctCode,
        },
      });
      addEdge({
        fromNodeKey: mappingKey,
        toNodeKey: entryKey,
        edgeKind: 'mapped_by',
        batchId: row.batchId,
        metadata: { sourceAccountCode: row.sourceAccountCode, targetAccountCode: acctCode },
      });
    }

    addNode({
      nodeKey: accountKey,
      kind: 'account',
      label: `${acctCode} ${row.accountName}`,
      refId: row.accountId,
      sourceHash: null,
      periodCode: row.periodCode,
      metadata: {
        accountCode: acctCode,
        accountType: row.accountType,
      },
    });

    addEdge({
      fromNodeKey: entryKey,
      toNodeKey: accountKey,
      edgeKind: 'posted_to',
      batchId: row.batchId,
      metadata: {
        debit: serialize(money(row.debit), scale),
        credit: serialize(money(row.credit), scale),
      },
    });

    addNode({
      nodeKey: stmtNodeKey,
      kind: 'statement_line',
      label: lineKey,
      refId: null,
      sourceHash: null,
      periodCode: params.throughPeriodCode,
      metadata: { statementLineKey: lineKey },
    });

    addEdge({
      fromNodeKey: accountKey,
      toNodeKey: stmtNodeKey,
      edgeKind: 'summarizes_to',
      batchId: row.batchId,
      metadata: { statementLineKey: lineKey },
    });

    if (!upstreamByBatch.has(row.batchId)) {
      upstreamByBatch.set(row.batchId, {
        batchId: row.batchId,
        sourceFilename: row.sourceFilename,
        sourceHash: row.sourceHash,
        syncRunId: row.syncRunId,
        sourceSystem: row.sourceSystem,
      });
    }
  }

  const totalAmount = serialize(lineTotal, scale);
  const breadcrumbs: LineageBreadcrumbHop[] = [];
  if (sorted.length > 0) {
    const first = sorted[0]!;
    const upstreamCount = upstreamByBatch.size;
    breadcrumbs.push({
      depth: 0,
      kind: 'import_batch',
      nodeKey: `import_batch:${first.batchId}`,
      label:
        upstreamCount === 1
          ? `Batch ${first.sourceFilename}`
          : `${upstreamCount} upstream batches (primary: ${first.sourceFilename})`,
      sourceHash: first.sourceHash,
      connectorSystem: first.sourceSystem,
      batchId: first.batchId,
      periodCode: first.periodCode,
      accountCode: null,
      amount: totalAmount,
      detail: `SHA-256 ${first.sourceHash.slice(0, 12)}…`,
    });

    const syncs = sorted.filter((r) => r.syncRunId !== null);
    if (syncs.length > 0 && syncs[0]!.syncRunId !== null) {
      const s0 = syncs[0]!;
      breadcrumbs.push({
        depth: breadcrumbs.length,
        kind: 'connector_sync',
        nodeKey: `connector_sync:${s0.syncRunId}`,
        label: `Connector Sync · ${s0.sourceSystem ?? 'external'}`,
        sourceHash: s0.sourceHash,
        connectorSystem: s0.sourceSystem,
        batchId: s0.batchId,
        periodCode: s0.periodCode,
        accountCode: null,
        amount: totalAmount,
        detail: `Sync run ${s0.syncRunId}`,
      });
    }

    const mapped = sorted.filter((r) => r.coaMappingId !== null && r.sourceAccountCode !== null);
    if (mapped.length > 0 && mapped[0]!.coaMappingId !== null) {
      const m0 = mapped[0]!;
      breadcrumbs.push({
        depth: breadcrumbs.length,
        kind: 'coa_mapping',
        nodeKey: `coa_mapping:${m0.coaMappingId}`,
        label: `CoA Mapping (${m0.sourceAccountCode} -> ${normalizeCode(m0.accountCode)})`,
        sourceHash: null,
        connectorSystem: null,
        batchId: m0.batchId,
        periodCode: m0.periodCode,
        accountCode: normalizeCode(m0.accountCode),
        amount: totalAmount,
        detail: `${mapped.length} mapped posting(s)`,
      });
    }

    breadcrumbs.push({
      depth: breadcrumbs.length,
      kind: 'gl_entry',
      nodeKey: `gl_entry:${first.entryId}`,
      label: `${sorted.length} GL posting line(s)`,
      sourceHash: first.sourceHash,
      connectorSystem: first.sourceSystem,
      batchId: first.batchId,
      periodCode: params.throughPeriodCode ?? first.periodCode,
      accountCode: normalizeCode(first.accountCode),
      amount: totalAmount,
      detail: `Entries through ${params.throughPeriodCode ?? first.periodCode}`,
    });

    breadcrumbs.push({
      depth: breadcrumbs.length,
      kind: 'statement_line',
      nodeKey: stmtNodeKey,
      label: lineKey,
      sourceHash: null,
      connectorSystem: null,
      batchId: null,
      periodCode: params.throughPeriodCode,
      accountCode: null,
      amount: totalAmount,
      detail: `Statement roll-forward total ${totalAmount} ${params.currency}`,
    });
  }

  return {
    companyId: params.companyId,
    statementLineKey: lineKey,
    throughPeriodCode: params.throughPeriodCode,
    fiscalYear: params.fiscalYear,
    currency: params.currency,
    totalAmount,
    lineageMatched: sorted.length > 0,
    nodes: [...nodesByKey.values()],
    edges: [...edgesByKey.values()],
    breadcrumbs,
    upstreamBatches: [...upstreamByBatch.values()],
  };
}
