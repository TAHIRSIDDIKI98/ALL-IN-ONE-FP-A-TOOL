#!/usr/bin/env node
/**
 * Schema Scope Gate (MASTER_PROMPT §4.1, §4.3, §4.8, Gate D9).
 *
 * Asserts that SQL migrations in /db/migrations define ONLY tables from the
 * locked 18-table M1 set (and once migrations exist, all 18 are present),
 * and never use float4/float8/double precision/real for money.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const APPROVED_M1_TABLES = [
  'app_user',
  'company',
  'membership',
  'fiscal_calendar',
  'fiscal_period',
  'statement_line',
  'account',
  'entity',
  'department',
  'coa_mapping',
  'import_batch',
  'import_row_raw',
  'gl_entry',
  'gl_line',
  'scenario',
  'plan_version',
  'plan_line',
  'audit_log',
];

/** Opened in M2 under DEC-014 & DEC-017 (§11.2, §11.9). CapEx/FX/Consolidation remain blocked. */
export const APPROVED_M2_COLLABORATION_TABLES = [
  'approval_task',
  'comment',
  'job',
  'notification',
];

/** Opened in M2 under DEC-018 (§2.4 One-Engine Module proof: Workforce). */
export const APPROVED_M2_WORKFORCE_TABLES = [
  'workforce_position',
];

/** Opened in M2 under DEC-020 (§11.1 Connectors Framework: Google Sheets, QBO, Xero). */
export const APPROVED_M2_CONNECTOR_TABLES = [
  'connector_config',
  'sync_run',
];

/** Opened in M3 under DEC-022 (§12.6 Close Management & Period Locks). CapEx/Treasury/FX/Consolidation remain blocked until their M3 WIs. */
export const APPROVED_M3_CLOSE_TABLES = [
  'close_task_template',
  'close_cycle',
  'close_task',
  'period_lock_event',
];

/** Opened in M3 under DEC-023 (§2.6, §4.1, §12.6 Exception-Rule Catalog, Owner Inbox & Reversal-Only Rectification Journal). */
export const APPROVED_M3_EXCEPTION_TABLES = [
  'exception_finding',
  'exception_finding_event',
  'rectification_journal',
];

/** Opened in M3 under DEC-024 (§2.6, §11.6 Multi-Entity, Multi-Currency & Consolidation). */
export const APPROVED_M3_CONSOLIDATION_TABLES = [
  'fx_rate',
  'entity_ownership',
  'intercompany_rule',
  'consolidation_run',
];

/** Opened in M3 under DEC-026 (§10.3, §11.7 Cited AI Variance Commentary, NLQ & Guarded Formula Builder). */
export const APPROVED_M3_AI_TABLES = [
  'narrative_commentary',
  'ai_policy_config',
  'ai_egress_audit',
];

/** Opened in M3 Wave 1 under DEC-028 (§2.6, SPEC §7.5 CapEx & Depreciation Operating Module). */
export const APPROVED_M3_CAPEX_TABLES = [
  'capex_asset',
  'capex_schedule_event',
];

/** Opened in M3 Wave 1 under DEC-029 (§2.6, SPEC §7.6 13-Week Cash & Treasury Operating Module). */
export const APPROVED_M3_TREASURY_TABLES = [
  'credit_facility',
  'treasury_forecast_line',
];

/** Opened in M3 Wave 2 under DEC-030 (§2.6, SPEC §7.7 Sales Quotas & Commissions). */
export const APPROVED_M3_SALES_TABLES = [
  'sales_quota',
  'commission_tier',
];

/** Opened in M3 Wave 2 under DEC-031 (§2.6, SPEC §7.8 SaaS Cohort Unit Economics). */
export const APPROVED_M3_SAAS_TABLES = [
  'saas_cohort_fact',
];

/** Opened in M3 Wave 2 under DEC-032 (§2.6, SPEC §7.9 Dimensional Profitability). */
export const APPROVED_M3_PROFITABILITY_TABLES = [
  'dimension_allocation_rule',
];

/** Opened in M3 Wave 2 under DEC-033 (§2.6, SPEC §7.10 Long-Range 3-5Yr Plan). */
export const APPROVED_M3_LRP_TABLES = [
  'long_range_plan',
];

/** Opened in M3 Wave 3 under DEC-035 (§12.8, SPEC §7.12 Data Lineage & Pre-Commit Pipeline Quality). */
export const APPROVED_M3_LINEAGE_TABLES = [
  'lineage_node',
  'lineage_edge',
];

/** Opened in M4 Wave 4 under DEC-039 (§11.4, SPEC §8.1 Monte Carlo & Tornado Sensitivity). */
export const APPROVED_M4_SIMULATION_TABLES = [
  'simulation_run',
];

/** Opened in M4 Wave 4 under DEC-040 (§12.9, SPEC §8.2 Retention & Cold Fiscal-Year Archive). */
export const APPROVED_M4_ARCHIVING_TABLES = [
  'data_retention_policy',
  'fiscal_year_archive',
];

