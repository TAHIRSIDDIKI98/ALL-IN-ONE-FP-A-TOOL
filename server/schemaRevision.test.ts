import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSandboxDatabase } from './db/client.js';
import { applyMigrations, listMigrationFiles, listPendingMigrations, MIGRATION_SENTINEL_CHECKS } from './db/migrate.js';
import {
  APP_VERSION,
  REQUIRED_MIGRATIONS,
  SCHEMA_REVISION,
  SCHEMA_REVISION_ID,
  SchemaNotReadyError,
  assertSchemaReady,
  findMissingSchemaObjects,
} from './db/schemaRevision.js';

describe('WI-0104A schema revision contract', () => {
  it('pins the revision to the newest migration on disk and to the package version', () => {
    const files = listMigrationFiles(join(process.cwd(), 'db', 'migrations'));
    expect(files.at(-1)).toBe(SCHEMA_REVISION);
    expect(SCHEMA_REVISION_ID).toBe('0043');
    expect(MIGRATION_SENTINEL_CHECKS[SCHEMA_REVISION]).toBeDefined();
    for (const required of REQUIRED_MIGRATIONS) {
      expect(files).toContain(required);
      expect(MIGRATION_SENTINEL_CHECKS[required]).toBeDefined();
    }
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as { version: string };
    expect(APP_VERSION).toBe(pkg.version);
  });

  it('reports an empty database as missing every required migration and a migrated one as ready', async () => {
    // A directory-backed store starts empty even when the suite preloads a migrated tarball.
    const dataDir = mkdtempSync(join(tmpdir(), 'onefpa-schema-revision-'));
    const db = await openSandboxDatabase(dataDir);
    try {
      const missingBefore = await findMissingSchemaObjects(db);
      expect(missingBefore).toEqual([...REQUIRED_MIGRATIONS]);
      await expect(assertSchemaReady(db)).rejects.toBeInstanceOf(SchemaNotReadyError);
      expect(await listPendingMigrations(db)).toEqual(listMigrationFiles(join(process.cwd(), 'db', 'migrations')));

      await applyMigrations(db);

      expect(await findMissingSchemaObjects(db)).toEqual([]);
      await expect(assertSchemaReady(db)).resolves.toBeUndefined();
      expect(await listPendingMigrations(db)).toEqual([]);
    } finally {
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
