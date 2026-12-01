import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildStatementLineLineage,
  evaluatePreCommitDataQuality,
  LineageCoreError,
  type LineagePostingFact,
} from './index.js';

interface LineageOracle {
  readonly companyId: string;
  readonly currency: string;
  readonly statementLineKey: string;
  readonly throughPeriodCode: string;
  readonly fiscalYear: number;
  readonly postings: readonly LineagePostingFact[];
  readonly expected: {
    readonly totalAmount: string;
    readonly upstreamBatchCount: number;
    readonly breadcrumbKinds: readonly string[];
  };
  readonly dqCases: {
    readonly outOfRangeInput: {
      readonly maxSingleLineAmount: string;
      readonly amount: string;
      readonly expectedRuleId: string;
      readonly expectedDqRuleId: string;
    };
    readonly unbalancedInput: {
      readonly debit: string;
      readonly credit: string;
      readonly expectedRuleId: string;
      readonly expectedDqRuleId: string;
    };
  };
}

const oracle = JSON.parse(
  readFileSync(join(process.cwd(), 'fixtures/oracles/lineage/lineage_oracle.json'), 'utf8'),
) as LineageOracle;

describe('WI-0056A /core/lineage Graph Builder & Pre-Commit DQ Kernel (LIN1–LIN3)', () => {
  it('reconstructs deterministic multi-hop lineage DAG from statement line down to NetSuite/CSV raw rows', () => {
    const graph = buildStatementLineLineage({
      companyId: oracle.companyId,
      currency: oracle.currency,
      statementLineKey: oracle.statementLineKey,
      throughPeriodCode: oracle.throughPeriodCode,
      fiscalYear: oracle.fiscalYear,
      postings: oracle.postings,
    });

    expect(graph.lineageMatched).toBe(true);
    expect(graph.totalAmount).toBe(oracle.expected.totalAmount);
    expect(graph.upstreamBatches).toHaveLength(oracle.expected.upstreamBatchCount);
    expect(graph.breadcrumbs.map((b) => b.kind)).toEqual(oracle.expected.breadcrumbKinds);
    expect(graph.breadcrumbs[0]?.sourceHash).toBe(oracle.postings[0]?.sourceHash);
    expect(graph.breadcrumbs[1]?.connectorSystem).toBe('netsuite');
    expect(graph.nodes.some((n) => n.kind === 'raw_row' && n.label.includes('row 2'))).toBe(true);
    expect(graph.edges.some((e) => e.edgeKind === 'synced_from')).toBe(true);
    expect(graph.edges.some((e) => e.edgeKind === 'mapped_by')).toBe(true);
    expect(graph.edges.some((e) => e.edgeKind === 'summarizes_to')).toBe(true);
  });

  it('blocks out-of-range, incomplete, and unbalanced batches pre-commit with canonical EXC-* findings', () => {
    const rangeEval = evaluatePreCommitDataQuality({
      companyId: oracle.companyId,
      currency: 'USD',
      sourceFilename: 'bad-range.csv',
      sourceHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      defaultPeriodCode: 'P03',
      candidateLines: [
        {
          rowNo: 2,
          entryRef: 'JE-BIG-1',
          periodCode: 'P03',
          entityCode: 'ENT-01',
          accountCode: '004000',
          accountActive: true,
          accountPostable: true,
          debit: oracle.dqCases.outOfRangeInput.amount,
          credit: '0.00',
        },
        {
          rowNo: 3,
          entryRef: 'JE-BIG-1',
          periodCode: 'P03',
          entityCode: 'ENT-01',
          accountCode: '1000',
          accountActive: true,
          accountPostable: true,
          debit: '0.00',
          credit: oracle.dqCases.outOfRangeInput.amount,
        },
      ],
      quarantinedLines: [],
      postableGroupCount: 1,
      policy: {
        maxSingleLineAmount: oracle.dqCases.outOfRangeInput.maxSingleLineAmount,
        failOnOutOfRange: true,
      },
    });

    expect(rangeEval.passed).toBe(false);
    expect(rangeEval.findings.some((f) => f.ruleId === 'EXC-026' && f.dqRuleId === 'DQ-RNG-001' && f.blocking)).toBe(true);
    expect(rangeEval.findings[0]?.findingIdHash).toMatch(/^[0-9a-f]{32}$/);

    const unbalancedEval = evaluatePreCommitDataQuality({
      companyId: oracle.companyId,
      currency: 'USD',
      sourceFilename: 'unbalanced.csv',
      sourceHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      defaultPeriodCode: 'P03',
      candidateLines: [
        {
          rowNo: 2,
          entryRef: 'JE-UNB-1',
          periodCode: 'P03',
          entityCode: 'ENT-01',
          accountCode: '1000',
          accountActive: true,
          accountPostable: true,
          debit: oracle.dqCases.unbalancedInput.debit,
          credit: '0.00',
        },
        {
          rowNo: 3,
          entryRef: 'JE-UNB-1',
          periodCode: 'P03',
          entityCode: 'ENT-01',
          accountCode: '4000',
          accountActive: true,
          accountPostable: true,
          debit: '0.00',
          credit: oracle.dqCases.unbalancedInput.credit,
        },
      ],
      quarantinedLines: [],
      postableGroupCount: 0,
      policy: { failOnBalanceError: true },
    });

    expect(unbalancedEval.passed).toBe(false);
    expect(unbalancedEval.findings.some((f) => f.ruleId === 'EXC-004' && f.dqRuleId === 'DQ-BAL-001' && f.amount === '100.00')).toBe(true);

    const incompleteEval = evaluatePreCommitDataQuality({
      companyId: oracle.companyId,
      currency: 'USD',
      sourceFilename: 'incomplete.csv',
      sourceHash: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
      defaultPeriodCode: 'P03',
      candidateLines: [],
      quarantinedLines: [{ rowNo: 2, reason: 'UNMAPPED_ACCOUNT:9999', accountCode: '9999' }],
      postableGroupCount: 0,
      policy: { failOnCompletenessError: true },
    });
    expect(incompleteEval.passed).toBe(false);
    expect(incompleteEval.findings.some((f) => f.ruleId === 'EXC-003' && f.dqRuleId === 'DQ-COMP-001')).toBe(true);
  });

  it('rejects empty statementLineKey, invalid DQ bounds, and handles zero-postings empty state cleanly', () => {
    const emptyGraph = buildStatementLineLineage({
      companyId: oracle.companyId,
      currency: 'USD',
      statementLineKey: 'pl.opex.ga',
      throughPeriodCode: null,
      fiscalYear: 2026,
      postings: oracle.postings,
    });
    expect(emptyGraph.lineageMatched).toBe(false);
    expect(emptyGraph.totalAmount).toBe('0.00');
    expect(emptyGraph.breadcrumbs).toEqual([]);

    expect(() =>
      buildStatementLineLineage({
        companyId: oracle.companyId,
        currency: 'USD',
        statementLineKey: '   ',
        throughPeriodCode: null,
        fiscalYear: 2026,
        postings: [],
      }),
    ).toThrow(LineageCoreError);

    expect(() =>
      evaluatePreCommitDataQuality({
        companyId: oracle.companyId,
        currency: 'USD',
        sourceFilename: 'x.csv',
        sourceHash: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
        defaultPeriodCode: 'P01',
        candidateLines: [],
        quarantinedLines: [],
        postableGroupCount: 0,
        policy: { maxSingleLineAmount: '-1.00' },
      }),
    ).toThrow(LineageCoreError);
  });
});