/** Opened in M4 Wave 4 under DEC-044 (SPEC §8.4 Scheduled Distributions & Threshold Alerts, 0019). */
export const APPROVED_M4_DISTRIBUTION_TABLES = [
  'report_schedule',
  'alert_rule',
];

/** Opened in M4 Wave 5 under DEC-044 (SPEC §8.5 Dimension-Level RBAC, 0020). */
export const APPROVED_M4_DIM_RBAC_TABLES = [
  'dimension_access_policy',
];

/** Opened in M4 Wave 5 under DEC-044 (SPEC §8.6 SSO SAML/OIDC, 0021). */
export const APPROVED_M4_SSO_TABLES = [
  'sso_provider_config',
];

/** Opened in M4 Wave 5 under DEC-044 (SPEC §8.7 SOX / ICFR Controls, 0022). */
export const APPROVED_M4_SOX_TABLES = [
  'approval_matrix_rule',
  'control_attestation',
];

/** Opened in M4 Wave 5 under DEC-044 (SPEC §8.8 Privacy & DSR Erasure Cascade, 0023). */
export const APPROVED_M4_DSR_TABLES = [
  'dsr_request',
];

/** Opened in M4 Wave 6 under DEC-044 (SPEC §8.10 Billing & Entitlements, 0024). */
export const APPROVED_M4_BILLING_TABLES = [
  'subscription_state',
  'usage_meter_event',
];

/** Opened in M4 Wave 6 under DEC-044 (SPEC §8.11 Public API v1, Webhooks & Feature Flags, 0025). */
export const APPROVED_M4_API_WEBHOOK_TABLES = [
  'api_key',
  'webhook_subscription',
  'webhook_delivery',
  'feature_flag',
];

/** Opened in M5 Wave 7 under DEC-045 (SPEC §9.1 HRIS/CRM/Billing/Bank Connectors, 0026). */
export const APPROVED_M5_CONNECTOR_FEED_TABLES = [
  'connector_feed_mapping',
];

/** Opened in M5 Wave 7 under DEC-045 (SPEC §9.2 SAP S/4HANA & Oracle Fusion, 0027). */
export const APPROVED_M5_ERP_ENTERPRISE_TABLES = [
  'erp_company_code_map',
];

/** Opened in M5 Wave 7 under DEC-045 (SPEC §9.3 Warehouse Ingest, 0028). */
export const APPROVED_M5_WAREHOUSE_TABLES = [
  'warehouse_sync_schema',
];

/** Opened in M5 Wave 7 under DEC-045 (SPEC §9.4 BI Serving Star Schema, 0029). */
export const APPROVED_M5_BI_SERVING_TABLES = [
  'bi_export_manifest',
];

/** Opened in M5 Wave 8 under DEC-045 (SPEC §9.6 Data Residency, 0030). */
export const APPROVED_M5_RESIDENCY_TABLES = [
  'residency_policy_event',
];

/** Opened in M5 Wave 8 under DEC-045 (SPEC §9.7 Public Benchmarks v1, 0031). */
export const APPROVED_M5_BENCHMARK_TABLES = [
  'public_benchmark_series',
];

/** Opened in M5 Wave 8 under DEC-045 (SPEC §9.8 Marketplace Foundation, 0032). */
export const APPROVED_M5_MARKETPLACE_TABLES = [
  'marketplace_listing',
  'marketplace_install',
];

/** Opened in M6 Wave 9 under DEC-045 (SPEC §10.1 M&A & Fundraising Dilution, 0033). */
export const APPROVED_M6_MA_TABLES = [
  'ma_transaction',
  'equity_round_instrument',
];

/** Opened in M6 Wave 9 under DEC-045 (SPEC §10.2 Sandboxed Plugin Runtime, 0034). */
export const APPROVED_M6_PLUGIN_TABLES = [
  'plugin_execution_run',
];

/** Opened in M6 Wave 9 under DEC-045 (SPEC §10.3 AI Copilot Proposals, 0035). */
export const APPROVED_M6_COPILOT_TABLES = [
  'ai_copilot_session',
];

/** Opened in M6 Wave 9 under DEC-045 (SPEC §10.4 Ecosystem Billing & Payouts, 0036). */
export const APPROVED_M6_ECOSYSTEM_TABLES = [
  'publisher_account',
  'marketplace_usage_payout',
];

/** Opened in M6 Wave 9 under DEC-045 (SPEC §10.5 Licensed Partner Benchmarks, 0037). */
export const APPROVED_M6_PARTNER_BENCHMARK_TABLES = [
  'licensed_benchmark_feed',
  'licensed_benchmark_point',
];

/** Opened in Wave 10 Desktop under DEC-047 / ADR-0006 (SPEC §11.7 Optional Local-Cloud Sync, 0038). */
export const APPROVED_DESKTOP_SYNC_TABLES = [
  'desktop_sync_checkpoint',
];

