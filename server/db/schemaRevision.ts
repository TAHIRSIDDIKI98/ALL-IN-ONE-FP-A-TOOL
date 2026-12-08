import { MIGRATION_SENTINEL_CHECKS, type SqlExecutor } from './migrate.js';

/**
 * Schema identity of this build (`WI-0104A`).
 *
 * Health and readiness used to report a hard-coded `milestone: 'M1'` while the database carries
 * forty-three migrations. The revision below is the highest migration this build was written
 * against; `server/schemaRevision.test.ts` fails if `db/migrations` ever moves past it.
 */
export const SCHEMA_REVISION = '0043_wave11_sync.sql';
export const SCHEMA_REVISION_ID = SCHEMA_REVISION.slice(0, 4);
export const APP_VERSION = '0.1.0';

/**
 * Migrations whose sentinel objects must exist before this build may serve traffic. The latest
 * revision alone is not enough: a partially migrated database can carry the newest table while
 * missing earlier ones.
 */
export const REQUIRED_MIGRATIONS: readonly string[] = [
  '0001_m1_spine.sql',
  '0023_m4_dsr.sql',
  '0025_m4_api_webhooks.sql',
  '0039_audit_concurrency_guards.sql',
  SCHEMA_REVISION,
];

export class SchemaNotReadyError extends Error {
  readonly code = 'SCHEMA_NOT_READY';
  readonly missing: readonly string[];

  constructor(missing: readonly string[]) {
    super(`Database schema is behind revision ${SCHEMA_REVISION_ID} (missing: ${missing.join(', ')})`);
    this.name = 'SchemaNotReadyError';
    this.missing = missing;
  }
}

/** Returns the required migrations whose sentinel objects are absent. */
export async function findMissingSchemaObjects(executor: SqlExecutor): Promise<readonly string[]> {
  const missing: string[] = [];
  for (const file of REQUIRED_MIGRATIONS) {
    const sentinel = MIGRATION_SENTINEL_CHECKS[file];
    if (sentinel === undefined) {
      missing.push(file);
      continue;
    }
    const check = await executor.query<{ reg: string | null }>(sentinel);
    if (check.rows[0]?.reg === null || check.rows[0]?.reg === undefined) {
      missing.push(file);
    }
  }
  return missing;
}

export async function assertSchemaReady(executor: SqlExecutor): Promise<void> {
  const missing = await findMissingSchemaObjects(executor);
  if (missing.length > 0) {
    throw new SchemaNotReadyError(missing);
  }
}
