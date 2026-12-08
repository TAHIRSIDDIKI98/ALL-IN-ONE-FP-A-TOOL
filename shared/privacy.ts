import { z } from 'zod';

export const DataClassificationSchema = z.enum(['pii', 'financial', 'system', 'secret']);
export type DataClassification = z.infer<typeof DataClassificationSchema>;

export const COLUMN_CLASSIFICATION_OVERRIDES: Record<string, DataClassification> = {
  'app_user.email': 'pii',
  'app_user.display_name': 'pii',
  'app_user.password_hash': 'secret',
  'comment.author_id': 'pii',
  'dsr_request.subject_email_hash': 'pii',
  'sso_provider_config.client_secret': 'secret',
  'connector_config.client_secret': 'secret',
  'api_key.key_hash': 'secret',
  'webhook_subscription.secret_hash': 'secret',
  'company.id': 'system',
};

export const TABLE_DEFAULT_CLASSIFICATION: Record<string, DataClassification> = {
  account: 'financial',
  ai_egress_audit: 'system',
  ai_policy_config: 'system',
  alert_rule: 'system',
  app_user: 'pii',
  approval_matrix_rule: 'system',
  approval_task: 'system',
  audit_log: 'system',
  capex_asset: 'financial',
  capex_schedule_event: 'financial',
  close_cycle: 'system',
  close_task: 'system',
  close_task_template: 'system',
  coa_mapping: 'financial',
  comment: 'system',
  commission_tier: 'financial',
  company: 'system',
  connector_config: 'system',
  connector_feed_mapping: 'system',
  consolidation_run: 'financial',
  control_attestation: 'system',
  credit_facility: 'financial',
  data_retention_policy: 'system',
  department: 'system',
  erp_company_code_map: 'system',
  warehouse_sync_schema: 'system',
  dimension_access_policy: 'system',
  dimension_allocation_rule: 'system',
  dsr_request: 'pii',
  entity: 'system',
  entity_ownership: 'system',
  exception_finding: 'system',
  exception_finding_event: 'system',
  fiscal_calendar: 'system',
  fiscal_period: 'system',
  fiscal_year_archive: 'financial',
  fx_rate: 'financial',
  gl_entry: 'financial',
  gl_line: 'financial',
  import_batch: 'system',
  import_row_raw: 'system',
  intercompany_rule: 'system',
  job: 'system',
  lineage_edge: 'system',
  lineage_node: 'system',
  long_range_plan: 'financial',
  membership: 'system',
  narrative_commentary: 'financial',
  notification: 'system',
  period_lock_event: 'system',
  plan_line: 'financial',
  plan_version: 'financial',
  profitability_rule: 'financial',
  rectification_journal: 'financial',
  report_schedule: 'system',
  purchase_order: 'financial',
  rule_condition: 'system',
  saas_cohort_summary: 'financial',
  saas_customer_event: 'financial',
  sso_provider_config: 'secret',
  subscription: 'financial',
  subscription_state: 'financial',
  treasury_transaction: 'financial',
  usage_meter_event: 'system',
  vendor_invoice: 'financial',
  bi_export_manifest: 'system',
  residency_policy_event: 'system',
  public_benchmark_series: 'financial',
  marketplace_listing: 'system',
  marketplace_install: 'system',
  ma_transaction: 'financial',
  equity_round_instrument: 'financial',
  plugin_execution_run: 'financial',
  ai_copilot_session: 'system',
  publisher_account: 'financial',
  marketplace_usage_payout: 'financial',
  licensed_benchmark_feed: 'financial',
  licensed_benchmark_point: 'financial',
  desktop_sync_checkpoint: 'system',
  webhook_subscription: 'system',
  webhook_delivery: 'system',
  feature_flag: 'system',
  workspace_sync_envelope: 'system',
  workspace_backup_snapshot: 'system',
  ai_chat_thread: 'system',
};