/** Opened in Wave 11 under DEC-048 (SPEC §12.2 Three-Layer Persistence & AI Suite, 0043). */
export const APPROVED_WAVE11_SYNC_TABLES = [
  'workspace_sync_envelope',
  'workspace_backup_snapshot',
  'ai_chat_thread',
];

const APPROVED_SET = new Set([
  ...APPROVED_M1_TABLES,
  ...APPROVED_M2_COLLABORATION_TABLES,
  ...APPROVED_M2_WORKFORCE_TABLES,
  ...APPROVED_M2_CONNECTOR_TABLES,
  ...APPROVED_M3_CLOSE_TABLES,
  ...APPROVED_M3_EXCEPTION_TABLES,
  ...APPROVED_M3_CONSOLIDATION_TABLES,
  ...APPROVED_M3_AI_TABLES,
  ...APPROVED_M3_CAPEX_TABLES,
  ...APPROVED_M3_TREASURY_TABLES,
  ...APPROVED_M3_SALES_TABLES,
  ...APPROVED_M3_SAAS_TABLES,
  ...APPROVED_M3_PROFITABILITY_TABLES,
  ...APPROVED_M3_LRP_TABLES,
  ...APPROVED_M3_LINEAGE_TABLES,
  ...APPROVED_M4_SIMULATION_TABLES,
  ...APPROVED_M4_ARCHIVING_TABLES,
  ...APPROVED_M4_DISTRIBUTION_TABLES,
  ...APPROVED_M4_DIM_RBAC_TABLES,
  ...APPROVED_M4_SSO_TABLES,
  ...APPROVED_M4_SOX_TABLES,
  ...APPROVED_M4_DSR_TABLES,
  ...APPROVED_M4_BILLING_TABLES,
  ...APPROVED_M4_API_WEBHOOK_TABLES,
  ...APPROVED_M5_CONNECTOR_FEED_TABLES,
  ...APPROVED_M5_ERP_ENTERPRISE_TABLES,
  ...APPROVED_M5_WAREHOUSE_TABLES,
  ...APPROVED_M5_BI_SERVING_TABLES,
  ...APPROVED_M5_RESIDENCY_TABLES,
  ...APPROVED_M5_BENCHMARK_TABLES,
  ...APPROVED_M5_MARKETPLACE_TABLES,
  ...APPROVED_M6_MA_TABLES,
  ...APPROVED_M6_PLUGIN_TABLES,
  ...APPROVED_M6_COPILOT_TABLES,
  ...APPROVED_M6_ECOSYSTEM_TABLES,
  ...APPROVED_M6_PARTNER_BENCHMARK_TABLES,
  ...APPROVED_DESKTOP_SYNC_TABLES,
  ...APPROVED_WAVE11_SYNC_TABLES,
]);

export function checkSchemaScope(rootDir = process.cwd(), { requireComplete = false } = {}) {
  const migDir = join(rootDir, 'db', 'migrations');
  const violations = [];
  const foundTables = new Set();

  if (!existsSync(migDir)) {
    if (requireComplete) violations.push('Missing db/migrations directory');
    return { tables: [], violations };
  }

  const sqlFiles = readdirSync(migDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of sqlFiles) {
    const sql = readFileSync(join(migDir, file), 'utf8');
    // Strip SQL comments
    const stripped = sql
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/--[^\n]*/g, '');

    const tableRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-zA-Z0-9_]+)/gi;
    let m;
    while ((m = tableRe.exec(stripped)) !== null) {
      const tableName = m[1].toLowerCase();
      foundTables.add(tableName);
      if (!APPROVED_SET.has(tableName)) {
        violations.push(`${file}: unapproved table "${tableName}" violates MASTER_PROMPT §4.3 / §4.8`);
      }
    }

    if (/\b(?:float4|float8|double\s+precision|\breal\b)\b/i.test(stripped)) {
      violations.push(`${file}: floating-point SQL column type detected (NUMERIC(28,6) required — §4.2)`);
    }
  }

  if ((sqlFiles.length > 0 || requireComplete) && violations.length === 0) {
    for (const expected of APPROVED_M1_TABLES) {
      if (!foundTables.has(expected)) {
        violations.push(`Missing approved M1 table "${expected}" in migrations (§4.3 requires exact 18 tables)`);
      }
    }
  }

  return { tables: [...foundTables], violations };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rootArgIdx = process.argv.indexOf('--root');
  const root = rootArgIdx !== -1 && process.argv[rootArgIdx + 1] ? process.argv[rootArgIdx + 1] : process.cwd();
  const requireComplete = process.argv.includes('--require-complete');
  const { tables, violations } = checkSchemaScope(root, { requireComplete });
  if (violations.length > 0) {
    console.error(`SCHEMA SCOPE FAILED (${violations.length} violation(s)):`);
    for (const v of violations) console.error(`  ✗ ${v}`);
    process.exit(1);
  }
  console.log(`✓ schema-scope green (${tables.length} migration table(s) verified against M1+M2 collaboration scope).`);
}
