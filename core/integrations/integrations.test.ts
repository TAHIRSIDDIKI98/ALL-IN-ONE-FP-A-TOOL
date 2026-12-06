import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateMessyGlCsv } from '../import/index.js';
import {
  normalizeConnectorPayload,
  normalizedEntriesToImportCsv,
  reconcileNormalizedBatch,
  type ConnectorSyncInput,
  type WarehouseRowInput,
} from './index.js';

const FIXTURES_DIR = join(process.cwd(), 'fixtures', 'oracles', 'connectors');

interface ConnectorChecksums {
  readonly portClass: string;
  readonly files: Readonly<Record<string, string>>;
}

interface ConnectorsExpectedOracle {
  readonly adapters: Readonly<
    Record<
      'google_sheets' | 'quickbooks_online' | 'xero',
      {
        readonly entryCount: number;
        readonly lineCount: number;
        readonly totalDebits: string;
        readonly totalCredits: string;
        readonly reconciliationStatus: 'matched';
        readonly leadingZeroAccountPreserved?: string;
        readonly entries: readonly {
          readonly entry_ref: string;
          readonly entry_date: string;
          readonly period: string;
          readonly currency: string;
          readonly lineCount: number;
        }[];
      }
    >
  >;
  readonly mismatchCase: {
    readonly reconciliationStatus: 'mismatch_quarantined';
    readonly totalDebits: string;
    readonly totalCredits: string;
    readonly lineCount: number;
    readonly expectedReasons: readonly string[];
  };
}

interface ErpM3ExpectedOracle {
  readonly adapters: Readonly<
    Record<
      'netsuite' | 'dynamics_365',
      {
        readonly entryCount: number;
        readonly lineCount: number;
        readonly totalDebits: string;
        readonly totalCredits: string;
        readonly reconciliationStatus: 'matched';
        readonly leadingZeroAccountPreserved: string;
        readonly entries: readonly {
          readonly entry_ref: string;
          readonly entry_date: string;
          readonly period: string;
          readonly currency: string;
          readonly lineCount: number;
          readonly expectedFirstLineDims?: Readonly<Record<string, string>>;
          readonly expectedFirstLineCredit?: string;
          readonly expectedFirstLineDebit?: string;
        }[];
      }
    >
  >;
  readonly jpyZeroDecimalCase: {
    readonly sourceSystem: 'netsuite';
    readonly currency: string;
    readonly totalDebits: string;
    readonly totalCredits: string;
    readonly entryRef: string;
    readonly entryDate: string;
  };
}

function readFixtureJson<T>(filename: string): T {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, filename), 'utf8')) as T;
}

