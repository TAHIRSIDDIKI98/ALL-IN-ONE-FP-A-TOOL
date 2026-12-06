// Pure Integration & Connector Normalization Kernel (§11.1, CON1–CON5).
// Normalizes Google Sheets, QuickBooks Online, Xero, NetSuite, and Dynamics 365 payloads into ONE
// canonical shape, reconciles entry & batch balance/currency/row counts, and projects matched batches
// into CSV for the single existing import pipeline (CON1 — never a second GL ingestion engine).

import Decimal from 'decimal.js';
import { canonicalJson, sha256Hex } from '../audit/index.js';
import { parseStrictDate } from '../import/index.js';
import {
  add,
  compare,
  money,
  negate,
  parse,
  scaleForCurrency,
  serialize,
  sum,
} from '../money/index.js';
import { normalizeCode } from '../statements/index.js';

export type ConnectorSourceSystem =
  | 'google_sheets'
  | 'quickbooks_online'
  | 'xero'
  | 'netsuite'
  | 'dynamics_365'
  | 'hris_workday'
  | 'crm_salesforce'
  | 'billing_stripe'
  | 'bank_plaid'
  | 'sap_s4hana'
  | 'oracle_fusion'
  | 'snowflake'
  | 'bigquery'
  | 'redshift'
  | 'databricks';

export interface NormalizedEntryLine {
  readonly account_code: string;
  readonly description: string;
  readonly debit: string;
  readonly credit: string;
  readonly dims: Readonly<Record<string, string>>;
}

export interface NormalizedJournalEntry {
  readonly source_system: ConnectorSourceSystem;
  readonly entry_ref: string;
  readonly entry_date: string;
  readonly period: string;
  readonly currency: string;
  readonly lines: readonly NormalizedEntryLine[];
  readonly source_row_hash: string;
}

export interface GoogleSheetsRowInput {
  readonly entryRef: string;
  readonly date: string;
  readonly period?: string;
  readonly accountCode: string;
  readonly description?: string;
  readonly debit?: string;
  readonly credit?: string;
  readonly dims?: Readonly<Record<string, string>>;
}

export interface GoogleSheetsSyncInput {
  readonly sourceSystem: 'google_sheets';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly rows: readonly GoogleSheetsRowInput[];
}

export interface QuickBooksJournalLineInput {
  readonly Description?: string;
  readonly Amount: string;
  readonly DetailType?: 'JournalEntryLineDetail';
  readonly JournalEntryLineDetail: {
    readonly PostingType: 'Debit' | 'Credit';
    readonly AccountRef: {
      readonly value: string;
      readonly name?: string;
    };
    readonly DepartmentRef?: {
      readonly name: string;
    };
    readonly ClassRef?: {
      readonly name: string;
    };
  };
}

export interface QuickBooksJournalEntryInput {
  readonly Id: string;
  readonly DocNumber?: string;
  readonly TxnDate: string;
  readonly Period?: string;
  readonly CurrencyRef: {
    readonly value: string;
  };
  readonly PrivateNote?: string;
  readonly Line: readonly QuickBooksJournalLineInput[];
}

export interface QuickBooksSyncInput {
  readonly sourceSystem: 'quickbooks_online';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly journalEntries: readonly QuickBooksJournalEntryInput[];
}

export interface XeroJournalLineInput {
  readonly AccountCode: string;
  readonly Description?: string;
  readonly LineAmount: string;
  readonly Tracking?: readonly {
    readonly Name: string;
    readonly Option: string;
  }[];
}

export interface XeroManualJournalInput {
  readonly ManualJournalID: string;
  readonly Narration?: string;
  readonly Date: string;
  readonly Period?: string;
  readonly CurrencyCode: string;
  readonly JournalLines: readonly XeroJournalLineInput[];
}

export interface XeroSyncInput {
  readonly sourceSystem: 'xero';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly manualJournals: readonly XeroManualJournalInput[];
}

export interface NetSuiteJournalLineInput {
  readonly account: {
    readonly internalId?: string;
    readonly accountCode?: string;
    readonly refName?: string;
  };
  readonly debit?: string;
  readonly credit?: string;
  readonly memo?: string;
  readonly subsidiary?: string;
  readonly department?: string;
  readonly class?: string;
  readonly location?: string;
}

export interface NetSuiteJournalEntryInput {
  readonly internalId: string;
  readonly tranId?: string;
  readonly tranDate: string;
  readonly postingPeriod?: string;
  readonly currency: string;
  readonly subsidiary?: string;
  readonly memo?: string;
  readonly lineList: {
    readonly line: readonly NetSuiteJournalLineInput[];
  };
}

export interface NetSuiteSyncInput {
  readonly sourceSystem: 'netsuite';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly journalEntries: readonly NetSuiteJournalEntryInput[];
}

export interface Dynamics365JournalLineInput {
  readonly voucher?: string;
  readonly mainAccount: string;
  readonly amountCurDebit?: string;
  readonly amountCurCredit?: string;
  readonly legalEntity?: string;
  readonly dimensions?: Readonly<Record<string, string>>;
  readonly text?: string;
}

export interface Dynamics365GeneralJournalInput {
  readonly journalBatchNumber: string;
  readonly journalNumber?: string;
  readonly transDate: string;
  readonly period?: string;
  readonly currencyCode: string;
  readonly description?: string;
  readonly lines: readonly Dynamics365JournalLineInput[];
}

export interface Dynamics365SyncInput {
  readonly sourceSystem: 'dynamics_365';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly journals: readonly Dynamics365GeneralJournalInput[];
}

export type ConnectorSyncInput =
  | GoogleSheetsSyncInput
  | QuickBooksSyncInput
  | XeroSyncInput
  | NetSuiteSyncInput
  | Dynamics365SyncInput
  | HrisWorkdaySyncInput
  | CrmSalesforceSyncInput
  | BillingStripeSyncInput
  | BankPlaidSyncInput
  | SapS4HanaSyncInput
  | OracleFusionSyncInput
  | WarehouseSyncInput;

export interface NormalizedConnectorBatch {
  readonly sourceSystem: ConnectorSourceSystem;
  readonly currency: string;
  readonly expectedRowCount: number | null;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
  readonly totalDebits: string;
  readonly totalCredits: string;
  readonly batchHash: string;
}