export function classifySchemaColumn(tableName: string, columnName: string): DataClassification {
  const overrideKey = `${tableName}.${columnName}`;
  if (COLUMN_CLASSIFICATION_OVERRIDES[overrideKey]) {
    return COLUMN_CLASSIFICATION_OVERRIDES[overrideKey]!;
  }
  if (/email|name|phone|address|user|author|subject|ip/i.test(columnName)) {
    return 'pii';
  }
  if (/secret|hash|token|credential|key/i.test(columnName)) {
    return 'secret';
  }
  if (/amount|balance|rate|price|revenue|cost|budget|credit|ledger|gl/i.test(columnName)) {
    return 'financial';
  }
  return TABLE_DEFAULT_CLASSIFICATION[tableName] ?? 'system';
}

export const DsrKindSchema = z.enum(['access', 'rectify', 'port', 'erase']);
export type DsrKind = z.infer<typeof DsrKindSchema>;

export const DsrStatusSchema = z.enum(['submitted', 'in_review', 'completed', 'rejected']);
export type DsrStatus = z.infer<typeof DsrStatusSchema>;

export const DsrRequestSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  requestKind: DsrKindSchema,
  subjectEmailHash: z.string().min(1),
  status: DsrStatusSchema,
  requestedBy: z.string().uuid(),
  dueAt: z.string(),
  completedAt: z.string().nullable(),
  resultSummaryJson: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type DsrRequest = z.infer<typeof DsrRequestSchema>;

export const DsrRectificationPayloadSchema = z.object({
  displayName: z.string().trim().min(1).max(160),
});

export const CreateDsrRequestSchema = z.object({
  requestKind: DsrKindSchema,
  subjectEmail: z.string().email(),
  rectification: DsrRectificationPayloadSchema.optional(),
});
export type CreateDsrRequest = z.infer<typeof CreateDsrRequestSchema>;

export const ExecuteDsrRequestSchema = z
  .object({
    displayName: z.string().trim().min(1).max(160).optional(),
    rectification: DsrRectificationPayloadSchema.optional(),
  })
  .optional();
export type ExecuteDsrRequest = z.infer<typeof ExecuteDsrRequestSchema>;

/** Access/portability bundle generated on demand; never stored server-side (`WI-0067B`). */
export const DsrExportBundleSchema = z.object({
  profiles: z.array(
    z.object({
      userId: z.string().uuid(),
      displayName: z.string(),
      role: z.string(),
      emailMasked: z.string(),
      createdAt: z.string(),
    }),
  ),
  comments: z.array(
    z.object({
      id: z.string().uuid(),
      planVersionId: z.string().uuid(),
      anchorKind: z.string(),
      anchorKey: z.string(),
      body: z.string(),
      createdAt: z.string(),
    }),
  ),
  approvalTasks: z.array(
    z.object({
      id: z.string().uuid(),
      title: z.string(),
      status: z.string(),
      createdBy: z.string().uuid(),
      assigneeId: z.string().uuid().nullable(),
      submittedBy: z.string().uuid().nullable(),
      decidedBy: z.string().uuid().nullable(),
      createdAt: z.string(),
    }),
  ),
  dsrRequests: z.array(
    z.object({
      id: z.string().uuid(),
      requestKind: z.string(),
      status: z.string(),
      dueAt: z.string(),
      createdAt: z.string(),
    }),
  ),
  recordsExported: z.number().int().nonnegative(),
});
export type DsrExportBundle = z.infer<typeof DsrExportBundleSchema>;

export const DsrExportResponseSchema = z.object({
  requestId: z.string().uuid(),
  requestKind: z.enum(['access', 'port']),
  subjectEmailHash: z.string().min(1),
  generatedAt: z.string(),
  recordsExported: z.number().int().nonnegative(),
  exportBundleSha256: z.string().regex(/^[0-9a-f]{64}$/),
  exportBundle: DsrExportBundleSchema,
});
export type DsrExportResponse = z.infer<typeof DsrExportResponseSchema>;
