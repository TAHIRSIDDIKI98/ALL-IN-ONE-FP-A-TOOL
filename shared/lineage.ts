import { z } from 'zod';

/**
 * Shared Data Lineage & Pre-Commit Pipeline Quality Contracts
 * (MASTER_PROMPT §12.8, Gates LIN1–LIN3, WI-0056A/B/C, DEC-035).
 */

export const LINEAGE_NODE_KINDS = [
  'raw_row',
  'import_batch',
  'connector_sync',
  'coa_mapping',
  'gl_entry',
  'gl_line',
  'plan_line',
  'account',
  'statement_line',
] as const;

export const LineageNodeKindSchema = z.enum(LINEAGE_NODE_KINDS);
export type LineageNodeKind = z.infer<typeof LineageNodeKindSchema>;

export const LINEAGE_EDGE_KINDS = [
  'extracted_from',
  'synced_from',
  'mapped_by',
  'posted_to',
  'summarizes_to',
] as const;

export const LineageEdgeKindSchema = z.enum(LINEAGE_EDGE_KINDS);
export type LineageEdgeKind = z.infer<typeof LineageEdgeKindSchema>;

export const LineageNodeSchema = z.object({
  nodeKey: z.string().min(1),
  kind: LineageNodeKindSchema,
  label: z.string().min(1),
  refId: z.string().nullable(),
  sourceHash: z.string().nullable(),
  periodCode: z.string().nullable(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

export type LineageNode = z.infer<typeof LineageNodeSchema>;

export const LineageEdgeSchema = z.object({
  fromNodeKey: z.string().min(1),
  toNodeKey: z.string().min(1),
  edgeKind: LineageEdgeKindSchema,
  batchId: z.string().uuid().nullable(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

export type LineageEdge = z.infer<typeof LineageEdgeSchema>;

export const LineageBreadcrumbHopSchema = z.object({
  depth: z.number().int().nonnegative(),
  kind: LineageNodeKindSchema,
  nodeKey: z.string().min(1),
  label: z.string().min(1),
  sourceHash: z.string().nullable(),
  connectorSystem: z.string().nullable(),
  batchId: z.string().nullable(),
  periodCode: z.string().nullable(),
  accountCode: z.string().nullable(),
  amount: z.string().nullable(),
  detail: z.string(),
});

export type LineageBreadcrumbHop = z.infer<typeof LineageBreadcrumbHopSchema>;

export const LineageUpstreamBatchSchema = z.object({
  batchId: z.string().uuid(),
  sourceFilename: z.string(),
  sourceHash: z.string(),
  syncRunId: z.string().uuid().nullable(),
  sourceSystem: z.string().nullable(),
});

export type LineageUpstreamBatch = z.infer<typeof LineageUpstreamBatchSchema>;

export const StatementLineLineageGraphSchema = z.object({
  companyId: z.string().uuid(),
  statementLineKey: z.string().min(1),
  throughPeriodCode: z.string().nullable(),
  fiscalYear: z.number().int().nullable(),
  currency: z.string().length(3),
  totalAmount: z.string(),
  lineageMatched: z.boolean(),
  nodes: z.array(LineageNodeSchema),
  edges: z.array(LineageEdgeSchema),
  breadcrumbs: z.array(LineageBreadcrumbHopSchema),
  upstreamBatches: z.array(LineageUpstreamBatchSchema),
});

export type StatementLineLineageGraph = z.infer<typeof StatementLineLineageGraphSchema>;

export const DQ_RULE_IDS = ['DQ-BAL-001', 'DQ-COMP-001', 'DQ-RNG-001', 'DQ-REF-001'] as const;
export const DqRuleIdSchema = z.enum(DQ_RULE_IDS);
export type DqRuleId = z.infer<typeof DqRuleIdSchema>;

export const DqRuleSeveritySchema = z.enum(['high', 'medium', 'low']);
export type DqRuleSeverity = z.infer<typeof DqRuleSeveritySchema>;

export const DqRulePolicySchema = z.object({
  maxSingleLineAmount: z.string().default('1000000000.00'),
  failOnBalanceError: z.boolean().default(true),
  failOnCompletenessError: z.boolean().default(true),
  failOnOutOfRange: z.boolean().default(true),
  failOnReferentialError: z.boolean().default(true),
  blockPartialQuarantine: z.boolean().default(false),
});

export type DqRulePolicy = z.infer<typeof DqRulePolicySchema>;

export const DqFindingCandidateSchema = z.object({
  dqRuleId: DqRuleIdSchema,
  ruleId: z.enum(['EXC-003', 'EXC-004', 'EXC-024', 'EXC-026']),
  severity: DqRuleSeveritySchema,
  blocking: z.boolean(),
  findingKey: z.string().min(1),
  findingIdHash: z.string().regex(/^[0-9a-f]{32}$/),
  title: z.string().min(1),
  periodCode: z.string().nullable(),
  accountCode: z.string().nullable(),
  grainKey: z.string().min(1),
  amount: z.string(),
  detail: z.string(),
  evidence: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});

export type DqFindingCandidate = z.infer<typeof DqFindingCandidateSchema>;

export const PreCommitDqEvaluationSchema = z.object({
  passed: z.boolean(),
  blockedReasons: z.array(z.string()),
  checkedRows: z.number().int().nonnegative(),
  violationsCount: z.number().int().nonnegative(),
  findings: z.array(DqFindingCandidateSchema),
});

export type PreCommitDqEvaluation = z.infer<typeof PreCommitDqEvaluationSchema>;