export interface ReconciliationResult {
  readonly status: 'matched' | 'mismatch_quarantined';
  readonly reasons: readonly string[];
  readonly reasonSummary: string | null;
  readonly totalDebits: string;
  readonly totalCredits: string;
  readonly lineCount: number;
}

function cleanText(raw: string | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim();
}

function cleanDims(raw: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> {
  if (!raw) return {};
  const sortedKeys = Object.keys(raw)
    .map((k) => k.trim())
    .filter((k) => k.length > 0)
    .sort();
  const out: Record<string, string> = {};
  for (const key of sortedKeys) {
    const val = (raw[key] ?? '').trim();
    if (val.length > 0) out[key] = val;
  }
  return out;
}

function requireValidDate(rawDate: string, contextLabel: string): string {
  const res = parseStrictDate(rawDate);
  if (res.kind === 'quarantine') {
    throw new Error(`CONNECTOR_INVALID_DATE:${contextLabel}:${res.reason}`);
  }
  return res.isoDate;
}

function parseStrictMoneyOrZero(raw: string | undefined, contextLabel: string): Decimal {
  const parsed = parse(raw ?? '', 'unknown');
  if (parsed.kind === 'quarantine') {
    throw new Error(`CONNECTOR_INVALID_AMOUNT:${contextLabel}:${parsed.reason}`);
  }
  return parsed.kind === 'null' ? money('0') : parsed.value;
}

function parseStrictNonNullMoney(raw: string, contextLabel: string): Decimal {
  const parsed = parse(raw, 'unknown');
  if (parsed.kind === 'quarantine') {
    throw new Error(`CONNECTOR_INVALID_AMOUNT:${contextLabel}:${parsed.reason}`);
  }
  if (parsed.kind === 'null') {
    throw new Error(`CONNECTOR_NULL_AMOUNT:${contextLabel}`);
  }
  return parsed.value;
}

function resolveCurrencyScale(currency: string): number {
  const upper = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(upper)) {
    throw new Error(`CONNECTOR_INVALID_CURRENCY:${currency}`);
  }
  return scaleForCurrency(upper);
}

function buildEntryWithHash(params: {
  readonly sourceSystem: ConnectorSourceSystem;
  readonly entryRef: string;
  readonly entryDate: string;
  readonly period: string;
  readonly currency: string;
  readonly lines: readonly NormalizedEntryLine[];
}): NormalizedJournalEntry {
  const base = {
    source_system: params.sourceSystem,
    entry_ref: params.entryRef,
    entry_date: params.entryDate,
    period: params.period,
    currency: params.currency,
    lines: params.lines,
  };
  return {
    ...base,
    source_row_hash: sha256Hex(canonicalJson(base)),
  };
}

