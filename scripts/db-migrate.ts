import postgres from 'postgres';
import { applyMigrations, listPendingMigrations, type SqlExecutor } from '../server/db/migrate.js';
import { SCHEMA_REVISION } from '../server/db/schemaRevision.js';

/**
 * Release migration step (`WI-0104A`). The serverless entry never migrates: it refuses to serve a
 * database that is behind this build, and this script is the controlled way to bring one forward.
 * `--dry-run` reports what would run without writing.
 */
async function main() {
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) {
    process.stderr.write('DATABASE_URL is required to run db:migrate.\n');
    process.exit(1);
  }
  const dryRun = process.argv.includes('--dry-run');

  const sql = postgres(databaseUrl, { max: 1 });
  try {
    const executor: SqlExecutor = {
      async exec(rawSql: string) {
        await sql.unsafe(rawSql);
      },
      async query<T extends Record<string, unknown>>(
        rawSql: string,
        params: readonly unknown[] = [],
      ) {
        const rows = await sql.unsafe<T[]>(rawSql, params as never[]);
        return { rows };
      },
    };
    if (dryRun) {
      const pending = await listPendingMigrations(executor);
      process.stdout.write(
        `Schema revision ${SCHEMA_REVISION}: ${pending.length === 0 ? 'up to date' : `pending ${pending.join(', ')}`}\n`,
      );
      return;
    }
    const applied = await applyMigrations(executor);
    process.stdout.write(
      `Schema revision ${SCHEMA_REVISION}; applied migrations: ${applied.length === 0 ? 'none (up to date)' : applied.join(', ')}\n`,
    );
  } finally {
    await sql.end();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`Migration failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
