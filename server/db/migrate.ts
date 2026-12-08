import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface SqlExecutor {
  exec(sql: string): Promise<void>;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: T[] }>;
}

export const MIGRATION_SENTINEL_CHECKS: Readonly<Record<string, string>> = {
  '0001_m1_spine.sql': "SELECT to_regclass('public.app_user') AS reg",
  '0002_m2_collaboration.sql': "SELECT to_regclass('public.approval_task') AS reg",
  '0003_m2_workforce.sql': "SELECT to_regclass('public.workforce_position') AS reg",
  '0004_m2_connectors.sql': "SELECT to_regclass('public.connector_config') AS reg",
  '0005_m3_close_management.sql': "SELECT to_regclass('public.close_cycle') AS reg",
  '0006_m3_exceptions.sql': "SELECT to_regclass('public.exception_finding') AS reg",
  '0007_m3_consolidation.sql': "SELECT to_regclass('public.consolidation_run') AS reg",
  '0008_m3_ai_intelligence.sql': "SELECT to_regclass('public.narrative_commentary') AS reg",
  '0009_m3_capex.sql': "SELECT to_regclass('public.capex_asset') AS reg",
  '0010_m3_treasury.sql': "SELECT to_regclass('public.credit_facility') AS reg",
  '0011_m3_sales.sql': "SELECT to_regclass('public.sales_quota') AS reg",
  '0012_m3_saas_cohorts.sql': "SELECT to_regclass('public.saas_cohort_fact') AS reg",
  '0013_m3_profitability.sql': "SELECT to_regclass('public.dimension_allocation_rule') AS reg",
  '0014_m3_lrp.sql': "SELECT to_regclass('public.long_range_plan') AS reg",
  '0015_m3_erps.sql':
    "SELECT pg_get_constraintdef(oid) AS reg FROM pg_constraint WHERE conname = 'connector_config_source_system_check' AND pg_get_constraintdef(oid) LIKE '%netsuite%' AND pg_get_constraintdef(oid) LIKE '%dynamics_365%'",
  '0016_m3_lineage.sql': "SELECT to_regclass('public.lineage_node') AS reg",
  '0017_m4_simulations.sql': "SELECT to_regclass('public.simulation_run') AS reg",
  '0018_m4_archiving.sql': "SELECT to_regclass('public.fiscal_year_archive') AS reg",
  '0019_m4_distributions.sql': "SELECT to_regclass('public.report_schedule') AS reg",
  '0020_m4_dim_rbac.sql': "SELECT to_regclass('public.dimension_access_policy') AS reg",
  '0021_m4_sso.sql': "SELECT to_regclass('public.sso_provider_config') AS reg",
  '0022_m4_sox.sql': "SELECT to_regclass('public.approval_matrix_rule') AS reg",
  '0023_m4_dsr.sql': "SELECT to_regclass('public.dsr_request') AS reg",
  '0024_m4_billing.sql': "SELECT to_regclass('public.subscription_state') AS reg",
  '0025_m4_api_webhooks.sql': "SELECT to_regclass('public.api_key') AS reg",
  '0026_m5_connectors.sql': "SELECT to_regclass('public.connector_feed_mapping') AS reg",
  '0027_m5_erp_enterprise.sql': "SELECT to_regclass('public.erp_company_code_map') AS reg",
  '0028_m5_warehouses.sql': "SELECT to_regclass('public.warehouse_sync_schema') AS reg",
  '0029_m5_bi_serving.sql': "SELECT to_regclass('public.bi_export_manifest') AS reg",
    '0030_m5_residency.sql': "SELECT to_regclass('public.residency_policy_event') AS reg",
    '0031_m5_benchmarks.sql': "SELECT to_regclass('public.public_benchmark_series') AS reg",
    '0032_m5_marketplace_foundation.sql': "SELECT to_regclass('public.marketplace_listing') AS reg",
    '0033_m6_ma_fundraising.sql': "SELECT to_regclass('public.ma_transaction') AS reg",
    '0034_m6_plugin_runs.sql': "SELECT to_regclass('public.plugin_execution_run') AS reg",
    '0035_m6_copilot.sql': "SELECT to_regclass('public.ai_copilot_session') AS reg",
    '0036_m6_ecosystem_payouts.sql': "SELECT to_regclass('public.publisher_account') AS reg",
    '0037_m6_partner_benchmarks.sql': "SELECT to_regclass('public.licensed_benchmark_feed') AS reg",
    '0038_desktop_sync.sql': "SELECT to_regclass('public.desktop_sync_checkpoint') AS reg",
    '0039_audit_concurrency_guards.sql': "SELECT to_regclass('public.audit_log_company_prev_hash_ux') AS reg",
    '0040_sox_role_alignment.sql':
      "SELECT pg_get_constraintdef(oid) AS reg FROM pg_constraint WHERE conname = 'approval_matrix_rule_required_role_check' AND pg_get_constraintdef(oid) LIKE '%reviewer%'",
    '0041_ownership_history.sql':
      "SELECT conname AS reg FROM pg_constraint WHERE conname = 'entity_ownership_history_ux'",
    '0042_stripe_idempotency.sql':
      "SELECT column_name AS reg FROM information_schema.columns WHERE table_name = 'subscription_state' AND column_name = 'last_stripe_event_id'",
    '0043_wave11_sync.sql': "SELECT to_regclass('public.workspace_sync_envelope') AS reg",
  };