function normalizeGoogleSheets(
  payload: GoogleSheetsSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.rows.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:google_sheets');
  }
  const currency = (payload.currency ?? defaultCurrency).trim().toUpperCase();
  const scale = resolveCurrencyScale(currency);

  interface GroupedSheetsEntry {
    readonly entryRef: string;
    readonly entryDate: string;
    readonly period: string;
    readonly lines: NormalizedEntryLine[];
  }

  const grouped = new Map<string, GroupedSheetsEntry>();
  let lineCount = 0;

  for (let i = 0; i < payload.rows.length; i += 1) {
    const row = payload.rows[i]!;
    const rowLabel = `google_sheets.row[${i + 1}]`;
    const entryRef = cleanText(row.entryRef);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${rowLabel}`);
    }
    const entryDate = requireValidDate(row.date, rowLabel);
    const period = cleanText(row.period) || entryDate.slice(0, 7);
    const accountCode = normalizeCode(row.accountCode);
    if (accountCode.length === 0) {
      throw new Error(`CONNECTOR_MISSING_ACCOUNT:${rowLabel}`);
    }

    const rawDebit = parseStrictMoneyOrZero(row.debit, `${rowLabel}.debit`);
    const rawCredit = parseStrictMoneyOrZero(row.credit, `${rowLabel}.credit`);

    let debit = money('0');
    let credit = money('0');
    if (rawDebit.isNegative()) {
      credit = add(credit, negate(rawDebit));
    } else {
      debit = add(debit, rawDebit);
    }
    if (rawCredit.isNegative()) {
      debit = add(debit, negate(rawCredit));
    } else {
      credit = add(credit, rawCredit);
    }

    const normalizedLine: NormalizedEntryLine = {
      account_code: accountCode,
      description: cleanText(row.description),
      debit: serialize(debit, scale),
      credit: serialize(credit, scale),
      dims: cleanDims(row.dims),
    };
    lineCount += 1;

    const existing = grouped.get(entryRef);
    if (!existing) {
      grouped.set(entryRef, {
        entryRef,
        entryDate,
        period,
        lines: [normalizedLine],
      });
    } else {
      if (existing.entryDate !== entryDate) {
        throw new Error(
          `CONNECTOR_MIXED_ENTRY_DATE:${entryRef}:${existing.entryDate}:${entryDate}`,
        );
      }
      existing.lines.push(normalizedLine);
    }
  }

  const entries: NormalizedJournalEntry[] = [];
  for (const group of grouped.values()) {
    entries.push(
      buildEntryWithHash({
        sourceSystem: 'google_sheets',
        entryRef: group.entryRef,
        entryDate: group.entryDate,
        period: group.period,
        currency,
        lines: group.lines,
      }),
    );
  }

  return { currency, entries, lineCount };
}

export interface WarehouseRowInput {
  readonly entry_ref?: string;
  readonly entry_date?: string;
  readonly account_code?: string;
  readonly debit?: string;
  readonly credit?: string;
  readonly currency?: string;
  readonly description?: string;
}

export interface WarehouseSyncInput {
  readonly sourceSystem: 'snowflake' | 'bigquery' | 'redshift' | 'databricks';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly rows: readonly WarehouseRowInput[];
}

function normalizeWarehouseTableBatch(
  payload: WarehouseSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.rows.length === 0) {
    throw new Error(`WAREHOUSE_SCHEMA_DRIFT:EMPTY_PAYLOAD:${payload.sourceSystem}`);
  }
  const currency = (payload.currency ?? defaultCurrency).trim().toUpperCase();
  const scale = resolveCurrencyScale(currency);

  interface GroupedWarehouseEntry {
    readonly entryRef: string;
    readonly entryDate: string;
    readonly period: string;
    readonly lines: NormalizedEntryLine[];
  }

  const grouped = new Map<string, GroupedWarehouseEntry>();
  let lineCount = 0;

  for (let i = 0; i < payload.rows.length; i += 1) {
    const row = payload.rows[i]!;
    const rowLabel = `${payload.sourceSystem}.row[${i + 1}]`;

    if (
      row.entry_ref === undefined ||
      row.entry_date === undefined ||
      row.account_code === undefined ||
      row.debit === undefined ||
      row.credit === undefined ||
      row.currency === undefined
    ) {
      throw new Error(`WAREHOUSE_SCHEMA_DRIFT:MISSING_CANONICAL_COLUMN:${rowLabel}`);
    }

    const checkDecimalPlaces = (val: string, colName: string) => {
      const parts = val.split('.');
      if (parts[1] && parts[1].length > 6) {
        throw new Error(`WAREHOUSE_SCHEMA_DRIFT:EXCESSIVE_DECIMAL_PLACES:${colName}:${val}`);
      }
    };
    checkDecimalPlaces(row.debit, 'debit');
    checkDecimalPlaces(row.credit, 'credit');

    const entryRef = cleanText(row.entry_ref);
    if (entryRef.length === 0) {
      throw new Error(`WAREHOUSE_SCHEMA_DRIFT:MISSING_REF:${rowLabel}`);
    }
    const entryDate = requireValidDate(row.entry_date, rowLabel);
    const period = entryDate.slice(0, 7);
    const accountCode = normalizeCode(row.account_code);
    if (accountCode.length === 0) {
      throw new Error(`WAREHOUSE_SCHEMA_DRIFT:MISSING_ACCOUNT:${rowLabel}`);
    }

    const { debit, credit } = resolveSymmetricDebitCredit({
      debitRaw: row.debit,
      creditRaw: row.credit,
      lineLabel: rowLabel,
    });

    const normalizedLine: NormalizedEntryLine = {
      account_code: accountCode,
      description: cleanText(row.description ?? `Warehouse Line ${entryRef}`),
      debit: serialize(debit, scale),
      credit: serialize(credit, scale),
      dims: {},
    };
    lineCount += 1;

    const existing = grouped.get(entryRef);
    if (!existing) {
      grouped.set(entryRef, {
        entryRef,
        entryDate,
        period,
        lines: [normalizedLine],
      });
    } else {
      existing.lines.push(normalizedLine);
    }
  }

  const entries: NormalizedJournalEntry[] = [];
  for (const item of grouped.values()) {
    entries.push(
      buildEntryWithHash({
        sourceSystem: payload.sourceSystem,
        entryRef: item.entryRef,
        entryDate: item.entryDate,
        period: item.period,
        currency,
        lines: item.lines,
      }),
    );
  }

  return { currency, entries, lineCount };
}


function normalizeQuickBooks(
  payload: QuickBooksSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.journalEntries.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:quickbooks_online');
  }
  const batchCurrency = (
    payload.currency ??
    payload.journalEntries[0]?.CurrencyRef.value ??
    defaultCurrency
  )
    .trim()
    .toUpperCase();
  resolveCurrencyScale(batchCurrency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.journalEntries.length; i += 1) {
    const je = payload.journalEntries[i]!;
    const entryLabel = `quickbooks_online.je[${i + 1}]`;
    const entryRef = cleanText(je.DocNumber ?? je.Id);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${entryLabel}`);
    }
    const entryDate = requireValidDate(je.TxnDate, entryLabel);
    const period = cleanText(je.Period) || entryDate.slice(0, 7);
    const entryCurrency = je.CurrencyRef.value.trim().toUpperCase();
    const scale = resolveCurrencyScale(entryCurrency);

    const lines: NormalizedEntryLine[] = [];
    for (let j = 0; j < je.Line.length; j += 1) {
      const line = je.Line[j]!;
      const lineLabel = `${entryLabel}.line[${j + 1}]`;
      const accountCode = normalizeCode(line.JournalEntryLineDetail.AccountRef.value);
      if (accountCode.length === 0) {
        throw new Error(`CONNECTOR_MISSING_ACCOUNT:${lineLabel}`);
      }
      const parsedVal = parseStrictNonNullMoney(line.Amount, lineLabel);
      let debit = money('0');
      let credit = money('0');
      if (line.JournalEntryLineDetail.PostingType === 'Debit') {
        if (parsedVal.isNegative()) {
          credit = negate(parsedVal);
        } else {
          debit = parsedVal;
        }
      } else {
        if (parsedVal.isNegative()) {
          debit = negate(parsedVal);
        } else {
          credit = parsedVal;
        }
      }

      const rawDims: Record<string, string> = {};
      if (line.JournalEntryLineDetail.DepartmentRef?.name) {
        rawDims['department'] = line.JournalEntryLineDetail.DepartmentRef.name;
      }
      if (line.JournalEntryLineDetail.ClassRef?.name) {
        rawDims['class'] = line.JournalEntryLineDetail.ClassRef.name;
      }

      lines.push({
        account_code: accountCode,
        description: cleanText(line.Description ?? je.PrivateNote),
        debit: serialize(debit, scale),
        credit: serialize(credit, scale),
        dims: cleanDims(rawDims),
      });
      lineCount += 1;
    }

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'quickbooks_online',
        entryRef,
        entryDate,
        period,
        currency: entryCurrency,
        lines,
      }),
    );
  }

  return { currency: batchCurrency, entries, lineCount };
}