describe('Connectors & Integration Normalization Kernel (§11.1, CON1, CON3, CON5, WI-0040, WI-0055A)', () => {
  it('verifies Class A SHA-256 checksums across all connector fixtures and expected oracles', () => {
    const manifest = readFixtureJson<ConnectorChecksums>('CHECKSUMS.json');
    expect(manifest.portClass).toBe('A');
    const entries = Object.entries(manifest.files);
    expect(entries.length).toBe(8);
    expect(manifest.files['google_sheets_gl.json']).toBe(
      '94cc07d590c14c558b2113f8e8d6915998d68e8de9e64912fb5c79f2f5bbdcce',
    );
    expect(manifest.files['connectors_expected.json']).toBe(
      '18c9300806ccdd03447a05f14c35c6561b6e0cd1012f1c85a554f085d36b81f4',
    );

    for (const [filename, expectedSha] of entries) {
      const actualSha = createHash('sha256')
        .update(readFileSync(join(FIXTURES_DIR, filename)))
        .digest('hex');
      expect(actualSha, `Checksum mismatch on ${filename}`).toBe(expectedSha);
    }
  });

  it('CON1 & CON5: normalizes Google Sheets, QBO, and Xero fixtures into one canonical shape matching independent oracles', () => {
    const oracle = readFixtureJson<ConnectorsExpectedOracle>('connectors_expected.json');
    const fixtureByAdapter: Record<'google_sheets' | 'quickbooks_online' | 'xero', string> = {
      google_sheets: 'google_sheets_gl.json',
      quickbooks_online: 'quickbooks_online_je.json',
      xero: 'xero_manual_journals.json',
    };
    const knownCodes = new Set(['001200', '1100', '2000', '4000', '5000', '6000']);

    for (const adapter of ['google_sheets', 'quickbooks_online', 'xero'] as const) {
      const raw = readFixtureJson<ConnectorSyncInput>(fixtureByAdapter[adapter]);
      const expected = oracle.adapters[adapter];

      const batch = normalizeConnectorPayload({ payload: raw, baseCurrency: 'USD' });
      expect(batch.sourceSystem).toBe(adapter);
      expect(batch.entries.length).toBe(expected.entryCount);
      expect(batch.lineCount).toBe(expected.lineCount);
      expect(batch.totalDebits).toBe(expected.totalDebits);
      expect(batch.totalCredits).toBe(expected.totalCredits);
      expect(batch.batchHash).toMatch(/^[0-9a-f]{64}$/);

      for (let i = 0; i < expected.entries.length; i += 1) {
        const actualEntry = batch.entries[i]!;
        const expectedEntry = expected.entries[i]!;
        expect(actualEntry.source_system).toBe(adapter);
        expect(actualEntry.entry_ref).toBe(expectedEntry.entry_ref);
        expect(actualEntry.entry_date).toBe(expectedEntry.entry_date);
        expect(actualEntry.period).toBe(expectedEntry.period);
        expect(actualEntry.currency).toBe(expectedEntry.currency);
        expect(actualEntry.lines.length).toBe(expectedEntry.lineCount);
        expect(actualEntry.source_row_hash).toMatch(/^[0-9a-f]{64}$/);
      }

      if (expected.leadingZeroAccountPreserved) {
        const allCodes = batch.entries.flatMap((e) => e.lines.map((l) => l.account_code));
        expect(allCodes).toContain(expected.leadingZeroAccountPreserved);
      }

      const reconciliation = reconcileNormalizedBatch({ batch, expectedCurrency: 'USD' });
      expect(reconciliation.status).toBe(expected.reconciliationStatus);
      expect(reconciliation.reasons).toEqual([]);

      // Projection feeds directly into the ONE canonical GL CSV classifier (CON1)
      const csvText = normalizedEntriesToImportCsv(batch.entries);
      const parsed = evaluateMessyGlCsv({ csvText, knownAccountCodes: knownCodes });
      expect(parsed.rowsIn).toBe(expected.lineCount);
      expect(parsed.imported.length).toBe(expected.lineCount);
      expect(parsed.quarantined).toEqual([]);
      expect(parsed.totalDebits.toFixed(2)).toBe(expected.totalDebits);
      expect(parsed.totalCredits.toFixed(2)).toBe(expected.totalCredits);
    }
  });

  it('CON3: quarantines row-count mismatches, debit/credit imbalances, and currency mismatches without posting', () => {
    const oracle = readFixtureJson<ConnectorsExpectedOracle>('connectors_expected.json');
    const mismatchPayload = readFixtureJson<ConnectorSyncInput>('reconciliation_mismatch_je.json');

    const batch = normalizeConnectorPayload({ payload: mismatchPayload, baseCurrency: 'USD' });
    const rec = reconcileNormalizedBatch({ batch, expectedCurrency: 'USD' });

    expect(rec.status).toBe(oracle.mismatchCase.reconciliationStatus);
    expect(rec.totalDebits).toBe(oracle.mismatchCase.totalDebits);
    expect(rec.totalCredits).toBe(oracle.mismatchCase.totalCredits);
    expect(rec.lineCount).toBe(oracle.mismatchCase.lineCount);
    expect(rec.reasons).toEqual(oracle.mismatchCase.expectedReasons);

    const eurRec = reconcileNormalizedBatch({
      batch: normalizeConnectorPayload({
        payload: readFixtureJson<ConnectorSyncInput>('google_sheets_gl.json'),
        baseCurrency: 'USD',
      }),
      expectedCurrency: 'EUR',
    });
    expect(eurRec.status).toBe('mismatch_quarantined');
    expect(eurRec.reasons).toContain('CURRENCY_MISMATCH:expected=EUR:got=USD');

    // Ambiguous slash date (04/05/2026) is never guessed silently
    expect(() =>
      normalizeConnectorPayload({
        payload: {
          sourceSystem: 'google_sheets',
          rows: [
            {
              entryRef: 'GS-AMB-1',
              date: '04/05/2026',
              accountCode: '001200',
              debit: '100.00',
            },
          ],
        },
        baseCurrency: 'USD',
      }),
    ).toThrow(/AMBIGUOUS_DATE/);
  });

  it('WI-0055A: NetSuite and D365 adapters normalize into CON1 entries, preserve leading zeros, support JPY 0-dec, and quarantine imbalances', () => {
    const oracle = readFixtureJson<ErpM3ExpectedOracle>('erp_m3_expected.json');
    const fixtureByErp: Record<'netsuite' | 'dynamics_365', string> = {
      netsuite: 'netsuite_je.json',
      dynamics_365: 'dynamics_365_gl.json',
    };
    const knownCodes = new Set(['001200', '1100', '2000', '4000', '5000', '6000']);

    for (const adapter of ['netsuite', 'dynamics_365'] as const) {
      const raw = readFixtureJson<ConnectorSyncInput>(fixtureByErp[adapter]);
      const expected = oracle.adapters[adapter];

      const batch = normalizeConnectorPayload({ payload: raw, baseCurrency: 'USD' });
      expect(batch.sourceSystem).toBe(adapter);
      expect(batch.entries.length).toBe(expected.entryCount);
      expect(batch.lineCount).toBe(expected.lineCount);
      expect(batch.totalDebits).toBe(expected.totalDebits);
      expect(batch.totalCredits).toBe(expected.totalCredits);

      for (let i = 0; i < expected.entries.length; i += 1) {
        const actualEntry = batch.entries[i]!;
        const expectedEntry = expected.entries[i]!;
        expect(actualEntry.entry_ref).toBe(expectedEntry.entry_ref);
        expect(actualEntry.entry_date).toBe(expectedEntry.entry_date);
        expect(actualEntry.period).toBe(expectedEntry.period);
        expect(actualEntry.currency).toBe(expectedEntry.currency);
        expect(actualEntry.lines.length).toBe(expectedEntry.lineCount);
        if (expectedEntry.expectedFirstLineDims) {
          expect(actualEntry.lines[0]!.dims).toEqual(expectedEntry.expectedFirstLineDims);
        }
        if (expectedEntry.expectedFirstLineCredit) {
          expect(actualEntry.lines[0]!.credit).toBe(expectedEntry.expectedFirstLineCredit);
        }
        if (expectedEntry.expectedFirstLineDebit) {
          expect(actualEntry.lines[0]!.debit).toBe(expectedEntry.expectedFirstLineDebit);
        }
      }

      const allCodes = batch.entries.flatMap((e) => e.lines.map((l) => l.account_code));
      expect(allCodes).toContain(expected.leadingZeroAccountPreserved);

      const rec = reconcileNormalizedBatch({ batch, expectedCurrency: 'USD' });
      expect(rec.status).toBe(expected.reconciliationStatus);
      expect(rec.reasons).toEqual([]);

      const csvText = normalizedEntriesToImportCsv(batch.entries);
      const parsed = evaluateMessyGlCsv({ csvText, knownAccountCodes: knownCodes });
      expect(parsed.rowsIn).toBe(expected.lineCount);
      expect(parsed.imported.length).toBe(expected.lineCount);
      expect(parsed.quarantined).toEqual([]);
      expect(parsed.totalDebits.toFixed(2)).toBe(expected.totalDebits);
      expect(parsed.totalCredits.toFixed(2)).toBe(expected.totalCredits);
    }

    // 0-decimal JPY NetSuite entry preserves 0 decimal scale
    const jpyBatch = normalizeConnectorPayload({
      payload: {
        sourceSystem: 'netsuite',
        currency: 'JPY',
        expectedRowCount: 2,
        journalEntries: [
          {
            internalId: oracle.jpyZeroDecimalCase.entryRef,
            tranDate: oracle.jpyZeroDecimalCase.entryDate,
            currency: oracle.jpyZeroDecimalCase.currency,
            lineList: {
              line: [
                { account: { accountCode: '001200' }, debit: '125000' },
                { account: { accountCode: '4000' }, credit: '125000' },
              ],
            },
          },
        ],
      },
      baseCurrency: 'JPY',
    });
    expect(jpyBatch.totalDebits).toBe(oracle.jpyZeroDecimalCase.totalDebits);
    expect(jpyBatch.totalCredits).toBe(oracle.jpyZeroDecimalCase.totalCredits);
    expect(reconcileNormalizedBatch({ batch: jpyBatch, expectedCurrency: 'JPY' }).status).toBe(
      'matched',
    );

    // D365 negative validation: ambiguous date rejected + unbalanced journal quarantined
    expect(() =>
      normalizeConnectorPayload({
        payload: {
          sourceSystem: 'dynamics_365',
          journals: [
            {
              journalBatchNumber: 'D365-AMB-1',
              transDate: '04/05/2026',
              currencyCode: 'USD',
              lines: [{ mainAccount: '001200', amountCurDebit: '10.00' }],
            },
          ],
        },
        baseCurrency: 'USD',
      }),
    ).toThrow(/AMBIGUOUS_DATE/);

    const badD365 = normalizeConnectorPayload({
      payload: {
        sourceSystem: 'dynamics_365',
        expectedRowCount: 3,
        journals: [
          {
            journalBatchNumber: 'D365-BAD',
            transDate: '2026-04-22',
            currencyCode: 'EUR',
            lines: [
              { mainAccount: '001200', amountCurDebit: '500.00' },
              { mainAccount: '4000', amountCurCredit: '450.00' },
            ],
          },
        ],
      },
      baseCurrency: 'USD',
    });
    const badD365Rec = reconcileNormalizedBatch({ batch: badD365, expectedCurrency: 'USD' });
    expect(badD365Rec.status).toBe('mismatch_quarantined');
    expect(badD365Rec.reasons).toContain('ROW_COUNT_MISMATCH:expected=3:got=2');
    expect(badD365Rec.reasons).toContain('CURRENCY_MISMATCH:expected=USD:got=EUR');
    expect(badD365Rec.reasons).toContain(
      'RECONCILIATION_IMBALANCE:ref=D365-BAD:debit=500.00:credit=450.00',
    );
  });

  it('WI-0079A: HRIS Workday, CRM Salesforce, Billing Stripe, and Bank Plaid normalize into CON1 entries matching m5_feeds_expected.json and throw CONNECTOR_SCHEMA_DRIFT on ZZZ or imbalance', () => {
    interface M5FeedsOracle {
      readonly adapters: Record<
        'hris_workday' | 'crm_salesforce' | 'billing_stripe' | 'bank_plaid',
        {
          readonly targetModule: string;
          readonly entryCount: number;
          readonly lineCount: number;
          readonly totalDebits: string;
          readonly totalCredits: string;
          readonly currency: string;
          readonly reconciliationStatus: string;
          readonly departments?: readonly string[];
        }
      >;
      readonly negativeCases: {
        readonly invalidCurrency: string;
        readonly unbalancedDebit: string;
        readonly unbalancedCredit: string;
        readonly expectedErrorCode: string;
      };
    }

    const oracle = readFixtureJson<M5FeedsOracle>('m5_feeds_expected.json');
    const fixtureByM5: Record<'hris_workday' | 'crm_salesforce' | 'billing_stripe' | 'bank_plaid', string> = {
      hris_workday: 'hris_workday.json',
      crm_salesforce: 'crm_salesforce.json',
      billing_stripe: 'billing_stripe.json',
      bank_plaid: 'bank_plaid.json',
    };

    for (const adapter of ['hris_workday', 'crm_salesforce', 'billing_stripe', 'bank_plaid'] as const) {
      const raw = JSON.parse(readFileSync(join(process.cwd(), 'fixtures', 'connectors', 'm5', fixtureByM5[adapter]), 'utf8')) as ConnectorSyncInput;
      const expected = oracle.adapters[adapter];

      const batch = normalizeConnectorPayload({ payload: raw, baseCurrency: 'USD' });
      expect(batch.sourceSystem).toBe(adapter);
      expect(batch.entries.length).toBe(expected.entryCount);
      expect(batch.lineCount).toBe(expected.lineCount);
      expect(batch.totalDebits).toBe(expected.totalDebits);
      expect(batch.totalCredits).toBe(expected.totalCredits);
      expect(batch.batchHash).toMatch(/^[0-9a-f]{64}$/);

      const rec = reconcileNormalizedBatch({ batch, expectedCurrency: 'USD' });
      expect(rec.status).toBe(expected.reconciliationStatus);
      expect(rec.reasons).toEqual([]);

      if (expected.departments) {
        const depts = batch.entries.flatMap((e) => Object.values(e.lines[0]?.dims ?? {}).filter(Boolean));
        for (const d of expected.departments) {
          expect(depts).toContain(d);
        }
      }
    }

    // Negative tests: invalid currency ZZZ throws CONNECTOR_SCHEMA_DRIFT
    expect(() =>
      normalizeConnectorPayload({
        payload: {
          sourceSystem: 'hris_workday',
          currency: oracle.negativeCases.invalidCurrency,
          payrollEntries: [
            { entryRef: 'WD-1', date: '2026-01-31', department: 'ENG', accountCode: '6000', debit: '100.00', credit: '100.00' },
          ],
        },
        baseCurrency: 'USD',
      }),
    ).toThrow(oracle.negativeCases.expectedErrorCode);

    // Unbalanced entry throws CONNECTOR_SCHEMA_DRIFT
    expect(() =>
      normalizeConnectorPayload({
        payload: {
          sourceSystem: 'billing_stripe',
          invoices: [
            { entryRef: 'ST-1', date: '2026-01-10', accountCode: '4100', debit: oracle.negativeCases.unbalancedDebit, credit: oracle.negativeCases.unbalancedCredit },
          ],
        },
        baseCurrency: 'USD',
      }),
    ).toThrow(oracle.negativeCases.expectedErrorCode);
  });

  it('WI-0080A: SAP S/4HANA and Oracle Fusion Enterprise ERPs normalize into CON1 entries matching sap_oracle_expected.json, preserving leading zeros and JPY zero-dec scale', () => {
    interface SapOracleOracle {
      readonly adapters: Record<
        'sap_s4hana' | 'oracle_fusion',
        {
          readonly entryCount: number;
          readonly lineCount: number;
          readonly totalDebits: string;
          readonly totalCredits: string;
          readonly currency: string;
          readonly reconciliationStatus: string;
          readonly leadingZeroAccountPreserved?: string;
          readonly entries: readonly {
            readonly entry_ref: string;
            readonly entry_date: string;
            readonly debit: string;
            readonly credit: string;
          }[];
        }
      >;
      readonly jpyZeroDecimalCase: {
        readonly sourceSystem: 'sap_s4hana';
        readonly currency: string;
        readonly totalDebits: string;
        readonly totalCredits: string;
        readonly entryRef: string;
        readonly entryDate: string;
      };
    }

    const oracle = readFixtureJson<SapOracleOracle>('sap_oracle_expected.json');
    const fixtureBySap: Record<'sap_s4hana' | 'oracle_fusion', string> = {
      sap_s4hana: 'sap_s4hana.json',
      oracle_fusion: 'oracle_fusion.json',
    };

    for (const adapter of ['sap_s4hana', 'oracle_fusion'] as const) {
      const raw = JSON.parse(
        readFileSync(
          join(process.cwd(), 'fixtures', 'connectors', 'm5', fixtureBySap[adapter]),
          'utf8',
        ),
      ) as ConnectorSyncInput;
      const expected = oracle.adapters[adapter];

      const batch = normalizeConnectorPayload({ payload: raw, baseCurrency: 'USD' });
      expect(batch.sourceSystem).toBe(adapter);
      expect(batch.entries.length).toBe(expected.entryCount);
      expect(batch.lineCount).toBe(expected.lineCount);
      expect(batch.totalDebits).toBe(expected.totalDebits);
      expect(batch.totalCredits).toBe(expected.totalCredits);
      expect(batch.batchHash).toMatch(/^[0-9a-f]{64}$/);

      if (expected.leadingZeroAccountPreserved) {
        const allCodes = batch.entries.flatMap((e) => e.lines.map((l) => l.account_code));
        expect(allCodes).toContain(expected.leadingZeroAccountPreserved);
      }

      const rec = reconcileNormalizedBatch({ batch, expectedCurrency: expected.currency });
      expect(rec.status).toBe(expected.reconciliationStatus);
      expect(rec.reasons).toEqual([]);
    }

    // JPY zero-decimal case for SAP S/4HANA
    const jpyRaw = JSON.parse(
      readFileSync(
        join(process.cwd(), 'fixtures', 'connectors', 'm5', 'sap_s4hana_jpy.json'),
        'utf8',
      ),
    ) as ConnectorSyncInput;
    const jpyBatch = normalizeConnectorPayload({ payload: jpyRaw, baseCurrency: 'JPY' });
    expect(jpyBatch.totalDebits).toBe(oracle.jpyZeroDecimalCase.totalDebits);
    expect(jpyBatch.totalCredits).toBe(oracle.jpyZeroDecimalCase.totalCredits);
    expect(reconcileNormalizedBatch({ batch: jpyBatch, expectedCurrency: 'JPY' }).status).toBe('matched');
  });

  it('WI-0081A: Cloud Data Warehouse connectors (snowflake, bigquery, redshift, databricks) normalize correctly and enforce WAREHOUSE_SCHEMA_DRIFT', () => {
    interface WarehouseOracle {
      readonly warehouses: Record<
        'snowflake' | 'bigquery' | 'redshift' | 'databricks',
        {
          readonly entryCount: number;
          readonly lineCount: number;
          readonly totalDebits: string;
          readonly totalCredits: string;
          readonly currency: string;
          readonly reconciliationStatus: string;
        }
      >;
      readonly negativeCases: {
        readonly floatDriftAmount: string;
        readonly expectedErrorCode: string;
      };
    }

    const oracle = readFixtureJson<WarehouseOracle>('warehouse_ingest_expected.json');
    const sources = ['snowflake', 'bigquery', 'redshift', 'databricks'] as const;

    for (const src of sources) {
      const raw = JSON.parse(
        readFileSync(
          join(process.cwd(), 'fixtures', 'connectors', 'm5', `${src}.json`),
          'utf8',
        ),
      ) as ConnectorSyncInput;
      const expected = oracle.warehouses[src];

      const batch = normalizeConnectorPayload({ payload: raw, baseCurrency: 'USD' });
      expect(batch.sourceSystem).toBe(src);
      expect(batch.entries.length).toBe(expected.entryCount);
      expect(batch.lineCount).toBe(expected.lineCount);
      expect(batch.totalDebits).toBe(expected.totalDebits);
      expect(batch.totalCredits).toBe(expected.totalCredits);

      const rec = reconcileNormalizedBatch({ batch, expectedCurrency: expected.currency });
      expect(rec.status).toBe(expected.reconciliationStatus);
    }

    // Negative case: excessive decimal places (>6) throws WAREHOUSE_SCHEMA_DRIFT
    expect(() =>
      normalizeConnectorPayload({
        payload: {
          sourceSystem: 'snowflake',
          rows: [
            {
              entry_ref: 'ERR-1',
              entry_date: '2026-02-10',
              account_code: '1100',
              debit: oracle.negativeCases.floatDriftAmount,
              credit: oracle.negativeCases.floatDriftAmount,
              currency: 'USD',
            },
          ],
        },
        baseCurrency: 'USD',
      }),
    ).toThrow(oracle.negativeCases.expectedErrorCode);

    // Negative case: missing required canonical column throws WAREHOUSE_SCHEMA_DRIFT
    expect(() =>
      normalizeConnectorPayload({
        payload: {
          sourceSystem: 'bigquery',
          rows: [
            {
              entry_ref: 'ERR-2',
              entry_date: '2026-02-10',
              account_code: '1200',
              debit: '100.00',
              currency: 'USD',
            } as unknown as WarehouseRowInput,
          ],
        },
        baseCurrency: 'USD',
      }),
    ).toThrow(oracle.negativeCases.expectedErrorCode);
  });
});