const DEFAULT_MIGRATIONS_DIR = join(process.cwd(), 'db', 'migrations');
const cachedDefaultSql = new Map<string, string>();

function readMigrationSql(migrationsDir: string, file: string): string {
  if (migrationsDir === DEFAULT_MIGRATIONS_DIR) {
    let sql = cachedDefaultSql.get(file);
    if (sql === undefined) {
      sql = readFileSync(join(migrationsDir, file), 'utf8');
      cachedDefaultSql.set(file, sql);
    }
    return sql;
  }
  return readFileSync(join(migrationsDir, file), 'utf8');
}

export function listMigrationFiles(migrationsDir: string): string[] {
  return readdirSync(migrationsDir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
}

async function isSchemaEmpty(executor: SqlExecutor): Promise<boolean> {
  const anyTableRes = await executor.query<{ exists_flag: number }>(
    `SELECT 1 AS exists_flag
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      LIMIT 1`,
  );
  return anyTableRes.rows.length === 0;
}

/** True when the sentinel object of `file` is present; files without a sentinel are never assumed. */
async function isMigrationApplied(
  executor: SqlExecutor,
  file: string,
  schemaEmpty: boolean,
): Promise<boolean> {
  if (schemaEmpty) return false;
  const sentinel = MIGRATION_SENTINEL_CHECKS[file];
  if (!sentinel) return false;
  const check = await executor.query<{ reg: string | null }>(sentinel);
  return check.rows[0]?.reg !== null && check.rows[0]?.reg !== undefined;
}

/** Read-only report of migrations whose sentinel objects are not present (release dry run). */
export async function listPendingMigrations(
  executor: SqlExecutor,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<readonly string[]> {
  const files = listMigrationFiles(migrationsDir);
  const schemaEmpty = await isSchemaEmpty(executor);
  const pending: string[] = [];
  for (const file of files) {
    if (!(await isMigrationApplied(executor, file, schemaEmpty))) {
      pending.push(file);
    }
  }
  return pending;
}

export async function applyMigrations(
  executor: SqlExecutor,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<readonly string[]> {
  const files = listMigrationFiles(migrationsDir);
  const applied: string[] = [];
  const schemaEmpty = await isSchemaEmpty(executor);

  for (const file of files) {
    if (await isMigrationApplied(executor, file, schemaEmpty)) {
      continue;
    }
    const sql = readMigrationSql(migrationsDir, file);
    await executor.exec(sql);
    applied.push(file);
  }

  return applied;
}