function normalizeXero(
  payload: XeroSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.manualJournals.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:xero');
  }
  const batchCurrency = (
    payload.currency ??
    payload.manualJournals[0]?.CurrencyCode ??
    defaultCurrency
  )
    .trim()
    .toUpperCase();
  resolveCurrencyScale(batchCurrency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.manualJournals.length; i += 1) {
    const mj = payload.manualJournals[i]!;
    const entryLabel = `xero.manualJournal[${i + 1}]`;
    const entryRef = cleanText(mj.ManualJournalID);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${entryLabel}`);
    }
    const entryDate = requireValidDate(mj.Date, entryLabel);
    const period = cleanText(mj.Period) || entryDate.slice(0, 7);
    const entryCurrency = mj.CurrencyCode.trim().toUpperCase();
    const scale = resolveCurrencyScale(entryCurrency);

    const lines: NormalizedEntryLine[] = [];
    for (let j = 0; j < mj.JournalLines.length; j += 1) {
      const line = mj.JournalLines[j]!;
      const lineLabel = `${entryLabel}.line[${j + 1}]`;
      const accountCode = normalizeCode(line.AccountCode);
      if (accountCode.length === 0) {
        throw new Error(`CONNECTOR_MISSING_ACCOUNT:${lineLabel}`);
      }
      const signedVal = parseStrictNonNullMoney(line.LineAmount, lineLabel);
      let debit = money('0');
      let credit = money('0');
      if (signedVal.isNegative()) {
        credit = negate(signedVal);
      } else {
        debit = signedVal;
      }

      const rawDims: Record<string, string> = {};
      for (const track of line.Tracking ?? []) {
        const key = track.Name.trim().toLowerCase().replace(/\s+/g, '_');
        if (key.length > 0 && track.Option.trim().length > 0) {
          rawDims[key] = track.Option.trim();
        }
      }

      lines.push({
        account_code: accountCode,
        description: cleanText(line.Description ?? mj.Narration),
        debit: serialize(debit, scale),
        credit: serialize(credit, scale),
        dims: cleanDims(rawDims),
      });
      lineCount += 1;
    }

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'xero',
        entryRef,
        entryDate,
        period,
        currency: entryCurrency,
        lines,
      }),
    );
  }

  return { currency: batchCurrency, entries, lineCount };
}

function resolveSymmetricDebitCredit(params: {
  readonly debitRaw: string | undefined;
  readonly creditRaw: string | undefined;
  readonly lineLabel: string;
}): { readonly debit: Decimal; readonly credit: Decimal } {
  const rawDebit = parseStrictMoneyOrZero(params.debitRaw, `${params.lineLabel}.debit`);
  const rawCredit = parseStrictMoneyOrZero(params.creditRaw, `${params.lineLabel}.credit`);

  let debit = money('0');
  let credit = money('0');
  if (rawDebit.isNegative()) {
    credit = add(credit, negate(rawDebit));
  } else {
    debit = add(debit, rawDebit);
  }
  if (rawCredit.isNegative()) {
    debit = add(debit, negate(rawCredit));
  } else {
    credit = add(credit, rawCredit);
  }
  return { debit, credit };
}

function normalizeNetSuite(
  payload: NetSuiteSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.journalEntries.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:netsuite');
  }
  const batchCurrency = (
    payload.currency ??
    payload.journalEntries[0]?.currency ??
    defaultCurrency
  )
    .trim()
    .toUpperCase();
  resolveCurrencyScale(batchCurrency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.journalEntries.length; i += 1) {
    const je = payload.journalEntries[i]!;
    const entryLabel = `netsuite.je[${i + 1}]`;
    const entryRef = cleanText(je.tranId ?? je.internalId);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${entryLabel}`);
    }
    const entryDate = requireValidDate(je.tranDate, entryLabel);
    const period = cleanText(je.postingPeriod) || entryDate.slice(0, 7);
    const entryCurrency = je.currency.trim().toUpperCase();
    const scale = resolveCurrencyScale(entryCurrency);

    const lines: NormalizedEntryLine[] = [];
    for (let j = 0; j < je.lineList.line.length; j += 1) {
      const line = je.lineList.line[j]!;
      const lineLabel = `${entryLabel}.line[${j + 1}]`;
      const rawAccount = line.account.accountCode ?? line.account.refName ?? '';
      const accountCode = normalizeCode(rawAccount);
      if (accountCode.length === 0) {
        throw new Error(`CONNECTOR_MISSING_ACCOUNT:${lineLabel}`);
      }

      const { debit, credit } = resolveSymmetricDebitCredit({
        debitRaw: line.debit,
        creditRaw: line.credit,
        lineLabel,
      });

      const rawDims: Record<string, string> = {};
      const subsidiary = cleanText(line.subsidiary ?? je.subsidiary);
      if (subsidiary.length > 0) rawDims['subsidiary'] = subsidiary;
      if (cleanText(line.department).length > 0) rawDims['department'] = cleanText(line.department);
      if (cleanText(line.class).length > 0) rawDims['class'] = cleanText(line.class);
      if (cleanText(line.location).length > 0) rawDims['location'] = cleanText(line.location);

      lines.push({
        account_code: accountCode,
        description: cleanText(line.memo ?? je.memo),
        debit: serialize(debit, scale),
        credit: serialize(credit, scale),
        dims: cleanDims(rawDims),
      });
      lineCount += 1;
    }

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'netsuite',
        entryRef,
        entryDate,
        period,
        currency: entryCurrency,
        lines,
      }),
    );
  }

  return { currency: batchCurrency, entries, lineCount };
}

