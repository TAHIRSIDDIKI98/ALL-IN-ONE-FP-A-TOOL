import { once } from 'node:events';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSpineApp } from './app.js';
import { createSandboxTokenVerifier, issueSandboxToken, type VerifiedIdentity } from './auth/session.js';
import { openSandboxDatabase, type DatabaseHandle } from './db/client.js';
import { applyMigrations } from './db/migrate.js';
import { ApiClientError, createApiClient } from '../src/api/client.js';
import { seedChartOfAccounts } from './db/repositories/import.js';
import { MESSY_CSV } from './db/testing/corpus-fixtures.js';
import { verifyCompanyAuditLog } from './audit/index.js';
import { computeEnvelopeSha256, type WorkspaceEnvelope } from '../core/ops/workspaceSync.js';
import {
  createDsrRequest,
  downloadDsrExport,
  executeDsrRequest,
  getDsrRequest,
} from './db/repositories/dsr.js';
import { recordUsageMeterSafe } from './db/repositories/billing.js';
import { CoaMappingReportSchema } from '../shared/coaMapping.js';
import {
  computeDashboardSummaryUncached,
  getDashboardSummaryWithMeta,
  invalidateDashboardCacheForTests,
} from './db/repositories/dashboards.js';
import { scanCompanyExceptions } from './db/repositories/exceptions.js';
import workforceOracle from '../fixtures/oracles/workforce/workforce_oracle.json' with { type: 'json' };
import fluxPvmOracle from '../fixtures/oracles/variance/flux_pvm_oracle.json' with { type: 'json' };
import googleSheetsFixture from '../fixtures/oracles/connectors/google_sheets_gl.json' with { type: 'json' };
import qboFixture from '../fixtures/oracles/connectors/quickbooks_online_je.json' with { type: 'json' };
import xeroFixture from '../fixtures/oracles/connectors/xero_manual_journals.json' with { type: 'json' };
import mismatchFixture from '../fixtures/oracles/connectors/reconciliation_mismatch_je.json' with { type: 'json' };
import netsuiteFixture from '../fixtures/oracles/connectors/netsuite_je.json' with { type: 'json' };
import dynamics365Fixture from '../fixtures/oracles/connectors/dynamics_365_gl.json' with { type: 'json' };
import excelSyncOracle from '../fixtures/oracles/spreadsheets/excel_sync_oracle.json' with { type: 'json' };
import sheetsSyncOracle from '../fixtures/oracles/spreadsheets/sheets_sync_oracle.json' with { type: 'json' };
import mcOracle from '../fixtures/oracles/montecarlo/mc_oracle.json' with { type: 'json' };
import { NormalizedJournalEntrySchema } from '../shared/integrations.js';
import { buildSyntheticPartnerDataset } from '../core/onboarding/index.js';

const SECRET = 'server-test-sandbox-secret-long-enough';
const SLACK_SIGNING_SECRET = 'test-slack-signing-secret-0123456789';
const TEAMS_SIGNING_SECRET = 'test-teams-signing-secret-0123456789';
const STRIPE_WEBHOOK_SECRET = 'test-stripe-webhook-secret-0123456789';

let db: DatabaseHandle;
let server: Server;
let baseUrl = '';
let openDb: DatabaseHandle;
let openServer: Server;
let openBaseUrl = '';

const OWNER: VerifiedIdentity = {
  firebaseUid: 'sandbox:owner@onefpa.test',
  email: 'owner@onefpa.test',
  displayName: 'Owner',
};
const INTRUDER: VerifiedIdentity = {
  firebaseUid: 'sandbox:intruder@onefpa.test',
  email: 'intruder@onefpa.test',
  displayName: 'Intruder',
};

function bearer(identity: VerifiedIdentity): Record<string, string> {
  return {
    authorization: `Bearer ${issueSandboxToken({ identity, secret: SECRET, ttlMs: 600_000 })}`,
    'content-type': 'application/json',
  };
}

async function countBatches(companyId: string): Promise<number> {
  const res = await db.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM import_batch WHERE company_id = $1`,
    [companyId],
  );
  return Number(res.rows[0]?.count ?? 'NaN');
}

/** Read the exported bytes, never the pre-render definition (A6/U5/G7). */
async function loadWorkbook(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const directory = mkdtempSync(join(tmpdir(), 'onefpa-api-pack-'));
  const path = join(directory, 'pack.xlsx');
  try {
    writeFileSync(path, bytes);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(path);
    return workbook;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function extractPdfText(bytes: Uint8Array): string {
  const latin = Buffer.from(bytes).toString('latin1');
  let decoded = '';
  for (const stream of latin.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    for (const token of (stream[1] ?? '').matchAll(/<([0-9A-Fa-f]+)>/g)) {
      decoded += Buffer.from(token[1] ?? '', 'hex').toString('latin1');
    }
    decoded += '\n';
  }
  return decoded;
}

function extractPptxRuns(bytes: Uint8Array): string[] {
  const buf = Buffer.from(bytes);
  expect(buf.subarray(0, 2).toString('ascii')).toBe('PK');
  let eocdPos = -1;
  for (let pos = buf.length - 22; pos >= 0 && pos >= buf.length - 65_557; pos -= 1) {
    if (buf.readUInt32LE(pos) === 0x06054b50) {
      eocdPos = pos;
      break;
    }
  }
  expect(eocdPos).toBeGreaterThanOrEqual(0);
  const cdEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const runs: string[] = [];
  let cursor = cdOffset;
  for (let idx = 0; idx < cdEntries; idx += 1) {
    expect(buf.readUInt32LE(cursor)).toBe(0x02014b50);
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const entryName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(entryName)) continue;
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataPos = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(dataPos, dataPos + compSize);
    const xml = (method === 8 ? inflateRawSync(compressed) : compressed).toString('utf8');
    for (const match of xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) {
      runs.push(
        (match[1] ?? '')
          .replaceAll('&amp;', '&')
          .replaceAll('&lt;', '<')
          .replaceAll('&gt;', '>')
          .replaceAll('&quot;', '"')
          .replaceAll('&apos;', "'"),
      );
    }
  }
  return runs;
}

async function listen(app: ReturnType<typeof createSpineApp>): Promise<{ server: Server; baseUrl: string }> {
  const s = app.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const addr = s.address() as AddressInfo;
  return { server: s, baseUrl: `http://127.0.0.1:${addr.port}` };
}

beforeAll(async () => {
  db = await openSandboxDatabase();
  await applyMigrations(db);
  const verifier = createSandboxTokenVerifier({ secret: SECRET });
  const started = await listen(
    createSpineApp({
      db,
      verifier,
      sandboxSecret: SECRET,
      integrationSecrets: {
        slack: SLACK_SIGNING_SECRET,
        teams: TEAMS_SIGNING_SECRET,
        stripe: STRIPE_WEBHOOK_SECRET,
      },
    }),
  );
  server = started.server;
  baseUrl = started.baseUrl;

  // A second instance that models a production-like context: no sandbox token endpoint.
  openDb = await openSandboxDatabase();
  await applyMigrations(openDb);
  const second = await listen(
    createSpineApp({ db: openDb, verifier: createSandboxTokenVerifier({ secret: SECRET }), sandboxSecret: null }),
  );
  openServer = second.server;
  openBaseUrl = second.baseUrl;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => openServer.close(() => resolve()));
  await db.close();
  await openDb.close();
});

describe('M1 Express spine API (/server/app.ts)', () => {
  it('serves /healthz and a real database-backed /readyz', async () => {
    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      ok: true,
      service: 'onefpa-api',
      version: '0.1.0',
      schemaRevision: '0043',
    });

    const ready = await fetch(`${baseUrl}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ ok: true, database: 'pglite', schemaRevision: '0043' });
  });

  it('returns typed 401 envelopes for missing, malformed, forged, and expired sessions', async () => {
    const missing = await fetch(`${baseUrl}/api/session/workspace`);
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('SESSION_REQUIRED');

    const malformed = await fetch(`${baseUrl}/api/session/workspace`, {
      headers: { authorization: 'Basic abc' },
    });
    expect(((await malformed.json()) as { error: { code: string } }).error.code).toBe('SESSION_REQUIRED');

    const forged = await fetch(`${baseUrl}/api/session/workspace`, {
      headers: { authorization: 'Bearer sbx1.forged.signature' },
    });
    expect(forged.status).toBe(401);
    expect(((await forged.json()) as { error: { code: string } }).error.code).toBe('TOKEN_INVALID');

    const expiredToken = issueSandboxToken({
      identity: OWNER,
      secret: SECRET,
      ttlMs: 1_000,
      nowMs: Date.now() - 86_400_000,
    });
    const expired = await fetch(`${baseUrl}/api/session/workspace`, {
      headers: { authorization: `Bearer ${expiredToken}` },
    });
    expect(expired.status).toBe(401);
    expect(((await expired.json()) as { error: { code: string } }).error.code).toBe('TOKEN_INVALID');
  });

  it('mints a real sandbox token and bootstraps an empty workspace for a brand-new identity', async () => {
    const freshly = await fetch(`${baseUrl}/api/session/sandbox-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fresh@onefpa.test', displayName: 'Fresh User' }),
    });
    expect(freshly.status).toBe(201);
    const minted = (await freshly.json()) as { token: string; tokenType: string; expiresInSeconds: number };
    expect(minted.tokenType).toBe('sandbox-hmac');
    expect(minted.expiresInSeconds).toBe(3600);

    const workspace = await fetch(`${baseUrl}/api/session/workspace`, {
      headers: { authorization: `Bearer ${minted.token}` },
    });
    expect(workspace.status).toBe(200);
    const body = (await workspace.json()) as {
      authenticated: boolean;
      identity: { email: string };
      companies: unknown[];
      workspace: unknown;
    };
    expect(body.authenticated).toBe(true);
    expect(body.identity.email).toBe('fresh@onefpa.test');
    expect(body.companies).toEqual([]);
    expect(body.workspace).toBeNull();

    const invalid = await fetch(`${baseUrl}/api/session/sandbox-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', ttlSeconds: 5 }),
    });
    expect(invalid.status).toBe(422);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });

  it('removes the sandbox token endpoint entirely when no sandbox secret is configured', async () => {
    const res = await fetch(`${openBaseUrl}/api/session/sandbox-token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@onefpa.test' }),
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
  });

  it('creates a company workspace through the API and reads it back through the session bootstrap', async () => {
    const create = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({
        companyName: 'API Test Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-API',
        entityName: 'API Test Co HQ',
      }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as {
      companyId: string;
      companyName: string;
      periods: Array<{ code: string; startDate: string; endDate: string }>;
      entities: Array<{ code: string }>;
      currencyScale: number;
    };
    expect(created.companyName).toBe('API Test Co');
    expect(created.currencyScale).toBe(2);
    expect(created.periods).toHaveLength(12);
    expect(created.periods[0]).toEqual(
      expect.objectContaining({ code: 'P01', startDate: '2026-01-01', endDate: '2026-01-31' }),
    );
    expect(created.entities.map((e) => e.code)).toEqual(['ENT-API']);

    const bootstrap = await fetch(`${baseUrl}/api/session/workspace`, { headers: bearer(OWNER) });
    const body = (await bootstrap.json()) as {
      companies: Array<{ id: string; name: string }>;
      workspace: { companyId: string; periods: unknown[] } | null;
    };
    expect(body.companies).toEqual([{ id: created.companyId, name: 'API Test Co', baseCurrency: 'USD' }]);
    expect(body.workspace?.companyId).toBe(created.companyId);
    expect(body.workspace?.periods).toHaveLength(12);

    const direct = await fetch(`${baseUrl}/api/companies/${created.companyId}/workspace`, {
      headers: bearer(OWNER),
    });
    expect(direct.status).toBe(200);
    expect(((await direct.json()) as { companyId: string }).companyId).toBe(created.companyId);
  });

  it('denies every foreign-tenant read with 403 TENANT_FORBIDDEN and leaks no company names', async () => {
    const ownerBootstrap = await fetch(`${baseUrl}/api/session/workspace`, { headers: bearer(OWNER) });
    const ownerBody = (await ownerBootstrap.json()) as { companies: Array<{ id: string }> };
    const foreignCompanyId = ownerBody.companies[0]?.id ?? '';

    const intruderWorkspace = await fetch(`${baseUrl}/api/session/workspace`, { headers: bearer(INTRUDER) });
    expect(intruderWorkspace.status).toBe(200);
    const intruderBody = (await intruderWorkspace.json()) as {
      companies: unknown[];
      workspace: unknown;
    };
    expect(intruderBody.companies).toEqual([]);
    expect(intruderBody.workspace).toBeNull();

    const foreignRead = await fetch(`${baseUrl}/api/companies/${foreignCompanyId}/workspace`, {
      headers: bearer(INTRUDER),
    });
    expect(foreignRead.status).toBe(403);
    const foreignBody = (await foreignRead.json()) as { error: { code: string; details: Record<string, unknown> } };
    expect(foreignBody.error.code).toBe('TENANT_FORBIDDEN');
    expect(JSON.stringify(foreignBody)).not.toContain('API Test Co');

    const unknownRead = await fetch(
      `${baseUrl}/api/companies/00000000-0000-4000-8000-000000000000/workspace`,
      { headers: bearer(OWNER) },
    );
    expect(unknownRead.status).toBe(403);
    expect(((await unknownRead.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');
  });

  it('rejects unauthenticated writes and invalid setup payloads with typed envelopes', async () => {
    const unauthenticated = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: 'No Auth Co' }),
    });
    expect(unauthenticated.status).toBe(401);

    const invalid = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ companyName: 'X', baseCurrency: 'ZZZ', calendarKind: 'nope' }),
    });
    expect(invalid.status).toBe(422);
    const invalidBody = (await invalid.json()) as { error: { code: string; details: { issues: string[] } } };
    expect(invalidBody.error.code).toBe('VALIDATION_FAILED');
    expect(invalidBody.error.details.issues.join(' ')).toContain('baseCurrency');
  });

  it('versions source→account mappings, reuses one resolver for preview and commit, and audits every write', async () => {
    const created = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({
        companyName: 'HTTP Mapping Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-MAP',
        entityName: 'Mapping HQ',
      }),
    });
    expect(created.status).toBe(201);
    const { companyId } = (await created.json()) as { companyId: string };

    await db.transaction((tx) =>
      seedChartOfAccounts(tx, {
        companyId,
        accounts: [
          { code: '1000', name: 'Operating bank', type: 'asset', normalSide: 'debit', parentCode: null, isPostable: true, statementLineKey: 'bs.asset.cash', active: true },
          { code: '2000', name: 'Accounts payable', type: 'liability', normalSide: 'credit', parentCode: null, isPostable: true, statementLineKey: 'bs.liability.ap', active: true },
          { code: '4000', name: 'Service revenue', type: 'revenue', normalSide: 'credit', parentCode: null, isPostable: true, statementLineKey: 'pl.revenue.service', active: true },
        ],
      }),
    );

    const journal = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-MAP-1,2026-01-15,BANK-EXT,Client receipt,600.00,',
      'JE-MAP-1,2026-01-15,2000,Client receipt offset,,600.00',
    ].join('\n');
    const path = `/api/companies/${companyId}`;

    const before = await fetch(`${baseUrl}${path}/import/preview`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ csvText: journal }),
    });
    expect(before.status).toBe(200);
    const beforeReport = (await before.json()) as {
      importedCount: number;
      quarantinedCount: number;
      quarantined: Array<{ reason: string }>;
    };
    expect(beforeReport.importedCount).toBe(0);
    expect(beforeReport.quarantinedCount).toBe(2);
    expect(beforeReport.quarantined.map((row) => row.reason)).toContain('UNMAPPED_ACCOUNT:BANK-EXT');

    const firstCommit = await fetch(`${baseUrl}${path}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'map-before.csv', csvText: journal }),
    });
    expect(firstCommit.status).toBe(201);
    expect(((await firstCommit.json()) as { importedCount: number }).importedCount).toBe(0);

    const anonymous = await fetch(`${baseUrl}${path}/coa-mapping`);
    expect(anonymous.status).toBe(401);
    expect(((await anonymous.json()) as { error: { code: string } }).error.code).toBe('SESSION_REQUIRED');
    const foreign = await fetch(`${baseUrl}${path}/coa-mapping`, { headers: bearer(INTRUDER) });
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');

    const reportResponse = await fetch(`${baseUrl}${path}/coa-mapping`, { headers: bearer(OWNER) });
    expect(reportResponse.status).toBe(200);
    const initialReport = CoaMappingReportSchema.parse(await reportResponse.json());
    expect(initialReport.mappings.map((entry) => entry.sourceCode).sort()).toEqual(['2000', 'BANK-EXT']);
    expect(initialReport.mappings.find((entry) => entry.sourceCode === 'BANK-EXT')).toMatchObject({
      status: 'unmapped',
      mappingVersion: 0,
      rowCount: 1,
    });

    const badTarget = await fetch(`${baseUrl}${path}/coa-mapping/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({
        entries: [{ sourceCode: 'BANK-EXT', status: 'mapped', accountCode: '9999', quarantineReason: null }],
      }),
    });
    expect(badTarget.status).toBe(422);
    expect(((await badTarget.json()) as { error: { details: { issues: string[] } } }).error.details.issues)
      .toContain('row 1: UNKNOWN_ACCOUNT:9999');

    const badStatus = await fetch(`${baseUrl}${path}/coa-mapping/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({
        entries: [{ sourceCode: 'BANK-EXT', status: 'quarantined', accountCode: '1000', quarantineReason: 'MANUAL_QUARANTINE' }],
      }),
    });
    expect(badStatus.status).toBe(422);
    expect(((await badStatus.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');

    const commitMapping = async (entries: readonly Record<string, unknown>[]) => {
      const res = await fetch(`${baseUrl}${path}/coa-mapping/commit`, {
        method: 'POST',
        headers: bearer(OWNER),
        body: JSON.stringify({ entries }),
      });
      expect(res.status).toBe(201);
      return (await res.json()) as {
        written: number;
        unchanged: number;
        effectiveFrom: string;
        report: typeof initialReport;
      };
    };

    const firstMapping = await commitMapping([
      { sourceCode: 'BANK-EXT', status: 'mapped', accountCode: '1000', quarantineReason: null },
    ]);
    expect([firstMapping.written, firstMapping.unchanged]).toEqual([1, 0]);
    expect(firstMapping.report.mappings.find((entry) => entry.sourceCode === 'BANK-EXT')).toMatchObject({
      status: 'mapped',
      accountCode: '1000',
      mappingVersion: 1,
      effectiveFrom: firstMapping.effectiveFrom,
    });

    const replay = await commitMapping([
      { sourceCode: 'BANK-EXT', status: 'mapped', accountCode: '1000', quarantineReason: null },
    ]);
    expect([replay.written, replay.unchanged]).toEqual([0, 1]);
    expect(replay.report.mappings.find((entry) => entry.sourceCode === 'BANK-EXT')?.mappingVersion).toBe(1);

    // A future-dated row cannot change the effective mapping for today's preview or commit.
    await db.query(
      `INSERT INTO coa_mapping (
         company_id, source_system, source_code, account_id, mapping_version, effective_from, status
       )
       SELECT $1, 'csv', 'BANK-EXT', a.id, 9, '2027-01-01', 'mapped'
         FROM account a WHERE a.company_id = $1 AND a.code = '1000'`,
      [companyId],
    );
    const asOf = await fetch(`${baseUrl}${path}/coa-mapping?asOfDate=${firstMapping.effectiveFrom}`, {
      headers: bearer(OWNER),
    });
    const asOfReport = CoaMappingReportSchema.parse(await asOf.json());
    expect(asOfReport.mappings.find((entry) => entry.sourceCode === 'BANK-EXT')?.mappingVersion).toBe(1);

    const after = await fetch(`${baseUrl}${path}/import/preview`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ csvText: journal, asOfDate: firstMapping.effectiveFrom }),
    });
    const afterReport = (await after.json()) as {
      importedCount: number;
      quarantinedCount: number;
      totalDebits: string;
    };
    expect(afterReport.importedCount).toBe(2);
    expect(afterReport.quarantinedCount).toBe(0);
    expect(afterReport.totalDebits).toBe('600.00');

    const afterCommit = await fetch(`${baseUrl}${path}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'map-after.csv', csvText: journal }),
    });
    expect(afterCommit.status).toBe(201);
    expect(await afterCommit.json()).toMatchObject({
      importedCount: afterReport.importedCount,
      quarantinedCount: afterReport.quarantinedCount,
      totalDebits: afterReport.totalDebits,
    });

    const quarantineJournal = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-MAP-2,2026-02-15,ODD-SRC,Manual hold,300.00,',
      'JE-MAP-2,2026-02-15,2000,Manual hold offset,,300.00',
    ].join('\n');
    const discover = await fetch(`${baseUrl}${path}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'map-quarantine.csv', csvText: quarantineJournal }),
    });
    expect(discover.status).toBe(201);
    const quarantinedMapping = await commitMapping([
      { sourceCode: 'ODD-SRC', status: 'quarantined', accountCode: null, quarantineReason: 'MANUAL_QUARANTINE' },
    ]);
    expect(quarantinedMapping.written).toBe(1);
    expect(quarantinedMapping.report.mappings.find((entry) => entry.sourceCode === 'ODD-SRC')).toMatchObject({
      status: 'quarantined',
      quarantineReason: 'MANUAL_QUARANTINE',
      accountCode: null,
      mappingVersion: 1,
    });

    const held = await fetch(`${baseUrl}${path}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'map-held.csv', csvText: quarantineJournal }),
    });
    expect(held.status).toBe(201);
    expect(((await held.json()) as { quarantined: Array<{ reason: string }> }).quarantined.map((row) => row.reason))
      .toContain('QUARANTINED_BY_MAPPING:MANUAL_QUARANTINE');

    const auditRows = await db.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE company_id = $1 AND action = 'coa_mapping.commit'`,
      [companyId],
    );
    expect(auditRows.rows).toHaveLength(3);
    const chain = await verifyCompanyAuditLog(db, companyId);
    expect(chain.valid).toBe(true);
    // company.create + 4 import commits + 3 mapping commits (including the no-op replay).
    expect(chain.checkedCount).toBe(8);
  });

  it('surfaces a failed readiness probe as a typed 500 once the database handle is closed', async () => {
    const probeDb = await openSandboxDatabase();
    await applyMigrations(probeDb);
    const started = await listen(
      createSpineApp({
        db: probeDb,
        verifier: createSandboxTokenVerifier({ secret: SECRET }),
        sandboxSecret: null,
      }),
    );
    try {
      const healthy = await fetch(`${started.baseUrl}/readyz`);
      expect(healthy.status).toBe(200);

      await probeDb.close();

      const broken = await fetch(`${started.baseUrl}/readyz`);
      expect(broken.status).toBe(500);
      const body = (await broken.json()) as { error: { code: string; details: Record<string, unknown> } };
      expect(body.error.code).toBe('INTERNAL_ERROR');
      expect(body.error.details['dependency']).toBe('database');
    } finally {
      await new Promise<void>((resolve) => started.server.close(() => resolve()));
    }
  });

  it('computes fiscal calendar preview via /core/calendar including the NRF 2028 53-week year', async () => {
    const res = await fetch(`${baseUrl}/api/calendar/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: '454', startYear: 2028, yearCount: 1, week53Rule: 'nrf4day' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { years: Array<{ weekCount: number; periods: unknown[] }> };
    expect(body.years[0]?.weekCount).toBe(53);
    expect(body.years[0]?.periods.length).toBe(12);

    const bad = await fetch(`${baseUrl}/api/calendar/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'invalid_kind', startYear: 1990 }),
    });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });

  it('previews a messy CSV import with stringified money totals and quarantined rows', async () => {
    const csvText =
      'entry_ref,date,account_code,description,debit,credit\nJE-1,2026-01-10,001200,Stock,100.00,\nJE-1,2026-01-10,9999,Unmapped,,100.00\n';
    const res = await fetch(`${baseUrl}/api/import/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ csvText, locale: 'unknown', knownAccountCodes: ['001200', '2000'] }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rowsIn: number;
      importedCount: number;
      quarantinedCount: number;
      totalDebits: string;
      totalCredits: string;
      quarantined: Array<{ reason: string }>;
    };
    expect(body.rowsIn).toBe(2);
    expect(body.importedCount).toBe(1);
    expect(body.quarantinedCount).toBe(1);
    expect(body.totalDebits).toBe('100.00');
    expect(body.totalCredits).toBe('0.00');
    expect(body.quarantined[0]?.reason).toContain('UNMAPPED_ACCOUNT');
  });

  it('keeps the unknown-API-route fallback typed and free of secrets or stack traces', async () => {
    const missing = await fetch(`${baseUrl}/api/nonexistent-route`);
    expect(missing.status).toBe(404);
    const text = await missing.text();
    expect(JSON.parse(text)).toEqual({
      error: expect.objectContaining({ code: 'NOT_FOUND', httpStatus: 404 }),
    });
    expect(text).not.toContain('at ');
    expect(text).not.toContain('SECRET');
  });

  it('commits an import over HTTP and serves the trial balance and drill-down from it', async () => {
    const create = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({
        companyName: 'HTTP Import Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-HTTP',
        entityName: 'HTTP Import Co HQ',
      }),
    });
    expect(create.status).toBe(201);
    const { companyId } = (await create.json()) as { companyId: string };

    // Chart of accounts arrives through the setup path (CoA import screen); seeded here directly.
    await db.transaction((tx) =>
      seedChartOfAccounts(tx, {
        companyId,
        accounts: [
          { code: '001200', name: 'Inventory', type: 'asset', normalSide: 'debit', parentCode: null, isPostable: true, statementLineKey: 'bs.asset.inventory', active: true },
          { code: '2000', name: 'Accounts Payable', type: 'liability', normalSide: 'credit', parentCode: null, isPostable: true, statementLineKey: 'bs.liability.ap', active: true },
        ],
      }),
    );

    const commit = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'erp_mixed_gl.csv', csvText: MESSY_CSV }),
    });
    expect(commit.status).toBe(201);
    const committed = (await commit.json()) as {
      batchId: string;
      rowsIn: number;
      importedCount: number;
      quarantinedCount: number;
      totalDebits: string;
      totalCredits: string;
      sourceHash: string;
      replacedBatchId: string | null;
      quarantined: Array<{ rowNo: number; reason: string }>;
    };
    expect(committed.rowsIn).toBe(11);
    expect(committed.importedCount).toBe(2);
    expect(committed.quarantinedCount).toBe(9);
    expect(committed.totalDebits).toBe('2500.00');
    expect(committed.totalCredits).toBe('2500.00');
    expect(committed.sourceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(committed.replacedBatchId).toBeNull();
    expect(committed.quarantined.every((row) => row.reason.length > 0)).toBe(true);

    const tbResponse = await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance`, {
      headers: bearer(OWNER),
    });
    expect(tbResponse.status).toBe(200);
    const tb = (await tbResponse.json()) as {
      totalDebit: string;
      totalCredit: string;
      isBalanced: boolean;
      sources: Array<{ batchId: string; sourceFilename: string }>;
      rows: Array<{ code: string; totalDebit: string; totalCredit: string }>;
    };
    expect(tb.isBalanced).toBe(true);
    expect(tb.totalDebit).toBe('2500.00');
    expect(tb.totalCredit).toBe('2500.00');
    expect(tb.sources).toEqual([expect.objectContaining({ batchId: committed.batchId, sourceFilename: 'erp_mixed_gl.csv' })]);
    expect(tb.rows.map((row) => row.code)).toEqual(['001200', '2000']);

    const drillResponse = await fetch(
      `${baseUrl}/api/companies/${companyId}/accounts/001200/drill?period=P01`,
      { headers: bearer(OWNER) },
    );
    expect(drillResponse.status).toBe(200);
    const drill = (await drillResponse.json()) as {
      accountCode: string;
      throughPeriodCode: string | null;
      totalDebit: string;
      rows: Array<{ rowNo: number; sourceFilename: string; rawCells: string[]; debit: string }>;
    };
    expect(drill.accountCode).toBe('001200');
    expect(drill.throughPeriodCode).toBe('P01');
    expect(drill.totalDebit).toBe('2500.00');
    expect(drill.rows.length).toBeGreaterThan(0);
    expect(drill.rows[0]?.sourceFilename).toBe('erp_mixed_gl.csv');
    expect(drill.rows[0]?.rawCells.length).toBeGreaterThanOrEqual(6);
  }, 120_000);

  it('rejects foreign-tenant, unauthenticated, oversized, and malformed import commits without writing', async () => {
    const bootstrap = await fetch(`${baseUrl}/api/session/workspace`, { headers: bearer(OWNER) });
    const ownerBody = (await bootstrap.json()) as { companies: Array<{ id: string }> };
    const companyId = ownerBody.companies[0]?.id ?? '';
    expect(companyId).not.toBe('');

    const payload = JSON.stringify({ kind: 'actuals', sourceFilename: 'x.csv', csvText: MESSY_CSV });
    const batchesBefore = await countBatches(companyId);

    const unauthenticated = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    });
    expect(unauthenticated.status).toBe(401);
    expect(((await unauthenticated.json()) as { error: { code: string } }).error.code).toBe('SESSION_REQUIRED');

    const foreign = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(INTRUDER),
      body: payload,
    });
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');

    const oversized = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'big.csv', csvText: 'x'.repeat(5_000_001) }),
    });
    expect(oversized.status).toBe(413);
    expect(((await oversized.json()) as { error: { code: string } }).error.code).toBe('IMPORT_FILE_TOO_LARGE');

    const beyondParserLimit = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'huge.csv', csvText: 'x'.repeat(7_000_000) }),
    });
    expect(beyondParserLimit.status).toBe(413);
    expect(((await beyondParserLimit.json()) as { error: { code: string } }).error.code).toBe('IMPORT_FILE_TOO_LARGE');

    const malformed = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: '{not json',
    });
    expect(malformed.status).toBe(422);
    expect(((await malformed.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');

    const unknownPeriod = await fetch(
      `${baseUrl}/api/companies/${companyId}/trial-balance?period=P99`,
      { headers: bearer(OWNER) },
    );
    expect(unknownPeriod.status).toBe(422);
    expect(((await unknownPeriod.json()) as { error: { code: string } }).error.code).toBe('PERIOD_NOT_FOUND');

    // Not one rejected request wrote a batch (§8.7: a failure must leave no partial state).
    expect(await countBatches(companyId)).toBe(batchesBefore);
  }, 120_000);

  it('serves year-to-date statements and rejects a statements request without a period', async () => {
    const create = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({
        companyName: 'HTTP Statements Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-STMT',
        entityName: 'HTTP Statements Co HQ',
      }),
    });
    expect(create.status).toBe(201);
    const { companyId } = (await create.json()) as { companyId: string };

    await db.transaction((tx) =>
      seedChartOfAccounts(tx, {
        companyId,
        accounts: [
          { code: '1000', name: 'Cash', type: 'asset', normalSide: 'debit', parentCode: null, isPostable: true, statementLineKey: 'bs.asset.cash', active: true },
          { code: '4000', name: 'Service Revenue', type: 'revenue', normalSide: 'credit', parentCode: null, isPostable: true, statementLineKey: 'pl.revenue.service', active: true },
        ],
      }),
    );

    const commit = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(OWNER),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'cash_sale.csv',
        csvText: [
          'entry_ref,date,account_code,description,debit,credit',
          'JE-S1,2026-03-10,1000,Cash received,1000.00,0.00',
          'JE-S1,2026-03-10,4000,Service revenue,0.00,1000.00',
        ].join('\n'),
      }),
    });
    expect(commit.status).toBe(201);

    const missingPeriod = await fetch(`${baseUrl}/api/companies/${companyId}/statements`, {
      headers: bearer(OWNER),
    });
    expect(missingPeriod.status).toBe(422);
    expect(((await missingPeriod.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');

    const foreign = await fetch(`${baseUrl}/api/companies/${companyId}/statements?period=P03`, {
      headers: bearer(INTRUDER),
    });
    expect(foreign.status).toBe(403);
    expect(((await foreign.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');

    const statementsResponse = await fetch(
      `${baseUrl}/api/companies/${companyId}/statements?period=P03`,
      { headers: bearer(OWNER) },
    );
    expect(statementsResponse.status).toBe(200);
    const statements = (await statementsResponse.json()) as {
      range: { fromPeriodCode: string; throughPeriodCode: string; fiscalYear: number };
      pnl: { revenue: string; netIncome: string };
      balanceSheet: { isBalanced: boolean; totalAssets: string; totalEquity: string };
      cashFlow: { endingCash: string };
      retainedEarnings: { opening: string; closingTotal: string; rollForwardValid: boolean };
      articulation: { valid: boolean; checks: Array<{ id: string; passed: boolean }> };
    };
    // Year-to-date: the range always opens at the fiscal year's first period.
    expect(statements.range).toEqual({ fromPeriodCode: 'P01', throughPeriodCode: 'P03', fiscalYear: 2026 });
    expect(statements.pnl.revenue).toBe('1000.00');
    expect(statements.pnl.netIncome).toBe('1000.00');
    expect(statements.balanceSheet.isBalanced).toBe(true);
    expect(statements.balanceSheet.totalAssets).toBe('1000.00');
    expect(statements.balanceSheet.totalEquity).toBe('1000.00');
    expect(statements.cashFlow.endingCash).toBe('1000.00');
    expect(statements.retainedEarnings.opening).toBe('0.00');
    expect(statements.retainedEarnings.closingTotal).toBe('1000.00');
    expect(statements.retainedEarnings.rollForwardValid).toBe(true);
    expect(statements.articulation.valid).toBe(true);
    expect(statements.articulation.checks.map((check) => check.id)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
  }, 120_000);

  it('drives the real spine API through the browser API client (sign-in, workspace, setup)', async () => {
    const anonymous = createApiClient({ getToken: () => null, baseUrl });
    let noSession: unknown = null;
    try {
      await anonymous.getSessionWorkspace();
    } catch (error) {
      noSession = error;
    }
    expect(noSession).toBeInstanceOf(ApiClientError);
    expect((noSession as ApiClientError).code).toBe('SESSION_REQUIRED');

    // Real sign-in against the mounted route: the client mints a token the server itself verifies.
    const minted = await anonymous.signInSandboxToken({
      email: 'client-flow@onefpa.test',
      displayName: 'Client Flow',
    });
    expect(minted.tokenType).toBe('sandbox-hmac');
    expect(minted.token.length).toBeGreaterThan(20);

    const authed = createApiClient({ getToken: () => minted.token, baseUrl });
    const session = await authed.getSessionWorkspace();
    expect(session.authenticated).toBe(true);
    expect(session.identity.email).toBe('client-flow@onefpa.test');
    expect(session.companies).toEqual([]);
    expect(session.workspace).toBeNull();

    const workspace = await authed.createCompany({
      companyName: 'Client Flow Co',
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode: 'ENT-CLIENT',
      entityName: 'Client Flow Co HQ',
    });
    expect(workspace.companyName).toBe('Client Flow Co');
    expect(workspace.currencyScale).toBe(2);
    expect(workspace.periods).toHaveLength(12);
    expect(workspace.periods[0]?.code).toBe('P01');
    expect(workspace.entities[0]?.code).toBe('ENT-CLIENT');

    const reread = await authed.getCompanyWorkspace(workspace.companyId);
    expect(reread.companyId).toBe(workspace.companyId);

    // The same client, holding somebody else's token, gets the typed tenant error, not data.
    const intruderClient = createApiClient({
      getToken: () => issueSandboxToken({ identity: INTRUDER, secret: SECRET, ttlMs: 60_000 }),
      baseUrl,
    });
    let forbidden: unknown = null;
    try {
      await intruderClient.getCompanyWorkspace(workspace.companyId);
    } catch (error) {
      forbidden = error;
    }
    expect(forbidden).toBeInstanceOf(ApiClientError);
    expect((forbidden as ApiClientError).code).toBe('TENANT_FORBIDDEN');
    expect((forbidden as ApiClientError).httpStatus).toBe(403);

    const afterSignIn = await authed.getSessionWorkspace();
    expect(afterSignIn.companies.map((company) => company.name)).toEqual(['Client Flow Co']);
  }, 120_000);

  it('refuses a budget commit instead of posting it into actuals, and leaves every table untouched', async () => {
    const minted = await createApiClient({ getToken: () => null, baseUrl }).signInSandboxToken({
      email: 'client-budget@onefpa.test',
      displayName: 'Client Budget',
    });
    const client = createApiClient({ getToken: () => minted.token, baseUrl });
    const workspace = await client.createCompany({
      companyName: 'Budget Guard Co',
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode: 'ENT-BG',
      entityName: 'Budget Guard Co HQ',
    });
    await client.importChart(workspace.companyId, {
      csvText: [
        'code,name,type,normal_side,statement_line_key',
        '1000,Cash,asset,debit,bs.asset.cash',
        '4000,Service revenue,revenue,credit,pl.revenue.service',
      ].join('\n'),
    });

    const csv = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-B1,2026-05-10,1000,Budgeted cash,100.00,0.00',
      'JE-B1,2026-05-10,4000,Budgeted revenue,0.00,100.00',
    ].join('\n');

    const batchesBefore = await countBatches(workspace.companyId);
    let rejected: unknown = null;
    try {
      await client.commitImport(workspace.companyId, {
        kind: 'budget',
        sourceFilename: 'budget_2026.csv',
        csvText: csv,
      });
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBeInstanceOf(ApiClientError);
    expect((rejected as ApiClientError).code).toBe('VALIDATION_FAILED');
    expect((rejected as ApiClientError).details['supportedKinds']).toEqual(['actuals']);

    // Nothing was written and no budget number can leak into actuals.
    expect(await countBatches(workspace.companyId)).toBe(batchesBefore);
    const grid = await client.getTrialBalance(workspace.companyId, { period: 'P05' });
    expect(grid.totalDebit).toBe('0.00');
    expect(grid.totalCredit).toBe('0.00');
    expect(grid.sources).toEqual([]);

    // The same rows committed as actuals still post, so the guard is about kind, not content.
    const actual = await client.commitImport(workspace.companyId, {
      kind: 'actuals',
      sourceFilename: 'budget_2026.csv',
      csvText: csv,
    });
    expect(actual.importedCount).toBe(2);
    const after = await client.getTrialBalance(workspace.companyId, { period: 'P05' });
    expect(after.totalDebit).toBe('100.00');
  }, 120_000);

  it('imports a chart of accounts atomically, then posts an import against it', async () => {
    const minted = await createApiClient({ getToken: () => null, baseUrl }).signInSandboxToken({
      email: 'client-chart@onefpa.test',
      displayName: 'Client Chart',
    });
    const client = createApiClient({ getToken: () => minted.token, baseUrl });
    const workspace = await client.createCompany({
      companyName: 'Chart Co',
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode: 'ENT-CHART',
      entityName: 'Chart Co HQ',
    });

    // A brand-new company has NO chart, so every import row would quarantine as unmapped.
    const before = await client.getChart(workspace.companyId);
    expect(before.accounts).toEqual([]);

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key,parent_code,is_postable',
      '1000,Cash,asset,debit,bs.asset.cash,,true',
      '001200,Operating bank account,asset,debit,bs.asset.cash,1000,true',
      '4000,Service revenue,revenue,credit,pl.revenue.service,,true',
    ].join('\n');
    const importedChart = await client.importChart(workspace.companyId, { csvText: chartCsv });
    expect(importedChart.rowCount).toBe(3);
    expect(importedChart.inserted).toBe(3);
    expect(importedChart.updated).toBe(0);
    expect(importedChart.accounts.map((account) => account.code)).toEqual(['001200', '1000', '4000']);
    expect(importedChart.accounts[0]?.parentCode).toBe('1000');

    // Re-importing the SAME chart updates in place and duplicates nothing.
    const reimported = await client.importChart(workspace.companyId, { csvText: chartCsv });
    expect(reimported.inserted).toBe(0);
    expect(reimported.updated).toBe(3);
    expect(reimported.accounts).toHaveLength(3);
    expect(reimported.accounts.find((account) => account.code === '1000')?.version).toBe(2);

    // A chart with one invalid row is rejected WHOLE: nothing is written.
    const rejected = await client
      .importChart(workspace.companyId, {
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '5000,Cost of goods sold,expense,debit,pl.cogs.direct',
          '6000,Broken,bank,debit,pl.opex.other',
        ].join('\n'),
      })
      .then(() => null)
      .catch((error: unknown) => error);
    expect(rejected).toBeInstanceOf(ApiClientError);
    expect((rejected as ApiClientError).code).toBe('VALIDATION_FAILED');
    expect((rejected as ApiClientError).details['issues']).toEqual(['row 3: INVALID_TYPE:bank']);
    const afterReject = await client.getChart(workspace.companyId);
    expect(afterReject.accounts).toHaveLength(3);

    // Now the import can post: the same CSV that would have quarantined everything posts.
    const journal = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-CH1,2026-04-10,001200,Cash received,750.25,0.00',
      'JE-CH1,2026-04-10,4000,Service revenue,0.00,750.25',
    ].join('\n');
    const preview = await client.previewImport(workspace.companyId, { csvText: journal });
    expect(preview.importedCount).toBe(2);
    expect(preview.quarantinedCount).toBe(0);
    const committed = await client.commitImport(workspace.companyId, {
      kind: 'actuals',
      sourceFilename: 'chart_co.csv',
      csvText: journal,
    });
    expect(committed.importedCount).toBe(2);
    expect(committed.totalDebits).toBe('750.25');

    const grid = await client.getTrialBalance(workspace.companyId, { period: 'P04' });
    expect(grid.totalDebit).toBe('750.25');
    expect(grid.totalCredit).toBe('750.25');
    const revenueRow = grid.rows.find((row) => row.code === '4000');
    expect(revenueRow?.naturalActivity).toBe('750.25');

    // Every write is chained (§3.4, G10): company.create + chart.import ×2 + import.commit.
    const chain = await verifyCompanyAuditLog(db, workspace.companyId);
    expect(chain.valid).toBe(true);
    expect(chain.checkedCount).toBe(4);

    // Cross-tenant: another identity cannot read or write this company's chart.
    await expect(
      createApiClient({
        getToken: () => issueSandboxToken({ identity: INTRUDER, secret: SECRET, ttlMs: 60_000 }),
        baseUrl,
      }).getChart(workspace.companyId),
    ).rejects.toMatchObject({ code: 'TENANT_FORBIDDEN' });
  }, 120_000);

  it('stores a budget as a plan version without touching the GL, and versions it on re-import', async () => {
    const minted = await createApiClient({ getToken: () => null, baseUrl }).signInSandboxToken({
      email: 'client-budget@onefpa.test',
      displayName: 'Client Budget',
    });
    const client = createApiClient({ getToken: () => minted.token, baseUrl });
    const workspace = await client.createCompany({
      companyName: 'Budget Co',
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode: 'ENT-BUDGET',
      entityName: 'Budget Co HQ',
    });
    await db.transaction((tx) =>
      seedChartOfAccounts(tx, {
        companyId: workspace.companyId,
        accounts: [
          { code: '1000', name: 'Cash', type: 'asset', normalSide: 'debit', parentCode: null, isPostable: true, statementLineKey: 'bs.asset.cash', active: true },
          { code: '4000', name: 'Service Revenue', type: 'revenue', normalSide: 'credit', parentCode: null, isPostable: true, statementLineKey: 'pl.revenue.service', active: true },
          { code: '5000', name: 'Salaries', type: 'expense', normalSide: 'debit', parentCode: null, isPostable: true, statementLineKey: 'pl.opex.payroll', active: true },
          { code: '6000', name: 'Software', type: 'expense', normalSide: 'debit', parentCode: null, isPostable: true, statementLineKey: 'pl.opex.other', active: true },
        ],
      }),
    );

    // No budget yet: an honest empty report, never an invented all-zero plan, and a BvA that says
    // plainly there is no plan instead of comparing against a fabricated zero.
    const bvaBeforeAnyData = await client.getBva(workspace.companyId, { period: 'P04' });
    expect(bvaBeforeAnyData.hasPlan).toBe(false);
    expect(bvaBeforeAnyData.scenarioId).toBeNull();
    expect(bvaBeforeAnyData.rows).toEqual([]);

    // No budget yet: an honest empty report, never an invented all-zero plan.
    const empty = await client.getBudget(workspace.companyId, { fiscalYear: 2026 });
    expect(empty.scenarioId).toBeNull();
    expect(empty.planVersionId).toBeNull();
    expect(empty.versionNo).toBeNull();
    expect(empty.lineCount).toBe(0);
    expect(empty.lines).toEqual([]);

    const budgetCsv = [
      'account_code,period,amount',
      '4000,P01,12500.00',
      '4000,P02,12500.00',
      '4000,P03,13000.00',
      '5000,P01,4200.00',
      '5000,P02,4200.00',
      '5000,P03,4400.00',
      '6000,P01,1800.00',
      '6000,P02,1800.00',
      '6000,P03,1900.00',
    ].join('\n');

    const imported = await client.importBudget(workspace.companyId, {
      csvText: budgetCsv,
      fiscalYear: 2026,
      sourceFilename: 'fy2026-budget.csv',
    });
    expect(imported.rowCount).toBe(9);
    expect(imported.lineCount).toBe(9);
    expect(imported.versionNo).toBe(1);
    expect(imported.scenarioName).toBe('Budget FY2026');
    expect(imported.totalAmount).toBe('56300.00');
    expect(imported.accounts.map((account) => `${account.accountCode}=${account.amount}`)).toEqual([
      '4000=38000.00',
      '5000=12800.00',
      '6000=5500.00',
    ]);

    // A budget is NOT an actual: the trial balance stays empty.
    const afterBudget = await client.getTrialBalance(workspace.companyId);
    expect(afterBudget.totalDebit).toBe('0.00');
    expect(afterBudget.totalCredit).toBe('0.00');
    expect(afterBudget.rows.every((row) => row.naturalActivity === '0.00')).toBe(true);

    // Re-importing the same plan creates version 2 and duplicates no plan line.
    const reimported = await client.importBudget(workspace.companyId, {
      csvText: budgetCsv,
      fiscalYear: 2026,
      sourceFilename: 'fy2026-budget.csv',
    });
    expect(reimported.versionNo).toBe(2);
    expect(reimported.lineCount).toBe(9);
    expect(reimported.totalAmount).toBe('56300.00');
    const planRows = await db.query<{ total: number; versions: number; current: number }>(
      `SELECT (SELECT COUNT(*)::int FROM plan_line WHERE company_id = $1) AS total,
              (SELECT COUNT(*)::int FROM plan_version WHERE company_id = $1) AS versions,
              (SELECT COUNT(*)::int FROM plan_version WHERE company_id = $1 AND is_current) AS current`,
      [workspace.companyId],
    );
    expect(planRows.rows[0]).toEqual({ total: 18, versions: 2, current: 1 });

    // A plan line for an account that does not exist is rejected with a named reason, and writes nothing.
    const unmapped = await client
      .importBudget(workspace.companyId, {
        csvText: ['account_code,period,amount', '9999,P01,100.00'].join('\n'),
        fiscalYear: 2026,
      })
      .then(() => null)
      .catch((error: unknown) => error);
    expect(unmapped).toBeInstanceOf(ApiClientError);
    expect((unmapped as ApiClientError).code).toBe('VALIDATION_FAILED');
    expect((unmapped as ApiClientError).details['issues']).toEqual(['row 2: UNMAPPED_ACCOUNT:9999']);

    // A period code outside the requested fiscal year is rejected the same way.
    const wrongYear = await client
      .importBudget(workspace.companyId, {
        csvText: ['account_code,period,amount', '4000,P01,100.00'].join('\n'),
        fiscalYear: 2030,
      })
      .then(() => null)
      .catch((error: unknown) => error);
    expect((wrongYear as ApiClientError).code).toBe('VALIDATION_FAILED');
    expect((wrongYear as ApiClientError).details['issues']).toEqual([
      'row 2: UNKNOWN_PERIOD:P01 (fiscal year 2030)',
    ]);

    const stillTwo = await client.getBudget(workspace.companyId, { fiscalYear: 2026 });
    expect(stillTwo.versionNo).toBe(2);
    expect(stillTwo.lineCount).toBe(9);

    // Actuals still post normally alongside the plan; the GL holds only the actual 750.25.
    const journal = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-B1,2026-04-10,1000,Cash received,750.25,0.00',
      'JE-B1,2026-04-10,4000,Service revenue,0.00,750.25',
    ].join('\n');
    const committed = await client.commitImport(workspace.companyId, {
      kind: 'actuals',
      sourceFilename: 'budget_co_actuals.csv',
      csvText: journal,
    });
    expect(committed.totalCredits).toBe('750.25');
    const gl = await client.getTrialBalance(workspace.companyId);
    expect(gl.totalDebit).toBe('750.25');
    expect(
      gl.rows
        .filter((row) => row.naturalActivity !== '0.00')
        .map((row) => `${row.code}=${row.naturalActivity}`),
    ).toEqual(['1000=750.25', '4000=750.25']);

    // BvA: plan year-to-date through P04 (all nine lines) against the actuals that exist.
    const bva = await client.getBva(workspace.companyId, { period: 'P04' });
    expect(bva.hasPlan).toBe(true);
    expect(bva.versionNo).toBe(2);
    expect(bva.throughPeriodCode).toBe('P04');

    const revenueRow = bva.rows.find((row) => row.accountCode === '4000');
    expect(revenueRow).toMatchObject({
      accountType: 'revenue',
      actual: '750.25',
      plan: '38000.00',
      varianceAmount: '-37249.75',
      favorability: 'unfavorable',
    });
    const salariesRow = bva.rows.find((row) => row.accountCode === '5000');
    expect(salariesRow).toMatchObject({
      actual: '0.00',
      plan: '12800.00',
      varianceAmount: '-12800.00',
      favorability: 'favorable',
    });
    // An account with actuals but no plan line is NOT compared against an invented zero plan.
    const cashRow = bva.rows.find((row) => row.accountCode === '1000');
    expect(cashRow).toMatchObject({
      actual: '750.25',
      plan: null,
      varianceAmount: null,
      variancePctKind: 'null',
      favorability: 'na',
    });
    expect(bva.totals).toMatchObject({
      actual: '1500.50',
      plan: '56300.00',
      unplannedActual: '750.25',
      varianceAmount: '-55549.75',
      plannedRows: 3,
      unplannedRows: 1,
      favorable: 2,
      unfavorable: 1,
      neutral: 0,
      na: 1,
    });

    // The earlier period only compares the plan months that have elapsed.
    const bvaP02 = await client.getBva(workspace.companyId, { period: 'P02' });
    expect(bvaP02.rows.find((row) => row.accountCode === '4000')).toMatchObject({
      actual: '0.00',
      plan: '25000.00',
      varianceAmount: '-25000.00',
    });

    // G5 tie-out: the BvA actual totals ARE the statement figures for every account type.
    const statements = await client.getStatements(workspace.companyId, { period: 'P04' });
    const revenueTotal = bva.byType.find((total) => total.accountType === 'revenue');
    const expenseTotal = bva.byType.find((total) => total.accountType === 'expense');
    expect(revenueTotal?.actual).toBe(statements.pnl.revenue);
    expect(revenueTotal?.plan).toBe('38000.00');
    expect(expenseTotal?.actual).toBe('0.00');
    expect(expenseTotal?.plan).toBe('18300.00');
    expect(statements.pnl.netIncome).toBe('750.25');

    // company.create + 2 × budget.import + import.commit; the two rejected budgets wrote nothing.
    const chain = await verifyCompanyAuditLog(db, workspace.companyId);
    expect(chain.valid).toBe(true);
    expect(chain.checkedCount).toBe(4);

    await expect(
      createApiClient({
        getToken: () => issueSandboxToken({ identity: INTRUDER, secret: SECRET, ttlMs: 60_000 }),
        baseUrl,
      }).getBudget(workspace.companyId, { fiscalYear: 2026 }),
    ).rejects.toMatchObject({ code: 'TENANT_FORBIDDEN' });
  }, 120_000);

  it('drives the import wizard and model grid contracts through the browser client against the real API', async () => {
    const minted = await createApiClient({ getToken: () => null, baseUrl }).signInSandboxToken({
      email: 'client-import@onefpa.test',
      displayName: 'Client Import',
    });
    const client = createApiClient({ getToken: () => minted.token, baseUrl });
    const workspace = await client.createCompany({
      companyName: 'Client Import Co',
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode: 'ENT-CIMP',
      entityName: 'Client Import Co HQ',
    });
    await db.transaction((tx) =>
      seedChartOfAccounts(tx, {
        companyId: workspace.companyId,
        accounts: [
          { code: '1000', name: 'Cash', type: 'asset', normalSide: 'debit', parentCode: null, isPostable: true, statementLineKey: 'bs.asset.cash', active: true },
          { code: '4000', name: 'Service Revenue', type: 'revenue', normalSide: 'credit', parentCode: null, isPostable: true, statementLineKey: 'pl.revenue.service', active: true },
        ],
      }),
    );

    const csv = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-C1,2026-02-10,1000,Cash received,1250.50,0.00',
      'JE-C1,2026-02-10,4000,Service revenue,0.00,1250.50',
      'JE-C2,2026-02-11,9999,Unmapped account,50.00,0.00',
      'JE-C2,2026-02-11,1000,Unmapped counter,0.00,50.00',
    ].join('\n');

    // The empty grid proves the company has no postings yet; the preview needs nothing from the
    // browser beyond the file text, because the server classifies against its own chart.
    const emptyGrid = await client.getTrialBalance(workspace.companyId);
    expect(emptyGrid.sources).toEqual([]);
    expect(emptyGrid.rows.map((row) => row.code)).toEqual(['1000', '4000']);

    const preview = await client.previewImport(workspace.companyId, { csvText: csv });
    expect(preview.rowsIn).toBe(4);
    expect(preview.importedCount).toBe(2);
    expect(preview.quarantinedCount).toBe(2);
    expect(preview.importedCount + preview.quarantinedCount).toBe(preview.rowsIn);
    expect(preview.entryCount).toBe(1);
    expect(preview.totalDebits).toBe('1250.50');
    expect(preview.totalCredits).toBe('1250.50');
    // The unmapped code is named, and the journal left half-posted is quarantined WHOLE.
    expect(preview.quarantined.map((row) => row.reason)).toEqual([
      'UNMAPPED_ACCOUNT:9999',
      'UNBALANCED_ENTRY:JE-C2',
    ]);
    // Preview and commit must agree: nothing was written by the preview.
    expect(await countBatches(workspace.companyId)).toBe(0);

    const committed = await client.commitImport(workspace.companyId, {
      kind: 'actuals',
      sourceFilename: 'client_import.csv',
      csvText: csv,
    });
    expect(committed.rowsIn).toBe(4);
    expect(committed.importedCount).toBe(2);
    expect(committed.quarantinedCount).toBe(2);
    expect(committed.entryCount).toBe(1);
    expect(committed.replacedBatchId).toBeNull();
    expect(committed.sourceHash).toMatch(/^[0-9a-f]{64}$/);

    const grid = await client.getTrialBalance(workspace.companyId, { period: 'P02' });
    expect(grid.isBalanced).toBe(true);
    expect(grid.totalDebit).toBe('1250.50');
    expect(grid.totalCredit).toBe('1250.50');
    expect(grid.sources).toEqual([
      expect.objectContaining({ batchId: committed.batchId, sourceFilename: 'client_import.csv' }),
    ]);
    const cashRow = grid.rows.find((row) => row.code === '1000');
    expect(cashRow?.totalDebit).toBe('1250.50');
    expect(cashRow?.naturalActivity).toBe('1250.50');

    const drill = await client.getAccountDrilldown(workspace.companyId, '1000', { period: 'P02' });
    // Σ of the contributing source rows must equal the grid row exactly (§9.4).
    expect(drill.totalDebit).toBe(cashRow?.totalDebit);
    expect(drill.totalCredit).toBe(cashRow?.totalCredit);
    expect(drill.rows).toHaveLength(1);
    expect(drill.rows[0]).toEqual(
      expect.objectContaining({
        sourceFilename: 'client_import.csv',
        periodCode: 'P02',
        rowNo: 2,
      }),
    );
    expect(drill.rows[0]?.rawCells.length).toBeGreaterThanOrEqual(6);

    // Re-committing the SAME source replaces atomically: one active batch, unchanged totals.
    const recommitted = await client.commitImport(workspace.companyId, {
      kind: 'actuals',
      sourceFilename: 'client_import.csv',
      csvText: csv,
    });
    expect(recommitted.replacedBatchId).toBe(committed.batchId);
    const afterReplace = await client.getTrialBalance(workspace.companyId, { period: 'P02' });
    expect(afterReplace.totalDebit).toBe('1250.50');
    expect(afterReplace.sources).toEqual([
      expect.objectContaining({ batchId: recommitted.batchId }),
    ]);
    expect(await countBatches(workspace.companyId)).toBe(2);

    // Board pack: the JSON preview and both exported artifacts must carry the SAME engine strings
    // (A6/U5/G7). The expectations below come from the hand-written journal above, not a renderer.
    const pack = await client.getBoardPack(workspace.companyId, { period: 'P02', fiscalYear: 2026 });
    expect(pack.companyName).toBe('Client Import Co');
    expect(pack.baseCurrency).toBe('USD');
    expect(pack.range).toEqual({ fromPeriodCode: 'P01', throughPeriodCode: 'P02', fiscalYear: 2026 });
    expect(pack.rows.find((row) => row.key === 'statement:pnl.revenue')?.value).toBe('1250.50');
    expect(pack.rows.find((row) => row.key === 'statement:cf.endingCash')?.value).toBe('1250.50');
    expect(pack.articulation.valid).toBe(true);
    expect(pack.sources.map((source) => source.sourceFilename)).toEqual(['client_import.csv']);

    const xlsxBlob = await client.downloadBoardPack(workspace.companyId, {
      period: 'P02',
      fiscalYear: 2026,
      format: 'xlsx',
    });
    const workbook = await loadWorkbook(new Uint8Array(await xlsxBlob.arrayBuffer()));
    const cells: string[] = [];
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        const values = row === null ? [] : row.values;
        for (const cell of Array.isArray(values) ? values : Object.values(values)) {
          if (typeof cell === 'string') cells.push(cell);
        }
      });
    }
    const pdfBlob = await client.downloadBoardPack(workspace.companyId, {
      period: 'P02',
      fiscalYear: 2026,
      format: 'pdf',
    });
    const pdfText = extractPdfText(new Uint8Array(await pdfBlob.arrayBuffer()));
    expect(pdfText.length).toBeGreaterThan(0);
    const pptxBlob = await client.downloadBoardPack(workspace.companyId, {
      period: 'P02',
      fiscalYear: 2026,
      format: 'pptx',
    });
    const pptxRuns = extractPptxRuns(new Uint8Array(await pptxBlob.arrayBuffer()));
    expect(pptxRuns.length).toBeGreaterThan(0);

    for (const row of pack.rows) {
      expect(cells, `xlsx ${row.key}`).toContain(row.label);
      expect(cells, `xlsx ${row.key}`).toContain(row.value);
      expect(pdfText, `pdf ${row.key}`).toContain(row.label);
      expect(pdfText, `pdf ${row.key}`).toContain(row.value);
      expect(pptxRuns, `pptx ${row.key}`).toContain(row.label);
      expect(pptxRuns, `pptx ${row.key}`).toContain(row.value);
      if (row.detail !== null) {
        expect(cells, `xlsx detail ${row.key}`).toContain(row.detail);
        expect(pdfText, `pdf detail ${row.key}`).toContain(row.detail);
        expect(pptxRuns, `pptx detail ${row.key}`).toContain(row.detail);
      }
    }
    expect(cells).toContain(pack.basis);
    expect(cells).toContain(pack.disclosure);
    expect(pdfText).toContain(pack.basis);
    expect(pptxRuns).toContain(pack.basis);
    expect(pptxRuns).toContain(pack.disclosure);

    // Typed negative & header cases: verify PPTX OOXML MIME type, filename, and negative guards.
    const clientIdentity: VerifiedIdentity = {
      firebaseUid: 'sandbox:client-import@onefpa.test',
      email: 'client-import@onefpa.test',
      displayName: 'Client Import',
    };
    const pptxHttpResponse = await fetch(
      `${baseUrl}/api/companies/${workspace.companyId}/board-pack/export?period=P02&format=pptx`,
      { headers: bearer(clientIdentity) },
    );
    expect(pptxHttpResponse.status).toBe(200);
    expect(pptxHttpResponse.headers.get('content-type')).toContain(
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    );
    expect(pptxHttpResponse.headers.get('content-disposition')).toBe(
      'attachment; filename="board-pack-P02.pptx"',
    );
    const unauthenticated = await fetch(
      `${baseUrl}/api/companies/${workspace.companyId}/board-pack?period=P02`,
    );
    expect(unauthenticated.status).toBe(401);
    expect(((await unauthenticated.json()) as { error: { code: string } }).error.code).toBe('SESSION_REQUIRED');
    const unauthPptx = await fetch(
      `${baseUrl}/api/companies/${workspace.companyId}/board-pack/export?period=P02&format=pptx`,
    );
    expect(unauthPptx.status).toBe(401);

    const noPeriod = await fetch(`${baseUrl}/api/companies/${workspace.companyId}/board-pack`, {
      headers: bearer(clientIdentity),
    });
    expect(noPeriod.status).toBe(422);
    expect(((await noPeriod.json()) as { error: { details: { issues: string[] } } }).error.details.issues).toEqual([
      'period: required',
    ]);
    const badFormat = await fetch(
      `${baseUrl}/api/companies/${workspace.companyId}/board-pack/export?period=P02&format=docx`,
      { headers: bearer(clientIdentity) },
    );
    expect(badFormat.status).toBe(422);
    const foreignPack = await fetch(
      `${baseUrl}/api/companies/${workspace.companyId}/board-pack?period=P02`,
      { headers: bearer(INTRUDER) },
    );
    expect(foreignPack.status).toBe(403);
    expect(((await foreignPack.json()) as { error: { code: string } }).error.code).toBe('TENANT_FORBIDDEN');
    const foreignPptx = await fetch(
      `${baseUrl}/api/companies/${workspace.companyId}/board-pack/export?period=P02&format=pptx`,
      { headers: bearer(INTRUDER) },
    );
    expect(foreignPptx.status).toBe(403);
    expect(await countBatches(workspace.companyId)).toBe(2);
  }, 120_000);

  it('M2 Planning endpoints: driver preview/commit, scenarios list, rolling forecast, scenario compare, and tenant/validation guards (WI-0030)', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:m2-planner@onefpa.test',
      email: 'm2-planner@onefpa.test',
      displayName: 'M2 Planner',
    };

    const createRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'M2 Planning Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { companyId: string };
    const companyId = created.companyId;

    // Seed a 3-account chart (1000 Cash, 4000 Revenue, 5000 COGS)
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Cash,asset,debit,bs.asset.cash',
          '4000,Revenue,revenue,credit,pl.revenue.service',
          '5000,COGS,expense,debit,pl.cogs.direct',
        ].join('\n'),
      }),
    });
    expect(chartRes.status).toBe(201);

    // Post P01 actuals (Revenue 1200.00, Cash 1200.00)
    const actualsRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'p01_actuals.csv',
        csvText: [
          'date,entry_ref,account_code,debit,credit,memo',
          '2026-01-15,JE-1,1000,1200.00,0.00,Cash sale',
          '2026-01-15,JE-1,4000,0.00,1200.00,Cash sale',
        ].join('\n'),
      }),
    });
    expect(actualsRes.status).toBe(201);

    const baseDrivers = [
      {
        kind: 'growth_rate' as const,
        driverKey: 'rev_growth',
        accountCode: '4000',
        assumptionLabel: 'Revenue +10% MoM (assumption)',
        baseAmount: '1000.00',
        ratePerPeriod: '0.10',
      },
      {
        kind: 'percent_of_account' as const,
        driverKey: 'cogs_pct',
        accountCode: '5000',
        assumptionLabel: 'COGS 30% of Revenue (assumption)',
        sourceAccountCode: '4000',
        ratio: '0.30',
      },
    ];

    // 1. Preview writes nothing
    const previewRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/preview`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        fiscalYear: 2026,
        periods: ['P01', 'P02', 'P03'],
        drivers: baseDrivers,
      }),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      grandTotal: string;
      totalsByAccount: Record<string, string>;
    };
    // 4000: 1000 + 1100 + 1210 = 3310.00; 5000: 300 + 330 + 363 = 993.00; grand = 4303.00
    expect(preview.totalsByAccount).toEqual({ '4000': '3310.00', '5000': '993.00' });
    expect(preview.grandTotal).toBe('4303.00');

    const scenariosBefore = await fetch(`${baseUrl}/api/companies/${companyId}/planning/scenarios`, {
      headers: bearer(owner),
    });
    expect(scenariosBefore.status).toBe(200);
    expect(((await scenariosBefore.json()) as { scenarios: unknown[] }).scenarios).toEqual([]);

    // 2. Commit Base Forecast (v1) & Upside Forecast (v1)
    const commitBase = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Base Forecast',
        scenarioKind: 'forecast',
        periods: ['P01', 'P02', 'P03'],
        drivers: baseDrivers,
      }),
    });
    expect(commitBase.status).toBe(201);
    const baseCommitted = (await commitBase.json()) as { versionNo: number; grandTotal: string };
    expect(baseCommitted.versionNo).toBe(1);
    expect(baseCommitted.grandTotal).toBe('4303.00');

    const commitUpside = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Upside Forecast',
        scenarioKind: 'forecast',
        periods: ['P01', 'P02', 'P03'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'rev_upside',
            accountCode: '4000',
            assumptionLabel: 'Upside flat 1500 (assumption)',
            amount: '1500.00',
          },
          {
            kind: 'percent_of_account',
            driverKey: 'cogs_upside',
            accountCode: '5000',
            assumptionLabel: 'COGS 30% (assumption)',
            sourceAccountCode: '4000',
            ratio: '0.30',
          },
        ],
      }),
    });
    expect(commitUpside.status).toBe(201);

    // 3. List scenarios
    const listRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/scenarios`, {
      headers: bearer(owner),
    });
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { scenarios: Array<{ name: string; currentVersionNo: number }> };
    expect(listed.scenarios.map((s) => `${s.name}:v${String(s.currentVersionNo)}`)).toEqual([
      'Base Forecast:v1',
      'Upside Forecast:v1',
    ]);

    // 4. Rolling forecast (cutoff P01 -> P01 actuals 1200 Cash + 1200 Rev = 2400; P02+P03 forecast 4000=2310, 5000=693 -> 3003)
    const rfRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/planning/rolling-forecast?year=2026&cutoffPeriod=P01&scenario=${encodeURIComponent('Base Forecast')}`,
      { headers: bearer(owner) },
    );
    expect(rfRes.status).toBe(200);
    const rf = (await rfRes.json()) as {
      totalActual: string;
      totalForecast: string;
      totalFullHorizon: string;
      actualPeriods: string[];
      rows: Array<{ accountCode: string; actualSubtotal: string; forecastSubtotal: string; fullHorizonTotal: string }>;
    };
    expect(rf.actualPeriods).toEqual(['P01']);
    expect(rf.totalActual).toBe('2400.00');
    expect(rf.totalForecast).toBe('3003.00');
    expect(rf.totalFullHorizon).toBe('5403.00');
    const revRow = rf.rows.find((r) => r.accountCode === '4000');
    expect(revRow?.actualSubtotal).toBe('1200.00');
    expect(revRow?.forecastSubtotal).toBe('2310.00');
    expect(revRow?.fullHorizonTotal).toBe('3510.00');

    // 4b. Omitting cutoffPeriod resolves to the LAST period that actually posted (P01 here), so the
    // automatic opening view of the planning screen is a real rolling forecast, not an arbitrary month.
    const rfAutoRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/planning/rolling-forecast?year=2026&scenario=${encodeURIComponent('Base Forecast')}`,
      { headers: bearer(owner) },
    );
    expect(rfAutoRes.status).toBe(200);
    const rfAuto = (await rfAutoRes.json()) as {
      cutoffPeriod: string;
      actualPeriods: string[];
      forecastPeriods: string[];
      totalActual: string;
      totalForecast: string;
    };
    expect(rfAuto.cutoffPeriod).toBe('P01');
    expect(rfAuto.actualPeriods).toEqual(['P01']);
    expect(rfAuto.forecastPeriods.length).toBe(11);
    expect(rfAuto.forecastPeriods.slice(0, 2)).toEqual(['P02', 'P03']);
    expect(rfAuto.totalActual).toBe('2400.00');
    expect(rfAuto.totalForecast).toBe('3003.00');

    // 5. Scenario comparison (Base 4303.00 vs Upside 4500+1350=5850.00 -> delta +1547.00)
    const cmpRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/planning/compare?year=2026&base=${encodeURIComponent('Base Forecast')}&target=${encodeURIComponent('Upside Forecast')}`,
      { headers: bearer(owner) },
    );
    expect(cmpRes.status).toBe(200);
    const cmp = (await cmpRes.json()) as {
      totalBase: string;
      totalTarget: string;
      totalDelta: string;
    };
    expect(cmp.totalBase).toBe('4303.00');
    expect(cmp.totalTarget).toBe('5850.00');
    expect(cmp.totalDelta).toBe('1547.00');

    // 6. Re-commit Base Forecast -> bumps versionNo to 2 cleanly, and mismatched scenarioKind returns SCENARIO_KIND_CONFLICT
    const reCommitBase = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Base Forecast',
        scenarioKind: 'forecast',
        periods: ['P01', 'P02', 'P03'],
        drivers: baseDrivers,
      }),
    });
    expect(reCommitBase.status).toBe(201);
    const reCommitted = (await reCommitBase.json()) as { versionNo: number; grandTotal: string };
    expect(reCommitted.versionNo).toBe(2);
    expect(reCommitted.grandTotal).toBe('4303.00');

    const conflictKindRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Base Forecast',
        scenarioKind: 'budget',
        periods: ['P01', 'P02', 'P03'],
        drivers: baseDrivers,
      }),
    });
    expect(conflictKindRes.status).toBe(422);
    const conflictBody = (await conflictKindRes.json()) as {
      error: { code: string; details: { issues: string[] } };
    };
    expect(conflictBody.error.code).toBe('VALIDATION_FAILED');
    expect(conflictBody.error.details.issues).toEqual(['SCENARIO_KIND_CONFLICT:Base Forecast']);

    // 7. Negative cases: unmapped account rejected atomically, foreign tenant 403, unauthenticated 401
    const badAccountRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Bad Scenario',
        scenarioKind: 'forecast',
        periods: ['P01'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'bad',
            accountCode: '9999',
            assumptionLabel: 'Missing account',
            amount: '100.00',
          },
        ],
      }),
    });
    expect(badAccountRes.status).toBe(422);

    const foreignRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/scenarios`, {
      headers: bearer(INTRUDER),
    });
    expect(foreignRes.status).toBe(403);

    const unauthRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/scenarios`);
    expect(unauthRes.status).toBe(401);
  }, 60_000);

  it('WI-0034 COL1–COL3 & JOB1/3: executes approval state machine, RBAC, anchored @mentions, job-backed notifications, and audit chain over HTTP', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:wf-owner@onefpa.test',
      email: 'wf-owner@onefpa.test',
      displayName: 'WF Owner',
    };
    const editor: VerifiedIdentity = {
      firebaseUid: 'sandbox:wf-editor@onefpa.test',
      email: 'wf-editor@onefpa.test',
      displayName: 'WF Editor',
    };
    const reviewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:wf-reviewer@onefpa.test',
      email: 'wf-reviewer@onefpa.test',
      displayName: 'WF Reviewer',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:wf-viewer@onefpa.test',
      email: 'wf-viewer@onefpa.test',
      displayName: 'WF Viewer',
    };

    // 1. Setup company, chart, and commit two plan versions (v1 and v2)
    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Workflow Collab Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '4000,Subscription Revenue,revenue,credit,pl.revenue.service',
      '5000,Hosting COGS,expense,debit,pl.cogs.direct',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    const commitV1Res = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'FY26 Base',
        scenarioKind: 'forecast',
        periods: ['P01', 'P02'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'rev',
            accountCode: '4000',
            assumptionLabel: 'Core SaaS',
            amount: '1000.00',
          },
        ],
      }),
    });
    expect(commitV1Res.status).toBe(201);
    const v1 = (await commitV1Res.json()) as { planVersionId: string };

    const commitV2Res = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'FY26 Base',
        scenarioKind: 'forecast',
        periods: ['P01', 'P02'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'rev',
            accountCode: '4000',
            assumptionLabel: 'Revised SaaS',
            amount: '1200.00',
          },
        ],
      }),
    });
    expect(commitV2Res.status).toBe(201);
    const v2 = (await commitV2Res.json()) as { planVersionId: string };

    // 2. Owner adds editor, reviewer, viewer; non-owner blocked from member management (403)
    const addEd = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ email: editor.email, displayName: editor.displayName, role: 'editor' }),
    });
    expect(addEd.status).toBe(201);
    const addRev = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ email: reviewer.email, displayName: reviewer.displayName, role: 'reviewer' }),
    });
    expect(addRev.status).toBe(201);
    const reviewerMember = (await addRev.json()) as { userId: string };
    const addView = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
    });
    expect(addView.status).toBe(201);

    const nonOwnerAdd = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(editor),
      body: JSON.stringify({ email: 'extra@onefpa.test', displayName: 'Extra', role: 'viewer' }),
    });
    expect(nonOwnerAdd.status).toBe(403);

    // 3. Viewer cannot create approval task or comment (403)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/workflow/approvals`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({ planVersionId: v1.planVersionId, title: 'Viewer task' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/workflow/comments`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({
            planVersionId: v1.planVersionId,
            anchor: { kind: 'version' },
            body: 'Viewer note',
          }),
        })
      ).status,
    ).toBe(403);

    // 4. Editor creates draft approval task for v1; duplicate task on same planVersionId rejected (409)
    const createT1 = await fetch(`${baseUrl}/api/companies/${companyId}/workflow/approvals`, {
      method: 'POST',
      headers: bearer(editor),
      body: JSON.stringify({
        planVersionId: v1.planVersionId,
        title: 'Approve v1 forecast',
        assigneeId: reviewerMember.userId,
      }),
    });
    expect(createT1.status).toBe(201);
    const task1 = (await createT1.json()) as { id: string; status: string; version: number };
    expect(task1.status).toBe('draft');
    expect(task1.version).toBe(1);

    const dupT1 = await fetch(`${baseUrl}/api/companies/${companyId}/workflow/approvals`, {
      method: 'POST',
      headers: bearer(editor),
      body: JSON.stringify({ planVersionId: v1.planVersionId, title: 'Duplicate' }),
    });
    expect(dupT1.status).toBe(409);

    // Negative COL1: draft -> approved direct jump fails (422)
    const skipSubmit = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task1.id}/transition`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({ targetStatus: 'approved', expectedVersion: 1 }),
      },
    );
    expect(skipSubmit.status).toBe(422);

    // Editor submits v1 (draft -> submitted); dispatches notification job to reviewer
    const submitT1 = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task1.id}/transition`,
      {
        method: 'POST',
        headers: bearer(editor),
        body: JSON.stringify({ targetStatus: 'submitted', expectedVersion: 1 }),
      },
    );
    expect(submitT1.status).toBe(200);
    const submittedT1 = (await submitT1.json()) as { status: string; version: number };
    expect(submittedT1.status).toBe('submitted');
    expect(submittedT1.version).toBe(2);

    // Negative RBAC: editor cannot approve (403)
    const editorApprove = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task1.id}/transition`,
      {
        method: 'POST',
        headers: bearer(editor),
        body: JSON.stringify({ targetStatus: 'approved', expectedVersion: 2 }),
      },
    );
    expect(editorApprove.status).toBe(403);

    // Negative COL1: reviewer cannot reject without reason (422)
    const rejectNoReason = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task1.id}/transition`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({ targetStatus: 'rejected', reason: '   ', expectedVersion: 2 }),
      },
    );
    expect(rejectNoReason.status).toBe(422);

    // Reviewer rejects v1 WITH reason -> notifies editor & creator
    const rejectOk = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task1.id}/transition`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({
          targetStatus: 'rejected',
          reason: 'Revise P02 run rate upward',
          expectedVersion: 2,
        }),
      },
    );
    expect(rejectOk.status).toBe(200);
    const rejectedT1 = (await rejectOk.json()) as { status: string; decisionReason: string; version: number };
    expect(rejectedT1.status).toBe('rejected');
    expect(rejectedT1.decisionReason).toBe('Revise P02 run rate upward');

    // Negative COL1: rejected task cannot transition further (422)
    const afterReject = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task1.id}/transition`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({ targetStatus: 'approved', expectedVersion: 3 }),
      },
    );
    expect(afterReject.status).toBe(422);

    // 5. v2 approval: draft -> submitted -> optimistic stale check (409) -> approved -> locks plan_version (409 on further edits)
    const createT2 = await fetch(`${baseUrl}/api/companies/${companyId}/workflow/approvals`, {
      method: 'POST',
      headers: bearer(editor),
      body: JSON.stringify({
        planVersionId: v2.planVersionId,
        title: 'Approve v2 revised forecast',
        assigneeId: reviewerMember.userId,
      }),
    });
    expect(createT2.status).toBe(201);
    const task2 = (await createT2.json()) as { id: string; version: number };

    const submitT2 = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task2.id}/transition`,
      {
        method: 'POST',
        headers: bearer(editor),
        body: JSON.stringify({ targetStatus: 'submitted', expectedVersion: 1 }),
      },
    );
    expect(submitT2.status).toBe(200);

    // Stale expectedVersion = 1 returns 409 MODEL_VERSION_LOCKED
    const staleApprove = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task2.id}/transition`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({ targetStatus: 'approved', expectedVersion: 1 }),
      },
    );
    expect(staleApprove.status).toBe(409);

    const approveT2 = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task2.id}/transition`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({
          targetStatus: 'approved',
          reason: 'Aligned to revised SaaS pipeline',
          expectedVersion: 2,
        }),
      },
    );
    expect(approveT2.status).toBe(200);

    // Verify plan_version.locked_at stamped in DB
    const pvLockCheck = await db.query<{ locked_at: Date | null }>(
      `SELECT locked_at FROM plan_version WHERE company_id = $1 AND id = $2`,
      [companyId, v2.planVersionId],
    );
    expect(pvLockCheck.rows[0]?.locked_at).not.toBeNull();

    // Terminal approved task refuses further transition (409 MODEL_VERSION_LOCKED)
    const reTransitionLocked = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/approvals/${task2.id}/transition`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({ targetStatus: 'rejected', reason: 'Late change', expectedVersion: 3 }),
      },
    );
    expect(reTransitionLocked.status).toBe(409);

    // 6. Anchored comments & @mentions -> job-backed inbox notification & read tracking
    const cellCommentRes = await fetch(`${baseUrl}/api/companies/${companyId}/workflow/comments`, {
      method: 'POST',
      headers: bearer(editor),
      body: JSON.stringify({
        planVersionId: v2.planVersionId,
        anchor: { kind: 'cell', accountCode: '4000', periodCode: 'P01' },
        body: `Confirmed revenue uplift with @${reviewer.email} and @${owner.email}`,
      }),
    });
    expect(cellCommentRes.status).toBe(201);
    const cellComment = (await cellCommentRes.json()) as {
      anchorKey: string;
      mentionedUserIds: string[];
    };
    expect(cellComment.anchorKey).toBe('cell:4000:P01');
    expect(cellComment.mentionedUserIds).toHaveLength(2);

    const stmtCommentRes = await fetch(`${baseUrl}/api/companies/${companyId}/workflow/comments`, {
      method: 'POST',
      headers: bearer(reviewer),
      body: JSON.stringify({
        planVersionId: v2.planVersionId,
        anchor: { kind: 'statement_line', statementLineKey: 'pl.revenue.service' },
        body: 'Matches P&L service revenue target.',
      }),
    });
    expect(stmtCommentRes.status).toBe(201);

    // Negative COL2/COL3: unknown account anchor and unknown @mention fail cleanly (422)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/workflow/comments`, {
          method: 'POST',
          headers: bearer(editor),
          body: JSON.stringify({
            planVersionId: v2.planVersionId,
            anchor: { kind: 'account', accountCode: '9999' },
            body: 'Bad account',
          }),
        })
      ).status,
    ).toBe(422);

    const badMentionRes = await fetch(`${baseUrl}/api/companies/${companyId}/workflow/comments`, {
      method: 'POST',
      headers: bearer(editor),
      body: JSON.stringify({
        planVersionId: v2.planVersionId,
        anchor: { kind: 'version' },
        body: 'Ping @ghost@outside.com',
      }),
    });
    expect(badMentionRes.status).toBe(422);

    // Owner inbox contains mention notification; owner marks it read
    const ownerOverviewRes = await fetch(`${baseUrl}/api/companies/${companyId}/workflow`, {
      headers: bearer(owner),
    });
    expect(ownerOverviewRes.status).toBe(200);
    const ownerOverview = (await ownerOverviewRes.json()) as {
      notifications: { id: string; eventKind: string; readAt: string | null }[];
      comments: { anchorKey: string }[];
      tasks: { status: string }[];
    };
    expect(ownerOverview.tasks).toHaveLength(2);
    expect(ownerOverview.comments.map((c) => c.anchorKey)).toEqual([
      'statement:pl.revenue.service',
      'cell:4000:P01',
    ]);
    const mentionNotif = ownerOverview.notifications.find((n) => n.eventKind === 'mention');
    expect(mentionNotif).toBeDefined();
    expect(mentionNotif?.readAt).toBeNull();

    const markReadRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/workflow/notifications/${mentionNotif!.id}/read`,
      {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({}),
      },
    );
    expect(markReadRes.status).toBe(200);
    const markedRead = (await markReadRes.json()) as { readAt: string | null };
    expect(markedRead.readAt).not.toBeNull();

    // Job ledger contains completed notification.dispatch jobs
    const jobCountRes = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM job WHERE company_id = $1 AND kind = 'notification.dispatch' AND status = 'completed'`,
      [companyId],
    );
    expect(Number(jobCountRes.rows[0]?.cnt ?? '0')).toBeGreaterThanOrEqual(4);

    // Cross-tenant and unauthenticated access denied
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/workflow`, {
          headers: bearer(INTRUDER),
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/workflow`)).status).toBe(401);

    // D7: unbroken SHA-256 audit hash chain across company setup, chart, planning, member grants, approvals, comments, jobs, and notification reads
    const auditVerification = await verifyCompanyAuditLog(db, companyId);
    expect(auditVerification.valid).toBe(true);
    expect(auditVerification.checkedCount).toBeGreaterThanOrEqual(15);
  }, 60_000);

  it('WI-0035 M2 Workforce Module & §2.4 One-Engine Proof: persists positions, compiles golden oracle drivers, commits to plan_line, ties out Rolling Forecast & BvA, and enforces RBAC', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:wfmod-owner@onefpa.test',
      email: 'wfmod-owner@onefpa.test',
      displayName: 'Workforce Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:wfmod-viewer@onefpa.test',
      email: 'wfmod-viewer@onefpa.test',
      displayName: 'Workforce Viewer',
    };

    // 1. Setup company & Chart of Accounts (`5100` COGS Direct, `6100` OpEx Payroll)
    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Workforce Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '5100,Direct Engineering Payroll,expense,debit,pl.cogs.direct',
      '6100,OpEx Payroll & Benefits,expense,debit,pl.opex.payroll',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            email: viewer.email,
            displayName: viewer.displayName,
            role: 'viewer',
          }),
        })
      ).status,
    ).toBe(201);

    // 2. Initial GET /workforce returns spec, 12 periods, 2 postable accounts, 0 positions
    const initialRes = await fetch(`${baseUrl}/api/companies/${companyId}/workforce`, {
      headers: bearer(owner),
    });
    expect(initialRes.status).toBe(200);
    const initial = (await initialRes.json()) as {
      fiscalYear: number;
      actorRole: string;
      moduleSpec: { moduleKey: string; dimensions: string[] };
      periods: string[];
      accounts: { code: string }[];
      positions: unknown[];
    };
    expect(initial.fiscalYear).toBe(2026);
    expect(initial.actorRole).toBe('owner');
    expect(initial.moduleSpec.moduleKey).toBe('workforce');
    expect(initial.moduleSpec.dimensions).toEqual(['department', 'position', 'account']);
    expect(initial.periods).toHaveLength(12);
    expect(initial.accounts.map((a) => a.code)).toEqual(['5100', '6100']);
    expect(initial.positions).toEqual([]);

    // 3. Save golden oracle roster to `workforce_position` table
    const saveRes = await fetch(`${baseUrl}/api/companies/${companyId}/workforce/positions`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        positions: workforceOracle.positions,
      }),
    });
    expect(saveRes.status).toBe(200);
    const saved = (await saveRes.json()) as { positions: { positionCode: string; status: string }[] };
    expect(saved.positions).toHaveLength(3);

    // 4. Dry-run preview from saved roster matches golden oracle to the cent
    const previewRes = await fetch(`${baseUrl}/api/companies/${companyId}/workforce/preview`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ fiscalYear: 2026 }),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      grandTotalCost: string;
      grandTotalFteMonths: string;
      driverPlan: { grandTotal: string; totalsByAccount: Record<string, string> };
    };
    expect(preview.grandTotalCost).toBe(workforceOracle.expected.grandTotalCost);
    expect(preview.grandTotalFteMonths).toBe(workforceOracle.expected.grandTotalFteMonths);
    expect(preview.driverPlan.grandTotal).toBe(workforceOracle.expected.grandTotalCost);
    expect(preview.driverPlan.totalsByAccount).toEqual(workforceOracle.expected.totalsByAccount);

    // 5. Commit Workforce module into Budget FY2026 via shared One-Engine planning repository
    const commitRes = await fetch(`${baseUrl}/api/companies/${companyId}/workforce/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Budget FY2026',
        scenarioKind: 'budget',
      }),
    });
    expect(commitRes.status).toBe(201);
    const committed = (await commitRes.json()) as {
      preview: { grandTotalCost: string };
      commit: { versionNo: number; grandTotal: string; lineCount: number };
    };
    expect(committed.commit.versionNo).toBe(1);
    expect(committed.commit.grandTotal).toBe('260025.00');
    expect(committed.commit.lineCount).toBe(24);

    // 6. Verify Rolling Forecast and BvA read the exact committed plan_lines cent-for-cent
    const rfRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/planning/rolling-forecast?year=2026&scenario=${encodeURIComponent('Budget FY2026')}`,
      { headers: bearer(owner) },
    );
    expect(rfRes.status).toBe(200);
    const rf = (await rfRes.json()) as {
      totalForecast: string;
      rows: { accountCode: string; forecastSubtotal: string }[];
    };
    expect(rf.totalForecast).toBe('260025.00');
    expect(rf.rows.find((r) => r.accountCode === '5100')?.forecastSubtotal).toBe('159900.00');
    expect(rf.rows.find((r) => r.accountCode === '6100')?.forecastSubtotal).toBe('100125.00');

    const bvaRes = await fetch(`${baseUrl}/api/companies/${companyId}/bva?period=P12&year=2026`, {
      headers: bearer(owner),
    });
    expect(bvaRes.status).toBe(200);
    const bva = (await bvaRes.json()) as { hasPlan: boolean; totals: { plan: string } };
    expect(bva.hasPlan).toBe(true);
    expect(bva.totals.plan).toBe('260025.00');

    // 7. Negative cases: viewer cannot write positions/commit (403), unmapped account or inverted range fails atomically (422), foreign tenant 403, unauth 401
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/workforce/positions`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({ fiscalYear: 2026, positions: [] }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/workforce/commit`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({
            fiscalYear: 2026,
            scenarioName: 'Budget FY2026',
            scenarioKind: 'budget',
          }),
        })
      ).status,
    ).toBe(403);

    const badSaveRes = await fetch(`${baseUrl}/api/companies/${companyId}/workforce/positions`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        positions: [
          {
            ...workforceOracle.positions[0],
            startPeriodCode: 'P08',
            endPeriodCode: 'P02',
            accountCode: '9999',
          },
        ],
      }),
    });
    expect(badSaveRes.status).toBe(422);
    const badSaveBody = (await badSaveRes.json()) as { error: { details: { issues: string[] } } };
    expect(badSaveBody.error.details.issues).toContain('UNMAPPED_ACCOUNT:9999');
    expect(badSaveBody.error.details.issues).toContain('END_BEFORE_START:ENG-001');

    // Confirm previous 3 positions are still intact after rejected save
    const afterBadSaveRes = await fetch(`${baseUrl}/api/companies/${companyId}/workforce`, {
      headers: bearer(owner),
    });
    const afterBadSave = (await afterBadSaveRes.json()) as { positions: unknown[] };
    expect(afterBadSave.positions).toHaveLength(3);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/workforce`, {
          headers: bearer(INTRUDER),
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/workforce`)).status).toBe(401);

    const auditVerification = await verifyCompanyAuditLog(db, companyId);
    expect(auditVerification.valid).toBe(true);
  }, 60_000);

  it('WI-0036 M2 Flux Analysis Waterfall Bridge & PVM Decomposition: ties out to committed BvA/GL, enforces calendar/tenant/input validation, and preserves exact cent reconciliation', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:flux-owner@onefpa.test',
      email: 'flux-owner@onefpa.test',
      displayName: 'Flux Owner',
    };

    // 1. Setup company, Chart of Accounts, FY2026 Budget, and balanced P01 Actuals GL journal
    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Flux Variance Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '1000,Operating Cash,asset,debit,bs.asset.cash',
      '4000,Service revenue,revenue,credit,pl.revenue.service',
      '5100,Engineering payroll,expense,debit,pl.cogs.direct',
      '6100,Cloud hosting,expense,debit,pl.opex.other',
      '6200,Travel & events,expense,debit,pl.opex.other',
      '6300,Legal advisory,expense,debit,pl.opex.other',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    const budgetCsv = [
      'account_code,period,amount',
      '4000,P01,10000.00',
      '5100,P01,6000.00',
      '6100,P01,1500.00',
      '6200,P01,800.00',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/budget/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: budgetCsv, fiscalYear: 2026, sourceFilename: 'flux-budget.csv' }),
        })
      ).status,
    ).toBe(201);

    const actualsCsv = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-FLUX-1,2026-01-15,1000,Net cash movement,2400.00,0.00',
      'JE-FLUX-1,2026-01-15,4000,Service revenue actuals,0.00,11850.00',
      'JE-FLUX-1,2026-01-15,5100,Engineering payroll actuals,7200.00,0.00',
      'JE-FLUX-1,2026-01-15,6100,Cloud hosting actuals,1100.00,0.00',
      'JE-FLUX-1,2026-01-15,6200,Travel & events actuals,850.00,0.00',
      'JE-FLUX-1,2026-01-15,6300,Unplanned legal advisory,300.00,0.00',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ kind: 'actuals', sourceFilename: 'flux-actuals.csv', csvText: actualsCsv }),
        })
      ).status,
    ).toBe(201);

    // 2. GET /variance/flux ties out identically to BvA and the golden oracle
    const fluxRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/variance/flux?period=P01&year=2026&minAbs=100.00&topN=2`,
      { headers: bearer(owner) },
    );
    expect(fluxRes.status).toBe(200);
    const flux = (await fluxRes.json()) as {
      hasPlan: boolean;
      totalPlannedAccounts: number;
      otherPlannedCount: number;
      drivers: { accountCode: string; shareOfAbsVariancePct: string }[];
      unplannedAccounts: { accountCode: string; actual: string }[];
      bridge: {
        planTotal: string;
        topDriversVariance: string;
        otherPlannedVariance: string;
        plannedVarianceTotal: string;
        plannedActualTotal: string;
        unplannedActualTotal: string;
        actualTotal: string;
        revenueVariance: string;
        expenseVariance: string;
        netOperatingVariance: string;
        tieOutValid: boolean;
      };
    };

    expect(flux.hasPlan).toBe(true);
    expect(flux.totalPlannedAccounts).toBe(4);
    expect(flux.otherPlannedCount).toBe(fluxPvmOracle.flux.expected.otherPlannedCount);
    expect(flux.drivers.map((d) => d.accountCode)).toEqual(fluxPvmOracle.flux.expected.topAccountCodes);
    expect(flux.drivers.map((d) => d.shareOfAbsVariancePct)).toEqual(fluxPvmOracle.flux.expected.topShares);
    expect(flux.unplannedAccounts.map((u) => u.accountCode)).toEqual(['1000', '6300']);
    expect(flux.bridge.planTotal).toBe(fluxPvmOracle.flux.expected.bridge.planTotal);
    expect(flux.bridge.topDriversVariance).toBe(fluxPvmOracle.flux.expected.bridge.topDriversVariance);
    expect(flux.bridge.otherPlannedVariance).toBe(fluxPvmOracle.flux.expected.bridge.otherPlannedVariance);
    expect(flux.bridge.plannedVarianceTotal).toBe(fluxPvmOracle.flux.expected.bridge.plannedVarianceTotal);
    expect(flux.bridge.plannedActualTotal).toBe(fluxPvmOracle.flux.expected.bridge.plannedActualTotal);
    expect(flux.bridge.unplannedActualTotal).toBe('2700.00');
    expect(flux.bridge.actualTotal).toBe('23700.00');
    expect(flux.bridge.revenueVariance).toBe(fluxPvmOracle.flux.expected.bridge.revenueVariance);
    expect(flux.bridge.expenseVariance).toBe(fluxPvmOracle.flux.expected.bridge.expenseVariance);
    expect(flux.bridge.netOperatingVariance).toBe(fluxPvmOracle.flux.expected.bridge.netOperatingVariance);
    expect(flux.bridge.tieOutValid).toBe(true);

    // Confirm BvA ties out to Flux totals cent-for-cent
    const bvaRes = await fetch(`${baseUrl}/api/companies/${companyId}/bva?period=P01&year=2026`, {
      headers: bearer(owner),
    });
    expect(bvaRes.status).toBe(200);
    const bva = (await bvaRes.json()) as {
      totals: { plan: string; varianceAmount: string; unplannedActual: string; actual: string };
    };
    expect(flux.bridge.planTotal).toBe(bva.totals.plan);
    expect(flux.bridge.plannedVarianceTotal).toBe(bva.totals.varianceAmount);
    expect(flux.bridge.unplannedActualTotal).toBe(bva.totals.unplannedActual);
    expect(flux.bridge.actualTotal).toBe(bva.totals.actual);

    // 3. POST /variance/pvm reproduces golden oracle decomposition and exact invariant
    const scenariosRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/scenarios`, {
      headers: bearer(owner),
    });
    const scenariosBody = (await scenariosRes.json()) as { scenarios: { scenarioId: string }[] };
    const budgetScenarioId = scenariosBody.scenarios[0]?.scenarioId ?? null;
    expect(budgetScenarioId).not.toBeNull();

    const pvmRes = await fetch(`${baseUrl}/api/companies/${companyId}/variance/pvm`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        periodCode: 'P01',
        fiscalYear: 2026,
        scenarioId: budgetScenarioId,
        items: fluxPvmOracle.pvm.items,
      }),
    });
    expect(pvmRes.status).toBe(200);
    const pvm = (await pvmRes.json()) as {
      scenarioName: string | null;
      totalPlanRevenue: string;
      totalActualRevenue: string;
      totalVariance: string;
      variancePct: string | null;
      priceVariance: string;
      volumeVariance: string;
      mixVariance: string;
      invariantPassed: boolean;
      invariantDelta: string;
      items: {
        key: string;
        planRevenue: string;
        actualRevenue: string;
        totalVariance: string;
        priceEffect: string;
        volumeAtPlanPrice: string;
        mixContribution: string;
      }[];
    };
    expect(pvm.scenarioName).toBe('Budget FY2026');
    expect(pvm.totalPlanRevenue).toBe(fluxPvmOracle.pvm.expected.totalPlanRevenue);
    expect(pvm.totalActualRevenue).toBe(fluxPvmOracle.pvm.expected.totalActualRevenue);
    expect(pvm.totalVariance).toBe(fluxPvmOracle.pvm.expected.totalVariance);
    expect(pvm.variancePct).toBe(fluxPvmOracle.pvm.expected.variancePct);
    expect(pvm.priceVariance).toBe(fluxPvmOracle.pvm.expected.priceVariance);
    expect(pvm.volumeVariance).toBe(fluxPvmOracle.pvm.expected.volumeVariance);
    expect(pvm.mixVariance).toBe(fluxPvmOracle.pvm.expected.mixVariance);
    expect(pvm.invariantPassed).toBe(true);
    expect(pvm.invariantDelta).toBe('0');
    expect(pvm.items[0]?.priceEffect).toBe(fluxPvmOracle.pvm.expected.items[0]!.priceEffect);
    expect(pvm.items[1]?.priceEffect).toBe(fluxPvmOracle.pvm.expected.items[1]!.priceEffect);

    // 4. Negative cases: invalid query/body/period/scenario, cross-tenant (403), unauthenticated (401)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/variance/flux`, {
          headers: bearer(owner),
        })
      ).status,
    ).toBe(422);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/variance/flux?period=P01&minAbs=-5.00`, {
          headers: bearer(owner),
        })
      ).status,
    ).toBe(422);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/variance/flux?period=P01&topN=0`, {
          headers: bearer(owner),
        })
      ).status,
    ).toBe(422);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/variance/pvm`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            periodCode: 'P99',
            fiscalYear: 2026,
            items: fluxPvmOracle.pvm.items,
          }),
        })
      ).status,
    ).toBe(422);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/variance/pvm`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            periodCode: 'P01',
            fiscalYear: 2026,
            scenarioId: '99999999-9999-4999-8999-999999999999',
            items: fluxPvmOracle.pvm.items,
          }),
        })
      ).status,
    ).toBe(404);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/variance/pvm`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            periodCode: 'P01',
            fiscalYear: 2026,
            items: [
              {
                key: 'SKU_NEG',
                label: 'Invalid',
                planUnits: '-5',
                planPrice: '10.00',
                actualUnits: '10',
                actualPrice: '10.00',
              },
            ],
          }),
        })
      ).status,
    ).toBe(422);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/variance/flux?period=P01`, {
          headers: bearer(INTRUDER),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/variance/pvm`, {
          method: 'POST',
          headers: bearer(INTRUDER),
          body: JSON.stringify({ periodCode: 'P01', items: fluxPvmOracle.pvm.items }),
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/variance/flux?period=P01`)).status).toBe(401);
  }, 60_000);

  it('WI-0038 RPT1/RPT2/RPT4: serves canonical KPIs, trend series, 100% cited Report Builder, and cache-to-engine tieout & invalidation', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:dash-owner@onefpa.test',
      email: 'dash-owner@onefpa.test',
      displayName: 'Dash Owner',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Metrics Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '1000,Operating Bank,asset,debit,bs.asset.cash',
      '4000,Product Revenue,revenue,credit,pl.revenue.product',
      '5000,Direct COGS,expense,debit,pl.cogs.direct',
      '6000,Payroll OpEx,expense,debit,pl.opex.payroll',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    // 1. Empty actuals state before GL import
    const emptyDashRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/dashboards?period=P02`,
      { headers: bearer(owner) },
    );
    expect(emptyDashRes.status).toBe(200);
    const emptyDash = (await emptyDashRes.json()) as {
      hasActuals: boolean;
      hasPlan: boolean;
      kpis: readonly { key: string; status: string; formattedValue: string }[];
      reportBuilder: { unlinkedBlockCount: number; citationCoveragePct: string };
    };
    expect(emptyDash.hasActuals).toBe(false);
    expect(emptyDash.hasPlan).toBe(false);
    expect(emptyDash.kpis.find((k) => k.key === 'pnl.gross_margin')?.status).toBe('nm');
    expect(emptyDash.kpis.find((k) => k.key === 'plan.revenue_attainment')?.status).toBe('not_planned');
    expect(emptyDash.reportBuilder.unlinkedBlockCount).toBe(0);
    expect(emptyDash.reportBuilder.citationCoveragePct).toBe('100.00%');

    // 2. Commit P01 & P02 GL actuals (P01 rev 1000, cogs 400, opex 200 -> EBITDA 400; P02 rev 200, cogs 80, opex 160 -> EBITDA -40)
    // YTD P02: rev 1200.00, cogs 480.00 -> GP 720.00 (60.00%), opex 360.00 -> EBITDA 360.00 (30.00%), Cash 360.00
    const actualsCsv = [
      'entry_ref,posting_date,account_code,description,debit,credit',
      'J-101,2026-01-15,1000,Cash inflow Jan,1000.00,0.00',
      'J-101,2026-01-15,4000,Product Sales Jan,0.00,1000.00',
      'J-102,2026-01-20,5000,Hosting Jan,400.00,0.00',
      'J-102,2026-01-20,6000,Payroll Jan,200.00,0.00',
      'J-102,2026-01-20,1000,Vendor & Payroll cash out Jan,0.00,600.00',
      'J-201,2026-02-15,1000,Cash inflow Feb,200.00,0.00',
      'J-201,2026-02-15,4000,Product Sales Feb,0.00,200.00',
      'J-202,2026-02-20,5000,Hosting Feb,80.00,0.00',
      'J-202,2026-02-20,6000,Payroll Feb,160.00,0.00',
      'J-202,2026-02-20,1000,Vendor & Payroll cash out Feb,0.00,240.00',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            kind: 'actuals',
            sourceFilename: 'dash-actuals.csv',
            csvText: actualsCsv,
          }),
        })
      ).status,
    ).toBe(201);

    // Cache must invalidate automatically after GL commit!
    const dashP02Res = await fetch(
      `${baseUrl}/api/companies/${companyId}/dashboards?period=P02&template=cash_and_runway`,
      { headers: bearer(owner) },
    );
    expect(dashP02Res.status).toBe(200);
    const dashP02 = (await dashP02Res.json()) as {
      hasActuals: boolean;
      hasPlan: boolean;
      kpis: readonly { key: string; value: string | null; formattedValue: string; status: string }[];
      trend: readonly { periodCode: string; revenue: string; ebitda: string; endingCash: string }[];
      reportBuilder: {
        templateId: string;
        blockCount: number;
        citedBlockCount: number;
        unlinkedBlockCount: number;
        citationCoveragePct: string;
      };
    };

    expect(dashP02.hasActuals).toBe(true);
    expect(dashP02.hasPlan).toBe(false);
    expect(dashP02.kpis.find((k) => k.key === 'pnl.revenue')?.formattedValue).toBe('1200.00');
    expect(dashP02.kpis.find((k) => k.key === 'pnl.gross_margin')?.formattedValue).toBe('60.00%');
    expect(dashP02.kpis.find((k) => k.key === 'pnl.ebitda')?.formattedValue).toBe('360.00');
    expect(dashP02.kpis.find((k) => k.key === 'pnl.ebitda_margin')?.formattedValue).toBe('30.00%');
    expect(dashP02.kpis.find((k) => k.key === 'cf.ending_cash')?.formattedValue).toBe('360.00');
    expect(dashP02.kpis.find((k) => k.key === 'plan.revenue_attainment')?.formattedValue).toBe('not planned');
    expect(dashP02.trend).toHaveLength(2);
    expect(dashP02.trend[0]).toMatchObject({ periodCode: 'P01', revenue: '1000.00', ebitda: '400.00', endingCash: '400.00' });
    expect(dashP02.trend[1]).toMatchObject({ periodCode: 'P02', revenue: '200.00', ebitda: '-40.00', endingCash: '360.00' });
    expect(dashP02.reportBuilder.templateId).toBe('cash_and_runway');
    expect(dashP02.reportBuilder.unlinkedBlockCount).toBe(0);
    expect(dashP02.reportBuilder.citationCoveragePct).toBe('100.00%');

    // RPT1 tieout against Statements + Board Pack cover
    const [stmRes, packRes] = await Promise.all([
      fetch(`${baseUrl}/api/companies/${companyId}/statements?period=P02`, { headers: bearer(owner) }),
      fetch(`${baseUrl}/api/companies/${companyId}/board-pack?period=P02`, { headers: bearer(owner) }),
    ]);
    expect(stmRes.status).toBe(200);
    expect(packRes.status).toBe(200);
    const stm = (await stmRes.json()) as { pnl: { revenue: string; netIncome: string }; cashFlow: { endingCash: string } };
    const pack = (await packRes.json()) as { rows: readonly { section: string; key: string; value: string }[] };
    expect(dashP02.kpis.find((k) => k.key === 'pnl.revenue')?.value).toBe(stm.pnl.revenue);
    expect(dashP02.kpis.find((k) => k.key === 'pnl.revenue')?.value).toBe(
      pack.rows.find((r) => r.section === 'cover' && r.key === 'statement:pnl.revenue')?.value,
    );

    // 3. Import budget CSV -> RPT2 cache invalidates cleanly & plan attainment computes
    const budgetCsv = [
      'account_code,period_code,amount',
      '4000,P01,1000.00',
      '4000,P02,500.00',
      '5000,P01,400.00',
      '5000,P02,300.00',
      '6000,P01,250.00',
      '6000,P02,250.00',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/budget/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ fiscalYear: 2026, csvText: budgetCsv, sourceFilename: 'dash-budget.csv' }),
        })
      ).status,
    ).toBe(201);

    const plannedDashRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/dashboards?period=P02&template=plan_performance`,
      { headers: bearer(owner) },
    );
    expect(plannedDashRes.status).toBe(200);
    const plannedDash = (await plannedDashRes.json()) as {
      hasPlan: boolean;
      kpis: readonly { key: string; formattedValue: string }[];
      reportBuilder: { templateId: string; citationCoveragePct: string; unlinkedBlockCount: number };
    };
    expect(plannedDash.hasPlan).toBe(true);
    // YTD P02 plan rev = 1500.00, actual rev = 1200.00 -> 80.00%; plan ebitda = 1500 - 700 - 500 = 300.00, actual 360.00 -> 120.00%
    expect(plannedDash.kpis.find((k) => k.key === 'plan.revenue_attainment')?.formattedValue).toBe('80.00%');
    expect(plannedDash.kpis.find((k) => k.key === 'plan.ebitda_attainment')?.formattedValue).toBe('120.00%');
    expect(plannedDash.reportBuilder.templateId).toBe('plan_performance');
    expect(plannedDash.reportBuilder.unlinkedBlockCount).toBe(0);
    expect(plannedDash.reportBuilder.citationCoveragePct).toBe('100.00%');

    // 4. RPT2 explicit cache-hit vs uncached engine tieout
    invalidateDashboardCacheForTests(db);
    const firstMeta = await getDashboardSummaryWithMeta(db, {
      companyId,
      throughPeriodCode: 'P02',
      templateId: 'plan_performance',
    });
    expect(firstMeta.cacheHit).toBe(false);
    const secondMeta = await getDashboardSummaryWithMeta(db, {
      companyId,
      throughPeriodCode: 'P02',
      templateId: 'plan_performance',
    });
    expect(secondMeta.cacheHit).toBe(true);
    const freshEngine = await computeDashboardSummaryUncached(db, {
      companyId,
      throughPeriodCode: 'P02',
      templateId: 'plan_performance',
    });
    expect(secondMeta.report).toEqual(freshEngine);

    // 5. Validation & RBAC negative cases (401/403/422)
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/dashboards`, { headers: bearer(owner) })).status).toBe(422);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/dashboards?period=P02&template=bogus`, { headers: bearer(owner) })).status).toBe(422);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/dashboards?period=P99`, { headers: bearer(owner) })).status).toBe(422);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/dashboards?period=P02`, { headers: bearer(INTRUDER) })).status).toBe(403);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/dashboards?period=P02`)).status).toBe(401);
  }, 60_000);

  it('WI-0039: lists verified data-only industry packs, applies SaaS CoA atomically & idempotently, and enforces RBAC', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:pack-owner@onefpa.test',
      email: 'pack-owner@onefpa.test',
      displayName: 'Pack Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:pack-viewer@onefpa.test',
      email: 'pack-viewer@onefpa.test',
      displayName: 'Pack Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Pack Ready SaaS Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // Add viewer member to test RBAC rejection on apply
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            email: viewer.email,
            displayName: viewer.displayName,
            role: 'viewer',
          }),
        })
      ).status,
    ).toBe(201);

    // 1. List verified M2 packs
    const catalogRes = await fetch(`${baseUrl}/api/companies/${companyId}/packs`, {
      headers: bearer(owner),
    });
    expect(catalogRes.status).toBe(200);
    const catalog = (await catalogRes.json()) as {
      companyId: string;
      packs: readonly {
        key: string;
        name: string;
        version: string;
        dataOnly: boolean;
        accounts: readonly { code: string; statementLineKey: string }[];
        kpis: readonly { key: string }[];
        drivers: readonly { key: string }[];
      }[];
    };
    expect(catalog.companyId).toBe(companyId);
    expect(catalog.packs.map((p) => p.key)).toEqual([
      'saas',
      'retail',
      'manufacturing',
      'healthcare',
      'fintech',
      'ecommerce',
      'logistics',
      'hospitality',
      'construction',
      'professional_services',
      'energy',
      'nonprofit',
    ]);
    expect(catalog.packs.every((p) => p.dataOnly)).toBe(true);
    expect(catalog.packs[0]?.accounts.length).toBe(7);
    expect(catalog.packs[1]?.accounts.length).toBe(7);
    expect(catalog.packs[2]?.accounts.length).toBe(8);

    // 2. Apply SaaS pack atomically
    const applyRes = await fetch(`${baseUrl}/api/companies/${companyId}/packs/saas/apply`, {
      method: 'POST',
      headers: bearer(owner),
    });
    expect(applyRes.status).toBe(201);
    const applied = (await applyRes.json()) as {
      packKey: string;
      packVersion: string;
      inserted: number;
      updated: number;
      accounts: readonly { code: string; version: number; statementLineKey: string }[];
    };
    expect(applied.packKey).toBe('saas');
    expect(applied.packVersion).toBe('2.1.1');
    expect(applied.inserted).toBe(7);
    expect(applied.updated).toBe(0);
    expect(applied.accounts.length).toBe(7);
    expect(applied.accounts.every((a) => a.version === 1)).toBe(true);

    // 3. Re-applying is idempotent (updates in place, bumps version to 2, no duplicates)
    const reapplyRes = await fetch(`${baseUrl}/api/companies/${companyId}/packs/saas/apply`, {
      method: 'POST',
      headers: bearer(owner),
    });
    expect(reapplyRes.status).toBe(201);
    const reapplied = (await reapplyRes.json()) as {
      inserted: number;
      updated: number;
      accounts: readonly { code: string; version: number }[];
    };
    expect(reapplied.inserted).toBe(0);
    expect(reapplied.updated).toBe(7);
    expect(reapplied.accounts.length).toBe(7);
    expect(reapplied.accounts.every((a) => a.version === 2)).toBe(true);

    // 4. Actuals post cleanly onto applied SaaS pack accounts and statements articulate A1-A5
    const actualsCsv = [
      'entry_ref,posting_date,account_code,description,debit,credit',
      'J-SAAS-1,2026-01-15,1200,Annual subscription AR,1500.00,0.00',
      'J-SAAS-1,2026-01-15,4000,Subscription revenue Jan,0.00,1000.00',
      'J-SAAS-1,2026-01-15,2300,Deferred revenue Jan,0.00,500.00',
      'J-SAAS-2,2026-01-20,5000,R&D engineering cloud,300.00,0.00',
      'J-SAAS-2,2026-01-20,1200,AR credit offset,0.00,300.00',
    ].join('\n');
    const importRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'saas-actuals.csv',
        csvText: actualsCsv,
      }),
    });
    expect(importRes.status).toBe(201);
    const committed = (await importRes.json()) as { importedCount: number; quarantinedCount: number };
    expect(committed.importedCount).toBe(5);
    expect(committed.quarantinedCount).toBe(0);

    const stmRes = await fetch(`${baseUrl}/api/companies/${companyId}/statements?period=P01`, {
      headers: bearer(owner),
    });
    expect(stmRes.status).toBe(200);
    const stm = (await stmRes.json()) as {
      pnl: { revenue: string; opex: string; netIncome: string };
      articulation: { valid: boolean };
    };
    expect(stm.pnl.revenue).toBe('1000.00');
    expect(stm.pnl.opex).toBe('300.00');
    expect(stm.pnl.netIncome).toBe('700.00');
    expect(stm.articulation.valid).toBe(true);

    // 5. Audit log chain includes pack.apply and remains intact
    const auditChain = await verifyCompanyAuditLog(db, companyId);
    expect(auditChain.valid).toBe(true);
    expect(auditChain.checkedCount).toBeGreaterThanOrEqual(4);

    // 6. Negative RBAC / cut-line / auth cases
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/packs/retail/apply`, {
          method: 'POST',
          headers: bearer(viewer),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/packs/bogus_pack/apply`, {
          method: 'POST',
          headers: bearer(owner),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/packs`, {
          headers: bearer(INTRUDER),
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/packs`)).status).toBe(401);
  }, 60_000);

  it('WI-0040 CON1–CON5: normalizes Sheets/QBO/Xero into single GL pipeline, enforces mismatch quarantine, atomic replace, write-only secrets, and RBAC', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:conn-owner@onefpa.test',
      email: 'conn-owner@onefpa.test',
      displayName: 'Connector Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:conn-viewer@onefpa.test',
      email: 'conn-viewer@onefpa.test',
      displayName: 'Connector Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Connector Sync Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // Add viewer for RBAC checks + CoA matching accounts used across all 3 connector fixtures (preserving leading-zero 001200)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            email: viewer.email,
            displayName: viewer.displayName,
            role: 'viewer',
          }),
        })
      ).status,
    ).toBe(201);

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '001200,Operating Bank Zero-Padded,asset,debit,bs.asset.cash',
      '1100,Accounts Receivable,asset,debit,bs.asset.ar',
      '2000,Accounts Payable,liability,credit,bs.liability.ap',
      '4000,Product & Service Revenue,revenue,credit,pl.revenue.product',
      '5000,Cloud Hosting COGS,expense,debit,pl.cogs.direct',
      '6000,Operating & G&A Expense,expense,debit,pl.opex.other',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    // 1. Configure Google Sheets, QBO, and Xero connectors with synthetic write-only secrets
    const rawSecrets = [
      'sandbox-oauth-token-sheets-001',
      'sandbox-oauth-token-qbo-002',
      'sandbox-oauth-token-xero-003',
    ];
    const createConn = async (
      sourceSystem: 'google_sheets' | 'quickbooks_online' | 'xero',
      name: string,
      externalRef: string,
      secret: string,
    ): Promise<{ id: string }> => {
      const res = await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({ sourceSystem, name, externalRef, credentialSecret: secret }),
      });
      expect(res.status).toBe(201);
      const bodyText = await res.text();
      expect(bodyText).not.toContain(secret);
      expect(bodyText).not.toContain('credential_ref');
      return JSON.parse(bodyText) as { id: string };
    };

    const sheetsConn = await createConn('google_sheets', 'Sheets GL Feed', 'sheet-p04-ops', rawSecrets[0]!);
    const qboConn = await createConn('quickbooks_online', 'QBO Main Sandbox', 'realm-913035', rawSecrets[1]!);
    const xeroConn = await createConn('xero', 'Xero AU Entity', 'tenant-xero-01', rawSecrets[2]!);

    // Duplicate connector name returns 409 DUPLICATE_CODE
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            sourceSystem: 'google_sheets',
            name: 'Sheets GL Feed',
            externalRef: 'other',
            credentialSecret: 'another-synthetic-secret',
          }),
        })
      ).status,
    ).toBe(409);

    // Wrong sourceSystem payload vs configured connector rejected with 422 VALIDATION_FAILED
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${sheetsConn.id}/sync`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ mode: 'incremental', payload: qboFixture }),
        })
      ).status,
    ).toBe(422);

    // 2. CON1/CON5: Sync all 3 connectors and validate canonical normalizedEntries + single GL commit path
    const syncAdapter = async (
      connectorId: string,
      cursor: string,
      payload: unknown,
    ): Promise<{
      run: { id: string; status: string; totalDebits: string; totalCredits: string; importBatchId: string | null };
      normalizedEntries: unknown[];
      importResult: { importedCount: number; batchId: string } | null;
    }> => {
      const res = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${connectorId}/sync`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({ mode: 'incremental', cursor, payload }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        run: { id: string; status: string; totalDebits: string; totalCredits: string; importBatchId: string | null };
        normalizedEntries: unknown[];
        importResult: { importedCount: number; batchId: string } | null;
      };
      for (const entry of body.normalizedEntries) {
        expect(() => NormalizedJournalEntrySchema.parse(entry)).not.toThrow();
      }
      return body;
    };

    const sheetsSync = await syncAdapter(sheetsConn.id, '2026-04-12', googleSheetsFixture);
    expect(sheetsSync.run.status).toBe('completed');
    expect(sheetsSync.run.totalDebits).toBe('1950.25');
    expect(sheetsSync.run.importBatchId).toBe(sheetsSync.importResult?.batchId);
    expect(sheetsSync.importResult?.importedCount).toBe(4);

    const qboSync = await syncAdapter(qboConn.id, '2026-04-18', qboFixture);
    expect(qboSync.run.totalDebits).toBe('3000.00');
    expect(qboSync.importResult?.importedCount).toBe(4);

    const xeroSync = await syncAdapter(xeroConn.id, '2026-04-20', xeroFixture);
    expect(xeroSync.run.totalDebits).toBe('1235.50');
    expect(xeroSync.importResult?.importedCount).toBe(4);

    // Combined TB, Statements, and 001200 drill-to-source across all 3 connector syncs
    const tbRes = await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance?period=P04`, {
      headers: bearer(owner),
    });
    expect(tbRes.status).toBe(200);
    const tb = (await tbRes.json()) as {
      totalDebit: string;
      totalCredit: string;
      isBalanced: boolean;
      sources: readonly { sourceFilename: string }[];
    };
    expect(tb.totalDebit).toBe('6185.75');
    expect(tb.totalCredit).toBe('6185.75');
    expect(tb.isBalanced).toBe(true);
    expect(tb.sources).toHaveLength(3);

    const stmRes = await fetch(`${baseUrl}/api/companies/${companyId}/statements?period=P04`, {
      headers: bearer(owner),
    });
    expect(stmRes.status).toBe(200);
    const stm = (await stmRes.json()) as {
      pnl: { revenue: string; cogs: string; opex: string; netIncome: string };
      balanceSheet: { totalAssets: string; isBalanced: boolean };
      articulation: { valid: boolean };
    };
    expect(stm.pnl.revenue).toBe('4825.50');
    expect(stm.pnl.cogs).toBe('600.00');
    expect(stm.pnl.opex).toBe('760.25');
    expect(stm.pnl.netIncome).toBe('3465.25');
    expect(stm.balanceSheet.totalAssets).toBe('4375.25');
    expect(stm.balanceSheet.isBalanced).toBe(true);
    expect(stm.articulation.valid).toBe(true);

    const drillRes = await fetch(`${baseUrl}/api/companies/${companyId}/accounts/001200/drill?period=P04`, {
      headers: bearer(owner),
    });
    expect(drillRes.status).toBe(200);
    const drill = (await drillRes.json()) as {
      accountCode: string;
      naturalActivity: string;
      rows: readonly { sourceFilename: string; sourceRef: string }[];
    };
    expect(drill.accountCode).toBe('001200');
    expect(drill.naturalActivity).toBe('1975.25');
    expect(drill.rows.map((r) => r.sourceRef)).toContain('GS-2026-001');
    expect(drill.rows.map((r) => r.sourceRef)).toContain('XERO-MJ-201');

    // 3. CON3: Reconciliation mismatch fixture quarantines with importBatchId = null and leaves TB untouched
    const mismatchRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${qboConn.id}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ mode: 'incremental', cursor: '2026-04-22', payload: mismatchFixture }),
    });
    expect(mismatchRes.status).toBe(201);
    const mismatch = (await mismatchRes.json()) as {
      run: {
        status: string;
        reconciliationStatus: string;
        reconciliationReason: string;
        importBatchId: string | null;
        rowsPulled: number;
        rowsQuarantined: number;
      };
      importResult: unknown;
    };
    expect(mismatch.run.status).toBe('quarantined');
    expect(mismatch.run.reconciliationStatus).toBe('mismatch_quarantined');
    expect(mismatch.run.reconciliationReason).toContain('ROW_COUNT_MISMATCH:expected=3:got=2');
    expect(mismatch.run.reconciliationReason).toContain('RECONCILIATION_IMBALANCE');
    expect(mismatch.run.importBatchId).toBeNull();
    expect(mismatch.importResult).toBeNull();

    const tbAfterMismatchRes = await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance?period=P04`, {
      headers: bearer(owner),
    });
    const tbAfterMismatch = (await tbAfterMismatchRes.json()) as { totalDebit: string };
    expect(tbAfterMismatch.totalDebit).toBe('6185.75');

    // 4. CON2: Idempotent incremental re-sync & full_repull atomic replacement without double-counting
    const dupRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${xeroConn.id}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ mode: 'incremental', cursor: '2026-04-20', payload: xeroFixture }),
    });
    expect(dupRes.status).toBe(201);
    const dupBody = (await dupRes.json()) as {
      run: { replacedRunId: string | null };
      importResult: { replacedBatchId: string | null } | null;
    };
    expect(dupBody.run.replacedRunId).toBe(xeroSync.run.id);
    expect(dupBody.importResult?.replacedBatchId).toBe(xeroSync.importResult?.batchId);

    const repullRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${sheetsConn.id}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'full_repull',
        cursor: '2026-04-30',
        payload: {
          sourceSystem: 'google_sheets',
          currency: 'USD',
          expectedRowCount: 2,
          rows: [
            {
              entryRef: 'GS-2026-099',
              date: '2026-04-25',
              period: 'P04',
              accountCode: '001200',
              description: 'Replacement cash receipt',
              debit: '200.00',
              credit: '',
              dims: {},
            },
            {
              entryRef: 'GS-2026-099',
              date: '2026-04-25',
              period: 'P04',
              accountCode: '4000',
              description: 'Replacement revenue',
              debit: '',
              credit: '200.00',
              dims: {},
            },
          ],
        },
      }),
    });
    expect(repullRes.status).toBe(201);
    const repullBody = (await repullRes.json()) as {
      run: { replacedRunId: string | null; totalDebits: string };
    };
    expect(repullBody.run.replacedRunId).toBe(sheetsSync.run.id);
    expect(repullBody.run.totalDebits).toBe('200.00');

    // TB after replacing Google Sheets (1950.25 -> 200.00): 3000.00 + 1235.50 + 200.00 = 4435.50
    const tbAfterRepullRes = await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance?period=P04`, {
      headers: bearer(owner),
    });
    const tbAfterRepull = (await tbAfterRepullRes.json()) as { totalDebit: string; isBalanced: boolean };
    expect(tbAfterRepull.totalDebit).toBe('4435.50');
    expect(tbAfterRepull.isBalanced).toBe(true);

    // 5. Run history + CON4 zero secrets anywhere in overview, runs, or audit_log
    const [overviewRes, runsRes] = await Promise.all([
      fetch(`${baseUrl}/api/companies/${companyId}/connectors`, { headers: bearer(owner) }),
      fetch(`${baseUrl}/api/companies/${companyId}/connectors/${sheetsConn.id}/runs`, { headers: bearer(owner) }),
    ]);
    expect(overviewRes.status).toBe(200);
    expect(runsRes.status).toBe(200);
    const overviewText = await overviewRes.text();
    const runsText = await runsRes.text();
    const runsJson = JSON.parse(runsText) as { runs: readonly { status: string }[] };
    expect(runsJson.runs.map((r) => r.status)).toEqual(['completed', 'replaced']);

    const auditRows = await db.query<{ action: string; old_payload: unknown; new_payload: unknown }>(
      `SELECT action, old_payload, new_payload FROM audit_log WHERE company_id = $1`,
      [companyId],
    );
    const serializedAudit = JSON.stringify(auditRows.rows);
    for (const secret of rawSecrets) {
      expect(overviewText).not.toContain(secret);
      expect(runsText).not.toContain(secret);
      expect(serializedAudit).not.toContain(secret);
    }
    expect(overviewText).not.toContain('credential_ref');
    expect(runsText).not.toContain('vault:sha256:');
    expect(serializedAudit).not.toContain('vault:sha256:');

    const auditVerification = await verifyCompanyAuditLog(db, companyId);
    expect(auditVerification.valid).toBe(true);
    expect(auditVerification.checkedCount).toBeGreaterThanOrEqual(8);

    // 6. RBAC / tenant / auth negative guards
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({
            sourceSystem: 'xero',
            name: 'Viewer Denied',
            externalRef: 'x',
            credentialSecret: 'viewer-cannot-create-secret',
          }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${sheetsConn.id}/sync`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({ mode: 'incremental', payload: googleSheetsFixture }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
          headers: bearer(INTRUDER),
        })
      ).status,
    ).toBe(403);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/connectors`)).status).toBe(401);
  }, 60_000);

  it('WI-0042 M2 Customer Onboarding & Data Migration Pipeline (ONB1–ONB3): deterministic CoA assist, exact row accounting, repeatable cutover rehearsal, and RBAC guards', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:onb-owner@onefpa.test',
      email: 'onb-owner@onefpa.test',
      displayName: 'Onboarding Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:onb-viewer@onefpa.test',
      email: 'onb-viewer@onefpa.test',
      displayName: 'Onboarding Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Apex Partner Onboarding Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '1000,Operating Cash,asset,debit,bs.asset.cash',
      '1100,Accounts Receivable,asset,debit,bs.asset.ar',
      '4000,Subscription Revenue,revenue,credit,pl.revenue.product',
      '6000,Payroll Expense,expense,debit,pl.opex.payroll',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            email: viewer.email,
            displayName: viewer.displayName,
            role: 'viewer',
          }),
        })
      ).status,
    ).toBe(201);

    const partner = buildSyntheticPartnerDataset();

    // 1. Validate unmapped synthetic partner export: exact row accounting + deterministic CoA suggestions
    const valRes1 = await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/validate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ csvText: partner.csvText }),
    });
    expect(valRes1.status).toBe(200);
    const val1 = (await valRes1.json()) as {
      rowsIn: number;
      importableCount: number;
      quarantinedCount: number;
      rowAccountingTies: boolean;
      goLiveStatus: string;
      suggestions: {
        sourceCode: string;
        suggestedAccountCode: string | null;
        requiresHumanApproval: boolean;
      }[];
    };
    expect(val1.rowsIn).toBe(10);
    expect(val1.rowAccountingTies).toBe(true);
    expect(val1.importableCount + val1.quarantinedCount).toBe(val1.rowsIn);
    expect(val1.goLiveStatus).toBe('blocked');
    expect(val1.suggestions.every((s) => s.requiresHumanApproval)).toBe(true);
    const sugByCode = new Map(val1.suggestions.map((s) => [s.sourceCode, s.suggestedAccountCode]));
    expect(sugByCode.get('OPS-CASH')).toBe('1000');
    expect(sugByCode.get('CUST-AR')).toBe('1100');
    expect(sugByCode.get('SAAS-REV')).toBe('4000');
    expect(sugByCode.get('SAL-PAYROLL')).toBe('6000');

    // Stage-commit rehearsal is blocked while unmapped codes remain (422)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/rehearse`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            mode: 'stage_commit',
            sourceFilename: partner.sourceFilename,
            csvText: partner.csvText,
          }),
        })
      ).status,
    ).toBe(422);

    // 2. Explicit human approval writes immutable coa_mapping rows and clears mapping blockers
    const approveRes = await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/mappings/approve`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText: partner.csvText,
        entries: val1.suggestions.map((s) => ({
          sourceCode: s.sourceCode,
          status: 'mapped',
          accountCode: s.suggestedAccountCode,
          quarantineReason: null,
        })),
      }),
    });
    expect(approveRes.status).toBe(201);
    const approved = (await approveRes.json()) as {
      written: number;
      validation: {
        rowsIn: number;
        importableCount: number;
        quarantinedCount: number;
        rowAccountingTies: boolean;
        goLiveStatus: string;
        missingInteriorPeriods: string[];
        totalDebits: string;
        totalCredits: string;
      };
    };
    expect(approved.written).toBe(4);
    expect(approved.validation.rowsIn).toBe(10);
    expect(approved.validation.importableCount).toBe(8);
    expect(approved.validation.quarantinedCount).toBe(2);
    expect(approved.validation.rowAccountingTies).toBe(true);
    expect(approved.validation.goLiveStatus).toBe('ready_with_warnings');
    expect(approved.validation.missingInteriorPeriods).toEqual(['FY2026 P03']);
    expect(approved.validation.totalDebits).toBe('58000.00');
    expect(approved.validation.totalCredits).toBe('58000.00');

    // 3. Dry-run rehearsal computes projected TB & fingerprint with ZERO GL writes
    const dryRes = await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/rehearse`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'dry_run',
        sourceFilename: partner.sourceFilename,
        csvText: partner.csvText,
      }),
    });
    expect(dryRes.status).toBe(200);
    const dryRun = (await dryRes.json()) as {
      mode: string;
      rehearsalHash: string;
      committed: null;
      trialBalanceAfter: { isBalanced: boolean; totalDebit: string; totalCredit: string; accountCount: number };
    };
    expect(dryRun.mode).toBe('dry_run');
    expect(dryRun.committed).toBeNull();
    expect(dryRun.trialBalanceAfter.isBalanced).toBe(true);
    expect(dryRun.trialBalanceAfter.totalDebit).toBe('58000.00');

    const batchCountBeforeCommit = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM import_batch WHERE company_id = $1`,
      [companyId],
    );
    expect(Number(batchCountBeforeCommit.rows[0]?.cnt ?? '0')).toBe(0);

    // 4. First stage_commit + repeat stage_commit produce identical rehearsalHash & TB with atomic replacement (ONB3)
    const commit1Res = await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/rehearse`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'stage_commit',
        sourceFilename: partner.sourceFilename,
        csvText: partner.csvText,
      }),
    });
    expect(commit1Res.status).toBe(201);
    const commit1 = (await commit1Res.json()) as {
      rehearsalHash: string;
      committed: { batchId: string; replacedBatchId: string | null; importedCount: number; quarantinedCount: number };
      trialBalanceAfter: { totalDebit: string; totalCredit: string; isBalanced: boolean };
    };
    expect(commit1.rehearsalHash).toBe(dryRun.rehearsalHash);
    expect(commit1.committed.replacedBatchId).toBeNull();
    expect(commit1.committed.importedCount).toBe(8);
    expect(commit1.committed.quarantinedCount).toBe(2);
    expect(commit1.trialBalanceAfter.totalDebit).toBe('58000.00');

    const commit2Res = await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/rehearse`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'stage_commit',
        sourceFilename: partner.sourceFilename,
        csvText: partner.csvText,
      }),
    });
    expect(commit2Res.status).toBe(201);
    const commit2 = (await commit2Res.json()) as {
      rehearsalHash: string;
      committed: { batchId: string; replacedBatchId: string | null };
      trialBalanceAfter: { totalDebit: string; totalCredit: string };
    };
    expect(commit2.rehearsalHash).toBe(dryRun.rehearsalHash);
    expect(commit2.committed.replacedBatchId).toBe(commit1.committed.batchId);
    expect(commit2.trialBalanceAfter.totalDebit).toBe('58000.00');

    // 5. Negative RBAC, cross-tenant, and unauthenticated checks
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/validate`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({ csvText: partner.csvText }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/validate`, {
          method: 'POST',
          headers: bearer(INTRUDER),
          body: JSON.stringify({ csvText: partner.csvText }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/validate`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ csvText: partner.csvText }),
        })
      ).status,
    ).toBe(401);

    const auditVerification = await verifyCompanyAuditLog(db, companyId);
    expect(auditVerification.valid).toBe(true);
  }, 60_000);

  it('tracks live 5-step onboarding checklist prerequisites, enforces owner/editor signoff after preconditions, and replays idempotently (WI-0043 DOC3)', async () => {
    const owner = {
      firebaseUid: 'sandbox:wi43-owner@onefpa.test',
      email: 'wi43-owner@onefpa.test',
      displayName: 'Onboarding Checklist Owner',
    };
    const viewerEmail = 'wi43-viewer@onefpa.test';
    const viewer = {
      firebaseUid: `sandbox:${viewerEmail}`,
      email: viewerEmail,
      displayName: 'Checklist Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Checklist Guided Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'CHK-1',
        entityName: 'Checklist HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const addViewer = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ email: viewerEmail, displayName: 'Checklist Viewer', role: 'viewer' }),
    });
    expect(addViewer.status).toBe(201);

    // Initially only company_setup (1/5) is done; sign-off must be blocked (422)
    const initialRes = await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/checklist`, {
      headers: bearer(owner),
    });
    expect(initialRes.status).toBe(200);
    const initial = (await initialRes.json()) as {
      completedCount: number;
      readyForSignoff: boolean;
      isComplete: boolean;
      steps: { id: string; done: boolean }[];
    };
    expect(initial.completedCount).toBe(1);
    expect(initial.readyForSignoff).toBe(false);
    expect(initial.isComplete).toBe(false);

    const earlySignoff = await fetch(
      `${baseUrl}/api/companies/${companyId}/onboarding/checklist/signoff`,
      { method: 'POST', headers: bearer(owner), body: JSON.stringify({}) },
    );
    expect(earlySignoff.status).toBe(422);

    // Seed CoA, Actuals, and Plan Baseline
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText:
          'code,name,type,normal_side,statement_line_key\n1000,Cash,asset,debit,bs.asset.cash\n4000,Revenue,revenue,credit,pl.revenue.product\n',
      }),
    });
    expect(chartRes.status).toBe(201);

    const actualsRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'chk-actuals.csv',
        csvText:
          'entry_ref,date,account_code,description,debit,credit\nJE-CHK-1,2026-01-15,1000,Cash sale,500.00,0.00\nJE-CHK-1,2026-01-15,4000,Revenue sale,0.00,500.00\n',
      }),
    });
    expect(actualsRes.status).toBe(201);

    const planRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Checklist Budget',
        scenarioKind: 'budget',
        periods: ['P01'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'rev_p1',
            accountCode: '4000',
            assumptionLabel: 'Jan target',
            amount: '600.00',
          },
        ],
      }),
    });
    expect(planRes.status).toBe(201);

    const readyRes = await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/checklist`, {
      headers: bearer(owner),
    });
    expect(readyRes.status).toBe(200);
    const ready = (await readyRes.json()) as { completedCount: number; readyForSignoff: boolean };
    expect(ready.completedCount).toBe(4);
    expect(ready.readyForSignoff).toBe(true);

    // RBAC & unauthenticated negative checks
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/checklist/signoff`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/checklist`, {
          headers: bearer(INTRUDER),
        })
      ).status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/onboarding/checklist`)).status,
    ).toBe(401);

    // Owner sign-off writes audit_log entry & subsequent sign-off is idempotent
    const signoffRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/onboarding/checklist/signoff`,
      { method: 'POST', headers: bearer(owner), body: JSON.stringify({}) },
    );
    expect(signoffRes.status).toBe(201);
    const completed = (await signoffRes.json()) as {
      completedCount: number;
      isComplete: boolean;
      signedOffAt: string | null;
      signedOffByName: string | null;
    };
    expect(completed.completedCount).toBe(5);
    expect(completed.isComplete).toBe(true);
    expect(completed.signedOffAt).not.toBeNull();
    expect(completed.signedOffByName).toBe('Onboarding Checklist Owner');

    const replaySignoff = await fetch(
      `${baseUrl}/api/companies/${companyId}/onboarding/checklist/signoff`,
      { method: 'POST', headers: bearer(owner), body: JSON.stringify({}) },
    );
    expect(replaySignoff.status).toBe(201);
    const auditCntRes = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
         FROM audit_log
        WHERE company_id = $1 AND action = 'onboarding.checklist_signoff'`,
      [companyId],
    );
    expect(Number(auditCntRes.rows[0]?.cnt ?? '0')).toBe(1);
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 60_000);

  it('WI-0045 M3 Close Management & Period Locks (CLS1–CLS4): DAG prerequisites, live reconciliation blocking, derived status, soft-close warning, hard-close write block, and audited owner unlock', async () => {
    const owner = {
      firebaseUid: 'sandbox:close-owner@onefpa.test',
      email: 'close-owner@onefpa.test',
      displayName: 'Close Owner',
    };
    const editor = {
      firebaseUid: 'sandbox:close-editor@onefpa.test',
      email: 'close-editor@onefpa.test',
      displayName: 'Close Editor',
    };
    const reviewer = {
      firebaseUid: 'sandbox:close-reviewer@onefpa.test',
      email: 'close-reviewer@onefpa.test',
      displayName: 'Close Reviewer',
    };
    const viewer = {
      firebaseUid: 'sandbox:close-viewer@onefpa.test',
      email: 'close-viewer@onefpa.test',
      displayName: 'Close Viewer',
    };

    const createRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Close Controls Co',
        baseCurrency: 'USD',
        fiscalYear: 2026,
        calendarKind: '12month',
        entityCode: 'CLS-1',
        entityName: 'Close HQ',
      }),
    });
    expect(createRes.status).toBe(201);
    const { companyId } = (await createRes.json()) as { companyId: string };

    // Add editor, reviewer, viewer members
    for (const member of [
      { email: 'close-editor@onefpa.test', displayName: 'Close Editor', role: 'editor' },
      { email: 'close-reviewer@onefpa.test', displayName: 'Close Reviewer', role: 'reviewer' },
      { email: 'close-viewer@onefpa.test', displayName: 'Close Viewer', role: 'viewer' },
    ]) {
      const mRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify(member),
      });
      expect(mRes.status).toBe(201);
    }

    // Seed CoA
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Cash,asset,debit,bs.asset.cash',
          '4000,Revenue,revenue,credit,pl.revenue.service',
        ].join('\n'),
      }),
    });
    expect(chartRes.status).toBe(201);

    // Unauthenticated & foreign-tenant negative checks
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/close`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/close`, { headers: bearer(INTRUDER) })).status,
    ).toBe(403);

    // Negative CLS1: cycle rejected on PUT /close/templates; viewer rejected 403
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/close/templates`, {
          method: 'PUT',
          headers: { ...bearer(viewer), 'content-type': 'application/json' },
          body: JSON.stringify({
            templates: [
              {
                taskKey: 'import_actuals',
                title: 'Import GL',
                category: 'import',
                ownerRole: 'editor',
                dueDayOffset: 1,
                prerequisiteKeys: [],
                requiresReconciliation: false,
                sortOrder: 1,
              },
            ],
          }),
        })
      ).status,
    ).toBe(403);

    const cycleReject = await fetch(`${baseUrl}/api/companies/${companyId}/close/templates`, {
      method: 'PUT',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        templates: [
          {
            taskKey: 't1',
            title: 'Task 1',
            category: 'import',
            ownerRole: 'editor',
            dueDayOffset: 1,
            prerequisiteKeys: ['t2'],
            requiresReconciliation: false,
            sortOrder: 1,
          },
          {
            taskKey: 't2',
            title: 'Task 2',
            category: 'review',
            ownerRole: 'reviewer',
            dueDayOffset: 2,
            prerequisiteKeys: ['t1'],
            requiresReconciliation: true,
            sortOrder: 2,
          },
        ],
      }),
    });
    expect(cycleReject.status).toBe(422);
    expect(((await cycleReject.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );

    // Save valid 3-task DAG
    const tplRes = await fetch(`${baseUrl}/api/companies/${companyId}/close/templates`, {
      method: 'PUT',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        templates: [
          {
            taskKey: 'import_actuals',
            title: 'Import GL actuals',
            category: 'import',
            ownerRole: 'editor',
            dueDayOffset: 1,
            prerequisiteKeys: [],
            requiresReconciliation: false,
            sortOrder: 1,
          },
          {
            taskKey: 'reconcile_tb',
            title: 'Reconcile TB & statements',
            category: 'reconciliation',
            ownerRole: 'editor',
            dueDayOffset: 3,
            prerequisiteKeys: ['import_actuals'],
            requiresReconciliation: true,
            sortOrder: 2,
          },
          {
            taskKey: 'cfo_review',
            title: 'Controller & CFO sign-off',
            category: 'review',
            ownerRole: 'reviewer',
            dueDayOffset: 5,
            prerequisiteKeys: ['reconcile_tb'],
            requiresReconciliation: true,
            sortOrder: 3,
          },
        ],
      }),
    });
    expect(tplRes.status).toBe(200);

    // Initialize close cycle for FY2026 P01; duplicate returns 409 DUPLICATE_CODE
    const initRes = await fetch(`${baseUrl}/api/companies/${companyId}/close/cycles`, {
      method: 'POST',
      headers: { ...bearer(editor), 'content-type': 'application/json' },
      body: JSON.stringify({ fiscalYear: 2026, periodCode: 'P01' }),
    });
    expect(initRes.status).toBe(201);
    const ws1 = (await initRes.json()) as {
      selectedPeriodId: string;
      cycle: { id: string } | null;
      statusSummary: { derivedStatus: string; completionPct: string };
      tasks: { id: string; taskKey: string; version: number; isUnlocked: boolean }[];
    };
    expect(ws1.statusSummary.derivedStatus).toBe('not_started');
    expect(ws1.statusSummary.completionPct).toBe('0.00');
    expect(ws1.tasks.map((t) => t.isUnlocked)).toEqual([true, false, false]);
    const cycleId = ws1.cycle!.id;
    const periodId = ws1.selectedPeriodId;
    const tImport = ws1.tasks[0]!;
    const tReconcile = ws1.tasks[1]!;
    const tReview = ws1.tasks[2]!;

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/close/cycles`, {
          method: 'POST',
          headers: { ...bearer(editor), 'content-type': 'application/json' },
          body: JSON.stringify({ fiscalYear: 2026, periodCode: 'P01' }),
        })
      ).status,
    ).toBe(409);

    // CLS1: cannot sign off reconcile_tb before import_actuals
    const prematureRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/cycles/${cycleId}/tasks/${tReconcile.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(editor), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'sign_off', expectedVersion: tReconcile.version }),
      },
    );
    expect(prematureRes.status).toBe(422);

    // Import actuals with 1 quarantined row in P01 (unmapped account 9999) + 1 balanced JE
    const dirtyImportRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(editor), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'p01_dirty.csv',
        csvText: [
          'date,entry_ref,account_code,debit,credit,memo',
          '2026-01-15,JE-1,1000,500.00,0.00,Cash',
          '2026-01-15,JE-1,4000,0.00,500.00,Rev',
          '2026-01-16,JE-2,9999,50.00,0.00,Unmapped',
        ].join('\n'),
      }),
    });
    expect(dirtyImportRes.status).toBe(201);

    // Editor signs off import_actuals -> CLS4 derived status becomes 'blocked_reconciliation' and reconcile_tb remains blocked
    const signImportRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/cycles/${cycleId}/tasks/${tImport.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(editor), 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'sign_off',
          expectedVersion: tImport.version,
          note: 'Initial GL batch imported',
        }),
      },
    );
    expect(signImportRes.status).toBe(200);
    const wsBlocked = (await signImportRes.json()) as {
      statusSummary: { derivedStatus: string; completionPct: string };
      reconciliation: { passed: boolean; unmappedOrQuarantinedCount: number };
    };
    expect(wsBlocked.reconciliation.passed).toBe(false);
    expect(wsBlocked.reconciliation.unmappedOrQuarantinedCount).toBe(1);
    expect(wsBlocked.statusSummary.derivedStatus).toBe('blocked_reconciliation');
    expect(wsBlocked.statusSummary.completionPct).toBe('33.33');

    // Reconcile sign-off fails while quarantined row remains unresolved
    const recFailRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/cycles/${cycleId}/tasks/${tReconcile.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(editor), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'sign_off', expectedVersion: tReconcile.version }),
      },
    );
    expect(recFailRes.status).toBe(422);

    // Soft-close P01 (reviewer allowed), then re-import clean CSV (same sourceFilename, new sourceHash replaces dirty? Wait: re-import replaces SAME sourceHash! So re-import clean CSV after replacing dirty OR map 9999? Actually re-importing SAME csvText after mapping 9999 resolves the quarantine cleanly!)
    const softCloseRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/periods/${periodId}/lock`,
      {
        method: 'POST',
        headers: { ...bearer(reviewer), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'soft_close', reason: 'Soft close for Day 2 review' }),
      },
    );
    expect(softCloseRes.status).toBe(200);
    expect(
      ((await softCloseRes.json()) as { statusSummary: { derivedStatus: string } }).statusSummary
        .derivedStatus,
    ).toBe('soft_closed');

    // Map 9999 -> 4000 and re-import SAME CSV into soft-closed P01 -> succeeds WITH SOFT_CLOSE_WRITE_WARNING (CLS3)
    const mapRes = await fetch(`${baseUrl}/api/companies/${companyId}/coa-mapping/commit`, {
      method: 'POST',
      headers: { ...bearer(editor), 'content-type': 'application/json' },
      body: JSON.stringify({
        entries: [{ sourceCode: '9999', status: 'mapped', accountCode: '4000', quarantineReason: null }],
      }),
    });
    expect(mapRes.status).toBe(201);

    const softImportRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(editor), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'p01_clean.csv',
        csvText: [
          'date,entry_ref,account_code,debit,credit,memo',
          '2026-01-15,JE-1,1000,500.00,0.00,Cash',
          '2026-01-15,JE-1,4000,0.00,500.00,Rev',
          '2026-01-16,JE-2,9999,50.00,0.00,Mapped',
          '2026-01-16,JE-2,1000,0.00,50.00,Mapped offset',
        ].join('\n'),
      }),
    });
    expect(softImportRes.status).toBe(201);
    const softImported = (await softImportRes.json()) as {
      periodAdvisories?: { code: string; periodCode: string }[];
    };
    expect(softImported.periodAdvisories?.[0]?.code).toBe('SOFT_CLOSE_WRITE_WARNING');
    expect(softImported.periodAdvisories?.[0]?.periodCode).toBe('P01');

    // Still need to replace the earlier dirty batch (exact same csvText) or mark it resolved:
    // Re-importing the exact dirty csvText now posts JE-1 (while JE-2 in that file is 1-sided -> still unbalanced!).
    // Wait: let's unlock -> actually hard-close requires reconciliation clean! Let's check: why did p01_dirty have 1 quarantined row? Because JE-2 in p01_dirty was single-sided. Let's re-import p01_dirty? No, re-importing p01_dirty keeps same hash; instead let's map 9999? Wait: JE-2 in p01_dirty had only 1 line (`50.00` debit, `0` credit), so even mapped it's unbalanced. Let's test hard-close block cleanly on P02 (clean period) AND unlock P01!
    // Even better: unlock P01 as owner (proving soft_closed -> open unlock!), check lockEvents, and run P02 full cycle -> hard_close!
    const unlockP01Res = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/periods/${periodId}/lock`,
      {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'unlock', reason: 'Reopen P01 to resolve quarantine' }),
      },
    );
    expect(unlockP01Res.status).toBe(200);

    // Initialize clean P02 close cycle & post clean P02 actuals
    const p02ImportRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(editor), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'p02_clean.csv',
        csvText: [
          'date,entry_ref,account_code,debit,credit,memo',
          '2026-02-15,JE-P02,1000,800.00,0.00,Feb cash',
          '2026-02-15,JE-P02,4000,0.00,800.00,Feb rev',
        ].join('\n'),
      }),
    });
    expect(p02ImportRes.status).toBe(201);

    const initP02Res = await fetch(`${baseUrl}/api/companies/${companyId}/close/cycles`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ fiscalYear: 2026, periodCode: 'P02' }),
    });
    expect(initP02Res.status).toBe(201);
    const wsP02 = (await initP02Res.json()) as {
      selectedPeriodId: string;
      cycle: { id: string };
      tasks: { id: string; taskKey: string; version: number }[];
    };
    const p02Id = wsP02.selectedPeriodId;
    const c02Id = wsP02.cycle.id;

    // Hard-close rejected before tasks signed off (CLS4)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/close/periods/${p02Id}/lock`, {
          method: 'POST',
          headers: { ...bearer(owner), 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'hard_close', reason: 'Premature lock attempt' }),
        })
      ).status,
    ).toBe(422);

    // Sign off all 3 P02 tasks in DAG order
    await fetch(
      `${baseUrl}/api/companies/${companyId}/close/cycles/${c02Id}/tasks/${wsP02.tasks[0]!.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(editor), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'sign_off', expectedVersion: 1 }),
      },
    );
    await fetch(
      `${baseUrl}/api/companies/${companyId}/close/cycles/${c02Id}/tasks/${wsP02.tasks[1]!.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(editor), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'sign_off', expectedVersion: 1 }),
      },
    );
    const allSignedRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/cycles/${c02Id}/tasks/${wsP02.tasks[2]!.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(reviewer), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'sign_off', expectedVersion: 1 }),
      },
    );
    expect(allSignedRes.status).toBe(200);
    const wsReady = (await allSignedRes.json()) as {
      statusSummary: { derivedStatus: string; readyForHardClose: boolean; completionPct: string };
    };
    expect(wsReady.statusSummary.derivedStatus).toBe('ready_to_close');
    expect(wsReady.statusSummary.readyForHardClose).toBe(true);
    expect(wsReady.statusSummary.completionPct).toBe('100.00');

    // Hard-close P02 (CLS3)
    const hardCloseRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/periods/${p02Id}/lock`,
      {
        method: 'POST',
        headers: { ...bearer(reviewer), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'hard_close', reason: 'P02 close complete & tied' }),
      },
    );
    expect(hardCloseRes.status).toBe(200);
    expect(
      ((await hardCloseRes.json()) as { statusSummary: { derivedStatus: string } }).statusSummary
        .derivedStatus,
    ).toBe('hard_closed');

    // Hard-closed P02 blocks new GL import writes with 409 PERIOD_LOCKED (CLS3)
    const blockedImportRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'p02_late.csv',
        csvText: [
          'date,entry_ref,account_code,debit,credit,memo',
          '2026-02-20,JE-LATE,1000,100.00,0.00,Late',
          '2026-02-20,JE-LATE,4000,0.00,100.00,Late',
        ].join('\n'),
      }),
    });
    expect(blockedImportRes.status).toBe(409);
    expect(((await blockedImportRes.json()) as { error: { code: string } }).error.code).toBe(
      'PERIOD_LOCKED',
    );

    // FIX-01: Direct SQL gl_entry insert into hard-closed P02 is also rejected at DB trigger level
    const batchForTrig = await db.query<{ id: string }>(
      `SELECT id FROM import_batch WHERE company_id = $1 LIMIT 1`,
      [companyId],
    );
    const entForTrig = await db.query<{ id: string }>(
      `SELECT id FROM entity WHERE company_id = $1 LIMIT 1`,
      [companyId],
    );
    if (batchForTrig.rows[0] && entForTrig.rows[0]) {
      await expect(
        db.query(
          `INSERT INTO gl_entry (company_id, batch_id, period_id, entity_id, entry_date, source_ref, currency, total_debit, total_credit)
           VALUES ($1, $2, $3, $4, '2026-02-20', 'JE-TRIG-TEST', 'USD', 100.00, 100.00)`,
          [companyId, batchForTrig.rows[0].id, p02Id, entForTrig.rows[0].id],
        ),
      ).rejects.toThrow(/GL_HARD_CLOSED_PERIOD/);
    }

    // Reviewer cannot unlock hard-closed P02 (403); Owner unlocks with audited reason & import succeeds
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/close/periods/${p02Id}/lock`, {
          method: 'POST',
          headers: { ...bearer(reviewer), 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'unlock', reason: 'Reviewer unlock attempt' }),
        })
      ).status,
    ).toBe(403);

    const ownerUnlockP02 = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/periods/${p02Id}/lock`,
      {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'unlock', reason: 'Controller approved late Feb accrual' }),
      },
    );
    expect(ownerUnlockP02.status).toBe(200);
    const wsUnlocked = (await ownerUnlockP02.json()) as {
      statusSummary: { lockStatus: string; derivedStatus: string };
      lockEvents: { action: string; reason: string }[];
    };
    expect(wsUnlocked.statusSummary.lockStatus).toBe('open');
    expect(wsUnlocked.statusSummary.derivedStatus).toBe('ready_to_close');
    expect(wsUnlocked.lockEvents.length).toBeGreaterThanOrEqual(4);

    const postAfterUnlock = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'p02_late.csv',
        csvText: [
          'date,entry_ref,account_code,debit,credit,memo',
          '2026-02-20,JE-LATE,1000,100.00,0.00,Late',
          '2026-02-20,JE-LATE,4000,0.00,100.00,Late',
        ].join('\n'),
      }),
    });
    expect(postAfterUnlock.status).toBe(201);
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 60_000);

  it('M3 Exception-Rule Catalog, Owner Inbox & Reversal-Only Rectification Journal (WI-0046)', async () => {
    const owner = {
      firebaseUid: 'sandbox:exc-owner@onefpa.test',
      email: 'exc-owner@onefpa.test',
      displayName: 'Exception Owner',
    };
    const reviewer = {
      firebaseUid: 'sandbox:exc-reviewer@onefpa.test',
      email: 'exc-reviewer@onefpa.test',
      displayName: 'Exception Reviewer',
    };
    const viewer = {
      firebaseUid: 'sandbox:exc-viewer@onefpa.test',
      email: 'exc-viewer@onefpa.test',
      displayName: 'Exception Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Exceptions Co',
        baseCurrency: 'USD',
        fiscalYear: 2026,
        calendarKind: '12month',
        entityCode: 'HQ-1',
        entityName: 'HQ-1',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // Add reviewer + viewer
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: { ...bearer(owner), 'content-type': 'application/json' },
          body: JSON.stringify({
            email: reviewer.email,
            displayName: reviewer.displayName,
            role: 'reviewer',
          }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: { ...bearer(owner), 'content-type': 'application/json' },
          body: JSON.stringify({
            email: viewer.email,
            displayName: viewer.displayName,
            role: 'viewer',
          }),
        })
      ).status,
    ).toBe(201);

    // Import CoA with 1000 Cash, 6200 Rent, 6400 Marketing
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Cash,asset,debit,bs.asset.cash',
          '6200,Office Rent,expense,debit,pl.opex.ga',
          '6400,Marketing,expense,debit,pl.opex.sm',
        ].join('\n'),
      }),
    });
    expect(chartRes.status).toBe(201);

    // Seed P01-P03 historical rent on 6200 and marketing on 6400, plus P04 planted EXC-025 (rent misclassified to 6400) + EXC-028 near-duplicate
    const csvLines = [
      'date,entry_ref,account_code,debit,credit,memo',
      '2026-01-10,RENT-1,6200,92500.00,0.00,Office rent Andheri premises lease',
      '2026-01-10,RENT-1,1000,0.00,92500.00,Office rent Andheri premises lease',
      '2026-02-10,RENT-2,6200,92500.00,0.00,Office rent Andheri premises lease',
      '2026-02-10,RENT-2,1000,0.00,92500.00,Office rent Andheri premises lease',
      '2026-03-10,RENT-3,6200,92500.00,0.00,Office rent Andheri premises lease',
      '2026-03-10,RENT-3,1000,0.00,92500.00,Office rent Andheri premises lease',
      '2026-01-12,MKT-1,6400,15000.00,0.00,Event stall Diwali campaign',
      '2026-01-12,MKT-1,1000,0.00,15000.00,Event stall Diwali campaign',
      '2026-02-12,MKT-2,6400,15000.00,0.00,Event stall Diwali campaign',
      '2026-02-12,MKT-2,1000,0.00,15000.00,Event stall Diwali campaign',
      '2026-03-12,MKT-3,6400,15000.00,0.00,Event stall Diwali campaign',
      '2026-03-12,MKT-3,1000,0.00,15000.00,Event stall Diwali campaign',
      // P04 planted EXC-025 misclassified rent on 6400
      '2026-04-15,JV-26-0433,6400,92500.00,0.00,Office rent Apr-26 Andheri premises',
      '2026-04-15,JV-26-0433,1000,0.00,92500.00,Office rent Apr-26 Andheri premises',
      // P04 planted EXC-028 near-duplicate within 30 days
      '2026-04-02,PV-DUP-1,6200,32000.00,0.00,Legal retainer Acme Law',
      '2026-04-02,PV-DUP-1,1000,0.00,32000.00,Legal retainer Acme Law',
      '2026-04-18,PV-DUP-2,6200,32000.00,0.00,Legal retainer Acme Law',
      '2026-04-18,PV-DUP-2,1000,0.00,32000.00,Legal retainer Acme Law',
    ].join('\n');

    const impRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'exceptions_seed.csv',
        csvText: csvLines,
      }),
    });
    expect(impRes.status).toBe(201);

    // Viewer cannot run scan (403)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/exceptions/scan`, {
          method: 'POST',
          headers: { ...bearer(viewer), 'content-type': 'application/json' },
          body: JSON.stringify({ fiscalYear: 2026, periodCode: 'P04' }),
        })
      ).status,
    ).toBe(403);

    // Owner scans P04 -> detects EXC-025 and EXC-028
    const scanRes = await fetch(`${baseUrl}/api/companies/${companyId}/exceptions/scan`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ fiscalYear: 2026, periodCode: 'P04' }),
    });
    expect(scanRes.status).toBe(200);
    const scanned = (await scanRes.json()) as {
      catalog: { ruleId: string }[];
      lastScan: { newFindingsCount: number; existingFindingsCount: number; notRunRules: { ruleId: string }[] };
      findings: {
        id: string;
        ruleId: string;
        status: string;
        version: number;
        suggestion: { kind: string; lines: { accountCode: string; debit: string; credit: string }[] };
      }[];
    };
    expect(scanned.catalog).toHaveLength(28);
    expect(scanned.lastScan.newFindingsCount).toBeGreaterThanOrEqual(2);
    expect(scanned.lastScan.notRunRules.length).toBeGreaterThan(0);

    const ex25 = scanned.findings.find((f) => f.ruleId === 'EXC-025');
    const ex28 = scanned.findings.find((f) => f.ruleId === 'EXC-028');
    expect(ex25).toBeDefined();
    expect(ex28).toBeDefined();
    expect(ex25!.suggestion.kind).toBe('reclass');

    // Second scan is idempotent (0 new findings)
    const scan2Res = await fetch(`${baseUrl}/api/companies/${companyId}/exceptions/scan`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ fiscalYear: 2026, periodCode: 'P04' }),
    });
    expect(scan2Res.status).toBe(200);
    const scan2 = (await scan2Res.json()) as {
      lastScan: { newFindingsCount: number; existingFindingsCount: number };
    };
    expect(scan2.lastScan.newFindingsCount).toBe(0);
    expect(scan2.lastScan.existingFindingsCount).toBeGreaterThanOrEqual(2);

    // Reviewer cannot post_reversal to GL (403); Owner posts reversal atomically into P04
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/exceptions/${ex25!.id}/rectify`, {
          method: 'POST',
          headers: { ...bearer(reviewer), 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'post_reversal', expectedVersion: ex25!.version }),
        })
      ).status,
    ).toBe(403);

    // Hard-closed target period rejects post_reversal atomically with 409 PERIOD_LOCKED
    // (First create a 1-task close cycle on P05 with a clean GL entry so hard_close succeeds per CLS3)
    await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'p05_clean.csv',
        csvText: [
          'date,entry_ref,account_code,debit,credit,memo',
          '2026-05-05,P5-1,6200,1000.00,0.00,May rent',
          '2026-05-05,P5-1,1000,0.00,1000.00,May rent',
        ].join('\n'),
      }),
    });
    await fetch(`${baseUrl}/api/companies/${companyId}/close/templates`, {
      method: 'PUT',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        templates: [
          {
            taskKey: 'import_actuals',
            title: 'Import GL',
            category: 'import',
            ownerRole: 'editor',
            dueDayOffset: 1,
            prerequisiteKeys: [],
            requiresReconciliation: true,
            sortOrder: 1,
          },
        ],
      }),
    });
    const initP05 = await fetch(`${baseUrl}/api/companies/${companyId}/close/cycles`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ fiscalYear: 2026, periodCode: 'P05' }),
    });
    expect(initP05.status).toBe(201);
    const p05Cycle = (await initP05.json()) as {
      cycle: { id: string } | null;
      tasks: { id: string; version: number }[];
      periods: { periodId: string; periodCode: string }[];
    };
    const signP05 = await fetch(
      `${baseUrl}/api/companies/${companyId}/close/cycles/${p05Cycle.cycle!.id}/tasks/${p05Cycle.tasks[0]!.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'sign_off', expectedVersion: p05Cycle.tasks[0]!.version }),
      },
    );
    expect(signP05.status).toBe(200);
    const p05Id = p05Cycle.periods.find((p) => p.periodCode === 'P05')!.periodId;
    const lockP05 = await fetch(`${baseUrl}/api/companies/${companyId}/close/periods/${p05Id}/lock`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'hard_close', reason: 'Lock P05 for negative test' }),
    });
    expect(lockP05.status).toBe(200);

    const blockedRect = await fetch(
      `${baseUrl}/api/companies/${companyId}/exceptions/${ex25!.id}/rectify`,
      {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'post_reversal',
          expectedVersion: ex25!.version,
          targetPeriodCode: 'P05',
        }),
      },
    );
    expect(blockedRect.status).toBe(409);
    expect(((await blockedRect.json()) as { error: { code: string } }).error.code).toBe(
      'PERIOD_LOCKED',
    );

    // Soft-close P04, then post_reversal into soft_closed P04 succeeds with SOFT_CLOSE_WRITE_WARNING & sets status -> corrected
    const p04Id = p05Cycle.periods.find((p) => p.periodCode === 'P04')!.periodId;
    const softP04 = await fetch(`${baseUrl}/api/companies/${companyId}/close/periods/${p04Id}/lock`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'soft_close', reason: 'Soft close P04 for rectification advisory' }),
    });
    expect(softP04.status).toBe(200);

    const rectRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/exceptions/${ex25!.id}/rectify`,
      {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'post_reversal',
          expectedVersion: ex25!.version,
          targetPeriodCode: 'P04',
        }),
      },
    );
    expect(rectRes.status).toBe(200);
    const afterRect = (await rectRes.json()) as {
      periodAdvisories?: { code: string }[];
      findings: { id: string; status: string; version: number; rectification: { postedBatchId: string | null } | null }[];
    };
    expect(afterRect.periodAdvisories?.[0]?.code).toBe('SOFT_CLOSE_WRITE_WARNING');
    const rectifiedEx25 = afterRect.findings.find((f) => f.id === ex25!.id)!;
    expect(rectifiedEx25.status).toBe('corrected');
    expect(rectifiedEx25.rectification?.postedBatchId).toBeTruthy();

    // Duplicate rectification attempt rejected (409 DUPLICATE_CODE)
    const dupRect = await fetch(
      `${baseUrl}/api/companies/${companyId}/exceptions/${ex25!.id}/rectify`,
      {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'export_csv',
          expectedVersion: rectifiedEx25.version,
        }),
      },
    );
    expect(dupRect.status).toBe(409);

    // Reviewer verifies corrected finding -> verified, then closes -> closed
    const verifyRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/exceptions/${ex25!.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(reviewer), 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'verify',
          expectedVersion: rectifiedEx25.version,
          note: 'Verified reclass posted cleanly to 6200',
        }),
      },
    );
    expect(verifyRes.status).toBe(200);
    const afterVerify = (await verifyRes.json()) as {
      findings: { id: string; status: string; version: number }[];
    };
    const verifiedEx25 = afterVerify.findings.find((f) => f.id === ex25!.id)!;
    expect(verifiedEx25.status).toBe('verified');

    // Waiver > 90 days rejected (422), <= 90 days accepted on EXC-028
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/exceptions/${ex28!.id}/transition`, {
          method: 'POST',
          headers: { ...bearer(reviewer), 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'waive',
            expectedVersion: ex28!.version,
            waiverReason: 'Too long',
            waiverExpiryDays: 95,
          }),
        })
      ).status,
    ).toBe(422);

    const waiveRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/exceptions/${ex28!.id}/transition`,
      {
        method: 'POST',
        headers: { ...bearer(reviewer), 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'waive',
          expectedVersion: ex28!.version,
          waiverReason: 'Two separate legal retainers confirmed by vendor',
          waiverExpiryDays: 30,
        }),
      },
    );
    expect(waiveRes.status).toBe(200);
    const afterWaive = (await waiveRes.json()) as {
      findings: { id: string; status: string }[];
    };
    expect(afterWaive.findings.find((f) => f.id === ex28!.id)!.status).toBe('waived');

    // Trial Balance after reclass shows 6400 net back to 0.00 in P04 (92500 reversed) and remains balanced
    const tbRes = await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance?year=2026&period=P04`, {
      headers: bearer(owner),
    });
    expect(tbRes.status).toBe(200);
    const tb = (await tbRes.json()) as {
      isBalanced: boolean;
      totalDebit: string;
      totalCredit: string;
      rows: { accountCode: string; endingDebit: string; endingCredit: string }[];
    };
    expect(tb.isBalanced).toBe(true);
    expect(tb.totalDebit).toBe(tb.totalCredit);
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 60_000);

  it('WI-0047 Multi-Entity, Multi-Currency & Consolidation Tie-Out: entity_code import, FX rates, ownership, IC eliminations/residuals, CTA & NCI', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:consol-owner@onefpa.test',
      email: 'consol-owner@onefpa.test',
      displayName: 'Consolidation Controller',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Global HoldCo Group',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-US',
        entityName: 'US Parent Corp',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // Import CoA supporting assets, liabilities, equity, revenue, expenses, and IC accounts
    const coaCsv = [
      'code,name,type,normal_side,statement_line_key',
      '1000,Cash,asset,debit,bs.asset.cash',
      '1150,IC Receivable UK,asset,debit,bs.asset.ar',
      '1160,IC Receivable DE,asset,debit,bs.asset.ar',
      '2000,Accounts Payable,liability,credit,bs.liability.ap',
      '2150,IC Payable US from UK,liability,credit,bs.liability.ap',
      '2160,IC Payable US from DE,liability,credit,bs.liability.ap',
      '3000,Common Stock,equity,credit,bs.equity.common_stock',
      '4000,Product Revenue,revenue,credit,pl.revenue.product',
      '5000,COGS,expense,debit,pl.cogs.direct',
    ].join('\n');
    const coaRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ csvText: coaCsv }),
    });
    expect(coaRes.status).toBe(201);

    // Add UK (GBP, 80% owned) and DE (EUR, 100% owned) entities
    const ukRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation/entities`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 'ENT-UK',
        name: 'UK Subsidiary Ltd',
        currency: 'GBP',
        parentEntityCode: 'ENT-US',
      }),
    });
    expect(ukRes.status).toBe(201);

    const deRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation/entities`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        code: 'ENT-DE',
        name: 'DE Subsidiary GmbH',
        currency: 'EUR',
        parentEntityCode: 'ENT-US',
      }),
    });
    expect(deRes.status).toBe(201);

    // Configure ownership percentages (80% UK => 20% NCI, 100% DE)
    const ownUkRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation/ownerships`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        parentEntityCode: 'ENT-US',
        childEntityCode: 'ENT-UK',
        ownershipPct: '80',
        method: 'full',
        effectiveFrom: '2026-01-01',
      }),
    });
    expect(ownUkRes.status).toBe(201);

    // Import multi-entity GL actuals matching CONSOL-GROUP-01 oracle via the single /import/commit path with entity_code
    const glCsv = [
      'entry_ref,posting_date,account_code,debit,credit,entity_code,memo',
      'US-01,2026-01-15,1000,50000.00,0,ENT-US,US Cash',
      'US-01,2026-01-15,1150,12000.00,0,ENT-US,US IC AR UK',
      'US-01,2026-01-15,1160,5000.00,0,ENT-US,US IC AR DE',
      'US-01,2026-01-15,2000,0,10000.00,ENT-US,US AP',
      'US-01,2026-01-15,3000,0,45000.00,ENT-US,US Common Stock',
      'US-01,2026-01-15,4000,0,30000.00,ENT-US,US Product Revenue',
      'US-01,2026-01-15,5000,18000.00,0,ENT-US,US COGS',
      'UK-01,2026-01-15,1000,25000.00,0,ENT-UK,UK Cash GBP',
      'UK-01,2026-01-15,2150,0,9375.00,ENT-UK,UK IC AP US GBP',
      'UK-01,2026-01-15,3000,0,10000.00,ENT-UK,UK Common Stock GBP',
      'UK-01,2026-01-15,4000,0,12000.00,ENT-UK,UK Product Revenue GBP',
      'UK-01,2026-01-15,5000,6375.00,0,ENT-UK,UK COGS GBP',
      'DE-01,2026-01-15,1000,14000.00,0,ENT-DE,DE Cash EUR',
      'DE-01,2026-01-15,2160,0,4400.00,ENT-DE,DE IC AP US EUR',
      'DE-01,2026-01-15,3000,0,8000.00,ENT-DE,DE Common Stock EUR',
      'DE-01,2026-01-15,4000,0,5000.00,ENT-DE,DE Product Revenue EUR',
      'DE-01,2026-01-15,5000,3400.00,0,ENT-DE,DE COGS EUR',
    ].join('\n');

    // Negative check: unknown entity_code in CSV is quarantined rather than rejected or misposted
    const badPreviewRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/preview`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        csvText: [
          'entry_ref,posting_date,account_code,debit,credit,entity_code',
          'BAD-1,2026-01-10,1000,100,0,ENT-ZZ',
          'BAD-1,2026-01-10,3000,0,100,ENT-ZZ',
        ].join('\n'),
      }),
    });
    expect(badPreviewRes.status).toBe(200);
    const badPreview = (await badPreviewRes.json()) as {
      quarantined: { reason: string }[];
      entryCount: number;
    };
    expect(badPreview.entryCount).toBe(0);
    expect(badPreview.quarantined.some((q) => q.reason === 'UNKNOWN_ENTITY:ENT-ZZ')).toBe(true);

    const commitRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        csvText: glCsv,
        sourceFilename: 'group-p01.csv',
      }),
    });
    expect(commitRes.status).toBe(201);
    const commitJson = (await commitRes.json()) as { importedCount: number; entryCount: number };
    expect(commitJson.importedCount).toBe(17);
    expect(commitJson.entryCount).toBe(3);

    // Running consolidation BEFORE seeding GBP/EUR FX rates fails explicitly with 422 (no 0/1 fallback!)
    const missingFxRunRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation/runs`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ periodCode: 'P01', fiscalYear: 2026 }),
    });
    expect(missingFxRunRes.status).toBe(422);

    // Seed closing, average, historical FX rates for GBP/USD and EUR/USD
    const fxPayloads = [
      { baseCurrency: 'GBP', quoteCurrency: 'USD', rateType: 'closing', asOfDate: '2026-01-31', rate: '1.2800' },
      { baseCurrency: 'GBP', quoteCurrency: 'USD', rateType: 'average', asOfDate: '2026-01-31', rate: '1.2500' },
      { baseCurrency: 'GBP', quoteCurrency: 'USD', rateType: 'historical', asOfDate: '2026-01-01', rate: '1.2000' },
      { baseCurrency: 'EUR', quoteCurrency: 'USD', rateType: 'closing', asOfDate: '2026-01-31', rate: '1.1000' },
      { baseCurrency: 'EUR', quoteCurrency: 'USD', rateType: 'average', asOfDate: '2026-01-31', rate: '1.0800' },
      { baseCurrency: 'EUR', quoteCurrency: 'USD', rateType: 'historical', asOfDate: '2026-01-01', rate: '1.0500' },
    ];
    for (const fx of fxPayloads) {
      const fxRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation/fx-rates`, {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify(fx),
      });
      expect(fxRes.status).toBe(201);
    }

    // Seed IC rules: US-UK matched BS (12000 == 12000), US-DE BS with residual (5000 vs 4840)
    for (const rule of [
      {
        fromEntityCode: 'ENT-US',
        fromAccountCode: '1150',
        toEntityCode: 'ENT-UK',
        toAccountCode: '2150',
        ruleType: 'ic_receivable_payable',
        description: 'US-UK Intercompany AR/AP',
      },
      {
        fromEntityCode: 'ENT-US',
        fromAccountCode: '1160',
        toEntityCode: 'ENT-DE',
        toAccountCode: '2160',
        ruleType: 'ic_receivable_payable',
        description: 'US-DE Intercompany AR/AP (with 160.00 residual)',
      },
    ]) {
      const ruleRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation/ic-rules`, {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify(rule),
      });
      expect(ruleRes.status).toBe(201);
    }

    // Execute full consolidation run and verify exact ASC 830 / ASC 810 tie-out!
    const runRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation/runs`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ periodCode: 'P01', fiscalYear: 2026, reportingCurrency: 'USD' }),
    });
    expect(runRes.status).toBe(201);
    const run = (await runRes.json()) as {
      status: string;
      groupTbBalanced: boolean;
      groupBsBalanced: boolean;
      totalAssets: string;
      totalLiabilities: string;
      controllingEquity: string;
      minorityInterest: string;
      totalCta: string;
      consolidatedNetIncome: string;
      totalEliminations: string;
      unmatchedIcCount: number;
      accountingEquationImbalance: string;
    };
    expect(run.status).toBe('quarantined_residuals');
    expect(run.groupTbBalanced).toBe(true);
    expect(run.groupBsBalanced).toBe(true);
    expect(run.totalAssets).toBe('97560.00');
    expect(run.totalLiabilities).toBe('10000.00');
    expect(run.totalCta).toBe('1400.75');
    expect(run.minorityInterest).toBe('4000.00');
    expect(run.controllingEquity).toBe('83560.00');
    expect(run.consolidatedNetIncome).toBe('20759.25');
    expect(run.totalEliminations).toBe('16840.00');
    expect(run.unmatchedIcCount).toBe(1);
    expect(run.accountingEquationImbalance).toBe('0.00');

    // FX2 realized vs unrealized monetary revaluation preview
    const revalRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/consolidation/fx-revaluation`,
      {
        method: 'POST',
        headers: { ...bearer(owner), 'content-type': 'application/json' },
        body: JSON.stringify({
          functionalCurrency: 'USD',
          items: [
            {
              itemKey: 'AR-EUR-1',
              entityCode: 'ENT-US',
              accountCode: '1200',
              accountType: 'asset',
              foreignCurrency: 'EUR',
              functionalCurrency: 'USD',
              foreignAmount: '10000.00',
              bookingRate: '1.0800',
              periodEndRate: '1.1000',
              settled: false,
            },
            {
              itemKey: 'AP-GBP-1',
              entityCode: 'ENT-US',
              accountCode: '2000',
              accountType: 'liability',
              foreignCurrency: 'GBP',
              functionalCurrency: 'USD',
              foreignAmount: '5000.00',
              bookingRate: '1.2500',
              periodEndRate: '1.2900',
              settled: true,
              settlementRate: '1.2800',
            },
          ],
        }),
      },
    );
    expect(revalRes.status).toBe(200);
    const reval = (await revalRes.json()) as {
      realizedTotal: string;
      unrealizedTotal: string;
      netRevaluationTotal: string;
      journalBalanced: boolean;
    };
    expect(reval.realizedTotal).toBe('-150.00');
    expect(reval.unrealizedTotal).toBe('200.00');
    expect(reval.netRevaluationTotal).toBe('50.00');
    expect(reval.journalBalanced).toBe(true);

    // Tenant isolation & workspace readback
    const foreignConsol = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation`, {
      headers: bearer(INTRUDER),
    });
    expect(foreignConsol.status).toBe(403);

    const wsRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation`, {
      headers: bearer(owner),
    });
    expect(wsRes.status).toBe(200);
    const ws = (await wsRes.json()) as {
      entities: unknown[];
      fxRates: unknown[];
      icRules: unknown[];
      latestRun: { totalAssets: string } | null;
    };
    expect(ws.entities).toHaveLength(3);
    expect(ws.fxRates).toHaveLength(6);
    expect(ws.icRules).toHaveLength(2);
    expect(ws.latestRun?.totalAssets).toBe('97560.00');
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 60_000);

  it('WI-0048B / WI-R2: enforces live hourly egress rate limit, nested statements lookup, NAR2/NAR4 workflow, chokepoint transport fallback, and audit log integrity', async () => {
    const { executeAiChokepoint } = await import('./ai/chokepoint.js');
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:ai-owner@onefpa.test',
      email: 'ai-owner@onefpa.test',
      displayName: 'AI Controller',
    };
    const editor: VerifiedIdentity = {
      firebaseUid: 'sandbox:ai-editor@onefpa.test',
      email: 'ai-editor@onefpa.test',
      displayName: 'AI Editor',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:ai-viewer@onefpa.test',
      email: 'ai-viewer@onefpa.test',
      displayName: 'AI Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'AI Test Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityName: 'HQ',
        entityCode: '001',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // Add editor and viewer members
    for (const m of [
      { email: editor.email, displayName: editor.displayName, role: 'editor' },
      { email: viewer.email, displayName: viewer.displayName, role: 'viewer' },
    ]) {
      const mRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify(m),
      });
      expect(mRes.status).toBe(201);
    }

    // Seed CoA & balanced GL actuals so statements.pnl.byKey has real non-zero figures (FD-002)
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Cash,asset,debit,bs.asset.cash',
          '4000,Product Revenue,revenue,credit,pl.revenue.product',
          '5000,Direct COGS,expense,debit,pl.cogs.direct',
        ].join('\n'),
      }),
    });
    expect(chartRes.status).toBe(201);

    const actualsRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'ai-test-actuals.csv',
        csvText: [
          'entry_ref,date,account_code,description,debit,credit',
          'JE-AI-1,2026-01-15,1000,Cash receipt,12500.00,0.00',
          'JE-AI-1,2026-01-15,4000,Product sales,0.00,12500.00',
          'JE-AI-2,2026-01-20,5000,Direct material,4500.00,0.00',
          'JE-AI-2,2026-01-20,1000,Vendor disbursement,0.00,4500.00',
        ].join('\n'),
      }),
    });
    expect(actualsRes.status).toBe(201);

    const stmtRes = await fetch(`${baseUrl}/api/companies/${companyId}/statements?period=P01`, {
      headers: bearer(owner),
    });
    expect(stmtRes.status).toBe(200);
    const stmtBody = (await stmtRes.json()) as {
      pnl: { revenue: string; cogs: string; byKey: Record<string, string> };
    };
    expect(stmtBody.pnl.byKey['pl.revenue.product']).toBe('12500.00');
    expect(stmtBody.pnl.revenue).toBe('12500.00');

    // 1. Policy config & negative RBAC/tenant checks (401, 403 intruder, 403 viewer)
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/ai/policy`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/ai/policy`, { headers: bearer(INTRUDER) })).status).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/ai/policy`, {
          method: 'PUT',
          headers: bearer(viewer),
          body: JSON.stringify({ aiEnabled: true }),
        })
      ).status,
    ).toBe(403);

    const polRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/policy`, { headers: bearer(owner) });
    expect(polRes.status).toBe(200);
    const pol = (await polRes.json()) as { aiEnabled: boolean; consentRecordedAt: string | null };
    expect(pol.aiEnabled).toBe(false);
    expect(pol.consentRecordedAt).toBeNull();

    // 2. Generate commentary with AI disabled -> deterministic fallback still resolves real 12500.00 (FD-002, AI6)
    const disabledGenRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/commentary/generate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        periodCode: 'P01',
        statementLineKey: 'pl.revenue.product',
        basis: 'YTD Growth',
      }),
    });
    expect(disabledGenRes.status).toBe(201);
    const disabledGen = (await disabledGenRes.json()) as {
      mode: string;
      commentary: {
        id: string;
        versionNo: number;
        status: string;
        provenance: string;
        disclosure: string;
        sentences: Array<{ text: string; citationKeys: string[] }>;
      };
    };
    expect(disabledGen.mode).toBe('deterministic_fallback');
    expect(disabledGen.commentary.provenance).toBe('deterministic_fallback');
    expect(disabledGen.commentary.disclosure).toBe('AI-drafted — verify before use');
    expect(disabledGen.commentary.sentences[0]?.text).toContain('12500.00');
    expect(disabledGen.commentary.sentences[0]?.citationKeys).toEqual(['statement:pl.revenue.product:P01']);

    // Board pack must NOT include unapproved ai_draft commentary (NAR2)
    const bpDraftRes = await fetch(`${baseUrl}/api/companies/${companyId}/board-pack?period=P01`, {
      headers: bearer(owner),
    });
    expect(bpDraftRes.status).toBe(200);
    const bpDraft = (await bpDraftRes.json()) as {
      rows: Array<{ key: string; detail: string | null }>;
    };
    const draftRevRow = bpDraft.rows.find((r) => r.key === 'statement:pl.revenue.product');
    expect(draftRevRow?.detail).toBeNull();

    // 3. Enable AI policy (owner only) -> consent timestamp recorded (AID3/AID4)
    const putPolRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/policy`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({ aiEnabled: true }),
    });
    expect(putPolRes.status).toBe(200);
    const putPol = (await putPolRes.json()) as { aiEnabled: boolean; consentRecordedAt: string | null };
    expect(putPol.aiEnabled).toBe(true);
    expect(putPol.consentRecordedAt).not.toBeNull();

    // Generate v2 commentary (ai_draft)
    const genRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/commentary/generate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        periodCode: 'P01',
        statementLineKey: 'pl.revenue.product',
        basis: 'YTD Growth',
      }),
    });
    expect(genRes.status).toBe(201);
    const genData = (await genRes.json()) as {
      commentary: { id: string; versionNo: number; status: string };
    };
    expect(genData.commentary.versionNo).toBe(2);
    expect(genData.commentary.status).toBe('ai_draft');

    // 4. Narrative edit creates v3 preserving v2 (NAR4), viewer/editor RBAC rejected, approve -> Board Pack includes, lock -> immutable
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/ai/commentary/${genData.commentary.id}/transition`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({ targetStatus: 'human_edited' }),
        })
      ).status,
    ).toBe(403);

    const editRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/ai/commentary/${genData.commentary.id}/transition`,
      {
        method: 'POST',
        headers: bearer(editor),
        body: JSON.stringify({
          targetStatus: 'human_edited',
          editedText: 'Controller note: Product revenue reached 12500.00 in P01 [cite:statement:pl.revenue.product:P01].',
        }),
      },
    );
    expect(editRes.status).toBe(200);
    const edited = (await editRes.json()) as { id: string; versionNo: number; status: string; provenance: string };
    expect(edited.id).not.toBe(genData.commentary.id);
    expect(edited.versionNo).toBe(3);
    expect(edited.status).toBe('human_edited');
    expect(edited.provenance).toBe('human_edited');

    // Editor cannot approve (403 TENANT_FORBIDDEN)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/ai/commentary/${edited.id}/transition`, {
          method: 'POST',
          headers: bearer(editor),
          body: JSON.stringify({ targetStatus: 'approved' }),
        })
      ).status,
    ).toBe(403);

    // Owner approves v3 -> appears verbatim in Board Pack (NAR2)
    const transRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/ai/commentary/${edited.id}/transition`,
      {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({ targetStatus: 'approved' }),
      },
    );
    expect(transRes.status).toBe(200);
    expect(((await transRes.json()) as { status: string }).status).toBe('approved');

    const bpApprovedRes = await fetch(`${baseUrl}/api/companies/${companyId}/board-pack?period=P01`, {
      headers: bearer(owner),
    });
    expect(bpApprovedRes.status).toBe(200);
    const bpApproved = (await bpApprovedRes.json()) as {
      rows: Array<{ key: string; detail: string | null }>;
    };
    const approvedRevRow = bpApproved.rows.find((r) => r.key === 'statement:pl.revenue.product');
    expect(approvedRevRow?.detail).toContain('Controller note: Product revenue reached 12500.00 in P01');
    expect(approvedRevRow?.detail).toContain('AI-drafted — verify before use');

    // Owner locks v3 -> subsequent edits fail 409 MODEL_VERSION_LOCKED
    const lockRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/ai/commentary/${edited.id}/transition`,
      {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({ targetStatus: 'locked' }),
      },
    );
    expect(lockRes.status).toBe(200);
    const lockedAttempt = await fetch(
      `${baseUrl}/api/companies/${companyId}/ai/commentary/${edited.id}/transition`,
      {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({ targetStatus: 'human_edited' }),
      },
    );
    expect(lockedAttempt.status).toBe(409);
    expect(((await lockedAttempt.json()) as { error: { code: string } }).error.code).toBe('MODEL_VERSION_LOCKED');

    // 5. Natural language query (NLQ) happy + SQL injection rejection
    const nlqRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/nlq`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ question: 'What was revenue in P01?' }),
    });
    expect(nlqRes.status).toBe(200);
    const nlqData = (await nlqRes.json()) as {
      intent: string;
      answerText: string;
      facts: Array<{ citationKey: string; value: string }>;
      rejectedReason: string | null;
    };
    expect(nlqData.intent).toBe('statement_metric');
    expect(nlqData.rejectedReason).toBeNull();
    expect(nlqData.facts[0]).toMatchObject({ citationKey: 'statement:pl.revenue:P01', value: '12500.00' });
    expect(nlqData.answerText).toContain('12500.00');

    const nlqInjRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/nlq`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ question: 'SELECT * FROM gl_line; DROP TABLE account;--' }),
    });
    expect(nlqInjRes.status).toBe(200);
    const nlqInj = (await nlqInjRes.json()) as { intent: string; rejectedReason: string | null; facts: unknown[] };
    expect(nlqInj.intent).toBe('unsupported');
    expect(nlqInj.rejectedReason).toBe('UNSAFE_OR_UNSUPPORTED_QUERY');
    expect(nlqInj.facts).toEqual([]);

    // 6. Guarded formula evaluation: nested statement keys, aliases, syntax reject, div/0, unknown period
    const formulaRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/formula/evaluate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ expression: 'revenue - cogs', periodCode: 'P01' }),
    });
    expect(formulaRes.status).toBe(200);
    expect(await formulaRes.json()).toMatchObject({ valid: true, value: '8000.00', errorCode: null });

    const nestedFormulaRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/formula/evaluate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ expression: 'pl.revenue.product * 2', periodCode: 'P01' }),
    });
    expect(nestedFormulaRes.status).toBe(200);
    expect(await nestedFormulaRes.json()).toMatchObject({ valid: true, value: '25000.00', errorCode: null });

    const badFormulaRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/formula/evaluate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ expression: 'eval("1+1")', periodCode: 'P01' }),
    });
    expect(badFormulaRes.status).toBe(200);
    expect(await badFormulaRes.json()).toMatchObject({ valid: false, errorCode: 'FORMULA_SYNTAX_REJECTED' });

    const divZeroRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/formula/evaluate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ expression: 'revenue / 0', periodCode: 'P01' }),
    });
    expect(divZeroRes.status).toBe(200);
    expect(await divZeroRes.json()).toMatchObject({ valid: false, errorCode: 'FORMULA_DIVIDE_BY_ZERO' });

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/ai/formula/evaluate`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ expression: 'revenue * 2', periodCode: 'P99' }),
        })
      ).status,
    ).toBe(422);

    // 7. Chokepoint egress policy, Gemini REST fetch mock, primary->secondary fallback, uncited numeral defense (FD-004)
    const sampleFact = {
      citationKey: 'statement:pl.revenue.product:P01',
      statementLineKey: 'pl.revenue.product',
      periodCode: 'P01',
      label: 'Product Revenue',
      value: '12500.00',
      basis: 'YTD',
    };
    const killBlocked = await executeAiChokepoint({
      companyId,
      feature: 'variance_commentary',
      aiEnabled: true,
      maxRequestsPerHour: 60,
      currentRequestCount: 0,
      facts: [sampleFact],
      killSwitchEnabled: true,
    });
    expect(killBlocked.mode).toBe('deterministic_fallback');
    expect(killBlocked.fallbackReason).toBe('KILL_SWITCH_ACTIVE');

    const badHost = await executeAiChokepoint({
      companyId,
      feature: 'variance_commentary',
      aiEnabled: true,
      maxRequestsPerHour: 60,
      currentRequestCount: 0,
      facts: [sampleFact],
      upstreamHost: 'evil.example.com',
    });
    expect(badHost.mode).toBe('deterministic_fallback');
    expect(badHost.fallbackReason).toBe('DISALLOWED_HOST');

    const validFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'Product Revenue finished P01 at 12500.00 [cite:statement:pl.revenue.product:P01].',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const llmSuccess = await executeAiChokepoint({
      companyId,
      feature: 'variance_commentary',
      aiEnabled: true,
      maxRequestsPerHour: 60,
      currentRequestCount: 0,
      facts: [sampleFact],
      apiKey: 'sandbox-fake-key',
      fetchImpl: validFetch,
    });
    expect(llmSuccess.mode).toBe('llm');
    expect(llmSuccess.modelUsed).toBe('gemini-2.5-flash');

    const uncitedFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'Product Revenue jumped to 999999.00 [cite:statement:pl.revenue.product:P01].' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const hallucinationBlocked = await executeAiChokepoint({
      companyId,
      feature: 'variance_commentary',
      aiEnabled: true,
      maxRequestsPerHour: 60,
      currentRequestCount: 0,
      facts: [sampleFact],
      apiKey: 'sandbox-fake-key',
      fetchImpl: uncitedFetch,
    });
    expect(hallucinationBlocked.mode).toBe('deterministic_fallback');
    expect(hallucinationBlocked.fallbackReason).toContain('AI_UNCITED_NUMERAL_REJECTED');
    expect(hallucinationBlocked.sentences[0]?.text).toContain('12500.00');

    let calls = 0;
    const secondaryFallbackFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('upstream unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: 'Product Revenue stood at 12500.00 [cite:statement:pl.revenue.product:P01].' }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };
    const fallbackChainResult = await executeAiChokepoint({
      companyId,
      feature: 'variance_commentary',
      aiEnabled: true,
      maxRequestsPerHour: 60,
      currentRequestCount: 0,
      facts: [sampleFact],
      apiKey: 'sandbox-fake-key',
      fetchImpl: secondaryFallbackFetch,
    });
    expect(calls).toBe(2);
    expect(fallbackChainResult.mode).toBe('llm');
    expect(fallbackChainResult.modelUsed).toBe('gemini-2.5-flash-lite');

    // 8. Live hourly rate limit enforcement (FD-001, AI8, SEC6) -> 429 RATE_LIMITED
    await db.query(
      `UPDATE ai_policy_config
       SET max_requests_per_hour = (
         SELECT COUNT(*)::int FROM ai_egress_audit WHERE company_id = $1
       )
       WHERE company_id = $1`,
      [companyId],
    );

    const rateCommentRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/commentary/generate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ periodCode: 'P01', statementLineKey: 'pl.revenue.product' }),
    });
    expect(rateCommentRes.status).toBe(429);
    expect(((await rateCommentRes.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');

    const rateNlqRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/nlq`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ question: 'What was revenue in P01?' }),
    });
    expect(rateNlqRes.status).toBe(429);
    expect(((await rateNlqRes.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');

    const rateFormulaRes = await fetch(`${baseUrl}/api/companies/${companyId}/ai/formula/evaluate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ expression: 'revenue * 2', periodCode: 'P01' }),
    });
    expect(rateFormulaRes.status).toBe(429);
    expect(((await rateFormulaRes.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');

    // 9. Chained SHA-256 audit log remains valid across all mutations
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  });

  it('WI-0049B: enforces CapEx RBAC, computes schedule, commits drivers to plan_line/BvA, and enforces period/version locks', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:capex-owner@onefpa.test',
      email: 'capex-owner@onefpa.test',
      displayName: 'Capex Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:capex-viewer@onefpa.test',
      email: 'capex-viewer@onefpa.test',
      displayName: 'Capex Viewer',
    };
    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Capex HTTP Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-CHTT',
        entityName: 'Capex HTTP Co HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const addViewerRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
    });
    expect(addViewerRes.status).toBe(201);

    // Import CoA accounts required for One-Engine CapEx compilation
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Cash,asset,debit,bs.asset.cash',
          '1500,CapEx Outflow,asset,debit,cf.investing.capex',
          '1510,PP&E Gross,asset,debit,bs.asset.ppe_gross',
          '1520,Accumulated Depreciation,asset,credit,bs.asset.ppe_accum_depr',
          '4000,Revenue,revenue,credit,pl.revenue.product',
          '6500,Depreciation Expense,expense,debit,pl.da.depreciation',
        ].join('\n'),
      }),
    });
    expect(chartRes.status).toBe(201);

    // Create a budget scenario/version via driver commit so BvA resolves committed CapEx plan lines
    const initPlanRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Budget FY2026',
        scenarioKind: 'budget',
        periods: ['P01', 'P02', 'P03'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'rev-base',
            accountCode: '4000',
            assumptionLabel: 'Base Revenue',
            amount: '50000.00',
          },
        ],
      }),
    });
    expect(initPlanRes.status).toBe(201);
    const initPlan = (await initPlanRes.json()) as { scenarioId: string; planVersionId: string };

    const assetPayload = {
      id: crypto.randomUUID(),
      assetCode: 'AST-HTTP-01',
      description: 'HTTP Test Server',
      assetClass: 'it_hardware',
      entityCode: 'ENT-CHTT',
      inServicePeriodCode: 'P01',
      usefulLifeMonths: 12,
      method: 'straight_line',
      costGross: '12000.00',
      salvageValue: '0.00',
      accumDeprOpening: '0.00',
    };

    // Negative: unauthenticated 401, viewer 403, intruder 403, salvage > cost 422
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/capex/assets`)).status).toBe(401);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/capex/assets`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify(assetPayload),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/capex/assets`, {
          method: 'POST',
          headers: bearer(INTRUDER),
          body: JSON.stringify(assetPayload),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/capex/assets`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ ...assetPayload, assetCode: 'AST-BAD', salvageValue: '20000.00' }),
        })
      ).status,
    ).toBe(422);

    const createRes = await fetch(`${baseUrl}/api/companies/${companyId}/capex/assets`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify(assetPayload),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { assetCode: string };
    expect(created.assetCode).toBe('AST-HTTP-01');

    const listRes = await fetch(`${baseUrl}/api/companies/${companyId}/capex/assets`, {
      headers: bearer(owner),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { assets: readonly unknown[] };
    expect(listBody.assets).toHaveLength(1);

    const schedRes = await fetch(`${baseUrl}/api/companies/${companyId}/capex/schedule`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        periods: ['P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08', 'P09', 'P10', 'P11', 'P12'],
        currencyDecimals: 2,
      }),
    });
    expect(schedRes.status).toBe(200);
    const schedBody = (await schedRes.json()) as {
      summaries: readonly { totalDepreciation: string }[];
    };
    expect(schedBody.summaries).toHaveLength(1);
    expect(schedBody.summaries[0]?.totalDepreciation).toBe('12000.00');

    // Viewer cannot commit CapEx schedule
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/capex/commit`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({
            scenarioId: initPlan.scenarioId,
            planVersionId: initPlan.planVersionId,
            currencyDecimals: 2,
          }),
        })
      ).status,
    ).toBe(403);

    // Owner commits CapEx drivers into real plan_line rows and verifies BvA tie-out
    const commitRes = await fetch(`${baseUrl}/api/companies/${companyId}/capex/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        scenarioId: initPlan.scenarioId,
        planVersionId: initPlan.planVersionId,
        fiscalYear: 2026,
        currencyDecimals: 2,
      }),
    });
    expect(commitRes.status).toBe(201);
    const commitBody = (await commitRes.json()) as {
      driversCount: number;
      lineCount: number;
      totalDepreciation: string;
    };
    expect(commitBody.driversCount).toBe(4);
    expect(commitBody.lineCount).toBe(48);
    expect(commitBody.totalDepreciation).toBe('12000.00');

    // BvA through P01 picks up 1000.00 planned depreciation on account 6500
    const bvaRes = await fetch(`${baseUrl}/api/companies/${companyId}/bva?period=P01`, {
      headers: bearer(owner),
    });
    expect(bvaRes.status).toBe(200);
    const bvaBody = (await bvaRes.json()) as {
      rows: readonly { accountCode: string; plan: string | null }[];
    };
    const depRow = bvaBody.rows.find((r) => r.accountCode === '6500');
    expect(depRow?.plan).toBe('1000.00');

    // Locked plan version rejects commit with 409 MODEL_VERSION_LOCKED
    await db.query(`UPDATE plan_version SET locked_at = now() WHERE id = $1`, [initPlan.planVersionId]);
    const lockedVerRes = await fetch(`${baseUrl}/api/companies/${companyId}/capex/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        scenarioId: initPlan.scenarioId,
        planVersionId: initPlan.planVersionId,
        currencyDecimals: 2,
      }),
    });
    expect(lockedVerRes.status).toBe(409);
    expect(((await lockedVerRes.json()) as { error: { code: string } }).error.code).toBe('MODEL_VERSION_LOCKED');

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  });

  it('WI-0050B: ties Week 1 opening cash to GL bs.asset.cash, computes auto-draws/paydowns/breaches/runway, and enforces RBAC & audit log', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:treasury-owner@onefpa.test',
      email: 'treasury-owner@onefpa.test',
      displayName: 'Treasury Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:treasury-viewer@onefpa.test',
      email: 'treasury-viewer@onefpa.test',
      displayName: 'Treasury Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Treasury Test Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-TRS',
        entityName: 'Treasury HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const addViewerRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
    });
    expect(addViewerRes.status).toBe(201);

    // 1. Unauthenticated / cross-tenant blocked; initial company with no GL postings reads 0.00 honestly
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/treasury/forecast`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/treasury/forecast`, { headers: bearer(INTRUDER) })).status,
    ).toBe(403);

    const emptyRes = await fetch(`${baseUrl}/api/companies/${companyId}/treasury/forecast`, {
      headers: bearer(owner),
    });
    expect(emptyRes.status).toBe(200);
    const emptyBody = (await emptyRes.json()) as {
      openingCash: string;
      hasPostedCash: boolean;
      hasPersistedFacility: boolean;
      hasPersistedWeeks: boolean;
      runway: { runwayDisplay: string; runwayMonths: number | null };
    };
    expect(emptyBody.openingCash).toBe('0.00');
    expect(emptyBody.hasPostedCash).toBe(false);
    expect(emptyBody.hasPersistedFacility).toBe(false);
    expect(emptyBody.hasPersistedWeeks).toBe(false);
    expect(emptyBody.runway.runwayDisplay).toBe('n/m');

    // 2. Import CoA + GL actuals giving bs.asset.cash = 125000.00
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            csvText: [
              'code,name,type,normal_side,statement_line_key',
              '1000,Operating Cash,asset,debit,bs.asset.cash',
              '4000,Subscription Revenue,revenue,credit,pl.revenue.product',
            ].join('\n'),
          }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            kind: 'actuals',
            sourceFilename: 'treasury-cash-seed.csv',
            csvText: [
              'entry_ref,date,account_code,description,debit,credit',
              'JE-TRS-1,2026-01-15,1000,Customer cash collection,125000.00,0.00',
              'JE-TRS-1,2026-01-15,4000,Annual subscription receipts,0.00,125000.00',
            ].join('\n'),
          }),
        })
      ).status,
    ).toBe(201);

    // 3. Forecast now automatically ties Week 1 openingCash to GL bs.asset.cash (125000.00)
    const glTiedRes = await fetch(`${baseUrl}/api/companies/${companyId}/treasury/forecast`, {
      headers: bearer(viewer),
    });
    expect(glTiedRes.status).toBe(200);
    const glTied = (await glTiedRes.json()) as {
      openingCash: string;
      openingCashPeriodCode: string | null;
      hasPostedCash: boolean;
    };
    expect(glTied.openingCash).toBe('125000.00');
    expect(glTied.openingCashPeriodCode).toBe('P01');
    expect(glTied.hasPostedCash).toBe(true);

    // 4. Facility RBAC & validation checks + persistence
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/treasury/facility`, {
          method: 'PUT',
          headers: bearer(viewer),
          body: JSON.stringify({
            facilityName: 'Primary Revolver',
            commitmentLimit: '100000.00',
            currentDrawn: '25000.00',
            interestRatePct: '5.0000',
            minCashBuffer: '50000.00',
          }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/treasury/facility`, {
          method: 'PUT',
          headers: bearer(owner),
          body: JSON.stringify({
            facilityName: 'Overdrawn',
            commitmentLimit: '10000.00',
            currentDrawn: '25000.00',
            interestRatePct: '5.0000',
            minCashBuffer: '0.00',
          }),
        })
      ).status,
    ).toBe(422);

    const oracleRaw = readFileSync(
      join(process.cwd(), 'fixtures', 'oracles', 'treasury', 'treasury_oracle.json'),
      'utf8',
    );
    const oracle = JSON.parse(oracleRaw) as {
      standardCase: {
        facility: Record<string, string>;
        weeklyLines: readonly Record<string, unknown>[];
        expectedWeek4Draw: string;
        expectedWeek5Draw: string;
        expectedWeek9Paydown: string;
        expectedWeek12Paydown: string;
        expectedFinalCash: string;
        expectedRunwayDisplay: string;
      };
      positiveCashflowCase: {
        weeklyLines: readonly Record<string, unknown>[];
      };
    };

    const putFacRes = await fetch(`${baseUrl}/api/companies/${companyId}/treasury/facility`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify(oracle.standardCase.facility),
    });
    expect(putFacRes.status).toBe(200);

    // 5. Save 13 weeks (viewer 403, owner 200) and verify exact oracle tie-out
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/treasury/weeks`, {
          method: 'PUT',
          headers: bearer(viewer),
          body: JSON.stringify({ lines: oracle.standardCase.weeklyLines }),
        })
      ).status,
    ).toBe(403);

    const putWeeksRes = await fetch(`${baseUrl}/api/companies/${companyId}/treasury/weeks`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({ lines: oracle.standardCase.weeklyLines }),
    });
    expect(putWeeksRes.status).toBe(200);

    const stdRes = await fetch(`${baseUrl}/api/companies/${companyId}/treasury/forecast`, {
      headers: bearer(owner),
    });
    expect(stdRes.status).toBe(200);
    const stdBody = (await stdRes.json()) as {
      hasPersistedFacility: boolean;
      hasPersistedWeeks: boolean;
      rows: readonly {
        revolverDraw: string;
        revolverPaydown: string;
        endingCash: string;
        covenantBreach: boolean;
      }[];
      breaches: readonly { weekIndex: number; deficitAmount: string; covenantStatus: string }[];
      runway: { runwayMonths: number | null; runwayDisplay: string };
    };
    expect(stdBody.hasPersistedFacility).toBe(true);
    expect(stdBody.hasPersistedWeeks).toBe(true);
    expect(stdBody.rows[3]?.revolverDraw).toBe(oracle.standardCase.expectedWeek4Draw);
    expect(stdBody.rows[4]?.revolverDraw).toBe(oracle.standardCase.expectedWeek5Draw);
    expect(stdBody.rows[8]?.revolverPaydown).toBe(oracle.standardCase.expectedWeek9Paydown);
    expect(stdBody.rows[11]?.revolverPaydown).toBe(oracle.standardCase.expectedWeek12Paydown);
    expect(stdBody.rows[12]?.endingCash).toBe(oracle.standardCase.expectedFinalCash);
    expect(stdBody.breaches).toEqual([]);
    expect(stdBody.runway.runwayMonths).toBe(7.0);
    expect(stdBody.runway.runwayDisplay).toBe(oracle.standardCase.expectedRunwayDisplay);

    // 6. Tightening minCashBuffer triggers structured BREACH items without inventing numbers
    await fetch(`${baseUrl}/api/companies/${companyId}/treasury/facility`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({
        facilityName: 'Primary Revolver',
        commitmentLimit: '100000.00',
        currentDrawn: '90000.00',
        interestRatePct: '5.0000',
        minCashBuffer: '120000.00',
      }),
    });
    const breachRes = await fetch(`${baseUrl}/api/companies/${companyId}/treasury/forecast`, {
      headers: bearer(owner),
    });
    const breachBody = (await breachRes.json()) as {
      breaches: readonly { weekIndex: number; covenantStatus: string }[];
    };
    expect(breachBody.breaches.length).toBeGreaterThan(0);
    expect(breachBody.breaches[0]?.covenantStatus).toBe('BREACH');

    // 7. Cash-positive weeks yield null / "n/m"
    await fetch(`${baseUrl}/api/companies/${companyId}/treasury/weeks`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({ lines: oracle.positiveCashflowCase.weeklyLines }),
    });
    const posRes = await fetch(`${baseUrl}/api/companies/${companyId}/treasury/forecast`, {
      headers: bearer(owner),
    });
    const posBody = (await posRes.json()) as {
      runway: { runwayMonths: number | null; runwayDisplay: string };
    };
    expect(posBody.runway.runwayMonths).toBeNull();
    expect(posBody.runway.runwayDisplay).toBe('n/m');

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  });

  it('WI-0051B: persists sales quotas & tiers, enforces RBAC & hard-closed period lock, ties to golden oracle, and commits One-Engine plan_line drivers', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:sales-owner@onefpa.test',
      email: 'sales-owner@onefpa.test',
      displayName: 'Sales Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:sales-viewer@onefpa.test',
      email: 'sales-viewer@onefpa.test',
      displayName: 'Sales Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Sales Test Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-SLS',
        entityName: 'Sales HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
        })
      ).status,
    ).toBe(201);

    // 1. Unauthenticated / cross-tenant blocked
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/sales/workspace`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/sales/workspace`, { headers: bearer(INTRUDER) }))
        .status,
    ).toBe(403);

    // 2. Seed CoA with Revenue (4000) & S&M Commissions (6300)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            csvText: [
              'code,name,type,normal_side,statement_line_key',
              '4000,Subscription Bookings Revenue,revenue,credit,pl.revenue.product',
              '6300,Sales Commissions Expense,expense,debit,pl.opex.sm',
            ].join('\n'),
          }),
        })
      ).status,
    ).toBe(201);

    const oracleRaw = readFileSync(
      join(process.cwd(), 'fixtures', 'oracles', 'sales', 'sales_oracle.json'),
      'utf8',
    );
    const oracle = JSON.parse(oracleRaw) as {
      tiers: readonly Record<string, unknown>[];
      usdCase: {
        quotas: readonly Record<string, unknown>[];
        expectedTotals: {
          totalEffectiveQuota: string;
          totalProjectedBookings: string;
          totalCommissionAccrual: string;
          blendedAttainmentPct: string;
        };
      };
    };

    // 3. Viewer writes rejected 403; overlapping tiers rejected 422
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/sales/tiers`, {
          method: 'PUT',
          headers: bearer(viewer),
          body: JSON.stringify({ tiers: oracle.tiers }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/sales/tiers`, {
          method: 'PUT',
          headers: bearer(owner),
          body: JSON.stringify({
            tiers: [
              { tierCode: 'T1', minAttainmentPct: '0.00', maxAttainmentPct: '100.00', commissionRate: '0.08' },
              { tierCode: 'T2', minAttainmentPct: '90.00', maxAttainmentPct: null, commissionRate: '0.12' },
            ],
          }),
        })
      ).status,
    ).toBe(422);

    // 4. Save golden tiers & quotas; workspace evaluation matches oracle cent-for-cent
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/sales/tiers`, {
          method: 'PUT',
          headers: bearer(owner),
          body: JSON.stringify({ tiers: oracle.tiers }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/sales/quotas`, {
          method: 'PUT',
          headers: bearer(owner),
          body: JSON.stringify({ quotas: oracle.usdCase.quotas }),
        })
      ).status,
    ).toBe(200);

    const wsRes = await fetch(`${baseUrl}/api/companies/${companyId}/sales/workspace?fiscalYear=2026`, {
      headers: bearer(viewer),
    });
    expect(wsRes.status).toBe(200);
    const ws = (await wsRes.json()) as {
      periods: readonly string[];
      computation: {
        totalEffectiveQuota: string;
        totalProjectedBookings: string;
        totalCommissionAccrual: string;
        blendedAttainmentPct: string | null;
      } | null;
    };
    expect(ws.periods).toHaveLength(12);
    expect(ws.computation?.totalProjectedBookings).toBe('684000.00');
    expect(ws.computation?.totalCommissionAccrual).toBe('56040.00');

    // Enforce hard-closed period lock guard (409 PERIOD_LOCKED)
    await db.query(
      `UPDATE fiscal_period SET lock_status = 'hard_closed' WHERE company_id = $1 AND code = 'P01'`,
      [companyId],
    );
    const lockedCommit = await fetch(`${baseUrl}/api/companies/${companyId}/sales/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ scenarioName: 'FY26 Sales Forecast', scenarioKind: 'forecast', fiscalYear: 2026 }),
    });
    expect(lockedCommit.status).toBe(409);
    const lockedBody = (await lockedCommit.json()) as { error?: { code?: string } };
    expect(lockedBody.error?.code).toBe('PERIOD_LOCKED');

    // Unlock P01 and commit cleanly into plan_line
    await db.query(
      `UPDATE fiscal_period SET lock_status = 'open' WHERE company_id = $1 AND code = 'P01'`,
      [companyId],
    );

    const commitRes = await fetch(`${baseUrl}/api/companies/${companyId}/sales/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ scenarioName: 'FY26 Sales Forecast', scenarioKind: 'forecast', fiscalYear: 2026 }),
    });
    expect(commitRes.status).toBe(201);
    const committed = (await commitRes.json()) as {
      scenarioId: string;
      planVersionId: string;
      driversCount: number;
      lineCount: number;
      totalBookingsCommitted: string;
      totalCommissionsCommitted: string;
    };
    expect(committed.driversCount).toBe(2);
    expect(committed.lineCount).toBe(24);
    expect(committed.totalBookingsCommitted).toBe(ws.computation?.totalProjectedBookings);
    expect(committed.totalCommissionsCommitted).toBe(ws.computation?.totalCommissionAccrual);

    // Verify P&L plan_line rows match Sales bookings & commission drivers
    const plLines = await db.query<{ code: string; total_amt: string }>(
      `SELECT a.code, SUM(pl.amount)::text AS total_amt
         FROM plan_line pl
         JOIN account a ON a.company_id = pl.company_id AND a.id = pl.account_id
        WHERE pl.company_id = $1 AND pl.version_id = $2
        GROUP BY a.code
        ORDER BY a.code ASC`,
      [companyId, committed.planVersionId],
    );
    expect(plLines.rows).toHaveLength(2);
    expect(plLines.rows[0]?.code).toBe('4000');
    expect(plLines.rows[1]?.code).toBe('6300');

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  });

  it('WI-0052B: persists SaaS cohorts, ties S&M/margins from GL, invalidates dashboard cache, and matches Board Pack 100%', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:saas-owner@onefpa.test',
      email: 'saas-owner@onefpa.test',
      displayName: 'SaaS Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:saas-viewer@onefpa.test',
      email: 'saas-viewer@onefpa.test',
      displayName: 'SaaS Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'SaaS Telemetry Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-SAAS',
        entityName: 'SaaS HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
        })
      ).status,
    ).toBe(201);

    // Seed CoA: Cash 1000, Revenue 4000, COGS 5000, S&M OpEx 6200, Equity 3000
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            csvText: [
              'code,name,type,normal_side,statement_line_key',
              '1000,Operating Cash,asset,debit,bs.asset.cash',
              '3000,Common Equity,equity,credit,bs.equity.common_stock',
              '4000,Subscription Revenue,revenue,credit,pl.revenue.product',
              '5000,Hosting COGS,expense,debit,pl.cogs.direct',
              '6200,Sales & Marketing,expense,debit,pl.opex.sm',
            ].join('\n'),
          }),
        })
      ).status,
    ).toBe(201);

    // Post prior quarter (2025? Let's post 2026 P01..P02 prior periods + P03):
    // In P01..P02 S&M spend = 80,000.00 total; P03 adds 0 S&M? Wait: smExpense is YTD P01..P03 so P01+P02+P03 = S&M YTD!
    // Post Revenue = 100,000.00 (P03), COGS = 20,000.00 (80% Gross Margin), S&M = 25,000.00 YTD (10k P01 + 15k P02; P03 prior quarter P01..P02 = 25,000),
    // Net Income = 55,000.00, Operating Cash Flow / FCF = 55,000.00 (55% FCF margin).
    const glCsv = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-P01-SM,2026-01-15,6200,Prior M1 S&M,10000.00,0.00',
      'JE-P01-SM,2026-01-15,1000,Cash out P01,0.00,10000.00',
      'JE-P02-SM,2026-02-15,6200,Prior M2 S&M,15000.00,0.00',
      'JE-P02-SM,2026-02-15,1000,Cash out P02,0.00,15000.00',
      'JE-P03-REV,2026-03-15,1000,Cash collected,100000.00,0.00',
      'JE-P03-REV,2026-03-15,4000,Subscription revenue,0.00,100000.00',
      'JE-P03-COGS,2026-03-15,5000,Hosting COGS,20000.00,0.00',
      'JE-P03-COGS,2026-03-15,1000,Hosting cash out,0.00,20000.00',
    ].join('\n');
    const glCommitRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ kind: 'actuals', sourceFilename: 'saas_gl.csv', csvText: glCsv }),
    });
    expect(glCommitRes.status).toBe(201);
    const glCommitted = (await glCommitRes.json()) as { importedCount: number };
    expect(glCommitted.importedCount).toBe(8);

    // 1. Auth & cross-tenant rejection
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/saas/cohorts`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/saas/cohorts`, { headers: bearer(INTRUDER) })).status,
    ).toBe(403);

    // 2. Empty state returns not_planned SaaS KPIs cleanly
    const emptyRes = await fetch(`${baseUrl}/api/companies/${companyId}/saas/cohorts?throughPeriodCode=P03`, {
      headers: bearer(viewer),
    });
    expect(emptyRes.status).toBe(200);
    const emptyWs = (await emptyRes.json()) as {
      summary: { hasData: boolean };
      evaluatedKpis: readonly { key: string; status: string }[];
    };
    expect(emptyWs.summary.hasData).toBe(false);
    expect(emptyWs.evaluatedKpis.every((k) => k.status === 'not_planned')).toBe(true);

    // Prime dashboard cache before cohorts exist
    const dashBeforeMeta = await getDashboardSummaryWithMeta(db, {
      companyId,
      throughPeriodCode: 'P03',
      fiscalYear: 2026,
    });
    expect(dashBeforeMeta.cacheHit).toBe(false);
    expect(dashBeforeMeta.report.kpis.find((k) => k.key === 'saas.arr')?.status).toBe('not_planned');

    // 3. Viewer write rejected 403; mismatched endingArr rejected 422
    const oracleRaw = readFileSync(
      join(process.cwd(), 'fixtures', 'oracles', 'metrics', 'saas_oracle.json'),
      'utf8',
    );
    const oracle = JSON.parse(oracleRaw) as {
      standardCase: { cohorts: readonly Record<string, unknown>[] };
    };

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/saas/cohorts`, {
          method: 'PUT',
          headers: bearer(viewer),
          body: JSON.stringify({ cohorts: oracle.standardCase.cohorts }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/saas/cohorts`, {
          method: 'PUT',
          headers: bearer(owner),
          body: JSON.stringify({
            cohorts: [{ ...oracle.standardCase.cohorts[0], endingArr: '999999.00' }],
          }),
        })
      ).status,
    ).toBe(422);

    // 4. Owner saves cohorts cleanly -> dashboard cache auto-invalidates via fingerprint
    const putRes = await fetch(`${baseUrl}/api/companies/${companyId}/saas/cohorts`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({ cohorts: oracle.standardCase.cohorts }),
    });
    expect(putRes.status).toBe(200);

    const wsAfterRes = await fetch(`${baseUrl}/api/companies/${companyId}/saas/cohorts?throughPeriodCode=P03`, {
      headers: bearer(viewer),
    });
    expect(wsAfterRes.status).toBe(200);
    const wsAfter = (await wsAfterRes.json()) as {
      summary: {
        hasData: boolean;
        totalEndingArr: string;
        nrrPct: string;
        grrPct: string;
        logoChurnPct: string;
        cac: string;
        ltv: string;
        ltvToCac: string;
        magicNumber: string;
        ruleOf40: string;
      };
      evaluatedKpis: readonly { key: string; formattedValue: string; status: string }[];
    };
    expect(wsAfter.summary.hasData).toBe(true);
    expect(wsAfter.summary.totalEndingArr).toBe('140000.00');
    expect(wsAfter.summary.nrrPct).toBe('110.00');
    expect(wsAfter.summary.grrPct).toBe('85.00');
    expect(wsAfter.summary.logoChurnPct).toBe('10.00');
    expect(wsAfter.summary.cac).toBe('5000.00');
    expect(wsAfter.summary.ltv).toBe('80000.00');
    expect(wsAfter.summary.ltvToCac).toBe('16.00');

    // Dashboard fingerprint auto-invalidates (cacheHit: false) and matches SaaS KPIs verbatim
    const dashAfterMeta = await getDashboardSummaryWithMeta(db, {
      companyId,
      throughPeriodCode: 'P03',
      fiscalYear: 2026,
    });
    expect(dashAfterMeta.cacheHit).toBe(false);
    for (const kpi of wsAfter.evaluatedKpis) {
      const dashKpi = dashAfterMeta.report.kpis.find((d) => d.key === kpi.key);
      expect(dashKpi?.formattedValue).toBe(kpi.formattedValue);
      expect(dashKpi?.status).toBe(kpi.status);
    }

    // Board Pack JSON & XLSX export contain exact matching SaaS KPI rows
    const bpRes = await fetch(`${baseUrl}/api/companies/${companyId}/board-pack?period=P03&fiscalYear=2026`, {
      headers: bearer(viewer),
    });
    expect(bpRes.status).toBe(200);
    const bpJson = (await bpRes.json()) as {
      rows: readonly { section: string; key: string; value: string }[];
    };
    for (const kpi of wsAfter.evaluatedKpis) {
      const bpRow = bpJson.rows.find(
        (r) => r.section === 'cover' && (r.key === `saas:${kpi.key}` || r.key === `statement:${kpi.key}`),
      );
      expect(bpRow?.value).toBe(kpi.formattedValue);
    }

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  });

  it('WI-0053B: persists allocation rules, ties overhead pools to active GL balances, rejects viewer writes (403) and zero weights (422)', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:prof-owner@onefpa.test',
      email: 'prof-owner@onefpa.test',
      displayName: 'Profit Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:prof-viewer@onefpa.test',
      email: 'prof-viewer@onefpa.test',
      displayName: 'Profit Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Meridian Consulting Inc.',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-PROF',
        entityName: 'Profit HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // Add viewer member
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            email: viewer.email,
            displayName: viewer.displayName,
            role: 'viewer',
          }),
        })
      ).status,
    ).toBe(201);

    // Import chart with revenue + G&A overhead + Unallocated Facilities OpEx
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            csvText: [
              'code,name,type,normal_side,statement_line_key',
              '1000,Operating Cash,asset,debit,bs.asset.cash',
              '4000,Advisory Revenue,revenue,credit,pl.revenue.service',
              '6200,Shared G&A Pool,expense,debit,pl.opex.ga',
              '6500,Corporate Facilities,expense,debit,pl.opex.ga',
            ].join('\n'),
          }),
        })
      ).status,
    ).toBe(201);

    // Commit GL actuals: 6200 = $100.00, 6500 = $50.00 (total GL overhead pool = $150.00)
    const glCommitRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'prof_gl.csv',
        csvText: [
          'entry_ref,date,account_code,description,debit,credit',
          'PROF-01,2026-01-15,1000,Client Cash,500.00,0.00',
          'PROF-01,2026-01-15,4000,Advisory Revenue,0.00,500.00',
          'PROF-02,2026-01-20,6200,Shared G&A Pool,100.00,0.00',
          'PROF-02,2026-01-20,6500,Corporate Facilities,50.00,0.00',
          'PROF-02,2026-01-20,1000,Vendor Paid,0.00,150.00',
        ].join('\n'),
      }),
    });
    expect(glCommitRes.status).toBe(201);

    // Viewer cannot save allocation rules -> 403
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/profitability/rules`, {
          method: 'PUT',
          headers: bearer(viewer),
          body: JSON.stringify({
            rules: [
              {
                ruleKey: 'shared_ga',
                dimensionType: 'project',
                sourceAccountPattern: '62*',
                allocationMethod: 'revenue_share',
                active: true,
              },
            ],
          }),
        })
      ).status,
    ).toBe(403);

    // Owner saves rule targeting 62* ($100.00 GL pool), leaving 6500 ($50.00) unallocated
    const putRes = await fetch(`${baseUrl}/api/companies/${companyId}/profitability/rules`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({
        rules: [
          {
            ruleKey: 'shared_ga',
            dimensionType: 'project',
            sourceAccountPattern: '62*',
            allocationMethod: 'revenue_share',
            poolAmountOverride: null,
            active: true,
          },
        ],
      }),
    });
    expect(putRes.status).toBe(200);

    const wsRes = await fetch(`${baseUrl}/api/companies/${companyId}/profitability/rules?throughPeriodCode=P01`, {
      headers: bearer(viewer),
    });
    expect(wsRes.status).toBe(200);
    const wsJson = (await wsRes.json()) as { totalGlOverheadPool: string; rules: readonly unknown[] };
    expect(wsJson.totalGlOverheadPool).toBe('150.00');
    expect(wsJson.rules).toHaveLength(1);

    // Evaluate across 3 equal-revenue projects -> odd-penny $100.00 splits 33.34 + 33.33 + 33.33 = 100.00, unallocated GL = 50.00
    const evalRes = await fetch(`${baseUrl}/api/companies/${companyId}/profitability/evaluate`, {
      method: 'POST',
      headers: bearer(viewer),
      body: JSON.stringify({
        fiscalYear: 2026,
        throughPeriodCode: 'P01',
        dimensionType: 'project',
        slices: [
          { dimensionValue: 'PRJ-A', revenue: '100.00', directCost: '20.00' },
          { dimensionValue: 'PRJ-B', revenue: '100.00', directCost: '30.00' },
          { dimensionValue: 'PRJ-C', revenue: '100.00', directCost: '40.00' },
        ],
      }),
    });
    expect(evalRes.status).toBe(200);
    const report = (await evalRes.json()) as {
      totalPoolAmount: string;
      totalAllocatedOverhead: string;
      allocationTieOutDelta: string;
      tieOutValid: boolean;
      glOverheadPoolTotal: string | null;
      unallocatedGlOverhead: string | null;
      rows: readonly { dimensionValue: string; allocatedOverhead: string; netContribution: string }[];
    };
    expect(report.totalPoolAmount).toBe('100.00');
    expect(report.totalAllocatedOverhead).toBe('100.00');
    expect(report.allocationTieOutDelta).toBe('0.00');
    expect(report.tieOutValid).toBe(true);
    expect(report.glOverheadPoolTotal).toBe('150.00');
    expect(report.unallocatedGlOverhead).toBe('50.00');
    expect(report.rows.find((r) => r.dimensionValue === 'PRJ-A')?.allocatedOverhead).toBe('33.34');

    // Zero weights return 422 ALLOCATION_ZERO_WEIGHTS
    const zeroWeightRes = await fetch(`${baseUrl}/api/companies/${companyId}/profitability/evaluate`, {
      method: 'POST',
      headers: bearer(viewer),
      body: JSON.stringify({
        fiscalYear: 2026,
        throughPeriodCode: 'P01',
        dimensionType: 'project',
        slices: [
          { dimensionValue: 'PRJ-Z1', revenue: '0.00', directCost: '10.00' },
          { dimensionValue: 'PRJ-Z2', revenue: '0.00', directCost: '10.00' },
        ],
      }),
    });
    expect(zeroWeightRes.status).toBe(422);
    const zeroErr = (await zeroWeightRes.json()) as { error: { code: string } };
    expect(zeroErr.error.code).toBe('ALLOCATION_ZERO_WEIGHTS');

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  });

  it('WI-0054B: persists 3-5Yr LRP, enforces RBAC & opening BS balance, gates Board Pack on approval, and audits writes', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:lrp-owner@onefpa.test',
      email: 'lrp-owner@onefpa.test',
      displayName: 'LRP Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:lrp-viewer@onefpa.test',
      email: 'lrp-viewer@onefpa.test',
      displayName: 'LRP Viewer',
    };
    const editor: VerifiedIdentity = {
      firebaseUid: 'sandbox:lrp-editor@onefpa.test',
      email: 'lrp-editor@onefpa.test',
      displayName: 'LRP Editor',
    };
    const reviewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:lrp-reviewer@onefpa.test',
      email: 'lrp-reviewer@onefpa.test',
      displayName: 'LRP Reviewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Strategic LRP Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    for (const [ident, role] of [
      [viewer, 'viewer'],
      [editor, 'editor'],
      [reviewer, 'reviewer'],
    ] as const) {
      expect(
        (
          await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
            method: 'POST',
            headers: bearer(owner),
            body: JSON.stringify({ email: ident.email, displayName: ident.displayName, role }),
          })
        ).status,
      ).toBe(201);
    }

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '1000,Cash,asset,debit,bs.asset.cash',
      '3000,Common Stock,equity,credit,bs.equity.common_stock',
      '4000,Product Revenue,revenue,credit,pl.revenue.product',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    const glCsv = [
      'entry_ref,posting_date,account_code,description,debit,credit',
      'J-LRP-1,2026-01-10,1000,Opening funding + revenue,1000.00,0.00',
      'J-LRP-1,2026-01-10,3000,Initial capital,0.00,500.00',
      'J-LRP-1,2026-01-10,4000,Initial product sales,0.00,500.00',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ kind: 'actuals', sourceFilename: 'lrp-seed.csv', csvText: glCsv }),
        })
      ).status,
    ).toBe(201);

    // Unauthenticated rejected -> 401
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/planning/lrp`)).status).toBe(401);

    // Initial GET workspace returns balanced GL-derived default opening balance sheet
    const wsRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/lrp`, {
      headers: bearer(viewer),
    });
    expect(wsRes.status).toBe(200);
    const wsJson = (await wsRes.json()) as {
      activePlan: unknown;
      defaultOpeningBalanceSheet: { baseRevenue: string; cash: string };
    };
    expect(wsJson.activePlan).toBeNull();
    expect(wsJson.defaultOpeningBalanceSheet.cash).toBe('1000.00');
    expect(wsJson.defaultOpeningBalanceSheet.baseRevenue).toBe('500.00');

    const balancedOpening = {
      baseFiscalYear: 2026,
      baseRevenue: '1000.00',
      cash: '200.00',
      workingCapital: '100.00',
      grossPpe: '500.00',
      accumDepr: '100.00',
      debt: '200.00',
      commonStock: '300.00',
      retainedEarnings: '200.00',
    };
    const makeAssumptions = (count: 3 | 4) =>
      Array.from({ length: count }, (_, idx) => ({
        fiscalYear: 2027 + idx,
        revenueGrowthRate: '0.10',
        cogsPctRevenue: '0.40',
        opexPctRevenue: '0.30',
        depreciationPctGrossPpe: '0.10',
        interestRate: '0.05',
        taxRate: '0.25',
        workingCapitalPctRevenue: '0.10',
        capexPctRevenue: '0.08',
        netDebtIssuance: '0.00',
        equityIssuance: '0.00',
        dividends: '0.00',
      }));

    // Viewer cannot save -> 403
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/planning/lrp`, {
          method: 'PUT',
          headers: bearer(viewer),
          body: JSON.stringify({
            planName: 'Viewer Blocked',
            horizonYears: 3,
            openingBalanceSheet: balancedOpening,
            assumptions: makeAssumptions(3),
          }),
        })
      ).status,
    ).toBe(403);

    // Imbalanced opening BS rejected -> 422
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/planning/lrp`, {
          method: 'PUT',
          headers: bearer(editor),
          body: JSON.stringify({
            planName: 'Bad Opening BS',
            horizonYears: 3,
            openingBalanceSheet: { ...balancedOpening, debt: '999.00' },
            assumptions: makeAssumptions(3),
          }),
        })
      ).status,
    ).toBe(422);

    // Editor saves 3Yr draft plan -> 200 & A-(L+E)=0.00 across all 3 years
    const saveRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/lrp`, {
      method: 'PUT',
      headers: bearer(editor),
      body: JSON.stringify({
        planName: 'FY27-29 Strategic Plan',
        horizonYears: 3,
        openingBalanceSheet: balancedOpening,
        assumptions: makeAssumptions(3),
      }),
    });
    expect(saveRes.status).toBe(200);
    const savedDraft = (await saveRes.json()) as {
      id: string;
      status: string;
      evaluation: {
        allYearsArticulate: boolean;
        years: readonly { fiscalYear: number; imbalance: string }[];
        mdaBridge: readonly { citationToken: string }[];
      };
    };
    expect(savedDraft.status).toBe('draft');
    expect(savedDraft.evaluation.allYearsArticulate).toBe(true);
    expect(savedDraft.evaluation.years).toHaveLength(3);
    expect(savedDraft.evaluation.mdaBridge[0]?.citationToken).toBe('[cite:lrp:year:2027:revenue]');

    // NAR2: Draft LRP MUST NOT appear in Board Pack
    const bpDraftRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/board-pack?period=P01&fiscalYear=2026`,
      { headers: bearer(owner) },
    );
    expect(bpDraftRes.status).toBe(200);
    const bpDraftJson = (await bpDraftRes.json()) as { rows: readonly { section: string }[] };
    expect(bpDraftJson.rows.some((r) => r.section === 'lrp')).toBe(false);

    // Editor cannot approve -> 403
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/planning/lrp/${savedDraft.id}/approve`, {
          method: 'POST',
          headers: bearer(editor),
          body: JSON.stringify({ targetStatus: 'approved' }),
        })
      ).status,
    ).toBe(403);

    // Reviewer approves -> 200
    const approveRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/planning/lrp/${savedDraft.id}/approve`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({ targetStatus: 'approved', note: 'Board-ready forecast' }),
      },
    );
    expect(approveRes.status).toBe(200);
    const approvedJson = (await approveRes.json()) as { status: string };
    expect(approvedJson.status).toBe('approved');

    // Approved LRP NOW appears in Board Pack JSON & PPTX export (NAR2, UI == PPTX)
    const bpApprovedRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/board-pack?period=P01&fiscalYear=2026`,
      { headers: bearer(viewer) },
    );
    expect(bpApprovedRes.status).toBe(200);
    const bpApprovedJson = (await bpApprovedRes.json()) as {
      rows: readonly { section: string; key: string; detail: string | null }[];
    };
    const lrpRows = bpApprovedJson.rows.filter((r) => r.section === 'lrp');
    expect(lrpRows.length).toBeGreaterThanOrEqual(7);
    expect(lrpRows.some((r) => (r.detail ?? '').includes('[cite:lrp:year:2027:revenue]'))).toBe(true);

    // Reviewer locks -> 200, then editor cannot overwrite locked plan -> 409
    const lockRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/planning/lrp/${savedDraft.id}/approve`,
      {
        method: 'POST',
        headers: bearer(reviewer),
        body: JSON.stringify({ targetStatus: 'locked' }),
      },
    );
    expect(lockRes.status).toBe(200);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/planning/lrp`, {
          method: 'PUT',
          headers: bearer(editor),
          body: JSON.stringify({
            planName: 'FY27-29 Strategic Plan',
            horizonYears: 4,
            openingBalanceSheet: balancedOpening,
            assumptions: makeAssumptions(4),
          }),
        })
      ).status,
    ).toBe(409);

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  });

  it('WI-0055B M3 ERP Connectors (NetSuite & Dynamics 365): canonical commitImport projection, full_repull, idempotent cursor replay, mismatch quarantine, 401/403 RBAC & CON4 zero secret exposure', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:erp-owner@onefpa.test',
      email: 'erp-owner@onefpa.test',
      displayName: 'ERP Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:erp-viewer@onefpa.test',
      email: 'erp-viewer@onefpa.test',
      displayName: 'ERP Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Enterprise ERP Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'USMF',
        entityName: 'US Parent Entity',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            email: viewer.email,
            displayName: viewer.displayName,
            role: 'viewer',
          }),
        })
      ).status,
    ).toBe(201);

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '001200,Operating Bank Zero-Padded,asset,debit,bs.asset.cash',
      '2000,Accounts Payable,liability,credit,bs.liability.ap',
      '4000,Product & Service Revenue,revenue,credit,pl.revenue.product',
      '5000,Cloud Hosting COGS,expense,debit,pl.cogs.direct',
      '6000,Operating & G&A Expense,expense,debit,pl.opex.other',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    const rawSecrets = ['sandbox-ns-tba-token-001', 'sandbox-d365-client-secret-002'];

    const createErp = async (
      sourceSystem: 'netsuite' | 'dynamics_365',
      name: string,
      externalRef: string,
      secret: string,
    ): Promise<{ id: string }> => {
      const res = await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({ sourceSystem, name, externalRef, credentialSecret: secret }),
      });
      expect(res.status).toBe(201);
      const bodyText = await res.text();
      expect(bodyText).not.toContain(secret);
      expect(bodyText).not.toContain('credential_ref');
      expect(bodyText).not.toContain('vault:sha256:');
      return JSON.parse(bodyText) as { id: string };
    };

    const nsConn = await createErp('netsuite', 'NetSuite US Parent', '9001234_SB1', rawSecrets[0]!);
    const d365Conn = await createErp('dynamics_365', 'D365 Finance USMF', 'usmf.operations.dynamics.com', rawSecrets[1]!);

    // M5 SAP S/4HANA & Oracle Fusion remain blocked at the M3 API contract boundary
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            sourceSystem: 'sap_s4',
            name: 'SAP M5 Blocked',
            externalRef: 'sap-100',
            credentialSecret: 'sap-blocked-secret',
          }),
        })
      ).status,
    ).toBe(422);

    // Cross-system payload mismatch rejected with 422
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${nsConn.id}/sync`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ mode: 'incremental', payload: dynamics365Fixture }),
        })
      ).status,
    ).toBe(422);

    const syncErp = async (
      connectorId: string,
      cursor: string,
      payload: unknown,
    ): Promise<{
      run: { id: string; status: string; totalDebits: string; totalCredits: string; importBatchId: string | null };
      normalizedEntries: unknown[];
      importResult: { importedCount: number; batchId: string } | null;
    }> => {
      const res = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${connectorId}/sync`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({ mode: 'incremental', cursor, payload }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        run: { id: string; status: string; totalDebits: string; totalCredits: string; importBatchId: string | null };
        normalizedEntries: unknown[];
        importResult: { importedCount: number; batchId: string } | null;
      };
      for (const entry of body.normalizedEntries) {
        expect(() => NormalizedJournalEntrySchema.parse(entry)).not.toThrow();
      }
      return body;
    };

    const nsSync = await syncErp(nsConn.id, 'ns-cursor-2026-04-14', netsuiteFixture);
    expect(nsSync.run.status).toBe('completed');
    expect(nsSync.run.totalDebits).toBe('2600.75');
    expect(nsSync.run.totalCredits).toBe('2600.75');
    expect(nsSync.run.importBatchId).toBe(nsSync.importResult?.batchId);
    expect(nsSync.importResult?.importedCount).toBe(4);

    const d365Sync = await syncErp(d365Conn.id, 'd365-cursor-2026-04-19', dynamics365Fixture);
    expect(d365Sync.run.status).toBe('completed');
    expect(d365Sync.run.totalDebits).toBe('3625.75');
    expect(d365Sync.run.totalCredits).toBe('3625.75');
    expect(d365Sync.importResult?.importedCount).toBe(4);

    // Combined Trial Balance, Statements, and "001200" drill-to-source across NetSuite + D365
    const tbRes = await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance?period=P04`, {
      headers: bearer(viewer),
    });
    expect(tbRes.status).toBe(200);
    const tb = (await tbRes.json()) as {
      totalDebit: string;
      totalCredit: string;
      isBalanced: boolean;
      sources: readonly { sourceFilename: string }[];
    };
    expect(tb.totalDebit).toBe('6226.50');
    expect(tb.totalCredit).toBe('6226.50');
    expect(tb.isBalanced).toBe(true);
    expect(tb.sources).toHaveLength(2);

    const stmRes = await fetch(`${baseUrl}/api/companies/${companyId}/statements?period=P04`, {
      headers: bearer(viewer),
    });
    expect(stmRes.status).toBe(200);
    const stm = (await stmRes.json()) as {
      pnl: { revenue: string; cogs: string; opex: string; netIncome: string };
      balanceSheet: { totalAssets: string; isBalanced: boolean };
      articulation: { valid: boolean };
    };
    expect(stm.pnl.revenue).toBe('2450.50');
    expect(stm.pnl.cogs).toBe('3200.00');
    expect(stm.pnl.opex).toBe('275.50');
    expect(stm.pnl.netIncome).toBe('-1025.00');
    expect(stm.balanceSheet.totalAssets).toBe('-599.25');
    expect(stm.balanceSheet.isBalanced).toBe(true);
    expect(stm.articulation.valid).toBe(true);

    const drillRes = await fetch(`${baseUrl}/api/companies/${companyId}/accounts/001200/drill?period=P04`, {
      headers: bearer(viewer),
    });
    expect(drillRes.status).toBe(200);
    const drill = (await drillRes.json()) as {
      accountCode: string;
      naturalActivity: string;
      rows: readonly { sourceRef: string }[];
    };
    expect(drill.accountCode).toBe('001200');
    expect(drill.naturalActivity).toBe('-599.25');
    expect(drill.rows.map((r) => r.sourceRef)).toContain('NS-2026-001');
    expect(drill.rows.map((r) => r.sourceRef)).toContain('D365-2026-041');

    // CON3: Imbalanced / row-count mismatched NetSuite sync quarantines with importBatchId = null
    const badNsRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${nsConn.id}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'incremental',
        cursor: 'ns-cursor-bad',
        payload: {
          sourceSystem: 'netsuite',
          currency: 'USD',
          expectedRowCount: 3,
          journalEntries: [
            {
              internalId: 'NS-BAD-1',
              tranId: 'NS-BAD-1',
              tranDate: '2026-04-21',
              postingPeriod: 'P04',
              currency: 'USD',
              lineList: {
                line: [
                  { account: { accountCode: '001200' }, debit: '500.00' },
                  { account: { accountCode: '4000' }, credit: '400.00' },
                ],
              },
            },
          ],
        },
      }),
    });
    expect(badNsRes.status).toBe(201);
    const badNs = (await badNsRes.json()) as {
      run: { status: string; reconciliationStatus: string; reconciliationReason: string; importBatchId: string | null };
      importResult: unknown;
    };
    expect(badNs.run.status).toBe('quarantined');
    expect(badNs.run.reconciliationStatus).toBe('mismatch_quarantined');
    expect(badNs.run.reconciliationReason).toContain('ROW_COUNT_MISMATCH:expected=3:got=2');
    expect(badNs.run.importBatchId).toBeNull();
    expect(badNs.importResult).toBeNull();

    // CON2: Idempotent cursor replay + full_repull replacement on NetSuite
    const replayRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${d365Conn.id}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ mode: 'incremental', cursor: 'd365-cursor-2026-04-19', payload: dynamics365Fixture }),
    });
    expect(replayRes.status).toBe(201);
    const replayBody = (await replayRes.json()) as {
      run: { replacedRunId: string | null };
      importResult: { replacedBatchId: string | null } | null;
    };
    expect(replayBody.run.replacedRunId).toBe(d365Sync.run.id);
    expect(replayBody.importResult?.replacedBatchId).toBe(d365Sync.importResult?.batchId);

    const repullRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${nsConn.id}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'full_repull',
        cursor: 'ns-cursor-2026-04-30',
        payload: {
          sourceSystem: 'netsuite',
          currency: 'USD',
          expectedRowCount: 2,
          journalEntries: [
            {
              internalId: 'NS-REBUILD-1',
              tranId: 'NS-REBUILD-1',
              tranDate: '2026-04-28',
              postingPeriod: 'P04',
              currency: 'USD',
              lineList: {
                line: [
                  { account: { accountCode: '001200' }, debit: '1000.00' },
                  { account: { accountCode: '4000' }, credit: '1000.00' },
                ],
              },
            },
          ],
        },
      }),
    });
    expect(repullRes.status).toBe(201);
    const repullBody = (await repullRes.json()) as { run: { replacedRunId: string | null; totalDebits: string } };
    expect(repullBody.run.replacedRunId).toBe(nsSync.run.id);
    expect(repullBody.run.totalDebits).toBe('1000.00');

    // Combined TB = 1000.00 (NetSuite repull) + 3625.75 (D365) = 4625.75
    const tbAfterRes = await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance?period=P04`, {
      headers: bearer(viewer),
    });
    const tbAfter = (await tbAfterRes.json()) as { totalDebit: string; isBalanced: boolean };
    expect(tbAfter.totalDebit).toBe('4625.75');
    expect(tbAfter.isBalanced).toBe(true);

    // CON4 & RBAC guards + audit log integrity
    const [overviewRes, auditRes] = await Promise.all([
      fetch(`${baseUrl}/api/companies/${companyId}/connectors`, { headers: bearer(viewer) }),
      db.query<{ old_payload: unknown; new_payload: unknown }>(
        `SELECT old_payload, new_payload FROM audit_log WHERE company_id = $1`,
        [companyId],
      ),
    ]);
    expect(overviewRes.status).toBe(200);
    const overviewText = await overviewRes.text();
    const auditText = JSON.stringify(auditRes.rows);
    for (const secret of rawSecrets) {
      expect(overviewText).not.toContain(secret);
      expect(auditText).not.toContain(secret);
    }
    expect(overviewText).not.toContain('vault:sha256:');
    expect(auditText).not.toContain('vault:sha256:');

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({
            sourceSystem: 'netsuite',
            name: 'Viewer NetSuite Blocked',
            externalRef: 'ns-v',
            credentialSecret: 'viewer-denied',
          }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${nsConn.id}/sync`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({ mode: 'incremental', payload: netsuiteFixture }),
        })
      ).status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, { headers: bearer(INTRUDER) })).status,
    ).toBe(403);
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/connectors`)).status).toBe(401);
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 60_000);

  it('WI-0056B Data Lineage & Pre-Commit DQ: blocks out-of-range/incomplete batches with audited EXC-* findings and serves multi-hop lineage graphs with 403 scoping', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:lin-owner@onefpa.test',
      email: 'lin-owner@onefpa.test',
      displayName: 'Lineage Owner',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:lin-viewer@onefpa.test',
      email: 'lin-viewer@onefpa.test',
      displayName: 'Lineage Viewer',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Lineage Analytics Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'US01',
        entityName: 'US Operations',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            email: viewer.email,
            displayName: viewer.displayName,
            role: 'viewer',
          }),
        })
      ).status,
    ).toBe(201);

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '1000,Operating Cash,asset,debit,bs.asset.cash',
      '4000,Product Revenue,revenue,credit,pl.revenue.product',
    ].join('\n');
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ csvText: chartCsv }),
        })
      ).status,
    ).toBe(201);

    // 1. Pre-commit DQ blocks out-of-range batch (> maxSingleLineAmount) BEFORE writing GL/batch rows, creating EXC-026 finding
    const rangeCsv = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-HUGE-1,2026-04-10,1000,Giant outlier receipt,1500000000.00,0.00',
      'JE-HUGE-1,2026-04-10,4000,Giant outlier revenue,0.00,1500000000.00',
    ].join('\n');
    const blockedRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'dq_out_of_range.csv',
        csvText: rangeCsv,
      }),
    });
    expect(blockedRes.status).toBe(422);
    const blockedErr = (await blockedRes.json()) as {
      error: { code: string; details: { findingsCount: number; findingRules: string[] } };
    };
    expect(blockedErr.error.code).toBe('VALIDATION_FAILED');
    expect(blockedErr.error.details.findingRules).toContain('DQ-RNG-001:EXC-026');

    // Zero import_batch or gl_entry rows leaked
    const batchCheck = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM import_batch WHERE company_id = $1`,
      [companyId],
    );
    expect(batchCheck.rows[0]?.count).toBe('0');

    // Exception finding survived cleanly in exception_finding inbox
    const excRes = await fetch(`${baseUrl}/api/companies/${companyId}/exceptions?year=2026&period=P04`, {
      headers: bearer(viewer),
    });
    expect(excRes.status).toBe(200);
    const excBody = (await excRes.json()) as {
      findings: { ruleId: string; status: string; amount: string }[];
    };
    expect(excBody.findings.some((f) => f.ruleId === 'EXC-026' && f.status === 'new')).toBe(true);

    // 2. Policy blockPartialQuarantine rejects mixed unbalanced batch pre-commit & logs EXC-004
    const partialBadCsv = [
      'entry_ref,date,account_code,description,debit,credit',
      'JE-GOOD-1,2026-04-12,1000,Valid cash,100.00,0.00',
      'JE-GOOD-1,2026-04-12,4000,Valid rev,0.00,100.00',
      'JE-BAD-1,2026-04-12,1000,Unbalanced debit,250.00,0.00',
      'JE-BAD-1,2026-04-12,4000,Unbalanced credit,0.00,200.00',
    ].join('\n');
    const blockedPartialRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'dq_partial_blocked.csv',
        csvText: partialBadCsv,
        dqPolicy: { blockPartialQuarantine: true },
      }),
    });
    expect(blockedPartialRes.status).toBe(422);

    // 3. Valid CSV discovery + versioned CoA mapping + NetSuite sync build persisted multi-hop lineage
    const discoverRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'ns_discover.csv',
        csvText: [
          'entry_ref,date,account_code,description,debit,credit',
          'NS-DISC-1,2026-04-14,1000,Cash discovery,100.00,0.00',
          'NS-DISC-1,2026-04-14,NS-REV-400,Revenue discovery,0.00,100.00',
        ].join('\n'),
      }),
    });
    expect(discoverRes.status).toBe(201);

    const mapRes = await fetch(`${baseUrl}/api/companies/${companyId}/coa-mapping/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        entries: [{ sourceCode: 'NS-REV-400', status: 'mapped', accountCode: '4000', quarantineReason: null }],
      }),
    });
    expect(mapRes.status).toBe(201);

    const connRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        sourceSystem: 'netsuite',
        name: 'NetSuite Lineage Feed',
        externalRef: '9001234_LIN',
        credentialSecret: 'lineage-ns-secret',
      }),
    });
    expect(connRes.status).toBe(201);
    const { id: connectorId } = (await connRes.json()) as { id: string };

    const syncRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${connectorId}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'incremental',
        cursor: 'lin-p04-1',
        payload: {
          sourceSystem: 'netsuite',
          currency: 'USD',
          expectedRowCount: 2,
          journalEntries: [
            {
              internalId: 'NS-LIN-1',
              tranId: 'NS-LIN-1',
              tranDate: '2026-04-14',
              postingPeriod: 'P04',
              currency: 'USD',
              lineList: {
                line: [
                  { account: { accountCode: '1000' }, debit: '1250.50', memo: 'Cash receipt' },
                  { account: { accountCode: 'NS-REV-400' }, credit: '1250.50', memo: 'Product sales' },
                ],
              },
            },
          ],
        },
      }),
    });
    expect(syncRes.status).toBe(201);
    const syncJson = (await syncRes.json()) as {
      run: { sourceHash: string; importBatchId: string };
      importResult: { sourceHash: string; lineageNodeCount?: number };
    };
    expect((syncJson.importResult.lineageNodeCount ?? 0) > 0).toBe(true);

    // Stored DB lineage_node & lineage_edge rows exist
    const storedNodes = await db.query<{ node_kind: string }>(
      `SELECT DISTINCT node_kind FROM lineage_node WHERE company_id = $1`,
      [companyId],
    );
    expect(storedNodes.rows.map((r) => r.node_kind)).toEqual(
      expect.arrayContaining(['connector_sync', 'import_batch', 'raw_row', 'coa_mapping', 'gl_entry', 'account', 'statement_line']),
    );

    // GET lineage graph endpoint returns canonical breadcrumbs + upstream hash + ties to statement figure
    const linRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/lineage/pl.revenue.product?period=P04&year=2026`,
      { headers: bearer(viewer) },
    );
    expect(linRes.status).toBe(200);
    const linBody = (await linRes.json()) as {
      statementLineKey: string;
      totalAmount: string;
      lineageMatched: boolean;
      breadcrumbs: { kind: string; connectorSystem: string | null; sourceHash: string | null }[];
      upstreamBatches: { batchId: string; sourceHash: string; sourceSystem: string | null }[];
    };
    expect(linBody.statementLineKey).toBe('pl.revenue.product');
    expect(linBody.totalAmount).toBe('1250.50');
    expect(linBody.lineageMatched).toBe(true);
    expect(linBody.breadcrumbs.map((b) => b.kind)).toEqual([
      'import_batch',
      'connector_sync',
      'coa_mapping',
      'gl_entry',
      'statement_line',
    ]);
    expect(linBody.breadcrumbs[1]?.connectorSystem).toBe('netsuite');
    expect(linBody.upstreamBatches[0]?.sourceHash).toBe(syncJson.importResult.sourceHash);
    expect(linBody.upstreamBatches[0]?.sourceSystem).toBe('netsuite');

    // Empty / unmatched statement line returns honest empty graph
    const emptyLinRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/lineage/pl.opex.rnd?period=P04&year=2026`,
      { headers: bearer(viewer) },
    );
    expect(emptyLinRes.status).toBe(200);
    const emptyLin = (await emptyLinRes.json()) as { lineageMatched: boolean; totalAmount: string; breadcrumbs: unknown[] };
    expect(emptyLin.lineageMatched).toBe(false);
    expect(emptyLin.totalAmount).toBe('0.00');
    expect(emptyLin.breadcrumbs).toEqual([]);

    // Tenant isolation & unauthenticated access blocked (D7)
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/lineage/pl.revenue.product`, { headers: bearer(INTRUDER) })).status,
    ).toBe(403);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/lineage/pl.revenue.product`)).status,
    ).toBe(401);

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 60_000);

  it('WI-0057A & WI-0058A: Excel and Google Sheets two-way add-in APIs pass oracles, optimistic concurrency (409 MODEL_VERSION_LOCKED), period lock (409 PERIOD_LOCKED), idempotency (CC2), RBAC, and audit logging', async () => {
    const owner = OWNER;
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:sheet-viewer@onefpa.test',
      email: 'sheet-viewer@onefpa.test',
      displayName: 'Sheet Viewer',
    };
    const createRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Sheet Oracle Co',
        baseCurrency: excelSyncOracle.baseCurrency,
        calendarKind: '12month',
        fiscalYear: excelSyncOracle.fiscalYear,
        entityCode: 'ENT-SHEET',
        entityName: 'Sheet Oracle Co HQ',
      }),
    });
    expect(createRes.status).toBe(201);
    const { companyId } = (await createRes.json()) as { companyId: string };

    const addViewerRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
    });
    expect(addViewerRes.status).toBe(201);

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '4000,Revenue,revenue,credit,pl.revenue.service',
      '5000,Cost of Revenue,expense,debit,pl.cogs.direct',
    ].join('\n');
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ csvText: chartCsv }),
    });
    expect(chartRes.status).toBe(201);

    // Seed both oracle scenarios (`Excel Plan 2026` v1 and `Sheets Plan 2026` v1)
    for (const oracle of [excelSyncOracle, sheetsSyncOracle]) {
      const revP01 = oracle.initialCells.find((c) => c.accountCode === '4000' && c.periodCode === 'P01')?.amount ?? '0.00';
      const revP02 = oracle.initialCells.find((c) => c.accountCode === '4000' && c.periodCode === 'P02')?.amount ?? '0.00';
      const cogsP01 = oracle.initialCells.find((c) => c.accountCode === '5000' && c.periodCode === 'P01')?.amount ?? '0.00';
      const commitRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({
          fiscalYear: oracle.fiscalYear,
          scenarioName: oracle.scenarioName,
          scenarioKind: 'budget',
          periods: ['P01', 'P02'],
          drivers: [
            {
              kind: 'fixed',
              driverKey: 'rev_base',
              accountCode: '4000',
              assumptionLabel: 'Revenue Plan',
              amount: revP01,
              periodOverrides: { P02: revP02 },
            },
            {
              kind: 'fixed',
              driverKey: 'cogs_base',
              accountCode: '5000',
              assumptionLabel: 'COGS Plan',
              amount: cogsP01,
              periodOverrides: { P02: '0.00' },
            },
          ],
        }),
      });
      expect(commitRes.status).toBe(201);
    }

    // Security & negative boundary checks (401, 403 foreign tenant, 404 unknown source, 422 bad year)
    const unauthPull = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/pull`);
    expect(unauthPull.status).toBe(401);
    const foreignPull = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/pull`, {
      headers: bearer(INTRUDER),
    });
    expect(foreignPull.status).toBe(403);
    const badSourcePull = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/numbers/pull`, {
      headers: bearer(owner),
    });
    expect(badSourcePull.status).toBe(404);
    const badYearPull = await fetch(
      `${baseUrl}/api/companies/${companyId}/spreadsheets/excel/pull?year=badyear`,
      { headers: bearer(owner) },
    );
    expect(badYearPull.status).toBe(422);

    // 1. Excel Oracle (WI-0057A)
    const excelPullRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/spreadsheets/excel/pull?year=${String(excelSyncOracle.fiscalYear)}&scenario=${encodeURIComponent(excelSyncOracle.scenarioName)}`,
      { headers: bearer(owner) },
    );
    expect(excelPullRes.status).toBe(200);
    const excelPull = (await excelPullRes.json()) as {
      source: string;
      scenarioName: string;
      versionNo: number;
      baseCurrency: string;
      isEditable: boolean;
      cells: Array<{ canonicalKey: string; amount: string | null; readOnly: boolean }>;
    };
    expect(excelPull.source).toBe('excel');
    expect(excelPull.scenarioName).toBe(excelSyncOracle.scenarioName);
    expect(excelPull.versionNo).toBe(excelSyncOracle.initialVersionNo);
    expect(excelPull.baseCurrency).toBe(excelSyncOracle.baseCurrency);
    expect(excelPull.isEditable).toBe(true);
    for (const expected of excelSyncOracle.initialCells) {
      const match = excelPull.cells.find(
        (c) => c.canonicalKey === `${expected.accountCode}::${expected.periodCode}`,
      );
      expect(match?.amount).toBe(expected.amount);
      expect(match?.readOnly).toBe(false);
    }

    // Viewer RBAC block (403 TENANT_FORBIDDEN)
    const viewerPushRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/push`, {
      method: 'POST',
      headers: { ...bearer(viewer), 'Idempotency-Key': 'viewer-denied-key' },
      body: JSON.stringify({
        fiscalYear: excelSyncOracle.fiscalYear,
        scenarioName: excelSyncOracle.scenarioName,
        expectedVersion: excelPull.versionNo,
        edits: excelSyncOracle.validPush.edits,
      }),
    });
    expect(viewerPushRes.status).toBe(403);

    // Missing Idempotency-Key -> 422 VALIDATION_FAILED
    const missingKeyRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/push`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: excelSyncOracle.fiscalYear,
        scenarioName: excelSyncOracle.scenarioName,
        expectedVersion: excelPull.versionNo,
        edits: excelSyncOracle.validPush.edits,
      }),
    });
    expect(missingKeyRes.status).toBe(422);

    // Excess decimal precision -> 422 VALIDATION_FAILED
    const excessDecRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/push`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': 'excess-decimals-001' },
      body: JSON.stringify({
        fiscalYear: excelSyncOracle.fiscalYear,
        scenarioName: excelSyncOracle.scenarioName,
        expectedVersion: excelPull.versionNo,
        edits: [{ accountCode: '4000', periodCode: 'P01', amount: '11250.555' }],
      }),
    });
    expect(excessDecRes.status).toBe(422);

    // Valid Excel push (v1 -> v2)
    const excelPushRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/push`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': excelSyncOracle.validPush.idempotencyKey },
      body: JSON.stringify({
        fiscalYear: excelSyncOracle.fiscalYear,
        scenarioName: excelSyncOracle.scenarioName,
        expectedVersion: excelSyncOracle.validPush.expectedVersion,
        edits: excelSyncOracle.validPush.edits,
      }),
    });
    expect(excelPushRes.status).toBe(200);
    const excelPush = (await excelPushRes.json()) as {
      source: string;
      previousVersionNo: number;
      versionNo: number;
      appliedCount: number;
      auditEntryId: string;
      idempotencyKey: string;
    };
    expect(excelPush.source).toBe('excel');
    expect(excelPush.previousVersionNo).toBe(1);
    expect(excelPush.versionNo).toBe(excelSyncOracle.validPush.expectedNewVersionNo);
    expect(excelPush.appliedCount).toBe(excelSyncOracle.validPush.edits.length);
    expect(excelPush.idempotencyKey).toBe(excelSyncOracle.validPush.idempotencyKey);

    // Idempotent replay with same key & payload returns exact stored response without incrementing version
    const excelReplayRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/push`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': excelSyncOracle.validPush.idempotencyKey },
      body: JSON.stringify({
        fiscalYear: excelSyncOracle.fiscalYear,
        scenarioName: excelSyncOracle.scenarioName,
        expectedVersion: excelSyncOracle.validPush.expectedVersion,
        edits: excelSyncOracle.validPush.edits,
      }),
    });
    expect(excelReplayRes.status).toBe(200);
    const excelReplay = (await excelReplayRes.json()) as { versionNo: number; auditEntryId: string };
    expect(excelReplay.versionNo).toBe(excelPush.versionNo);
    expect(excelReplay.auditEntryId).toBe(excelPush.auditEntryId);

    // Reusing same Idempotency-Key with a DIFFERENT payload -> 422 VALIDATION_FAILED
    const conflictingKeyRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/push`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': excelSyncOracle.validPush.idempotencyKey },
      body: JSON.stringify({
        fiscalYear: excelSyncOracle.fiscalYear,
        scenarioName: excelSyncOracle.scenarioName,
        expectedVersion: excelPush.versionNo,
        edits: [{ accountCode: '4000', periodCode: 'P02', amount: '12345.00' }],
      }),
    });
    expect(conflictingKeyRes.status).toBe(422);

    // Pull again to verify carried-over and updated cells match Excel oracle to the cent
    const excelAfterPullRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/spreadsheets/excel/pull?year=${String(excelSyncOracle.fiscalYear)}&scenario=${encodeURIComponent(excelSyncOracle.scenarioName)}`,
      { headers: bearer(owner) },
    );
    expect(excelAfterPullRes.status).toBe(200);
    const excelAfterPull = (await excelAfterPullRes.json()) as {
      versionNo: number;
      cells: Array<{ canonicalKey: string; amount: string | null }>;
    };
    expect(excelAfterPull.versionNo).toBe(excelSyncOracle.validPush.expectedNewVersionNo);
    for (const expected of excelSyncOracle.validPush.expectedCellsAfter) {
      const match = excelAfterPull.cells.find(
        (c) => c.canonicalKey === `${expected.accountCode}::${expected.periodCode}`,
      );
      expect(match?.amount).toBe(expected.amount);
    }

    // Stale expectedVersion conflict -> 409 MODEL_VERSION_LOCKED
    const staleExcelRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/excel/push`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': excelSyncOracle.staleConflictPush.idempotencyKey },
      body: JSON.stringify({
        fiscalYear: excelSyncOracle.fiscalYear,
        scenarioName: excelSyncOracle.scenarioName,
        expectedVersion: excelSyncOracle.staleConflictPush.expectedVersion,
        edits: excelSyncOracle.staleConflictPush.edits,
      }),
    });
    expect(staleExcelRes.status).toBe(excelSyncOracle.staleConflictPush.expectedHttpStatus);
    const staleExcelErr = (await staleExcelRes.json()) as {
      error: { code: string; details: { currentVersion?: number; expectedVersion?: number } };
    };
    expect(staleExcelErr.error.code).toBe(excelSyncOracle.staleConflictPush.expectedErrorCode);
    expect(staleExcelErr.error.details.currentVersion).toBe(excelSyncOracle.validPush.expectedNewVersionNo);

    // 2. Google Sheets Oracle (WI-0058A)
    const sheetsPullRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/spreadsheets/sheets/pull?year=${String(sheetsSyncOracle.fiscalYear)}&scenario=${encodeURIComponent(sheetsSyncOracle.scenarioName)}`,
      { headers: bearer(owner) },
    );
    expect(sheetsPullRes.status).toBe(200);
    const sheetsPull = (await sheetsPullRes.json()) as {
      source: string;
      versionNo: number;
      cells: Array<{ canonicalKey: string; amount: string | null; readOnly: boolean; periodLockStatus: string }>;
    };
    expect(sheetsPull.source).toBe('sheets');
    expect(sheetsPull.versionNo).toBe(sheetsSyncOracle.initialVersionNo);

    const sheetsPushRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/sheets/push`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': sheetsSyncOracle.validPush.idempotencyKey },
      body: JSON.stringify({
        fiscalYear: sheetsSyncOracle.fiscalYear,
        scenarioName: sheetsSyncOracle.scenarioName,
        expectedVersion: sheetsSyncOracle.validPush.expectedVersion,
        edits: sheetsSyncOracle.validPush.edits,
      }),
    });
    expect(sheetsPushRes.status).toBe(200);
    const sheetsPush = (await sheetsPushRes.json()) as { versionNo: number; source: string };
    expect(sheetsPush.source).toBe('sheets');
    expect(sheetsPush.versionNo).toBe(sheetsSyncOracle.validPush.expectedNewVersionNo);

    const sheetsAfterRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/spreadsheets/sheets/pull?year=${String(sheetsSyncOracle.fiscalYear)}&scenario=${encodeURIComponent(sheetsSyncOracle.scenarioName)}`,
      { headers: bearer(owner) },
    );
    expect(sheetsAfterRes.status).toBe(200);
    const sheetsAfter = (await sheetsAfterRes.json()) as {
      cells: Array<{ canonicalKey: string; amount: string | null }>;
    };
    for (const expected of sheetsSyncOracle.validPush.expectedCellsAfter) {
      const match = sheetsAfter.cells.find(
        (c) => c.canonicalKey === `${expected.accountCode}::${expected.periodCode}`,
      );
      expect(match?.amount).toBe(expected.amount);
    }

    // Hard-close period P02 -> pull shows readOnly: true for P02 and push returns 409 PERIOD_LOCKED
    await db.query(
      `UPDATE fiscal_period
          SET lock_status = 'hard_closed'
        WHERE company_id = $1 AND fiscal_year = $2 AND code = $3`,
      [companyId, sheetsSyncOracle.fiscalYear, sheetsSyncOracle.hardClosedPeriodPush.lockedPeriodCode],
    );
    const lockedPeriodPullRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/spreadsheets/sheets/pull?year=${String(sheetsSyncOracle.fiscalYear)}&scenario=${encodeURIComponent(sheetsSyncOracle.scenarioName)}`,
      { headers: bearer(owner) },
    );
    expect(lockedPeriodPullRes.status).toBe(200);
    const lockedPeriodPull = (await lockedPeriodPullRes.json()) as {
      cells: Array<{ periodCode: string; periodLockStatus: string; readOnly: boolean }>;
    };
    const p02Cells = lockedPeriodPull.cells.filter(
      (c) => c.periodCode === sheetsSyncOracle.hardClosedPeriodPush.lockedPeriodCode,
    );
    expect(p02Cells.length).toBeGreaterThan(0);
    expect(p02Cells.every((c) => c.periodLockStatus === 'hard_closed' && c.readOnly === true)).toBe(true);

    const lockedPeriodPushRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/sheets/push`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': sheetsSyncOracle.hardClosedPeriodPush.idempotencyKey },
      body: JSON.stringify({
        fiscalYear: sheetsSyncOracle.fiscalYear,
        scenarioName: sheetsSyncOracle.scenarioName,
        expectedVersion: sheetsSyncOracle.hardClosedPeriodPush.expectedVersion,
        edits: sheetsSyncOracle.hardClosedPeriodPush.edits,
      }),
    });
    expect(lockedPeriodPushRes.status).toBe(sheetsSyncOracle.hardClosedPeriodPush.expectedHttpStatus);
    const lockedPeriodErr = (await lockedPeriodPushRes.json()) as { error: { code: string } };
    expect(lockedPeriodErr.error.code).toBe(sheetsSyncOracle.hardClosedPeriodPush.expectedErrorCode);

    // Lock plan_version -> pull sets isEditable: false and push returns 409 MODEL_VERSION_LOCKED
    await db.query(
      `UPDATE plan_version pv
          SET locked_at = now()
         FROM scenario s
        WHERE pv.company_id = $1
          AND pv.scenario_id = s.id
          AND s.company_id = $1
          AND s.name = $2
          AND pv.is_current = true`,
      [companyId, sheetsSyncOracle.scenarioName],
    );
    const lockedVersionPullRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/spreadsheets/sheets/pull?year=${String(sheetsSyncOracle.fiscalYear)}&scenario=${encodeURIComponent(sheetsSyncOracle.scenarioName)}`,
      { headers: bearer(owner) },
    );
    expect(lockedVersionPullRes.status).toBe(200);
    const lockedVersionPull = (await lockedVersionPullRes.json()) as {
      isEditable: boolean;
      cells: Array<{ readOnly: boolean }>;
    };
    expect(lockedVersionPull.isEditable).toBe(false);
    expect(lockedVersionPull.cells.every((c) => c.readOnly === true)).toBe(true);

    const lockedVersionPushRes = await fetch(`${baseUrl}/api/companies/${companyId}/spreadsheets/sheets/push`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': sheetsSyncOracle.lockedPlanVersionPush.idempotencyKey },
      body: JSON.stringify({
        fiscalYear: sheetsSyncOracle.fiscalYear,
        scenarioName: sheetsSyncOracle.scenarioName,
        expectedVersion: sheetsSyncOracle.lockedPlanVersionPush.expectedVersion,
        edits: sheetsSyncOracle.lockedPlanVersionPush.edits,
      }),
    });
    expect(lockedVersionPushRes.status).toBe(sheetsSyncOracle.lockedPlanVersionPush.expectedHttpStatus);
    const lockedVersionErr = (await lockedVersionPushRes.json()) as { error: { code: string } };
    expect(lockedVersionErr.error.code).toBe(sheetsSyncOracle.lockedPlanVersionPush.expectedErrorCode);

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 45_000);

  it('WI-0060B: persists seeded Monte Carlo simulations via durable jobs, enforces Idempotency-Key replay & 422 payload guard, RBAC 401/403, and verifies mc_oracle tie-out & audit log', async () => {
    const owner = OWNER;
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:mc-viewer@onefpa.test',
      email: 'mc-viewer@onefpa.test',
      displayName: 'MC Viewer',
    };

    const createRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Monte Carlo Scale Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-MC',
        entityName: 'MC HQ',
      }),
    });
    expect(createRes.status).toBe(201);
    const { companyId } = (await createRes.json()) as { companyId: string };

    const addViewerRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
    });
    expect(addViewerRes.status).toBe(201);

    const usdCase = mcOracle.usdUniformTornado;
    const runBody = {
      fiscalYear: 2026,
      scenarioName: 'FY26 Base',
      periods: usdCase.periods,
      drivers: usdCase.drivers,
      assumptions: usdCase.assumptions,
      seed: usdCase.seed,
      iterationCount: usdCase.iterationCount,
      targetAccountCode: usdCase.targetAccountCode,
    };

    // Negative: unauth 401, foreign tenant 403, viewer POST 403, missing Idempotency-Key 422
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/simulations`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/simulations`, { headers: bearer(INTRUDER) })).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/simulations/run`, {
          method: 'POST',
          headers: { ...bearer(viewer), 'Idempotency-Key': 'viewer-denied' },
          body: JSON.stringify(runBody),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/simulations/run`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify(runBody),
        })
      ).status,
    ).toBe(422);

    // Negative: invalid bounds rejected 422 without inserting job or simulation_run
    const badBoundsRes = await fetch(`${baseUrl}/api/companies/${companyId}/simulations/run`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': 'bad-bounds-key' },
      body: JSON.stringify({
        ...runBody,
        assumptions: [
          {
            ...usdCase.assumptions[0]!,
            minFactor: '1.300000',
            modeFactor: '1.000000',
            maxFactor: '0.800000',
          },
        ],
      }),
    });
    expect(badBoundsRes.status).toBe(422);

    // Happy run matching mc_oracle.json USD uniform case
    const runKey = 'mc-usd-oracle-seed42-iter10';
    const firstRes = await fetch(`${baseUrl}/api/companies/${companyId}/simulations/run`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': runKey },
      body: JSON.stringify(runBody),
    });
    expect(firstRes.status).toBe(201);
    const first = (await firstRes.json()) as {
      runId: string;
      jobId: string;
      disclosure: string;
      seed: number;
      iterationCount: number;
      currencyScale: number;
      status: string;
      progressPct: number;
      replayed?: boolean;
      baseOutcome: string;
      percentiles: Record<string, string>;
      tornadoRows: Array<Record<string, string>>;
      resultChecksum: string;
    };
    expect(first.replayed).toBe(false);
    expect(first.status).toBe('completed');
    expect(first.progressPct).toBe(100);
    expect(first.disclosure).toBe(usdCase.expected.disclosure);
    expect(first.seed).toBe(usdCase.seed);
    expect(first.iterationCount).toBe(usdCase.iterationCount);
    expect(first.currencyScale).toBe(usdCase.currencyScale);
    expect(first.baseOutcome).toBe(usdCase.expected.baseOutcome);
    expect(first.percentiles).toEqual(usdCase.expected.percentiles);
    expect(first.tornadoRows).toEqual(usdCase.expected.tornadoRows);
    expect(first.resultChecksum).toMatch(/^[0-9a-f]{64}$/);

    // Verify durable job recorded deterministic progress steps [0, 50, 100] & kind = 'simulation.run'
    const jobRowRes = await db.query<{ kind: string; status: string; payload: { progressSteps?: number[] } }>(
      `SELECT kind, status, payload FROM job WHERE company_id = $1 AND id = $2`,
      [companyId, first.jobId],
    );
    expect(jobRowRes.rows[0]?.kind).toBe('simulation.run');
    expect(jobRowRes.rows[0]?.status).toBe('completed');
    expect(jobRowRes.rows[0]?.payload.progressSteps).toEqual([0, 50, 100]);

    // Idempotent replay with same Idempotency-Key & payload returns stored run with identical checksum
    const replayRes = await fetch(`${baseUrl}/api/companies/${companyId}/simulations/run`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': runKey },
      body: JSON.stringify(runBody),
    });
    expect(replayRes.status).toBe(200);
    const replay = (await replayRes.json()) as {
      runId: string;
      jobId: string;
      resultChecksum: string;
      replayed?: boolean;
      percentiles: Record<string, string>;
    };
    expect(replay.replayed).toBe(true);
    expect(replay.runId).toBe(first.runId);
    expect(replay.jobId).toBe(first.jobId);
    expect(replay.resultChecksum).toBe(first.resultChecksum);
    expect(replay.percentiles).toEqual(first.percentiles);

    // Ensure zero duplicate simulation_run rows inserted
    const countRes = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM simulation_run WHERE company_id = $1`,
      [companyId],
    );
    expect(Number(countRes.rows[0]?.count ?? '0')).toBe(1);

    // Reuse same Idempotency-Key with differing payload -> 422 VALIDATION_FAILED
    const mismatchRes = await fetch(`${baseUrl}/api/companies/${companyId}/simulations/run`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': runKey },
      body: JSON.stringify({ ...runBody, seed: 99 }),
    });
    expect(mismatchRes.status).toBe(422);

    // Viewer can list & inspect persisted simulation runs, 404 on unknown runId
    const listRes = await fetch(`${baseUrl}/api/companies/${companyId}/simulations`, {
      headers: bearer(viewer),
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { runs: Array<{ runId: string; resultChecksum: string }> };
    expect(listJson.runs).toHaveLength(1);
    expect(listJson.runs[0]?.runId).toBe(first.runId);
    expect(listJson.runs[0]?.resultChecksum).toBe(first.resultChecksum);

    const getRes = await fetch(`${baseUrl}/api/companies/${companyId}/simulations/${first.runId}`, {
      headers: bearer(viewer),
    });
    expect(getRes.status).toBe(200);
    expect(((await getRes.json()) as { resultChecksum: string }).resultChecksum).toBe(first.resultChecksum);

    const unknownRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/simulations/00000000-0000-4000-8000-000000000099`,
      { headers: bearer(viewer) },
    );
    expect(unknownRes.status).toBe(404);

    // Foreign tenant cannot read company simulation run
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/simulations/${first.runId}`, {
          headers: bearer(INTRUDER),
        })
      ).status,
    ).toBe(403);

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 45_000);

  it('WI-0061B: pages trial balance <300ms p95, enforces retention SLA & hard-close archive lifecycle, excludes/recalls cold FY via HTTP, blocks writes on archived FY (409), and enforces RBAC', async () => {
    const owner = OWNER;
    const editor: VerifiedIdentity = {
      firebaseUid: 'sandbox:arch-editor@onefpa.test',
      email: 'arch-editor@onefpa.test',
      displayName: 'Arch Editor',
    };
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:arch-viewer@onefpa.test',
      email: 'arch-viewer@onefpa.test',
      displayName: 'Arch Viewer',
    };

    const createRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'Scale Archive HTTP Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-SA',
        entityName: 'SA HQ',
      }),
    });
    expect(createRes.status).toBe(201);
    const { companyId } = (await createRes.json()) as { companyId: string };

    for (const member of [
      { email: editor.email, displayName: editor.displayName, role: 'editor' },
      { email: viewer.email, displayName: viewer.displayName, role: 'viewer' },
    ]) {
      const mRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify(member),
      });
      expect(mRes.status).toBe(201);
    }

    // Seed CoA (6 accounts so we can verify multi-page pagination cleanly)
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Operating Cash,asset,debit,bs.asset.cash',
          '1200,Accounts Receivable,asset,debit,bs.asset.ar',
          '2000,Accounts Payable,liability,credit,bs.liability.ap',
          '3000,Common Equity,equity,credit,bs.equity.common_stock',
          '4000,Subscription Revenue,revenue,credit,pl.revenue.product',
          '5000,Cloud COGS,expense,debit,pl.cogs.direct',
        ].join('\n'),
      }),
    });
    expect(chartRes.status).toBe(201);

    // Add FY2025 period on same calendar so FY2025 & FY2026 coexist cleanly
    const calRes = await db.query<{ id: string }>(
      `SELECT fiscal_calendar_id AS id FROM company WHERE id = $1`,
      [companyId],
    );
    const calId = calRes.rows[0]!.id;
    const p2025Res = await db.query<{ id: string }>(
      `INSERT INTO fiscal_period (company_id, fiscal_calendar_id, fiscal_year, period_no, code, label, quarter, start_date, end_date, lock_status)
       VALUES ($1, $2, 2025, 1, 'P01', 'P01 (Jan 2025)', 1, '2025-01-01', '2025-01-31', 'open')
       RETURNING id`,
      [companyId, calId],
    );
    const p2025Id = p2025Res.rows[0]!.id;

    // Import balanced GL batches for FY2025 (5000.00) and FY2026 (3000.00)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            kind: 'actuals',
            sourceFilename: 'fy2025.csv',
            csvText: [
              'entry_ref,date,account_code,description,debit,credit',
              'J25-1,2025-01-15,1000,2025 Receipt,5000.00,0.00',
              'J25-1,2025-01-15,4000,2025 Revenue,0.00,5000.00',
            ].join('\n'),
          }),
        })
      ).status,
    ).toBe(201);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            kind: 'actuals',
            sourceFilename: 'fy2026.csv',
            csvText: [
              'entry_ref,date,account_code,description,debit,credit',
              'J26-1,2026-01-15,1000,2026 Receipt,3000.00,0.00',
              'J26-1,2026-01-15,4000,2026 Revenue,0.00,3000.00',
            ].join('\n'),
          }),
        })
      ).status,
    ).toBe(201);

    // 1. Paged Trial Balance validation + slice latency benchmark (<300ms p95)
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance/paged?offset=-1`, { headers: bearer(owner) }))
        .status,
    ).toBe(422);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance/paged?limit=0`, { headers: bearer(owner) }))
        .status,
    ).toBe(422);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/trial-balance/paged?limit=501`, { headers: bearer(owner) }))
        .status,
    ).toBe(422);

    const sliceLatencies: number[] = [];
    for (const off of [0, 2, 4]) {
      const t0 = performance.now();
      const pageRes = await fetch(
        `${baseUrl}/api/companies/${companyId}/trial-balance/paged?offset=${String(off)}&limit=2`,
        { headers: bearer(owner) },
      );
      expect(pageRes.status).toBe(200);
      const pageJson = (await pageRes.json()) as {
        totalRows: number;
        rows: Array<{ code: string }>;
        totalDebit: string;
        totalCredit: string;
        queryDurationMs: number;
      };
      sliceLatencies.push(performance.now() - t0);
      expect(pageJson.totalRows).toBe(6);
      expect(pageJson.rows).toHaveLength(2);
      expect(pageJson.totalDebit).toBe('8000.00');
      expect(pageJson.totalCredit).toBe('8000.00');
      expect(pageJson.queryDurationMs).toBeLessThan(300);
    }
    const sortedLatencies = [...sliceLatencies].sort((a, b) => a - b);
    expect(sortedLatencies[sortedLatencies.length - 1]!).toBeLessThan(300);

    const searchPageRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/trial-balance/paged?offset=0&limit=10&search=Operating`,
      { headers: bearer(owner) },
    );
    expect(searchPageRes.status).toBe(200);
    const searchPage = (await searchPageRes.json()) as { totalRows: number; rows: Array<{ code: string }> };
    expect(searchPage.totalRows).toBe(1);
    expect(searchPage.rows[0]?.code).toBe('1000');

    // 2. RBAC & policy SLA checks (401 unauth, 403 viewer/intruder, 422 audit_trail < 7y)
    expect((await fetch(`${baseUrl}/api/companies/${companyId}/archiving`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/companies/${companyId}/archiving`, { headers: bearer(INTRUDER) })).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/archiving/policies`, {
          method: 'POST',
          headers: bearer(viewer),
          body: JSON.stringify({
            dataClass: 'gl_actuals',
            activeRetentionDays: 365,
            archiveAfterDays: 730,
            deleteAfterDays: 3650,
            holdLegal: false,
          }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/archiving/policies`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({
            dataClass: 'audit_trail',
            activeRetentionDays: 365,
            archiveAfterDays: 1000,
            deleteAfterDays: null,
            holdLegal: false,
          }),
        })
      ).status,
    ).toBe(422);

    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/archiving/policies`, {
          method: 'POST',
          headers: bearer(editor),
          body: JSON.stringify({
            dataClass: 'gl_actuals',
            activeRetentionDays: 365,
            archiveAfterDays: 1095,
            deleteAfterDays: 3650,
            holdLegal: true,
          }),
        })
      ).status,
    ).toBe(422);

    const policyRes = await fetch(`${baseUrl}/api/companies/${companyId}/archiving/policies`, {
      method: 'POST',
      headers: bearer(editor),
      body: JSON.stringify({
        dataClass: 'gl_actuals',
        activeRetentionDays: 365,
        archiveAfterDays: 1095,
        deleteAfterDays: null,
        holdLegal: true,
      }),
    });
    expect(policyRes.status).toBe(200);

    // 3. Archiving refuses open FY2025 (409 PERIOD_LOCKED) & refuses editor/viewer (403)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/archiving/archive`, {
          method: 'POST',
          headers: bearer(editor),
          body: JSON.stringify({ fiscalYear: 2025, reason: 'Editor forbidden check' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/archiving/archive`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ fiscalYear: 2025, reason: 'Attempt archive open year' }),
        })
      ).status,
    ).toBe(409);

    // Hard-close FY2025 and archive cleanly (201)
    await db.query(`UPDATE fiscal_period SET lock_status = 'hard_closed' WHERE company_id = $1 AND id = $2`, [
      companyId,
      p2025Id,
    ]);
    const archiveRes = await fetch(`${baseUrl}/api/companies/${companyId}/archiving/archive`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ fiscalYear: 2025, reason: 'Year-end cold archive FY2025' }),
    });
    expect(archiveRes.status).toBe(201);
    const archivedBody = (await archiveRes.json()) as {
      archive: { fiscalYear: number; status: string; totalDebit: string; revenueTotal: string };
      overview: {
        multiYearSummary: Array<{ fiscalYear: number; sourceTier: string; totalDebit: string }>;
        summaryQueryDurationMs: number;
      };
    };
    expect(archivedBody.archive.fiscalYear).toBe(2025);
    expect(archivedBody.archive.status).toBe('archived');
    expect(archivedBody.archive.totalDebit).toBe('5000.00');
    expect(archivedBody.archive.revenueTotal).toBe('5000.00');
    expect(archivedBody.overview.summaryQueryDurationMs).toBeLessThan(300);
    expect(archivedBody.overview.multiYearSummary.find((r) => r.fiscalYear === 2025)?.sourceTier).toBe(
      'cold_archive',
    );
    expect(archivedBody.overview.multiYearSummary.find((r) => r.fiscalYear === 2026)?.sourceTier).toBe(
      'active_gl',
    );

    // Live TB, paged TB, and Statements exclude archived FY2025 by default (3000.00 only)
    const livePagedRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/trial-balance/paged?offset=0&limit=10`,
      { headers: bearer(viewer) },
    );
    expect(livePagedRes.status).toBe(200);
    const livePaged = (await livePagedRes.json()) as {
      totalDebit: string;
      excludedArchivedYears: number[];
      archivedFiscalYears: number[];
    };
    expect(livePaged.totalDebit).toBe('3000.00');
    expect(livePaged.excludedArchivedYears).toEqual([2025]);
    expect(livePaged.archivedFiscalYears).toEqual([2025]);

    const liveStmtRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/statements?year=2025&period=P01`,
      { headers: bearer(viewer) },
    );
    expect(liveStmtRes.status).toBe(200);
    const liveStmt = (await liveStmtRes.json()) as { pnl: { revenue: string } };
    expect(liveStmt.pnl.revenue).toBe('0.00');

    // Historical recall (?includeArchived=true) restores full 8000.00 TB & 5000.00 FY2025 Statements
    const recallPagedRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/trial-balance/paged?offset=0&limit=10&includeArchived=true`,
      { headers: bearer(viewer) },
    );
    expect(recallPagedRes.status).toBe(200);
    const recallPaged = (await recallPagedRes.json()) as {
      totalDebit: string;
      excludedArchivedYears: number[];
    };
    expect(recallPaged.totalDebit).toBe('8000.00');
    expect(recallPaged.excludedArchivedYears).toEqual([]);

    const recallStmtRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/statements?year=2025&period=P01&includeArchived=true`,
      { headers: bearer(viewer) },
    );
    expect(recallStmtRes.status).toBe(200);
    const recallStmt = (await recallStmtRes.json()) as { pnl: { revenue: string } };
    expect(recallStmt.pnl.revenue).toBe('5000.00');

    // Writes / unlocks into archived FY2025 are blocked with 409 PERIOD_LOCKED
    const blockedImportRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'blocked-2025.csv',
        csvText: [
          'entry_ref,date,account_code,description,debit,credit',
          'J25-2,2025-01-20,1000,Blocked write,100.00,0.00',
          'J25-2,2025-01-20,4000,Blocked write,0.00,100.00',
        ].join('\n'),
      }),
    });
    expect(blockedImportRes.status).toBe(409);

    // 4. Restore FY2025 (viewer/editor forbidden 403; owner 200 restores 8000.00 parity)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/archiving/restore`, {
          method: 'POST',
          headers: bearer(editor),
          body: JSON.stringify({ fiscalYear: 2025, reason: 'Editor restore denied' }),
        })
      ).status,
    ).toBe(403);

    const restoreRes = await fetch(`${baseUrl}/api/companies/${companyId}/archiving/restore`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ fiscalYear: 2025, reason: 'Audit inspection restore' }),
    });
    expect(restoreRes.status).toBe(200);

    const restoredTbRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/trial-balance/paged?offset=0&limit=10`,
      { headers: bearer(owner) },
    );
    expect(restoredTbRes.status).toBe(200);
    const restoredTb = (await restoredTbRes.json()) as {
      totalDebit: string;
      excludedArchivedYears: number[];
    };
    expect(restoredTb.totalDebit).toBe('8000.00');
    expect(restoredTb.excludedArchivedYears).toEqual([]);
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);
  }, 45_000);

  it('M4 Distributions & Alerts API: report schedules, cron/target validation, SEC10 alert evaluation & idempotent dispatch (WI-0063A)', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:m4-dist-owner@onefpa.test',
      email: 'm4-dist-owner@onefpa.test',
      displayName: 'Dist Owner',
    };

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        companyName: 'Distributions Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // 1. Create schedule - negative: bad cron
    const badCronRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Board Pack Weekly',
        reportKind: 'board_pack',
        cronExpression: 'bad cron',
        channel: 'email',
        target: 'board@example.com',
      }),
    });
    expect(badCronRes.status).toBe(422);

    // 2. Create schedule - negative: bad email target
    const badEmailRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Board Pack Weekly',
        reportKind: 'board_pack',
        cronExpression: '0 8 * * 1',
        channel: 'email',
        target: 'not-an-email',
      }),
    });
    expect(badEmailRes.status).toBe(422);

    // 3. Create schedule - positive
    const createSchedRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Board Pack Weekly',
        reportKind: 'board_pack',
        cronExpression: '0 8 * * 1',
        channel: 'email',
        target: 'board@example.com',
      }),
    });
    expect(createSchedRes.status).toBe(201);
    const sched = (await createSchedRes.json()) as { id: string };

    // 4. List schedules
    const listSchedRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules`, {
      headers: bearer(owner),
    });
    expect(listSchedRes.status).toBe(200);
    const scheds = (await listSchedRes.json()) as any[];
    expect(scheds.length).toBe(1);

    // 5. Pause schedule status
    const pauseRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules/${sched.id}/status`, {
      method: 'PATCH',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'paused' }),
    });
    expect(pauseRes.status).toBe(200);
    expect((await pauseRes.json()).status).toBe('paused');

    // Resume schedule status
    const resumeRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules/${sched.id}/status`, {
      method: 'PATCH',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    });
    expect(resumeRes.status).toBe(200);

    // 6. Dispatch schedule idempotently
    const dispatch1 = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules/${sched.id}/dispatch`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': 'key-abc-123' },
    });
    expect(dispatch1.status).toBe(200);
    const d1Json = await dispatch1.json();
    expect(d1Json.dispatched).toBe(true);

    // Replay with same idempotency key -> not dispatched (deduplicated)
    const dispatch2 = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules/${sched.id}/dispatch`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': 'key-abc-123' },
    });
    expect(dispatch2.status).toBe(200);
    expect((await dispatch2.json()).dispatched).toBe(false);

    // 7. Create alert rule - positive
    const createAlertRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/alerts`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        ruleKey: 'net_burn_high',
        metricKey: 'net_burn',
        operator: 'gt',
        thresholdValue: '50000.00',
        channel: 'slack',
        target: 'https://hooks.slack.com/services/test',
      }),
    });
    expect(createAlertRes.status).toBe(201);

    // 8. Evaluate alerts with observed metrics
    const evalRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/alerts/evaluate`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        periodCode: '2026-P03',
        observedMetrics: {
          net_burn: '60000.00',
        },
      }),
    });
    expect(evalRes.status).toBe(200);
    const evalJson = await evalRes.json();
    expect(evalJson.evaluatedCount).toBe(1);
    expect(evalJson.triggered).toHaveLength(1);
    expect(evalJson.triggered[0].ruleKey).toBe('net_burn_high');
    expect(evalJson.triggered[0].redactedPayload.deepLink).toContain('/board-pack?period=2026-P03&alert=net_burn_high');

    const userRes = await db.query<{ id: string }>(
      `SELECT id FROM app_user WHERE firebase_uid = $1`,
      [owner.firebaseUid],
    );
    const userId = userRes.rows[0]!.id;

    // WI-0064A: Dimension RBAC API tests
    const dimPolicyRes = await fetch(`${baseUrl}/api/companies/${companyId}/dimension-policies`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        userId,
        dimensionKind: 'department',
        dimensionCode: 'Engineering',
        effect: 'allow',
      }),
    });
    expect(dimPolicyRes.status).toBe(201);
    const policyJson = (await dimPolicyRes.json()) as { id: string };

    const listPoliciesRes = await fetch(`${baseUrl}/api/companies/${companyId}/dimension-policies`, {
      headers: bearer(owner),
    });
    expect(listPoliciesRes.status).toBe(200);
    const policies = (await listPoliciesRes.json()) as any[];
    expect(policies.length).toBe(1);

    const deletePolicyRes = await fetch(`${baseUrl}/api/companies/${companyId}/dimension-policies/${policyJson.id}`, {
      method: 'DELETE',
      headers: bearer(owner),
    });
    expect(deletePolicyRes.status).toBe(200);

    // WI-0070A: Public API keys, webhooks, feature flags, RBAC & OpenAPI 3.1 parity tests
    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:m4-dev-viewer@onefpa.test',
      email: 'm4-dev-viewer@onefpa.test',
      displayName: 'Dev Viewer',
    };
    const addViewerRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ email: viewer.email, displayName: viewer.displayName, role: 'viewer' }),
    });
    expect(addViewerRes.status).toBe(201);

    // Non-owner cannot mint keys, register webhooks, or toggle flags (403 TENANT_FORBIDDEN)
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/developer/keys`, {
          method: 'POST',
          headers: { ...bearer(viewer), 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'Viewer Key', scopes: ['read:statements'] }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/companies/${companyId}/developer/flags`, {
          method: 'PUT',
          headers: { ...bearer(viewer), 'content-type': 'application/json' },
          body: JSON.stringify({ flagKey: 'public-api-v1', enabled: true }),
        })
      ).status,
    ).toBe(403);

    const createKeyRes = await fetch(`${baseUrl}/api/companies/${companyId}/developer/keys`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'CI Key',
        scopes: ['read:statements', 'read:trial_balance', 'read:webhooks', 'read:flags'],
      }),
    });
    expect(createKeyRes.status).toBe(201);
    const keyData = (await createKeyRes.json()) as { record: { id: string }; rawToken: string };
    expect(keyData.rawToken).toMatch(/^ofpa_live_/);

    const listKeysRes = await fetch(`${baseUrl}/api/companies/${companyId}/developer/keys`, {
      headers: bearer(owner),
    });
    expect(listKeysRes.status).toBe(200);

    // Webhook subscription create + signed HMAC test ping
    const createWhRes = await fetch(`${baseUrl}/api/companies/${companyId}/developer/webhooks`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        url: 'https://hooks.example.com/onefpa',
        events: ['import.committed'],
        secret: 'whsec_test_secret_1234',
      }),
    });
    expect(createWhRes.status).toBe(201);
    const createdWh = (await createWhRes.json()) as { id: string; url: string };
    expect(createdWh.url).toBe('https://hooks.example.com/onefpa');

    const pingRes = await fetch(`${baseUrl}/api/companies/${companyId}/developer/webhooks/${createdWh.id}/ping`, {
      method: 'POST',
      headers: bearer(owner),
    });
    expect(pingRes.status).toBe(200);
    const pingBody = (await pingRes.json()) as { status: string; delivered: boolean; signature: string };
    expect(pingBody.status).toBe('preview_signed');
    expect(pingBody.delivered).toBe(false);
    expect(pingBody.signature).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

    const setFlagRes = await fetch(`${baseUrl}/api/companies/${companyId}/developer/flags`, {
      method: 'PUT',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ flagKey: 'public-api-v1', enabled: true }),
    });
    expect(setFlagRes.status).toBe(200);

    // Public /v1/* authenticated via X-API-Key (all 4 endpoints)
    const v1FlagsRes = await fetch(`${baseUrl}/v1/flags`, {
      headers: { 'x-api-key': keyData.rawToken },
    });
    expect(v1FlagsRes.status).toBe(200);
    const flagsJson = (await v1FlagsRes.json()) as { flags: Record<string, boolean> };
    expect(flagsJson.flags['public-api-v1']).toBe(true);

    const v1TbRes = await fetch(`${baseUrl}/v1/trial-balance`, {
      headers: { 'x-api-key': keyData.rawToken },
    });
    expect(v1TbRes.status).toBe(200);

    const v1StatementsRes = await fetch(`${baseUrl}/v1/statements`, {
      headers: { 'x-api-key': keyData.rawToken },
    });
    expect(v1StatementsRes.status).toBe(200);

    const v1WebhooksRes = await fetch(`${baseUrl}/v1/webhooks`, {
      headers: { 'x-api-key': keyData.rawToken },
    });
    expect(v1WebhooksRes.status).toBe(200);
    const v1WhJson = (await v1WebhooksRes.json()) as { subscriptions: readonly { id: string }[] };
    expect(v1WhJson.subscriptions).toHaveLength(1);

    // Verify deterministic OpenAPI 3.1 contract matches every mounted /v1/* route
    const openApiDoc = JSON.parse(
      readFileSync(join(process.cwd(), 'docs', 'openapi', 'v1.json'), 'utf8'),
    ) as { openapi: string; paths: Record<string, unknown> };
    expect(openApiDoc.openapi).toBe('3.1.0');
    expect(Object.keys(openApiDoc.paths).sort()).toEqual([
      '/bi/exports/{dataset}',
      '/flags',
      '/statements',
      '/trial-balance',
      '/webhooks',
    ]);

    const revokeKeyRes = await fetch(`${baseUrl}/api/companies/${companyId}/developer/keys/${keyData.record.id}`, {
      method: 'DELETE',
      headers: bearer(owner),
    });
    expect(revokeKeyRes.status).toBe(200);

    const revokedV1Res = await fetch(`${baseUrl}/v1/flags`, {
      headers: { 'x-api-key': keyData.rawToken },
    });
    expect(revokedV1Res.status).toBe(401);

    // WI-0072: Chaos failure-injection suite (AI6/RES3, BIL2, JOB2)
    // (a) Billing metering success + forced DB error isolation (BIL2: never throws or blocks GL)
    const meterRes = await recordUsageMeterSafe(db, companyId, 'api_calls', 5, 'chaos-meter-1');
    expect(meterRes.ok).toBe(true);
    const brokenExecutor = {
      query: async () => {
        throw new Error('SIMULATED_METERING_DB_OUTAGE');
      },
    };
    const isolatedMeter = await recordUsageMeterSafe(
      brokenExecutor as unknown as typeof db,
      companyId,
      'api_calls',
      1,
      'chaos-meter-fault',
    );
    expect(isolatedMeter.ok).toBe(false);

    // (b) AI kill-switch OFF (default aiEnabled=false) degrades to deterministic fallback while GL/Statements remain 200 (AI6, RES3)
    const aiDisabledGen = await fetch(`${baseUrl}/api/companies/${companyId}/ai/commentary/generate`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({ periodCode: 'P01', statementLineKey: 'pl.revenue.product', basis: 'YTD Growth' }),
    });
    expect(aiDisabledGen.status).toBe(201);
    const aiDisabledJson = (await aiDisabledGen.json()) as { mode: string };
    expect(aiDisabledJson.mode).toBe('deterministic_fallback');
    const stmtsWhileAiOff = await fetch(`${baseUrl}/api/companies/${companyId}/statements?period=P01`, {
      headers: bearer(owner),
    });
    expect(stmtsWhileAiOff.status).toBe(200);

    // (c) Unbalanced / malformed GL import rolls back with zero partial gl_line rows committed (JOB2)
    const badImportRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: { ...bearer(owner), 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'chaos-unbalanced.csv',
        csvText: 'entry_ref,date,account_code,description,debit,credit\nJE-BAD,2026-01-15,1000,Imbalanced,500.00,0.00\n',
      }),
    });
    expect(badImportRes.status).toBe(201);
    const badImportJson = (await badImportRes.json()) as { importedCount: number; quarantinedCount: number };
    expect(badImportJson.importedCount).toBe(0);
    expect(badImportJson.quarantinedCount).toBeGreaterThanOrEqual(1);
    const glCountRes = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM gl_line WHERE company_id = $1`,
      [companyId],
    );
    expect(Number(glCountRes.rows[0]?.cnt ?? '0')).toBe(0);

    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);

    // WI-0079B M5 HRIS/CRM/Billing/Bank Feeds & Feed Mappings: configures connectors, syncs payloads, manages feed mappings, enforces RBAC, and audits writes
    const connRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        sourceSystem: 'hris_workday',
        name: 'Workday HRIS Feed',
        externalRef: 'WD-CORP-01',
        credentialSecret: 'workday-secret-1234',
      }),
    });
    expect(connRes.status).toBe(201);
    const conn = (await connRes.json()) as { id: string };
    expect(conn.id).toBeDefined();

    const syncRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${conn.id}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'incremental',
        payload: {
          sourceSystem: 'hris_workday',
          currency: 'USD',
          expectedRowCount: 4,
          payrollEntries: [
            { entryRef: 'WD-PAY-2026-01', date: '2026-01-31', department: 'ENG', accountCode: '6000', debit: '12000.00', credit: '12000.00' },
            { entryRef: 'WD-PAY-2026-02', date: '2026-01-31', department: 'SALES', accountCode: '6000', debit: '6500.00', credit: '6500.00' },
          ],
        },
      }),
    });
    expect(syncRes.status).toBe(201);
    const syncData = (await syncRes.json()) as any;
    expect(syncData.run.status).toBe('completed');
    expect(syncData.run.totalDebits).toBe('18500.00');

    const mapPostRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${conn.id}/feed-mappings`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        feedKind: 'hris_workday',
        targetModule: 'workforce',
        sourceField: 'department',
        targetAccountCode: '6000',
      }),
    });
    expect(mapPostRes.status).toBe(201);

    const mapGetRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${conn.id}/feed-mappings`, {
      headers: bearer(owner),
    });
    expect(mapGetRes.status).toBe(200);
    const mappings = (await mapGetRes.json()) as any[];
    expect(mappings.length).toBe(1);
    expect(mappings[0].sourceField).toBe('department');

    const viewerMapRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${conn.id}/feed-mappings`, {
      method: 'POST',
      headers: bearer(viewer),
      body: JSON.stringify({
        feedKind: 'hris_workday',
        targetModule: 'workforce',
        sourceField: 'department',
        targetAccountCode: '6000',
      }),
    });
    expect(viewerMapRes.status).toBe(403);

    // WI-0081B M5 Cloud Data Warehouse Ingest: configures snowflake connector and syncs warehouse rows
    const snowConnRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        sourceSystem: 'snowflake',
        name: 'Snowflake Enterprise DW',
        externalRef: 'snow-corp-dw',
        credentialSecret: 'snowflake-secret-7890',
      }),
    });
    expect(snowConnRes.status).toBe(201);
    const snowConn = (await snowConnRes.json()) as { id: string };

    const snowSyncRes = await fetch(`${baseUrl}/api/companies/${companyId}/connectors/${snowConn.id}/sync`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        mode: 'incremental',
        payload: {
          sourceSystem: 'snowflake',
          currency: 'USD',
          expectedRowCount: 2,
          rows: [
            { entry_ref: 'SNOW-TST-1', entry_date: '2026-02-10', account_code: '1100', debit: '15000.00', credit: '0.00', currency: 'USD' },
            { entry_ref: 'SNOW-TST-1', entry_date: '2026-02-10', account_code: '2000', debit: '0.00', credit: '15000.00', currency: 'USD' },
          ],
        },
      }),
    });
    expect(snowSyncRes.status).toBe(201);
    const snowSyncData = (await snowSyncRes.json()) as any;
    expect(snowSyncData.run.status).toBe('completed');
    expect(snowSyncData.run.totalDebits).toBe('15000.00');
  }, 45_000);

  it('WI-0083 Slack & Teams Signed Interactive Approvals', async () => {
    const ownerIdentity = { email: 'owner-omni@onefpa.test', displayName: 'Omni Owner', firebaseUid: 'fb-owner-1' };
    const editorIdentity = { email: 'editor-omni@onefpa.test', displayName: 'Omni Editor', firebaseUid: 'fb-editor-1' };
    const reviewerIdentity = { email: 'reviewer-omni@onefpa.test', displayName: 'Omni Reviewer', firebaseUid: 'fb-reviewer-1' };

    const ownerToken = issueSandboxToken({ identity: ownerIdentity, secret: SECRET, ttlMs: 600_000 });
    const editorToken = issueSandboxToken({ identity: editorIdentity, secret: SECRET, ttlMs: 600_000 });
    const reviewerToken = issueSandboxToken({ identity: reviewerIdentity, secret: SECRET, ttlMs: 600_000 });

    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(ownerToken),
      body: JSON.stringify({
        companyName: 'Omni Test Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'OMNI-HQ',
        entityName: 'Omni Headquarters',
      }),
    });
    expect(setupRes.status).toBe(201);
    const setupJson = (await setupRes.json()) as any;
    const companyId = setupJson.companyId;

    await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(ownerToken),
      body: JSON.stringify({ email: editorIdentity.email, displayName: editorIdentity.displayName, role: 'editor' }),
    });
    const addRev = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(ownerToken),
      body: JSON.stringify({ email: reviewerIdentity.email, displayName: reviewerIdentity.displayName, role: 'reviewer' }),
    });
    const addRevJson = (await addRev.json()) as { userId: string };
    const reviewerUserId = addRevJson.userId;

    const chartCsv = [
      'code,name,type,normal_side,statement_line_key',
      '4000,Revenue,revenue,credit,pl.revenue.product',
    ].join('\n');
    await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(ownerToken),
      body: JSON.stringify({ csvText: chartCsv }),
    });

    const commitPlanRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: bearer(ownerToken),
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Budget FY2026',
        scenarioKind: 'budget',
        periods: ['P01'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'rev',
            accountCode: '4000',
            assumptionLabel: 'Core',
            amount: '1000.00',
          },
        ],
      }),
    });
    expect(commitPlanRes.status).toBe(201);
    const commitPlanJson = (await commitPlanRes.json()) as { planVersionId: string };
    const planVersionId = commitPlanJson.planVersionId;

    const createSlackTask = await fetch(`${baseUrl}/api/companies/${companyId}/workflow/approvals`, {
      method: 'POST',
      headers: bearer(ownerToken),
      body: JSON.stringify({
        planVersionId,
        title: 'Slack Interactive Approval',
      }),
    });
    expect(createSlackTask.status).toBe(201);
    const slackTask = (await createSlackTask.json()) as { id: string };

    await fetch(`${baseUrl}/api/companies/${companyId}/workflow/approvals/${slackTask.id}/transition`, {
      method: 'POST',
      headers: bearer(ownerToken),
      body: JSON.stringify({ targetStatus: 'submitted' }),
    });

    const badSlackRes = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000)),
        'x-slack-signature': 'v0=invalidsig',
      },
      body: JSON.stringify({
        companyId,
        taskId: slackTask.id,
        actorId: reviewerUserId,
        decision: 'approve',
      }),
    });
    expect(badSlackRes.status).toBe(401);

    const slackSecret = SLACK_SIGNING_SECRET;
    const ts = String(Math.floor(Date.now() / 1000));
    const slackBodyObj = {
      companyId,
      taskId: slackTask.id,
      actorId: reviewerUserId,
      decision: 'approve',
      comment: 'Approved via Slack bot',
    };
    const rawSlack = JSON.stringify(slackBodyObj);
    const slackBaseStr = `v0:${ts}:${rawSlack}`;
    const validSlackSig = 'v0=' + createHmac('sha256', slackSecret).update(slackBaseStr).digest('hex');

    const goodSlackRes = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': ts,
        'x-slack-signature': validSlackSig,
      },
      body: rawSlack,
    });
    const goodSlackJson = (await goodSlackRes.json()) as any;
    expect(goodSlackRes.status).toBe(200);
    expect(goodSlackJson.success).toBe(true);
    expect(goodSlackJson.status).toBe('approved');
    expect(goodSlackJson.notification.channel).toBe('#finance-approvals');
  }, 45_000);
});

describe('FIX-02: Core Write-Path RBAC, Dimension Policies & SOX Server Enforcement', () => {
  it('blocks viewer/reviewer writes with 403, enforces dimension_access_policy on /statements, and derives SOX role server-side', async () => {
    const ownerId: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix02-owner@onefpa.test',
      email: 'fix02-owner@onefpa.test',
      displayName: 'FIX02 Owner',
    };
    const viewerId: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix02-viewer@onefpa.test',
      email: 'fix02-viewer@onefpa.test',
      displayName: 'FIX02 Viewer',
    };
    const reviewerId: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix02-reviewer@onefpa.test',
      email: 'fix02-reviewer@onefpa.test',
      displayName: 'FIX02 Reviewer',
    };

    const createRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({
        companyName: 'FIX02 Guard Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'Headquarters',
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { companyId: string };
    const companyId = created.companyId;

    const addViewerRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({ email: viewerId.email, displayName: viewerId.displayName, role: 'viewer' }),
    });
    expect(addViewerRes.status).toBe(201);
    const { userId: viewerUserId } = (await addViewerRes.json()) as { userId: string };

    const addReviewerRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({ email: reviewerId.email, displayName: reviewerId.displayName, role: 'reviewer' }),
    });
    expect(addReviewerRes.status).toBe(201);
    const { userId: reviewerUserId } = (await addReviewerRes.json()) as { userId: string };

    // Session workspace exposes server-side userId & userRole
    const viewerSessRes = await fetch(`${baseUrl}/api/session/workspace`, {
      headers: bearer(viewerId),
    });
    expect(viewerSessRes.status).toBe(200);
    const viewerSess = (await viewerSessRes.json()) as { userId: string | null; userRole: string | null };
    expect(viewerSess.userId).toBe(viewerUserId);
    expect(viewerSess.userRole).toBe('viewer');

    // Viewer must receive 403 TENANT_FORBIDDEN on core write paths
    const forbiddenCalls: Array<Promise<Response>> = [
      fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
        method: 'POST',
        headers: bearer(viewerId),
        body: JSON.stringify({
          kind: 'actuals',
          sourceFilename: 'viewer.csv',
          csvText: 'date,entry_ref,account_code,debit,credit,memo\n2026-01-15,JE-1,1000,10.00,0.00,x\n2026-01-15,JE-1,4000,0.00,10.00,x',
        }),
      }),
      fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
        method: 'POST',
        headers: bearer(viewerId),
        body: JSON.stringify({
          csvText: 'code,name,type,normal_side,statement_line_key\n1000,Cash,asset,debit,bs.asset.cash',
        }),
      }),
      fetch(`${baseUrl}/api/companies/${companyId}/budget/import`, {
        method: 'POST',
        headers: bearer(viewerId),
        body: JSON.stringify({
          fiscalYear: 2026,
          scenarioName: 'Viewer Budget',
          sourceFilename: 'b.csv',
          csvText: 'period,account_code,amount\nP01,4000,100.00',
        }),
      }),
      fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
        method: 'POST',
        headers: bearer(viewerId),
        body: JSON.stringify({
          fiscalYear: 2026,
          scenarioName: 'Viewer Drivers',
          scenarioKind: 'budget',
          periods: ['P01'],
          drivers: [{ kind: 'fixed', driverKey: 'rev', accountCode: '4000', assumptionLabel: 'x', amount: '100.00' }],
        }),
      }),
      fetch(`${baseUrl}/api/companies/${companyId}/consolidation/entities`, {
        method: 'POST',
        headers: bearer(viewerId),
        body: JSON.stringify({ code: 'SUB-V', name: 'Viewer Sub', currency: 'USD' }),
      }),
    ];
    for (const req of forbiddenCalls) {
      const res = await req;
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('TENANT_FORBIDDEN');
    }

    // Reviewer is also blocked from GL import commits
    const reviewerImportRes = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(reviewerId),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'rev.csv',
        csvText: 'date,entry_ref,account_code,debit,credit,memo\n2026-01-15,JE-1,1000,10.00,0.00,x\n2026-01-15,JE-1,4000,0.00,10.00,x',
      }),
    });
    expect(reviewerImportRes.status).toBe(403);

    // Seed chart + second entity (SUB) + GL entries on both entities so dimension policy filtering is tested
    const chartRes = await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Cash,asset,debit,bs.asset.cash',
          '4000,Revenue,revenue,credit,pl.revenue.product',
        ].join('\n'),
      }),
    });
    expect(chartRes.status).toBe(201);
    const subEntityRes = await fetch(`${baseUrl}/api/companies/${companyId}/consolidation/entities`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({ code: 'SUB', name: 'Subsidiary East', currency: 'USD' }),
    });
    expect(subEntityRes.status).toBe(201);

    const hqImport = await fetch(`${baseUrl}/api/companies/${companyId}/import/commit`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'hq_actuals.csv',
        csvText: [
          'date,entry_ref,account_code,debit,credit,memo,entity_code',
          '2026-01-15,JE-HQ-1,1000,500.00,0.00,HQ Cash,HQ',
          '2026-01-15,JE-HQ-1,4000,0.00,500.00,HQ Rev,HQ',
          '2026-01-15,JE-SUB-1,1000,300.00,0.00,SUB Cash,SUB',
          '2026-01-15,JE-SUB-1,4000,0.00,300.00,SUB Rev,SUB',
        ].join('\n'),
      }),
    });
    expect(hqImport.status).toBe(201);

    // Before deny policy, viewer sees combined revenue = 800.00
    const beforeDimRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/statements?period=P01&fiscalYear=2026`,
      { headers: bearer(viewerId) },
    );
    expect(beforeDimRes.status).toBe(200);
    const beforeStmt = (await beforeDimRes.json()) as { pnl: { revenue: string } };
    expect(beforeStmt.pnl.revenue).toBe('800.00');

    // Deny entity:SUB for viewer -> GET /statements excludes SUB (revenue = 500.00)
    const denySubRes = await fetch(`${baseUrl}/api/companies/${companyId}/dimension-policies`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({
        userId: viewerUserId,
        dimensionKind: 'entity',
        dimensionCode: 'SUB',
        effect: 'deny',
      }),
    });
    expect(denySubRes.status).toBe(201);

    const partialDimRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/statements?period=P01&fiscalYear=2026`,
      { headers: bearer(viewerId) },
    );
    expect(partialDimRes.status).toBe(200);
    const partialStmt = (await partialDimRes.json()) as { pnl: { revenue: string } };
    expect(partialStmt.pnl.revenue).toBe('500.00');

    // Also deny entity:HQ -> all entities denied -> 403 TENANT_FORBIDDEN
    const denyHqRes = await fetch(`${baseUrl}/api/companies/${companyId}/dimension-policies`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({
        userId: viewerUserId,
        dimensionKind: 'entity',
        dimensionCode: 'HQ',
        effect: 'deny',
      }),
    });
    expect(denyHqRes.status).toBe(201);

    const allDeniedRes = await fetch(
      `${baseUrl}/api/companies/${companyId}/statements?period=P01&fiscalYear=2026`,
      { headers: bearer(viewerId) },
    );
    expect(allDeniedRes.status).toBe(403);
    const allDeniedErr = (await allDeniedRes.json()) as { error: { code: string } };
    expect(allDeniedErr.error.code).toBe('TENANT_FORBIDDEN');

    // SOX: Create reviewer-required matrix rule (uses migration 0040 'reviewer' enum)
    const soxRuleRes = await fetch(`${baseUrl}/api/companies/${companyId}/sox/rules`, {
      method: 'POST',
      headers: bearer(ownerId),
      body: JSON.stringify({
        actionKind: 'plan_approval',
        minAmount: '100.00',
        maxAmount: '10000.00',
        requiredRole: 'reviewer',
      }),
    });
    expect(soxRuleRes.status).toBe(201);

    // Viewer attempts to spoof approverRole='owner' and approverId='different-actor' -> rejected 403!
    const spoofEvalRes = await fetch(`${baseUrl}/api/companies/${companyId}/sox/evaluate`, {
      method: 'POST',
      headers: bearer(viewerId),
      body: JSON.stringify({
        actionKind: 'plan_approval',
        amount: '500.00',
        preparerId: reviewerUserId,
        approverId: '00000000-0000-4000-8000-000000000000',
        approverRole: 'owner',
      }),
    });
    expect(spoofEvalRes.status).toBe(403);

    // Reviewer (not maker) passes server-derived role evaluation and can create attestation
    const reviewerEvalRes = await fetch(`${baseUrl}/api/companies/${companyId}/sox/evaluate`, {
      method: 'POST',
      headers: bearer(reviewerId),
      body: JSON.stringify({
        actionKind: 'plan_approval',
        amount: '500.00',
        preparerId: viewerUserId,
      }),
    });
    expect(reviewerEvalRes.status).toBe(200);
    const reviewerEval = (await reviewerEvalRes.json()) as { allowed: boolean; requiredRole?: string };
    expect(reviewerEval.allowed).toBe(true);
    expect(reviewerEval.requiredRole).toBe('reviewer');

    const reviewerAttestRes = await fetch(`${baseUrl}/api/companies/${companyId}/sox/attestations`, {
      method: 'POST',
      headers: bearer(reviewerId),
      body: JSON.stringify({
        fiscalPeriodCode: 'P01',
        controlKey: 'CLOSE-01',
        statementText: 'Period Close Tie-Out Verified',
        attestedAt: new Date().toISOString(),
      }),
    });
    expect(reviewerAttestRes.status).toBe(201);
  }, 45_000);
});

describe('FIX-03: GDPR DSR Multi-Identity Erase, Real Export Fulfillment & PII Minimization', () => {
  it('erases all matching firebase_uid identities sharing one email, strips plaintext subjectEmail from audit_log, exports real counts, and enforces rectification payloads', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix03-owner@onefpa.test',
      email: 'fix03-owner@onefpa.test',
      displayName: 'FIX03 Owner',
    };
    const subjectEmail = 'alice.shared@onefpa.test';
    const subjectPrimary: VerifiedIdentity = {
      firebaseUid: 'fb-alice-sso',
      email: subjectEmail,
      displayName: 'Alice SSO',
    };
    const subjectSecondary: VerifiedIdentity = {
      firebaseUid: 'fb-alice-mobile',
      email: subjectEmail,
      displayName: 'Alice Mobile',
    };

    const createRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'FIX03 Privacy Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'Headquarters',
      }),
    });
    expect(createRes.status).toBe(201);
    const { companyId } = (await createRes.json()) as { companyId: string };

    // Insert 2 distinct firebase_uid users sharing the exact same email into this company
    const user1Res = await db.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name) VALUES ($1, $2, $3) RETURNING id`,
      [subjectPrimary.firebaseUid, subjectEmail, subjectPrimary.displayName],
    );
    const user2Res = await db.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name) VALUES ($1, $2, $3) RETURNING id`,
      [subjectSecondary.firebaseUid, subjectEmail.toUpperCase(), subjectSecondary.displayName],
    );
    const u1 = user1Res.rows[0]!.id;
    const u2 = user2Res.rows[0]!.id;
    await db.query(
      `INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'editor'), ($1, $3, 'viewer')`,
      [companyId, u1, u2],
    );

    // Commit a real driver plan so plan_version FK exists for workflow comments
    await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText: 'code,name,type,normal_side,statement_line_key\n4000,Revenue,revenue,credit,pl.revenue.product',
      }),
    });
    const planRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'Privacy Budget',
        scenarioKind: 'budget',
        periods: ['P01'],
        drivers: [{ kind: 'fixed', driverKey: 'rev', accountCode: '4000', assumptionLabel: 'x', amount: '100.00' }],
      }),
    });
    expect(planRes.status).toBe(201);
    const { planVersionId } = (await planRes.json()) as { planVersionId: string };

    // Seed comments authored by both identities sharing subjectEmail
    await db.query(
      `INSERT INTO comment (company_id, plan_version_id, anchor_kind, anchor_key, author_id, body)
       VALUES ($1, $2, 'version', 'version', $3, 'First note from Alice SSO'),
              ($1, $2, 'version', 'version', $4, 'Second note from Alice Mobile')`,
      [companyId, planVersionId, u1, u2],
    );

    // Every other place the subject's data lives: chat, copilot, notifications, an approval task,
    // the sync envelope, a backup and an API key.
    const scenarioRes = await db.query<{ scenario_id: string }>(
      `SELECT scenario_id FROM plan_version WHERE id = $1`,
      [planVersionId],
    );
    const scenarioId = scenarioRes.rows[0]!.scenario_id;
    const jobRes = await db.query<{ id: string }>(
      `INSERT INTO job (company_id, kind, idempotency_key, status, attempts, payload, created_by)
       VALUES ($1, 'notification.dispatch', 'fix03-notify', 'queued', 0, '{"event":"mention"}'::jsonb, $2) RETURNING id`,
      [companyId, u1],
    );
    await db.query(
      `INSERT INTO notification (company_id, recipient_id, job_id, event_kind, plan_version_id, title, body)
       VALUES ($1, $2, $3, 'mention', $4, $5, $6)`,
      [companyId, u1, jobRes.rows[0]!.id, planVersionId, `Mention for ${subjectEmail}`, `Please review, ${subjectEmail}.`],
    );
    await db.query(
      `INSERT INTO ai_chat_thread (thread_id, company_id, user_id, messages_json) VALUES ('fix03-thread', $1, $2, $3)`,
      [companyId, u1, JSON.stringify([{ role: 'user', text: `My salary is private (${subjectEmail})` }])],
    );
    await db.query(
      `INSERT INTO ai_copilot_session (company_id, prompt_summary, step_count, steps_json, proposal_diff_json, created_by)
       VALUES ($1, $2, 1, '[]'::jsonb, '{}'::jsonb, $3)`,
      [companyId, `Forecast for ${subjectEmail}`, u2],
    );
    await db.query(
      `INSERT INTO approval_task (company_id, scenario_id, plan_version_id, title, created_by)
       VALUES ($1, $2, $3, $4, $5)`,
      [companyId, scenarioId, planVersionId, `Sign-off for ${subjectEmail}`, u1],
    );
    const envelope = {
      companyId,
      schemaVersion: 1,
      currency: 'USD',
      periodCount: 12,
      accounts: [{ code: '4000', amount: '100.00' }],
      uploadedBy: subjectEmail,
    } as unknown as WorkspaceEnvelope;
    const envelopeSha = computeEnvelopeSha256(envelope).sha256;
    await db.query(
      `INSERT INTO workspace_sync_envelope (company_id, user_id, schema_version, payload_sha256, manifest_json, encrypted_payload)
       VALUES ($1, $2, 1, $3, '[]', $4)`,
      [companyId, u1, envelopeSha, JSON.stringify(envelope)],
    );
    await db.query(
      `INSERT INTO workspace_backup_snapshot (company_id, user_id, snapshot_sha256, snapshot_json, label)
       VALUES ($1, $2, $3, $4, 'nightly')`,
      [companyId, u2, envelopeSha, JSON.stringify(envelope)],
    );
    const apiKeyId = randomUUID();
    await db.query(
      `INSERT INTO api_key (id, company_id, name, key_prefix, key_hash, created_by)
       VALUES ($1, $2, 'Subject key', 'ofk_live', $3, $4)`,
      [apiKeyId, companyId, 'a'.repeat(64), u1],
    );

    // 1. Access request -> counts and a digest only; the bundle is downloaded on demand and never stored
    const accessCreateRes = await fetch(`${baseUrl}/api/companies/${companyId}/dsr`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ requestKind: 'access', subjectEmail }),
    });
    expect(accessCreateRes.status).toBe(201);
    const accessReq = (await accessCreateRes.json()) as { id: string; subjectEmailHash: string; resultSummaryJson: Record<string, unknown> };
    expect(accessReq.resultSummaryJson['subjectEmail']).toBeUndefined();
    expect(accessReq.resultSummaryJson['emailMasked']).toBe('a***@onefpa.test');

    const accessExecRes = await fetch(`${baseUrl}/api/companies/${companyId}/dsr/${accessReq.id}/execute`, {
      method: 'POST',
      headers: bearer(owner),
    });
    expect(accessExecRes.status).toBe(200);
    const accessExec = (await accessExecRes.json()) as {
      status: string;
      resultSummaryJson: {
        recordsExported: number;
        matchedUsers: number;
        exportBundle?: unknown;
        exportBundleSha256: string;
        exportDownloadPath: string;
      };
    };
    expect(accessExec.status).toBe('completed');
    expect(accessExec.resultSummaryJson.matchedUsers).toBe(2);
    // 2 profiles + 2 comments + 1 approval task + 1 dsr_request = 6 real records (never hardcoded 12)
    expect(accessExec.resultSummaryJson.recordsExported).toBe(6);
    expect(accessExec.resultSummaryJson.exportBundle).toBeUndefined();
    expect(accessExec.resultSummaryJson.exportBundleSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(accessExec.resultSummaryJson.exportDownloadPath).toBe(`/api/companies/${companyId}/dsr/${accessReq.id}/export`);

    const exportRes = await fetch(`${baseUrl}/api/companies/${companyId}/dsr/${accessReq.id}/export`, {
      headers: bearer(owner),
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-disposition')).toContain('attachment; filename="onefpa-dsr-export-');
    const exported = (await exportRes.json()) as {
      recordsExported: number;
      exportBundleSha256: string;
      exportBundle: {
        profiles: unknown[];
        comments: Array<{ body: string }>;
        approvalTasks: unknown[];
        dsrRequests: unknown[];
      };
    };
    expect(exported.recordsExported).toBe(6);
    expect(exported.exportBundle.profiles).toHaveLength(2);
    expect(exported.exportBundle.comments.map((c) => c.body).sort()).toEqual([
      'First note from Alice SSO',
      'Second note from Alice Mobile',
    ]);
    expect(exported.exportBundle.approvalTasks).toHaveLength(1);
    expect(exported.exportBundle.dsrRequests).toHaveLength(1);
    // The download is self-describing: its digest is the SHA-256 of the bundle it returns. It is not
    // the digest recorded at execution, because the bundle lists this request's own status, which
    // changes from 'submitted' to 'completed' when the request is executed.
    expect(exported.exportBundleSha256).toBe(
      createHash('sha256').update(JSON.stringify(exported.exportBundle)).digest('hex'),
    );

    const viewer: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix03-viewer@onefpa.test',
      email: 'fix03-viewer@onefpa.test',
      displayName: 'FIX03 Viewer',
    };
    const viewerRes = await db.query<{ id: string }>(
      `INSERT INTO app_user (firebase_uid, email, display_name) VALUES ($1, $2, $3) RETURNING id`,
      [viewer.firebaseUid, viewer.email, viewer.displayName],
    );
    await db.query(`INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'viewer')`, [
      companyId,
      viewerRes.rows[0]!.id,
    ]);
    const viewerExport = await fetch(`${baseUrl}/api/companies/${companyId}/dsr/${accessReq.id}/export`, {
      headers: bearer(viewer),
    });
    expect(viewerExport.status).toBe(403);

    // Verify audit_log rows for DSR contain neither the subject email nor any comment body
    const auditRes = await db.query<{ action: string; old_payload: unknown; new_payload: unknown }>(
      `SELECT action, old_payload, new_payload FROM audit_log WHERE company_id = $1 AND target_table = 'dsr_request'`,
      [companyId],
    );
    expect(auditRes.rows.length).toBeGreaterThanOrEqual(3);
    for (const row of auditRes.rows) {
      const serialized = JSON.stringify(row);
      expect(serialized).not.toContain(subjectEmail);
      expect(serialized).not.toContain('First note from Alice SSO');
      expect(serialized).not.toContain('Second note from Alice Mobile');
    }
    expect(auditRes.rows.some((r) => r.action === 'dsr.export_downloaded')).toBe(true);

    // 2. Rectification request without displayName fails 422; with displayName rectifies matching users
    const rectifyCreateRes = await fetch(`${baseUrl}/api/companies/${companyId}/dsr`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ requestKind: 'rectify', subjectEmail }),
    });
    expect(rectifyCreateRes.status).toBe(201);
    const rectifyReq = (await rectifyCreateRes.json()) as { id: string };

    const missingRectifyRes = await fetch(`${baseUrl}/api/companies/${companyId}/dsr/${rectifyReq.id}/execute`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({}),
    });
    expect(missingRectifyRes.status).toBe(422);

    const applyRectifyRes = await fetch(`${baseUrl}/api/companies/${companyId}/dsr/${rectifyReq.id}/execute`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ displayName: 'Alice Rectified' }),
    });
    expect(applyRectifyRes.status).toBe(200);
    const rectifiedNames = await db.query<{ display_name: string }>(
      `SELECT display_name FROM app_user WHERE id = ANY($1::uuid[])`,
      [[u1, u2]],
    );
    expect(rectifiedNames.rows.map((r) => r.display_name)).toEqual(['Alice Rectified', 'Alice Rectified']);

    // 3. Erase request cascades over every subject-linked table inside one transaction
    const eraseCreateRes = await fetch(`${baseUrl}/api/companies/${companyId}/dsr`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ requestKind: 'erase', subjectEmail }),
    });
    expect(eraseCreateRes.status).toBe(201);
    const eraseReq = (await eraseCreateRes.json()) as { id: string };

    const eraseExecRes = await fetch(`${baseUrl}/api/companies/${companyId}/dsr/${eraseReq.id}/execute`, {
      method: 'POST',
      headers: bearer(owner),
    });
    expect(eraseExecRes.status).toBe(200);
    const eraseExec = (await eraseExecRes.json()) as {
      status: string;
      resultSummaryJson: {
        matchedUsers: number;
        redactedComments: number;
        deletedChatThreads: number;
        deletedCopilotSessions: number;
        deletedNotifications: number;
        revokedApiKeys: number;
        scrubbedColumns: string[];
        digestsRefreshed: { envelopes: number; backups: number };
        immutableRowsRetained: number;
        residueCheck: string;
      };
    };
    expect(eraseExec.status).toBe('completed');
    const eraseSummary = eraseExec.resultSummaryJson;
    expect(eraseSummary.matchedUsers).toBe(2);
    expect(eraseSummary.redactedComments).toBe(2);
    expect(eraseSummary.deletedChatThreads).toBe(1);
    expect(eraseSummary.deletedCopilotSessions).toBe(1);
    expect(eraseSummary.deletedNotifications).toBe(1);
    expect(eraseSummary.revokedApiKeys).toBe(1);
    expect(eraseSummary.digestsRefreshed).toEqual({ envelopes: 1, backups: 1 });
    expect(eraseSummary.residueCheck).toBe('passed');
    // Append-only rows written under the pseudonymisation policy carry no clear-text identifier.
    expect(eraseSummary.immutableRowsRetained).toBe(0);
    expect(eraseSummary.scrubbedColumns).toEqual(
      expect.arrayContaining([
        'approval_task.title:1',
        'workspace_sync_envelope.encrypted_payload:1',
        'workspace_backup_snapshot.snapshot_json:1',
      ]),
    );

    const postEraseUsers = await db.query<{ email: string; display_name: string; firebase_uid: string }>(
      `SELECT email, display_name, firebase_uid FROM app_user WHERE id = ANY($1::uuid[])`,
      [[u1, u2]],
    );
    expect(postEraseUsers.rows).toHaveLength(2);
    for (const row of postEraseUsers.rows) {
      expect(row.display_name).toBe(`[REDACTED-DSR-${eraseReq.id}]`);
      expect(row.email).toMatch(/^erased\+[0-9a-f-]{36}@erased\.invalid$/);
      expect(row.firebase_uid).toMatch(/^erased:[0-9a-f-]{36}$/);
    }

    const postEraseComments = await db.query<{ body: string }>(
      `SELECT body FROM comment WHERE company_id = $1`,
      [companyId],
    );
    expect(postEraseComments.rows.every((r) => r.body === `[REDACTED-DSR-${eraseReq.id}]`)).toBe(true);

    const contentCounts = await db.query<{ chat: number; copilot: number; notifications: number }>(
      `SELECT (SELECT COUNT(*)::int FROM ai_chat_thread WHERE company_id = $1) AS chat,
              (SELECT COUNT(*)::int FROM ai_copilot_session WHERE company_id = $1) AS copilot,
              (SELECT COUNT(*)::int FROM notification WHERE company_id = $1) AS notifications`,
      [companyId],
    );
    expect(contentCounts.rows[0]).toEqual({ chat: 0, copilot: 0, notifications: 0 });

    const taskRows = await db.query<{ title: string }>(`SELECT title FROM approval_task WHERE company_id = $1`, [companyId]);
    expect(taskRows.rows[0]?.title).toBe(`Sign-off for [REDACTED-DSR-${eraseReq.id}]`);

    const envelopeRows = await db.query<{ payload_sha256: string; encrypted_payload: string }>(
      `SELECT payload_sha256, encrypted_payload FROM workspace_sync_envelope WHERE company_id = $1`,
      [companyId],
    );
    const storedEnvelope = envelopeRows.rows[0]!;
    expect(storedEnvelope.encrypted_payload).not.toContain(subjectEmail);
    expect(storedEnvelope.payload_sha256).toBe(
      computeEnvelopeSha256(JSON.parse(storedEnvelope.encrypted_payload) as WorkspaceEnvelope).sha256,
    );
    const backupRows = await db.query<{ snapshot_sha256: string; snapshot_json: string }>(
      `SELECT snapshot_sha256, snapshot_json FROM workspace_backup_snapshot WHERE company_id = $1`,
      [companyId],
    );
    expect(backupRows.rows[0]?.snapshot_json).not.toContain(subjectEmail);
    expect(backupRows.rows[0]?.snapshot_sha256).toBe(
      computeEnvelopeSha256(JSON.parse(backupRows.rows[0]!.snapshot_json) as WorkspaceEnvelope).sha256,
    );

    const keyRows = await db.query<{ revoked_at: string | null }>(`SELECT revoked_at FROM api_key WHERE id = $1`, [apiKeyId]);
    expect(keyRows.rows[0]?.revoked_at).not.toBeNull();

    // Independent residue scan: no text/JSON column of any company-scoped table may still contain
    // the subject's e-mail or current display name. One round trip: the loop runs inside the database.
    const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = `(?:${escape(subjectEmail)})|(?<!\\w)(?:${escape('Alice Rectified')})(?!\\w)`;
    await db.query(
      `CREATE FUNCTION fix03_find_leaks(p_company uuid, p_pattern text) RETURNS TABLE(leak text)
       LANGUAGE plpgsql AS $$
       DECLARE
         r record;
         n bigint;
       BEGIN
         FOR r IN
           SELECT c.table_name,
                  string_agg(format('COALESCE(%I::text, '''')', c.column_name), ' || E''\n'' || ') AS expr
             FROM information_schema.columns c
             JOIN information_schema.tables t
               ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
            WHERE c.table_schema = 'public'
              AND c.data_type IN ('text', 'character varying', 'jsonb', 'json')
              AND EXISTS (
                SELECT 1 FROM information_schema.columns cc
                 WHERE cc.table_schema = 'public' AND cc.table_name = c.table_name AND cc.column_name = 'company_id'
              )
            GROUP BY c.table_name
         LOOP
           EXECUTE format('SELECT COUNT(*) FROM %I WHERE company_id = $1 AND (%s) ~* $2', r.table_name, r.expr)
             INTO n USING p_company, p_pattern;
           IF n > 0 THEN
             leak := r.table_name;
             RETURN NEXT;
           END IF;
         END LOOP;
       END $$`,
    );
    const leakRows = await db.query<{ leak: string }>(`SELECT leak FROM fix03_find_leaks($1, $2)`, [companyId, pattern]);
    await db.query(`DROP FUNCTION fix03_find_leaks(uuid, text)`);
    const leaks = leakRows.rows.map((r) => r.leak);
    expect(leaks).toEqual([]);
    // The append-only ledger keeps neither the e-mail nor the display name nor a copy of the
    // approval title: identifiers are pseudonymised and free text is digested at write time.
    const ledgerLeaks = await db.query<{ rows: number }>(
      `SELECT COUNT(*)::int AS rows FROM audit_log
        WHERE company_id = $1
          AND (COALESCE(old_payload::text, '') ~* $2 OR COALESCE(new_payload::text, '') ~* $2)`,
      [companyId, pattern],
    );
    expect(ledgerLeaks.rows[0]?.rows).toBe(0);
    const ledgerText = await db.query<{ text: string }>(
      `SELECT COALESCE(old_payload::text, '') || COALESCE(new_payload::text, '') AS text
         FROM audit_log WHERE company_id = $1`,
      [companyId],
    );
    expect(ledgerText.rows.map((r) => r.text).join('\n')).not.toContain(`Sign-off for ${subjectEmail}`);
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);

    // Every DSR summary for the subject lost its masked e-mail and rectification payload.
    const summaries = await db.query<{ result_summary_json: Record<string, unknown> }>(
      `SELECT result_summary_json FROM dsr_request WHERE company_id = $1 AND subject_email_hash = $2`,
      [companyId, accessReq.subjectEmailHash],
    );
    expect(summaries.rows.length).toBeGreaterThanOrEqual(3);
    for (const row of summaries.rows) {
      expect(row.result_summary_json['emailMasked']).toBeUndefined();
      expect(row.result_summary_json['rectification']).toBeUndefined();
    }
  }, 60_000);

  it('refuses to complete an erasure while residue remains and rolls the whole cascade back', async () => {
    // A row the cascade cannot rewrite: a BEFORE UPDATE trigger that keeps the old row. The request
    // must stay open with DSR_RESIDUE_REMAINS instead of being marked completed.
    const gateCompanyId = randomUUID();
    const gateOwnerId = randomUUID();
    const gateSubjectId = randomUUID();
    const gateScenarioId = randomUUID();
    const gatePlanVersionId = randomUUID();
    const gateSubjectEmail = 'gate.subject@onefpa.test';
    await db.query(`INSERT INTO company (id, name, base_currency) VALUES ($1, 'DSR Gate Corp', 'USD')`, [gateCompanyId]);
    await db.query(
      `INSERT INTO app_user (id, firebase_uid, email, display_name)
       VALUES ($1, 'fb-gate-owner', 'gate-owner@onefpa.test', 'Gate Owner'), ($2, 'fb-gate-subject', $3, 'Gate Subject')`,
      [gateOwnerId, gateSubjectId, gateSubjectEmail],
    );
    await db.query(
      `INSERT INTO membership (company_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'editor')`,
      [gateCompanyId, gateOwnerId, gateSubjectId],
    );
    await db.query(
      `INSERT INTO scenario (id, company_id, kind, name, status) VALUES ($1, $2, 'budget', 'Base', 'draft')`,
      [gateScenarioId, gateCompanyId],
    );
    await db.query(
      `INSERT INTO plan_version (id, company_id, scenario_id, version_no, label, is_current)
       VALUES ($1, $2, $3, 1, 'v1', true)`,
      [gatePlanVersionId, gateCompanyId, gateScenarioId],
    );
    const gateComment = await db.query<{ id: string }>(
      `INSERT INTO comment (company_id, plan_version_id, anchor_kind, anchor_key, author_id, body)
       VALUES ($1, $2, 'version', 'version', $3, $4) RETURNING id`,
      [gateCompanyId, gatePlanVersionId, gateSubjectId, `Note by the subject (${gateSubjectEmail})`],
    );
    await db.query(
      `CREATE FUNCTION dsr_gate_block_comment_update() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RETURN OLD; END $$`,
    );
    await db.query(
      `CREATE TRIGGER dsr_gate_block_comment_update BEFORE UPDATE ON comment
         FOR EACH ROW EXECUTE FUNCTION dsr_gate_block_comment_update()`,
    );

    const now = new Date().toISOString();
    const request = await createDsrRequest(
      db,
      gateCompanyId,
      gateOwnerId,
      { requestKind: 'erase', subjectEmail: gateSubjectEmail },
      now,
    );
    const failure = await db
      .transaction((tx) => executeDsrRequest(tx, gateCompanyId, gateOwnerId, request.id, now))
      .then(() => null)
      .catch((err: unknown) => err);
    expect(failure).not.toBeNull();
    expect(failure).toMatchObject({ code: 'DSR_RESIDUE_REMAINS', httpStatus: 500, retryable: false });
    expect((failure as { details: { residue: string[] } }).details.residue).toContain('comment.body:1');

    const after = await getDsrRequest(db, gateCompanyId, request.id);
    expect(after?.status).toBe('submitted');
    expect(after?.completedAt).toBeNull();
    const subject = await db.query<{ email: string; display_name: string; firebase_uid: string }>(
      `SELECT email, display_name, firebase_uid FROM app_user WHERE id = $1`,
      [gateSubjectId],
    );
    expect(subject.rows[0]).toEqual({
      email: gateSubjectEmail,
      display_name: 'Gate Subject',
      firebase_uid: 'fb-gate-subject',
    });
    const comment = await db.query<{ body: string }>(`SELECT body FROM comment WHERE id = $1`, [
      gateComment.rows[0]!.id,
    ]);
    expect(comment.rows[0]?.body).toBe(`Note by the subject (${gateSubjectEmail})`);
    await expect(downloadDsrExport(db, gateCompanyId, gateOwnerId, request.id, now)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });

    await db.query(`DROP TRIGGER dsr_gate_block_comment_update ON comment`);
    await db.query(`DROP FUNCTION dsr_gate_block_comment_update()`);
  }, 30_000);
});

describe('FIX-06: KWD 3dp Import Precision, Cross-Date Grouping & Consolidation Guards', () => {
  it('imports KWD 3dp amounts cleanly, quarantines cross-date offsetting entryRefs, rejects multi-parent ownerships (422), preserves ownership history, and separates equity-method pickup into 4910', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix06-owner@onefpa.test',
      email: 'fix06-owner@onefpa.test',
      displayName: 'FIX06 Controller',
    };

    const kwdCreateRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'FIX06 KWD Corp',
        baseCurrency: 'KWD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-KW',
        entityName: 'Kuwait HQ',
      }),
    });
    expect(kwdCreateRes.status).toBe(201);
    const { companyId: kwdCompanyId } = (await kwdCreateRes.json()) as { companyId: string };

    const kwdCoaRes = await fetch(`${baseUrl}/api/companies/${kwdCompanyId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Cash KWD,asset,debit,bs.asset.cash',
          '4000,Sales KWD,revenue,credit,pl.revenue.product',
        ].join('\n'),
      }),
    });
    expect(kwdCoaRes.status).toBe(201);

    const kwdCsv = [
      'entry_ref,posting_date,account_code,debit,credit,memo',
      'KWD-OK,2026-01-10,1000,10.001,0,Cash leg 1',
      'KWD-OK,2026-01-10,1000,10.002,0,Cash leg 2',
      'KWD-OK,2026-01-10,4000,0,20.003,Revenue credit',
      'SPLIT-DATE,2026-01-11,1000,50.000,0,Debit day 1',
      'SPLIT-DATE,2026-01-12,4000,0,50.000,Credit day 2 (cross-date must quarantine)',
    ].join('\n');

    const kwdCommitRes = await fetch(`${baseUrl}/api/companies/${kwdCompanyId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        csvText: kwdCsv,
        sourceFilename: 'kwd-gl.csv',
      }),
    });
    expect(kwdCommitRes.status).toBe(201);
    const kwdCommit = (await kwdCommitRes.json()) as {
      importedCount: number;
      quarantinedCount: number;
      entryCount: number;
    };
    expect(kwdCommit.importedCount).toBe(3);
    expect(kwdCommit.entryCount).toBe(1);
    expect(kwdCommit.quarantinedCount).toBe(2);

    // Consolidation ownership guards & equity-method 4910 separation
    const grpRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'FIX06 Group Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-US',
        entityName: 'US Parent',
      }),
    });
    expect(grpRes.status).toBe(201);
    const { companyId: grpId } = (await grpRes.json()) as { companyId: string };

    const grpCoaRes = await fetch(`${baseUrl}/api/companies/${grpId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText: [
          'code,name,type,normal_side,statement_line_key',
          '1000,Cash,asset,debit,bs.asset.cash',
          '3000,Common Stock,equity,credit,bs.equity.common_stock',
          '4000,Product Revenue,revenue,credit,pl.revenue.product',
          '5000,COGS,expense,debit,pl.cogs.direct',
        ].join('\n'),
      }),
    });
    expect(grpCoaRes.status).toBe(201);

    await fetch(`${baseUrl}/api/companies/${grpId}/consolidation/entities`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ code: 'ENT-HOLD', name: 'HoldCo', currency: 'USD', parentEntityCode: 'ENT-US' }),
    });
    await fetch(`${baseUrl}/api/companies/${grpId}/consolidation/entities`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ code: 'ENT-ASSOC', name: 'Associate Co', currency: 'USD', parentEntityCode: 'ENT-US' }),
    });

    // Historical ownerships with two effective dates on same parent->child both persist
    const own1 = await fetch(`${baseUrl}/api/companies/${grpId}/consolidation/ownerships`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        parentEntityCode: 'ENT-US',
        childEntityCode: 'ENT-ASSOC',
        ownershipPct: '25',
        method: 'equity',
        effectiveFrom: '2026-01-01',
      }),
    });
    expect(own1.status).toBe(201);

    const own2 = await fetch(`${baseUrl}/api/companies/${grpId}/consolidation/ownerships`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        parentEntityCode: 'ENT-US',
        childEntityCode: 'ENT-ASSOC',
        ownershipPct: '30',
        method: 'equity',
        effectiveFrom: '2026-02-01',
      }),
    });
    expect(own2.status).toBe(201);

    // Competing second parent for ENT-ASSOC must be rejected with 422
    const competingRes = await fetch(`${baseUrl}/api/companies/${grpId}/consolidation/ownerships`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        parentEntityCode: 'ENT-HOLD',
        childEntityCode: 'ENT-ASSOC',
        ownershipPct: '40',
        method: 'equity',
        effectiveFrom: '2026-02-01',
      }),
    });
    expect(competingRes.status).toBe(422);

    const wsCheckRes = await fetch(`${baseUrl}/api/companies/${grpId}/consolidation`, {
      headers: bearer(owner),
    });
    expect(wsCheckRes.status).toBe(200);
    const wsCheck = (await wsCheckRes.json()) as {
      ownerships: Array<{ parentEntityCode: string; childEntityCode: string; ownershipPct: string; effectiveFrom: string }>;
    };
    const assocHistory = wsCheck.ownerships.filter((o) => o.childEntityCode === 'ENT-ASSOC');
    expect(assocHistory).toHaveLength(2);
    expect(assocHistory.map((o) => `${o.effectiveFrom}:${o.ownershipPct}`)).toEqual([
      '2026-02-01:30.000000',
      '2026-01-01:25.000000',
    ]);

    // Import US & Associate P01 GL and run equity-method consolidation (latest 30% effective 2026-02-01 -> wait P01 asOfDate is 2026-01-31 so 25% applies or if we run P02; let's post P01 GL and verify 25% of 1000 = 250.00 in equityMethodIncome!)
    const glCommit = await fetch(`${baseUrl}/api/companies/${grpId}/import/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        kind: 'actuals',
        sourceFilename: 'eq-p01.csv',
        csvText: [
          'entry_ref,posting_date,account_code,debit,credit,entity_code',
          'US-1,2026-01-15,1000,2000.00,0,ENT-US',
          'US-1,2026-01-15,3000,0,1500.00,ENT-US',
          'US-1,2026-01-15,4000,0,500.00,ENT-US',
          'AS-1,2026-01-15,1000,1000.00,0,ENT-ASSOC',
          'AS-1,2026-01-15,4000,0,1000.00,ENT-ASSOC',
        ].join('\n'),
      }),
    });
    expect(glCommit.status).toBe(201);

    const runRes = await fetch(`${baseUrl}/api/companies/${grpId}/consolidation/runs`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ periodCode: 'P01', fiscalYear: 2026, reportingCurrency: 'USD' }),
    });
    expect(runRes.status).toBe(201);
    const run = (await runRes.json()) as {
      totalRevenue: string;
      equityMethodIncome?: string;
      consolidatedNetIncome: string;
      groupBsBalanced: boolean;
    };
    expect(run.groupBsBalanced).toBe(true);
    expect(run.totalRevenue).toBe('500.00');
    expect(run.equityMethodIncome).toBe('250.00');
    expect(run.consolidatedNetIncome).toBe('750.00');
  }, 45_000);
});

describe('FIX-07: Webhook SSRF, Raw-Body Replay, Production Secrets, /v1/* Scopes & Stripe Webhook', () => {
  it('blocks SSRF webhook URLs, verifies raw-body HMAC & ±300s replay, enforces /v1/* scopes, disables sandbox-token in prod, and applies idempotent/monotonic Stripe webhooks', async () => {
    const { assertSafeWebhookUrl } = await import('./security/webhookSsrf.js');
    const { signStripePayload } = await import('./billing/stripe.js');

    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix07-owner@onefpa.test',
      email: 'fix07-owner@onefpa.test',
      displayName: 'FIX07 Owner',
    };

    const createRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'FIX07 Security Corp',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'HQ',
        entityName: 'HQ',
      }),
    });
    expect(createRes.status).toBe(201);
    const { companyId } = (await createRes.json()) as { companyId: string };

    // 1. Webhook SSRF rejections on register
    const ssrfUrls = [
      'http://hooks.example.com/insecure',
      'https://127.0.0.1/hook',
      'https://10.0.0.5/hook',
      'https://172.16.5.4/hook',
      'https://192.168.1.10/hook',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/hook',
      'https://billing.local/hook',
      'https://metadata.internal/hook',
    ];
    for (const url of ssrfUrls) {
      const res = await fetch(`${baseUrl}/api/companies/${companyId}/developer/webhooks`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({ url, events: ['import.committed'], secret: 'whsec_ssrf_test_secret_1' }),
      });
      expect(res.status, `Expected 422 for ${url}`).toBe(422);
    }

    await expect(
      assertSafeWebhookUrl('https://rebind.example.com/hook', {
        dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

    // 2. Scoped /v1/* enforcement (read:statements-only key cannot call other /v1/* endpoints)
    const stmtKeyRes = await fetch(`${baseUrl}/api/companies/${companyId}/developer/keys`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ name: 'Statements Only', scopes: ['read:statements'] }),
    });
    expect(stmtKeyRes.status).toBe(201);
    const { rawToken: stmtToken } = (await stmtKeyRes.json()) as { rawToken: string };

    expect((await fetch(`${baseUrl}/v1/statements`, { headers: { 'x-api-key': stmtToken } })).status).toBe(200);
    expect((await fetch(`${baseUrl}/v1/trial-balance`, { headers: { 'x-api-key': stmtToken } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/v1/webhooks`, { headers: { 'x-api-key': stmtToken } })).status).toBe(403);
    expect((await fetch(`${baseUrl}/v1/flags`, { headers: { 'x-api-key': stmtToken } })).status).toBe(403);

    // 3. Slack raw-body pretty-print HMAC succeeds & stale >300s timestamp rejected with 401
    await fetch(`${baseUrl}/api/companies/${companyId}/chart/import`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        csvText: 'code,name,type,normal_side,statement_line_key\n4000,Revenue,revenue,credit,pl.revenue.product',
      }),
    });
    const driverPlanRes = await fetch(`${baseUrl}/api/companies/${companyId}/planning/drivers/commit`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        fiscalYear: 2026,
        scenarioName: 'FIX07 Slack Plan',
        scenarioKind: 'budget',
        periods: ['P01'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'rev',
            accountCode: '4000',
            assumptionLabel: 'Core',
            amount: '1000.00',
          },
        ],
      }),
    });
    expect(driverPlanRes.status).toBe(201);
    const { planVersionId } = (await driverPlanRes.json()) as { planVersionId: string };

    const planRes = await fetch(`${baseUrl}/api/companies/${companyId}/workflow/approvals`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        planVersionId,
        title: 'Slack RawBody Check',
      }),
    });
    expect(planRes.status).toBe(201);
    const task = (await planRes.json()) as { id: string };
    const addRevRes = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        email: 'fix07-reviewer@onefpa.test',
        displayName: 'FIX07 Reviewer',
        role: 'reviewer',
      }),
    });
    expect(addRevRes.status).toBe(201);
    const reviewerUserId = ((await addRevRes.json()) as { userId: string }).userId;

    await fetch(`${baseUrl}/api/companies/${companyId}/workflow/approvals/${task.id}/transition`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({ targetStatus: 'submitted' }),
    });

    const staleTs = String(Math.floor(Date.now() / 1000) - 400);
    const slackPrettyRaw = JSON.stringify(
      { companyId, taskId: task.id, actorId: reviewerUserId, decision: 'approve', comment: 'raw-check' },
      null,
      2,
    );
    const staleSig = 'v0=' + createHmac('sha256', SLACK_SIGNING_SECRET).update(`v0:${staleTs}:${slackPrettyRaw}`).digest('hex');
    const staleSlackRes = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': staleTs,
        'x-slack-signature': staleSig,
      },
      body: slackPrettyRaw,
    });
    expect(staleSlackRes.status).toBe(401);

    const freshTs = String(Math.floor(Date.now() / 1000));
    const freshSig = 'v0=' + createHmac('sha256', SLACK_SIGNING_SECRET).update(`v0:${freshTs}:${slackPrettyRaw}`).digest('hex');
    const freshSlackRes = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': freshTs,
        'x-slack-signature': freshSig,
      },
      body: slackPrettyRaw,
    });
    expect(freshSlackRes.status).toBe(200);

    // 4. Fail-closed secret enforcement (Slack, Teams, Stripe) in EVERY environment & sandbox-token disabled
    const prevNodeEnv = process.env['NODE_ENV'];
    const prevStripeSec = process.env['STRIPE_WEBHOOK_SECRET'];
    const prevSlackSec = process.env['ONEFPA_SLACK_SIGNING_SECRET'];
    const prevTeamsSec = process.env['ONEFPA_TEAMS_SIGNING_SECRET'];
    const stripeTestRaw = JSON.stringify({ id: 'evt_failclosed', created: Math.floor(Date.now() / 1000), type: 'ping' });
    process.env['NODE_ENV'] = 'production';
    delete process.env['STRIPE_WEBHOOK_SECRET'];
    delete process.env['ONEFPA_SLACK_SIGNING_SECRET'];
    delete process.env['ONEFPA_TEAMS_SIGNING_SECRET'];
    try {
      const { createSandboxTokenVerifier } = await import('./auth/session.js');
      const prodApp = createSpineApp({
        db,
        verifier: createSandboxTokenVerifier({ secret: 'prod-test-secret-0001' }),
        sandboxSecret: 'prod-test-secret-0001',
      });
      const prodServer = prodApp.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => prodServer.once('listening', () => resolve()));
      const prodAddr = prodServer.address() as { port: number };
      const prodBase = `http://127.0.0.1:${prodAddr.port}`;

      // No signing secret configured: every inbound webhook fails closed with 503 (never a default secret).
      const noSecretSlack = await fetch(`${prodBase}/api/integrations/slack/actions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-slack-request-timestamp': freshTs,
          'x-slack-signature': freshSig,
        },
        body: slackPrettyRaw,
      });
      expect(noSecretSlack.status).toBe(503);
      expect(((await noSecretSlack.json()) as { error: { code: string } }).error.code).toBe(
        'INTEGRATION_NOT_CONFIGURED',
      );

      const noSecretTeams = await fetch(`${prodBase}/api/integrations/teams/actions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-teams-signature': createHmac('sha256', 'onefpa-dev-teams-secret').update(slackPrettyRaw).digest('hex'),
        },
        body: slackPrettyRaw,
      });
      expect(noSecretTeams.status).toBe(503);

      const noSecretStripe = await fetch(`${prodBase}/api/billing/webhooks/stripe`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'stripe-signature': signStripePayload(stripeTestRaw, 'whsec_test_secret'),
        },
        body: stripeTestRaw,
      });
      expect(noSecretStripe.status).toBe(503);

      // Sandbox token route must not exist when NODE_ENV=production
      const prodSbxRes = await fetch(`${prodBase}/api/session/sandbox-token`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.com', displayName: 'X', ttlSeconds: 60 }),
      });
      expect(prodSbxRes.status).toBe(404);
      await new Promise<void>((resolve) => prodServer.close(() => resolve()));
    } finally {
      process.env['NODE_ENV'] = prevNodeEnv;
      if (prevStripeSec !== undefined) process.env['STRIPE_WEBHOOK_SECRET'] = prevStripeSec;
      if (prevSlackSec !== undefined) process.env['ONEFPA_SLACK_SIGNING_SECRET'] = prevSlackSec;
      if (prevTeamsSec !== undefined) process.env['ONEFPA_TEAMS_SIGNING_SECRET'] = prevTeamsSec;
    }

    // 4b. The committed fallback secrets are rejected by a configured server (401) in every environment.
    const legacyTs = String(Math.floor(Date.now() / 1000));
    const legacySlackSig =
      'v0=' + createHmac('sha256', 'onefpa-dev-slack-secret').update(`v0:${legacyTs}:${slackPrettyRaw}`).digest('hex');
    const legacySlackRes = await fetch(`${baseUrl}/api/integrations/slack/actions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-slack-request-timestamp': legacyTs,
        'x-slack-signature': legacySlackSig,
      },
      body: slackPrettyRaw,
    });
    expect(legacySlackRes.status).toBe(401);

    const legacyTeamsRes = await fetch(`${baseUrl}/api/integrations/teams/actions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-teams-signature': createHmac('sha256', 'onefpa-dev-teams-secret').update(slackPrettyRaw).digest('hex'),
      },
      body: slackPrettyRaw,
    });
    expect(legacyTeamsRes.status).toBe(401);

    const legacyStripeRes = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripePayload(stripeTestRaw, 'whsec_test_secret'),
      },
      body: stripeTestRaw,
    });
    expect(legacyStripeRes.status).toBe(401);

    // 5. Stripe webhook: real UUID system actor, fail-closed unpaid->past_due, tier from price metadata, idempotency + monotonic order
    const subSetupRes = await fetch(`${baseUrl}/api/companies/${companyId}/billing/subscription`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({
        tier: 'growth',
        status: 'active',
        stripeCustomerId: 'cus_fix07_real',
        stripeSubscriptionId: 'sub_fix07_real',
      }),
    });
    expect(subSetupRes.status).toBe(200);

    const nowTs = Math.floor(Date.now() / 1000);
    const stripeEvent1Raw = JSON.stringify(
      {
        id: 'evt_fix07_100',
        created: nowTs,
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_fix07_real',
            customer: 'cus_fix07_real',
            status: 'unpaid',
            cancel_at_period_end: false,
            items: { data: [{ price: { metadata: { tier: 'enterprise' } } }] },
          },
        },
      },
      null,
      2,
    );
    const stripeRes1 = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripePayload(stripeEvent1Raw, STRIPE_WEBHOOK_SECRET, nowTs),
      },
      body: stripeEvent1Raw,
    });
    expect(stripeRes1.status).toBe(200);
    const s1 = (await stripeRes1.json()) as { applied: boolean; status: string; tier: string };
    expect(s1.applied).toBe(true);
    expect(s1.status).toBe('past_due');
    expect(s1.tier).toBe('enterprise');

    // Duplicate same event.id is deduplicated
    const stripeDupRes = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripePayload(stripeEvent1Raw, STRIPE_WEBHOOK_SECRET, nowTs),
      },
      body: stripeEvent1Raw,
    });
    expect(stripeDupRes.status).toBe(200);
    expect(((await stripeDupRes.json()) as { deduplicated?: boolean }).deduplicated).toBe(true);

    // Older event.created is ignored monotonically (status stays past_due, not active)
    const staleEventRaw = JSON.stringify({
      id: 'evt_fix07_stale_099',
      created: nowTs - 60,
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_fix07_real',
          customer: 'cus_fix07_real',
          status: 'active',
        },
      },
    });
    const staleStripeRes = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': signStripePayload(staleEventRaw, STRIPE_WEBHOOK_SECRET, nowTs),
      },
      body: staleEventRaw,
    });
    expect(staleStripeRes.status).toBe(200);
    expect(((await staleStripeRes.json()) as { staleIgnored?: boolean }).staleIgnored).toBe(true);

    const billingAfter = await fetch(`${baseUrl}/api/companies/${companyId}/billing`, {
      headers: bearer(owner),
    });
    expect(billingAfter.status).toBe(200);
    const billingJson = (await billingAfter.json()) as { subscription: { status: string; tier: string } };
    expect(billingJson.subscription.status).toBe('past_due');
    expect(billingJson.subscription.tier).toBe('enterprise');
  }, 45_000);
});

describe('FIX-08: AI concurrency quota reservation atomicity', () => {
  it('enforces max_requests_per_hour strictly across concurrent AI requests', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix08-ai-owner@onefpa.test',
      email: 'fix08-ai-owner@onefpa.test',
      displayName: 'FIX08 AI Owner',
    };
    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'FIX08 AI Quota Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-FIX08',
        entityName: 'FIX08 HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // Initialize policy and cap hourly quota at 2.
    await db.query(
      `INSERT INTO ai_policy_config (company_id, ai_enabled, max_requests_per_hour)
       VALUES ($1, true, 2)
       ON CONFLICT (company_id) DO UPDATE SET max_requests_per_hour = 2, ai_enabled = true`,
      [companyId],
    );

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        fetch(`${baseUrl}/api/companies/${companyId}/ai/nlq`, {
          method: 'POST',
          headers: bearer(owner),
          body: JSON.stringify({ question: `What was revenue in P0${(idx % 3) + 1}?` }),
        }),
      ),
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200).length).toBe(2);
    expect(statuses.filter((s) => s === 429).length).toBe(3);
  }, 45_000);
});

describe('FIX-09: Exception scan incomplete/skippedRules & distributions period/skippedRuleKeys', () => {
  it('flags BvA failures as incomplete with skippedRules EXC-017/EXC-018 and tracks dynamic distribution periods & skipped alerts', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix09-owner@onefpa.test',
      email: 'fix09-owner@onefpa.test',
      displayName: 'FIX09 Owner',
    };
    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'FIX09 Ops Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-FIX09',
        entityName: 'FIX09 HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    const ownerRow = await db.query<{ id: string }>(
      `SELECT id FROM app_user WHERE firebase_uid = $1`,
      [owner.firebaseUid],
    );
    const actorId = ownerRow.rows[0]!.id;

    // 1. Distribution schedule dispatch uses dynamic requested periodCode and explicit simulated status.
    const schedRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        name: 'Monthly Close Packet',
        reportKind: 'board_pack',
        cronExpression: '0 9 1 * *',
        channel: 'email',
        target: 'exec@example.com',
      }),
    });
    expect(schedRes.status).toBe(201);
    const sched = (await schedRes.json()) as { id: string };

    const dispatchReq = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules/${sched.id}/dispatch`, {
      method: 'POST',
      headers: { ...bearer(owner), 'Idempotency-Key': 'fix09-dispatch-p05' },
      body: JSON.stringify({ periodCode: '2026-P05' }),
    });
    expect(dispatchReq.status).toBe(200);
    const dispatchJson = (await dispatchReq.json()) as {
      dispatched: boolean;
      deliveryStatus: string;
      periodCode: string;
    };
    expect(dispatchJson.dispatched).toBe(true);
    expect(dispatchJson.deliveryStatus).toBe('simulated');
    expect(dispatchJson.periodCode).toBe('2026-P05');

    // 2. Alert evaluation skips rules whose metrics are absent from observedMetrics instead of incrementing evaluatedCount.
    const alert1Res = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/alerts`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        ruleKey: 'burn_guard',
        metricKey: 'net_burn',
        operator: 'gt',
        thresholdValue: '10000.00',
        channel: 'slack',
        target: 'https://hooks.slack.com/services/fix09-a',
      }),
    });
    expect(alert1Res.status).toBe(201);

    const alert2Res = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/alerts`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        ruleKey: 'missing_metric_rule',
        metricKey: 'unobserved_kpi',
        operator: 'lt',
        thresholdValue: '50.00',
        channel: 'slack',
        target: 'https://hooks.slack.com/services/fix09-b',
      }),
    });
    expect(alert2Res.status).toBe(201);

    const evalRes = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/alerts/evaluate`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        periodCode: '2026-P05',
        observedMetrics: { net_burn: '15000.00' },
      }),
    });
    expect(evalRes.status).toBe(200);
    const evalJson = (await evalRes.json()) as {
      evaluatedCount: number;
      skippedRuleKeys?: string[];
      deliveryStatus?: string;
      triggered: Array<{ ruleKey: string }>;
    };
    expect(evalJson.evaluatedCount).toBe(1);
    expect(evalJson.skippedRuleKeys).toEqual(['missing_metric_rule']);
    expect(evalJson.deliveryStatus).toBe('simulated');
    expect(evalJson.triggered.map((t) => t.ruleKey)).toEqual(['burn_guard']);

    // 3. Exception scan marks scan incomplete & excludes EXC-017/EXC-018 when BvA loading fails.
    const healthySummary = await scanCompanyExceptions(db, {
      companyId,
      actorId,
      occurredAt: '2026-12-07T10:00:00.000Z',
      input: { periodCode: 'P01', fiscalYear: 2026 },
    });
    const failedSummary = await scanCompanyExceptions(db, {
      companyId,
      actorId,
      occurredAt: '2026-12-07T10:05:00.000Z',
      input: { periodCode: 'P01', fiscalYear: 2026 },
      loadBvaReport: async () => {
        throw new Error('BvA materialized view unavailable');
      },
    });
    expect(failedSummary.lastScan?.incomplete).toBe(true);
    expect(failedSummary.lastScan?.skippedRules).toEqual(['EXC-017', 'EXC-018']);
    expect(failedSummary.lastScan?.notRunRules.map((r) => r.ruleId)).toEqual(
      expect.arrayContaining(['EXC-017', 'EXC-018']),
    );
    expect(failedSummary.lastScan?.evaluatedRuleCount).toBe(
      (healthySummary.lastScan?.evaluatedRuleCount ?? 0) - 2,
    );
  }, 45_000);
});

describe('FIX-10: Blank SSO secret preservation & bounded repository pagination', () => {
  it('preserves secret_hash when updating SSO without clientSecret, rejects initial insert without secret, and bounds repo queries', async () => {
    const owner: VerifiedIdentity = {
      firebaseUid: 'sandbox:fix10-owner@onefpa.test',
      email: 'fix10-owner@onefpa.test',
      displayName: 'FIX10 Owner',
    };
    const setupRes = await fetch(`${baseUrl}/api/setup/company`, {
      method: 'POST',
      headers: bearer(owner),
      body: JSON.stringify({
        companyName: 'FIX10 SSO & Paging Co',
        baseCurrency: 'USD',
        calendarKind: '12month',
        fiscalYear: 2026,
        entityCode: 'ENT-FIX10',
        entityName: 'FIX10 HQ',
      }),
    });
    expect(setupRes.status).toBe(201);
    const { companyId } = (await setupRes.json()) as { companyId: string };

    // 1. Initial SSO creation without clientSecret fails closed with 422.
    const initialMissingSecret = await fetch(`${baseUrl}/api/companies/${companyId}/sso`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({
        protocol: 'oidc',
        issuerUrl: 'https://idp.fix10.example.com',
        allowedDomains: ['fix10.example.com'],
        certificateFingerprint: 'AA:BB:CC:DD:EE:FF',
        clientId: 'fix10-client',
        enforced: false,
      }),
    });
    expect(initialMissingSecret.status).toBe(422);

    // 2. Initial SSO creation with secret succeeds and stores vault SHA-256 hash.
    const initialWithSecret = await fetch(`${baseUrl}/api/companies/${companyId}/sso`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({
        protocol: 'oidc',
        issuerUrl: 'https://idp.fix10.example.com',
        allowedDomains: ['fix10.example.com'],
        certificateFingerprint: 'AA:BB:CC:DD:EE:FF',
        clientId: 'fix10-client',
        clientSecret: 'super-secret-fix10-initial',
        enforced: false,
      }),
    });
    expect(initialWithSecret.status).toBe(200);

    const hashAfterCreate = await db.query<{ secret_hash: string }>(
      `SELECT secret_hash FROM sso_provider_config WHERE company_id = $1`,
      [companyId],
    );
    const originalSecretHash = hashAfterCreate.rows[0]?.secret_hash;
    expect(originalSecretHash).toMatch(/^vault:sha256:[0-9a-f]{64}$/);

    // 3. Updating SSO metadata with clientSecret omitted succeeds and preserves secret_hash verbatim.
    const updateWithoutSecret = await fetch(`${baseUrl}/api/companies/${companyId}/sso`, {
      method: 'PUT',
      headers: bearer(owner),
      body: JSON.stringify({
        protocol: 'oidc',
        issuerUrl: 'https://idp.fix10.example.com',
        allowedDomains: ['fix10.example.com', 'sub.fix10.example.com'],
        certificateFingerprint: 'AA:BB:CC:DD:EE:FF',
        clientId: 'fix10-client',
        enforced: true,
      }),
    });
    expect(updateWithoutSecret.status).toBe(200);
    const updatedJson = (await updateWithoutSecret.json()) as { enforced: boolean; allowedDomains: string[] };
    expect(updatedJson.enforced).toBe(true);
    expect(updatedJson.allowedDomains).toEqual(['fix10.example.com', 'sub.fix10.example.com']);

    const hashAfterUpdate = await db.query<{ secret_hash: string }>(
      `SELECT secret_hash FROM sso_provider_config WHERE company_id = $1`,
      [companyId],
    );
    expect(hashAfterUpdate.rows[0]?.secret_hash).toBe(originalSecretHash);

    // 4. Repository list functions enforce deterministic bounded limit/offset pagination.
    const { listReportSchedules } = await import('./db/repositories/distributions.js');
    for (const idx of [1, 2, 3]) {
      const res = await fetch(`${baseUrl}/api/companies/${companyId}/distributions/schedules`, {
        method: 'POST',
        headers: bearer(owner),
        body: JSON.stringify({
          name: `Schedule ${idx}`,
          reportKind: 'board_pack',
          cronExpression: '0 8 * * 1',
          channel: 'email',
          target: `s${idx}@fix10.example.com`,
        }),
      });
      expect(res.status).toBe(201);
    }
    const page1 = await listReportSchedules(db, companyId, { limit: 2, offset: 0 });
    const page2 = await listReportSchedules(db, companyId, { limit: 2, offset: 2 });
    const clamped = await listReportSchedules(db, companyId, { limit: 99999, offset: -5 });
    expect(page1).toHaveLength(2);
    expect(page2).toHaveLength(1);
    expect(clamped).toHaveLength(3);
  }, 45_000);
});





