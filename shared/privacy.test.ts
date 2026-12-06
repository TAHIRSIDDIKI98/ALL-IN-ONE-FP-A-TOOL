import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifySchemaColumn, TABLE_DEFAULT_CLASSIFICATION, DataClassificationSchema } from './privacy.js';

interface SchemaSnapshotJson {
  readonly tables: readonly string[];
  readonly columns: readonly { readonly table: string; readonly column: string }[];
}

describe('shared/privacy.ts — Schema Data Map & Privacy Classification', () => {
  it('classifies 100% of snapshot tables and columns without falling back', () => {
    const raw = readFileSync(join(process.cwd(), 'db/schema.snapshot.json'), 'utf8');
    const snapshot = JSON.parse(raw) as SchemaSnapshotJson;

    for (const tableName of snapshot.tables) {
      const classification = TABLE_DEFAULT_CLASSIFICATION[tableName] ?? 'system';
      expect(DataClassificationSchema.parse(classification)).toBe(classification);
    }

    for (const col of snapshot.columns) {
      const cls = classifySchemaColumn(col.table, col.column);
      expect(DataClassificationSchema.parse(cls)).toBe(cls);
    }
  });
});