function normalizeDynamics365(
  payload: Dynamics365SyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.journals.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:dynamics_365');
  }
  const batchCurrency = (
    payload.currency ??
    payload.journals[0]?.currencyCode ??
    defaultCurrency
  )
    .trim()
    .toUpperCase();
  resolveCurrencyScale(batchCurrency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.journals.length; i += 1) {
    const je = payload.journals[i]!;
    const entryLabel = `dynamics_365.journal[${i + 1}]`;
    const entryRef = cleanText(je.journalNumber ?? je.journalBatchNumber);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${entryLabel}`);
    }
    const entryDate = requireValidDate(je.transDate, entryLabel);
    const period = cleanText(je.period) || entryDate.slice(0, 7);
    const entryCurrency = je.currencyCode.trim().toUpperCase();
    const scale = resolveCurrencyScale(entryCurrency);

    const lines: NormalizedEntryLine[] = [];
    for (let j = 0; j < je.lines.length; j += 1) {
      const line = je.lines[j]!;
      const lineLabel = `${entryLabel}.line[${j + 1}]`;
      const accountCode = normalizeCode(line.mainAccount);
      if (accountCode.length === 0) {
        throw new Error(`CONNECTOR_MISSING_ACCOUNT:${lineLabel}`);
      }

      const { debit, credit } = resolveSymmetricDebitCredit({
        debitRaw: line.amountCurDebit,
        creditRaw: line.amountCurCredit,
        lineLabel,
      });

      const rawDims: Record<string, string> = { ...(line.dimensions ?? {}) };
      const legalEntity = cleanText(line.legalEntity);
      if (legalEntity.length > 0) rawDims['legal_entity'] = legalEntity;

      lines.push({
        account_code: accountCode,
        description: cleanText(line.text ?? je.description),
        debit: serialize(debit, scale),
        credit: serialize(credit, scale),
        dims: cleanDims(rawDims),
      });
      lineCount += 1;
    }

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'dynamics_365',
        entryRef,
        entryDate,
        period,
        currency: entryCurrency,
        lines,
      }),
    );
  }

  return { currency: batchCurrency, entries, lineCount };
}

/**
 * Pure adapter dispatcher normalizing Google Sheets, QuickBooks Online, Xero, NetSuite,
 * or Dynamics 365 payloads into ONE canonical CON1 batch shape with exact decimal strings and SHA-256 hashes.
 */
export function normalizeConnectorPayload(params: {
  readonly payload: ConnectorSyncInput;
  readonly baseCurrency: string;
}): NormalizedConnectorBatch {
  const defaultCurrency = params.baseCurrency.trim().toUpperCase();
  resolveCurrencyScale(defaultCurrency);

  try {
    const normalized =
      params.payload.sourceSystem === 'google_sheets'
        ? normalizeGoogleSheets(params.payload, defaultCurrency)
        : params.payload.sourceSystem === 'quickbooks_online'
          ? normalizeQuickBooks(params.payload, defaultCurrency)
          : params.payload.sourceSystem === 'xero'
            ? normalizeXero(params.payload, defaultCurrency)
            : params.payload.sourceSystem === 'netsuite'
              ? normalizeNetSuite(params.payload, defaultCurrency)
              : params.payload.sourceSystem === 'dynamics_365'
                ? normalizeDynamics365(params.payload, defaultCurrency)
                : params.payload.sourceSystem === 'hris_workday'
                  ? normalizeHrisWorkday(params.payload, defaultCurrency)
                  : params.payload.sourceSystem === 'crm_salesforce'
                    ? normalizeCrmSalesforce(params.payload, defaultCurrency)
                    : params.payload.sourceSystem === 'billing_stripe'
                      ? normalizeBillingStripe(params.payload, defaultCurrency)
                      : params.payload.sourceSystem === 'bank_plaid'
                        ? normalizeBankPlaid(params.payload, defaultCurrency)
                        : params.payload.sourceSystem === 'sap_s4hana'
                          ? normalizeSapS4Hana(params.payload, defaultCurrency)
                          : params.payload.sourceSystem === 'oracle_fusion'
                            ? normalizeOracleFusion(params.payload, defaultCurrency)
                            : normalizeWarehouseTableBatch(params.payload as WarehouseSyncInput, defaultCurrency);

    const scale = resolveCurrencyScale(normalized.currency);
    const allDebitVals: Decimal[] = [];
    const allCreditVals: Decimal[] = [];

    for (const entry of normalized.entries) {
      for (const line of entry.lines) {
        allDebitVals.push(money(line.debit));
        allCreditVals.push(money(line.credit));
      }
    }

    const totalDebitsDec = sum(allDebitVals);
    const totalCreditsDec = sum(allCreditVals);

    const batchHash = sha256Hex(
      canonicalJson({
        sourceSystem: params.payload.sourceSystem,
        currency: normalized.currency,
        entries: normalized.entries,
      }),
    );

    return {
      sourceSystem: params.payload.sourceSystem,
      currency: normalized.currency,
      expectedRowCount:
        params.payload.expectedRowCount === undefined ? null : params.payload.expectedRowCount,
      entries: normalized.entries,
      lineCount: normalized.lineCount,
      totalDebits: serialize(totalDebitsDec, scale),
      totalCredits: serialize(totalCreditsDec, scale),
      batchHash,
    };
  } catch (err: unknown) {
    if (err instanceof Error) {
      if (err.message.startsWith('CONNECTOR_SCHEMA_DRIFT:')) {
        throw err;
      }
      throw new Error(`CONNECTOR_SCHEMA_DRIFT:${err.message}`);
    }
    throw new Error(`CONNECTOR_SCHEMA_DRIFT:${String(err)}`);
  }
}

/**
 * CON3 Reconciliation Gate (§11.1):
 * Verifies currency agreement, declared source row count, single-sided line discipline,
 * per-entry double-entry balance, and overall batch balance. Any mismatch produces
 * 'mismatch_quarantined' with deterministic reasons so zero postings hit the GL.
 */
export function reconcileNormalizedBatch(params: {
  readonly batch: NormalizedConnectorBatch;
  readonly expectedCurrency: string;
}): ReconciliationResult {
  const expectedCurr = params.expectedCurrency.trim().toUpperCase();
  const scale = resolveCurrencyScale(expectedCurr);
  const reasons: string[] = [];

  if (params.batch.expectedRowCount !== null && params.batch.expectedRowCount !== params.batch.lineCount) {
    reasons.push(
      `ROW_COUNT_MISMATCH:expected=${params.batch.expectedRowCount}:got=${params.batch.lineCount}`,
    );
  }

  if (params.batch.currency !== expectedCurr) {
    reasons.push(`CURRENCY_MISMATCH:expected=${expectedCurr}:got=${params.batch.currency}`);
  }

  for (const entry of params.batch.entries) {
    if (entry.currency !== expectedCurr) {
      reasons.push(
        `CURRENCY_MISMATCH:ref=${entry.entry_ref}:expected=${expectedCurr}:got=${entry.currency}`,
      );
    }

    const entryDebits: Decimal[] = [];
    const entryCredits: Decimal[] = [];

    for (const line of entry.lines) {
      const d = money(line.debit);
      const c = money(line.credit);
      if (d.isZero() === c.isZero()) {
        reasons.push(`INVALID_DEBIT_CREDIT_SIDES:ref=${entry.entry_ref}:account=${line.account_code}`);
      }
      entryDebits.push(d);
      entryCredits.push(c);
    }

    const entryDebitSum = sum(entryDebits);
    const entryCreditSum = sum(entryCredits);
    if (compare(entryDebitSum, entryCreditSum) !== 0) {
      reasons.push(
        `RECONCILIATION_IMBALANCE:ref=${entry.entry_ref}:debit=${serialize(entryDebitSum, scale)}:credit=${serialize(entryCreditSum, scale)}`,
      );
    }
  }

  const batchDebits = money(params.batch.totalDebits);
  const batchCredits = money(params.batch.totalCredits);
  if (compare(batchDebits, batchCredits) !== 0 && reasons.every((r) => !r.startsWith('RECONCILIATION_IMBALANCE'))) {
    reasons.push(
      `RECONCILIATION_IMBALANCE:batch:debit=${params.batch.totalDebits}:credit=${params.batch.totalCredits}`,
    );
  }

  const status = reasons.length === 0 ? 'matched' : 'mismatch_quarantined';
  return {
    status,
    reasons,
    reasonSummary: reasons.length === 0 ? null : reasons.join('; '),
    totalDebits: params.batch.totalDebits,
    totalCredits: params.batch.totalCredits,
    lineCount: params.batch.lineCount,
  };
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * CON1 Pipeline Projection (§11.1):
 * Projects canonical NormalizedJournalEntry rows into RFC-4180 CSV consumed by the ONE
 * existing `commitImport` GL ingestion pipeline (leading-zero codes and decimals preserved verbatim).
 */
export function normalizedEntriesToImportCsv(
  entries: readonly NormalizedJournalEntry[],
): string {
  const lines: string[] = ['entry_ref,date,account_code,description,debit,credit'];
  for (const entry of entries) {
    for (const line of entry.lines) {
      lines.push(
        [
          escapeCsvCell(entry.entry_ref),
          escapeCsvCell(entry.entry_date),
          escapeCsvCell(line.account_code),
          escapeCsvCell(line.description),
          escapeCsvCell(line.debit),
          escapeCsvCell(line.credit),
        ].join(','),
      );
    }
  }
  return lines.join('\n');
}

export interface HrisWorkdayRowInput {
  readonly entryRef: string;
  readonly date: string;
  readonly department: string;
  readonly accountCode: string;
  readonly debit: string;
  readonly credit: string;
  readonly description?: string;
  readonly currency?: string;
}

export interface HrisWorkdaySyncInput {
  readonly sourceSystem: 'hris_workday';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly payrollEntries: readonly HrisWorkdayRowInput[];
}

export interface CrmSalesforceRowInput {
  readonly entryRef: string;
  readonly date: string;
  readonly statementLineKey: string;
  readonly accountCode: string;
  readonly debit: string;
  readonly credit: string;
  readonly description?: string;
  readonly currency?: string;
}

export interface CrmSalesforceSyncInput {
  readonly sourceSystem: 'crm_salesforce';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly opportunities: readonly CrmSalesforceRowInput[];
}

export interface BillingStripeRowInput {
  readonly entryRef: string;
  readonly date: string;
  readonly accountCode: string;
  readonly debit: string;
  readonly credit: string;
  readonly description?: string;
  readonly currency?: string;
}

export interface BillingStripeSyncInput {
  readonly sourceSystem: 'billing_stripe';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly invoices: readonly BillingStripeRowInput[];
}

export interface BankPlaidRowInput {
  readonly entryRef: string;
  readonly date: string;
  readonly accountCode: string;
  readonly debit: string;
  readonly credit: string;
  readonly description?: string;
  readonly currency?: string;
}

export interface BankPlaidSyncInput {
  readonly sourceSystem: 'bank_plaid';
  readonly currency?: string;
  readonly expectedRowCount?: number;
  readonly transactions: readonly BankPlaidRowInput[];
}

function normalizeHrisWorkday(
  payload: HrisWorkdaySyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.payrollEntries.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:hris_workday');
  }
  const currency = (payload.currency ?? defaultCurrency).trim().toUpperCase();
  const scale = resolveCurrencyScale(currency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.payrollEntries.length; i += 1) {
    const row = payload.payrollEntries[i]!;
    const rowLabel = `hris_workday.payrollEntry[${i + 1}]`;
    const entryRef = cleanText(row.entryRef);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${rowLabel}`);
    }
    const entryDate = requireValidDate(row.date, rowLabel);
    const period = entryDate.slice(0, 7);
    const accountCode = normalizeCode(row.accountCode || '6000');
    if (accountCode.length === 0) {
      throw new Error(`CONNECTOR_MISSING_ACCOUNT:${rowLabel}`);
    }

    const { debit, credit } = resolveSymmetricDebitCredit({
      debitRaw: row.debit,
      creditRaw: row.credit,
      lineLabel: rowLabel,
    });
    const hasDebit = !debit.isZero();
    const hasCredit = !credit.isZero();
    if (hasDebit && hasCredit && compare(debit, credit) !== 0) {
      throw new Error(`CONNECTOR_SCHEMA_DRIFT:RECONCILIATION_IMBALANCE:debit=${row.debit}:credit=${row.credit}`);
    }
    const amt = hasCredit ? credit : debit;

    const zeroStr = serialize(money('0'), scale);
    const lines: NormalizedEntryLine[] = [
      {
        account_code: accountCode,
        description: cleanText(row.description ?? `Payroll ${row.department}`),
        debit: serialize(debit, scale),
        credit: zeroStr,
        dims: cleanDims({ department: row.department }),
      },
      {
        account_code: '2000',
        description: cleanText(row.description ?? `Payroll Clearing`),
        debit: zeroStr,
        credit: serialize(debit, scale),
        dims: cleanDims({ department: row.department }),
      },
    ];
    lineCount += 2;

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'hris_workday',
        entryRef,
        entryDate,
        period,
        currency,
        lines,
      }),
    );
  }

  return { currency, entries, lineCount };
}

function normalizeCrmSalesforce(
  payload: CrmSalesforceSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.opportunities.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:crm_salesforce');
  }
  const currency = (payload.currency ?? defaultCurrency).trim().toUpperCase();
  const scale = resolveCurrencyScale(currency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.opportunities.length; i += 1) {
    const opp = payload.opportunities[i]!;
    const oppLabel = `crm_salesforce.opportunity[${i + 1}]`;
    const entryRef = cleanText(opp.entryRef);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${oppLabel}`);
    }
    const entryDate = requireValidDate(opp.date, oppLabel);
    const period = entryDate.slice(0, 7);
    const accountCode = normalizeCode(opp.accountCode || '4000');
    if (accountCode.length === 0) {
      throw new Error(`CONNECTOR_MISSING_ACCOUNT:${oppLabel}`);
    }

    const { debit, credit } = resolveSymmetricDebitCredit({
      debitRaw: opp.debit,
      creditRaw: opp.credit,
      lineLabel: oppLabel,
    });
    const hasDebit = !debit.isZero();
    const hasCredit = !credit.isZero();
    if (hasDebit && hasCredit && compare(debit, credit) !== 0) {
      throw new Error(`CONNECTOR_SCHEMA_DRIFT:RECONCILIATION_IMBALANCE:debit=${opp.debit}:credit=${opp.credit}`);
    }

    const amt = credit.isZero() ? debit : credit;
    const zeroStr = serialize(money('0'), scale);
    const lines: NormalizedEntryLine[] = [
      {
        account_code: '1200',
        description: cleanText(opp.description ?? `Opportunity AR ${opp.entryRef}`),
        debit: serialize(amt, scale),
        credit: zeroStr,
        dims: cleanDims({ statementLineKey: opp.statementLineKey }),
      },
      {
        account_code: accountCode,
        description: cleanText(opp.description ?? `Opportunity Revenue ${opp.entryRef}`),
        debit: zeroStr,
        credit: serialize(amt, scale),
        dims: cleanDims({ statementLineKey: opp.statementLineKey }),
      },
    ];
    lineCount += 2;

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'crm_salesforce',
        entryRef,
        entryDate,
        period,
        currency,
        lines,
      }),
    );
  }

  return { currency, entries, lineCount };
}

function normalizeBillingStripe(
  payload: BillingStripeSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.invoices.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:billing_stripe');
  }
  const currency = (payload.currency ?? defaultCurrency).trim().toUpperCase();
  const scale = resolveCurrencyScale(currency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.invoices.length; i += 1) {
    const inv = payload.invoices[i]!;
    const invLabel = `billing_stripe.invoice[${i + 1}]`;
    const entryRef = cleanText(inv.entryRef);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${invLabel}`);
    }
    const entryDate = requireValidDate(inv.date, invLabel);
    const period = entryDate.slice(0, 7);
    const accountCode = normalizeCode(inv.accountCode || '4100');
    if (accountCode.length === 0) {
      throw new Error(`CONNECTOR_MISSING_ACCOUNT:${invLabel}`);
    }

    const { debit, credit } = resolveSymmetricDebitCredit({
      debitRaw: inv.debit,
      creditRaw: inv.credit,
      lineLabel: invLabel,
    });
    const hasDebit = !debit.isZero();
    const hasCredit = !credit.isZero();
    if (hasDebit && hasCredit && compare(debit, credit) !== 0) {
      throw new Error(`CONNECTOR_SCHEMA_DRIFT:RECONCILIATION_IMBALANCE:debit=${inv.debit}:credit=${inv.credit}`);
    }

    const amt = credit.isZero() ? debit : credit;
    const zeroStr = serialize(money('0'), scale);
    const lines: NormalizedEntryLine[] = [
      {
        account_code: '1100',
        description: cleanText(inv.description ?? `Stripe Cash ${inv.entryRef}`),
        debit: serialize(amt, scale),
        credit: zeroStr,
        dims: cleanDims({ channel: 'stripe' }),
      },
      {
        account_code: accountCode,
        description: cleanText(inv.description ?? `Stripe Invoice ${inv.entryRef}`),
        debit: zeroStr,
        credit: serialize(amt, scale),
        dims: cleanDims({ channel: 'stripe' }),
      },
    ];
    lineCount += 2;

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'billing_stripe',
        entryRef,
        entryDate,
        period,
        currency,
        lines,
      }),
    );
  }

  return { currency, entries, lineCount };
}

function normalizeBankPlaid(
  payload: BankPlaidSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.transactions.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:bank_plaid');
  }
  const currency = (payload.currency ?? defaultCurrency).trim().toUpperCase();
  const scale = resolveCurrencyScale(currency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.transactions.length; i += 1) {
    const txn = payload.transactions[i]!;
    const txnLabel = `bank_plaid.transaction[${i + 1}]`;
    const entryRef = cleanText(txn.entryRef);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${txnLabel}`);
    }
    const entryDate = requireValidDate(txn.date, txnLabel);
    const period = entryDate.slice(0, 7);
    const accountCode = normalizeCode(txn.accountCode || '1100');
    if (accountCode.length === 0) {
      throw new Error(`CONNECTOR_MISSING_ACCOUNT:${txnLabel}`);
    }

    const { debit, credit } = resolveSymmetricDebitCredit({
      debitRaw: txn.debit,
      creditRaw: txn.credit,
      lineLabel: txnLabel,
    });
    const hasDebit = !debit.isZero();
    const hasCredit = !credit.isZero();
    if (hasDebit && hasCredit && compare(debit, credit) !== 0) {
      throw new Error(`CONNECTOR_SCHEMA_DRIFT:RECONCILIATION_IMBALANCE:debit=${txn.debit}:credit=${txn.credit}`);
    }

    const amt = credit.isZero() ? debit : credit;
    const zeroStr = serialize(money('0'), scale);
    const lines: NormalizedEntryLine[] = [
      {
        account_code: accountCode,
        description: cleanText(txn.description ?? `Bank Txn ${txn.entryRef}`),
        debit: serialize(amt, scale),
        credit: zeroStr,
        dims: cleanDims({ channel: 'plaid' }),
      },
      {
        account_code: '2000',
        description: cleanText(txn.description ?? `Bank Clearing ${txn.entryRef}`),
        debit: zeroStr,
        credit: serialize(amt, scale),
        dims: cleanDims({ channel: 'plaid' }),
      },
    ];
    lineCount += 2;

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'bank_plaid',
        entryRef,
        entryDate,
        period,
        currency,
        lines,
      }),
    );
  }

  return { currency, entries, lineCount };
}

export interface SapS4HanaRowInput {
  readonly entryRef: string;
  readonly entryDate: string;
  readonly accountCode: string;
  readonly costCenter?: string;
  readonly debit?: string;
  readonly credit?: string;
  readonly description?: string;
}

export interface SapS4HanaSyncInput {
  readonly sourceSystem: 'sap_s4hana';
  readonly currency?: string;
  readonly companyCode?: string;
  readonly expectedRowCount?: number;
  readonly entries: readonly SapS4HanaRowInput[];
}

export interface OracleFusionRowInput {
  readonly entryRef: string;
  readonly entryDate: string;
  readonly accountCode: string;
  readonly debit?: string;
  readonly credit?: string;
  readonly description?: string;
}

export interface OracleFusionSyncInput {
  readonly sourceSystem: 'oracle_fusion';
  readonly currency?: string;
  readonly ledgerName?: string;
  readonly expectedRowCount?: number;
  readonly entries: readonly OracleFusionRowInput[];
}

function normalizeSapS4Hana(
  payload: SapS4HanaSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.entries.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:sap_s4hana');
  }
  const currency = (payload.currency ?? defaultCurrency).trim().toUpperCase();
  const scale = resolveCurrencyScale(currency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.entries.length; i += 1) {
    const row = payload.entries[i]!;
    const rowLabel = `sap_s4hana.entry[${i + 1}]`;
    const entryRef = cleanText(row.entryRef);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${rowLabel}`);
    }
    const entryDate = requireValidDate(row.entryDate, rowLabel);
    const period = entryDate.slice(0, 7);
    const accountCode = normalizeCode(row.accountCode);
    if (accountCode.length === 0) {
      throw new Error(`CONNECTOR_MISSING_ACCOUNT:${rowLabel}`);
    }

    const { debit, credit } = resolveSymmetricDebitCredit({
      debitRaw: row.debit,
      creditRaw: row.credit,
      lineLabel: rowLabel,
    });
    const hasDebit = !debit.isZero();
    const hasCredit = !credit.isZero();
    if (hasDebit && hasCredit && compare(debit, credit) !== 0) {
      throw new Error(`CONNECTOR_SCHEMA_DRIFT:RECONCILIATION_IMBALANCE:debit=${row.debit}:credit=${row.credit}`);
    }
    const zeroStr = serialize(money('0'), scale);
    const lines: NormalizedEntryLine[] = [
      {
        account_code: accountCode,
        description: cleanText(row.description ?? `SAP Entry ${entryRef}`),
        debit: serialize(debit, scale),
        credit: zeroStr,
        dims: cleanDims(row.costCenter ? { costCenter: row.costCenter } : {}),
      },
      {
        account_code: '2000',
        description: cleanText(row.description ?? `SAP Clearing ${entryRef}`),
        debit: zeroStr,
        credit: serialize(credit, scale),
        dims: cleanDims(row.costCenter ? { costCenter: row.costCenter } : {}),
      },
    ];
    lineCount += 2;

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'sap_s4hana',
        entryRef,
        entryDate,
        period,
        currency,
        lines,
      }),
    );
  }

  return { currency, entries, lineCount };
}

function normalizeOracleFusion(
  payload: OracleFusionSyncInput,
  defaultCurrency: string,
): {
  readonly currency: string;
  readonly entries: readonly NormalizedJournalEntry[];
  readonly lineCount: number;
} {
  if (payload.entries.length === 0) {
    throw new Error('CONNECTOR_EMPTY_PAYLOAD:oracle_fusion');
  }
  const currency = (payload.currency ?? defaultCurrency).trim().toUpperCase();
  const scale = resolveCurrencyScale(currency);

  const entries: NormalizedJournalEntry[] = [];
  let lineCount = 0;

  for (let i = 0; i < payload.entries.length; i += 1) {
    const row = payload.entries[i]!;
    const rowLabel = `oracle_fusion.entry[${i + 1}]`;
    const entryRef = cleanText(row.entryRef);
    if (entryRef.length === 0) {
      throw new Error(`CONNECTOR_MISSING_REF:${rowLabel}`);
    }
    const entryDate = requireValidDate(row.entryDate, rowLabel);
    const period = entryDate.slice(0, 7);
    const accountCode = normalizeCode(row.accountCode);
    if (accountCode.length === 0) {
      throw new Error(`CONNECTOR_MISSING_ACCOUNT:${rowLabel}`);
    }

    const { debit, credit } = resolveSymmetricDebitCredit({
      debitRaw: row.debit,
      creditRaw: row.credit,
      lineLabel: rowLabel,
    });
    const hasDebit = !debit.isZero();
    const hasCredit = !credit.isZero();
    if (hasDebit && hasCredit && compare(debit, credit) !== 0) {
      throw new Error(`CONNECTOR_SCHEMA_DRIFT:RECONCILIATION_IMBALANCE:debit=${row.debit}:credit=${row.credit}`);
    }
    const zeroStr = serialize(money('0'), scale);
    const lines: NormalizedEntryLine[] = [
      {
        account_code: accountCode,
        description: cleanText(row.description ?? `Oracle Entry ${entryRef}`),
        debit: serialize(debit, scale),
        credit: zeroStr,
        dims: {},
      },
      {
        account_code: '2000',
        description: cleanText(row.description ?? `Oracle Clearing ${entryRef}`),
        debit: zeroStr,
        credit: serialize(credit, scale),
        dims: {},
      },
    ];
    lineCount += 2;

    entries.push(
      buildEntryWithHash({
        sourceSystem: 'oracle_fusion',
        entryRef,
        entryDate,
        period,
        currency,
        lines,
      }),
    );
  }

  return { currency, entries, lineCount };
}
