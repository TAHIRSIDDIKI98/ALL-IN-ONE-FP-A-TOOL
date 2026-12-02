import { z } from 'zod';

const DecimalStringSchema = z
  .string()
  .trim()
  .regex(/^[+-]?\d+(?:\.\d{1,6})?$/, 'Expected canonical decimal string with up to 6 decimals');

const NonEmptyTextSchema = z.string().trim().min(1);

export const SpreadsheetSourceSchema = z.enum(['excel', 'sheets']);
export type SpreadsheetSource = z.infer<typeof SpreadsheetSourceSchema>;

export const PeriodLockStatusSchema = z.enum(['open', 'soft_closed', 'hard_closed']);
export type SpreadsheetPeriodLockStatus = z.infer<typeof PeriodLockStatusSchema>;

export const SpreadsheetCellRowSchema = z.object({
  canonicalKey: NonEmptyTextSchema,
  accountCode: NonEmptyTextSchema,
  accountName: NonEmptyTextSchema,
  statementLineKey: NonEmptyTextSchema,
  periodCode: NonEmptyTextSchema,
  periodLockStatus: PeriodLockStatusSchema,
  amount: DecimalStringSchema.nullable(),
  readOnly: z.boolean(),
});
export type SpreadsheetCellRow = z.infer<typeof SpreadsheetCellRowSchema>;

export const SpreadsheetPullResponseSchema = z.object({
  companyId: z.string().uuid(),
  source: SpreadsheetSourceSchema,
  fiscalYear: z.number().int(),
  baseCurrency: z.string().length(3),
  currencyScale: z.union([z.literal(0), z.literal(2), z.literal(3)]),
  scenarioId: z.string().uuid().nullable(),
  scenarioName: z.string().nullable(),
  scenarioKind: z.enum(['actual', 'budget', 'forecast']).nullable(),
  scenarioStatus: z.enum(['draft', 'approved', 'locked']).nullable(),
  planVersionId: z.string().uuid().nullable(),
  versionNo: z.number().int().positive().nullable(),
  lockedAt: z.string().nullable(),
  isEditable: z.boolean(),
  availableScenarios: z.array(NonEmptyTextSchema),
  periods: z.array(NonEmptyTextSchema),
  cells: z.array(SpreadsheetCellRowSchema),
});
export type SpreadsheetPullResponse = z.infer<typeof SpreadsheetPullResponseSchema>;

export const SpreadsheetCellEditSchema = z.object({
  accountCode: NonEmptyTextSchema,
  periodCode: NonEmptyTextSchema,
  amount: DecimalStringSchema,
});
export type SpreadsheetCellEdit = z.infer<typeof SpreadsheetCellEditSchema>;

export const SpreadsheetPushRequestSchema = z.object({
  fiscalYear: z.number().int().min(1900).max(2200),
  scenarioName: NonEmptyTextSchema,
  expectedVersion: z.number().int().positive(),
  edits: z.array(SpreadsheetCellEditSchema).min(1).max(2000),
});
export type SpreadsheetPushRequest = z.infer<typeof SpreadsheetPushRequestSchema>;

export const SpreadsheetUpdatedCellSchema = z.object({
  canonicalKey: NonEmptyTextSchema,
  accountCode: NonEmptyTextSchema,
  periodCode: NonEmptyTextSchema,
  previousAmount: DecimalStringSchema.nullable(),
  newAmount: DecimalStringSchema,
});
export type SpreadsheetUpdatedCell = z.infer<typeof SpreadsheetUpdatedCellSchema>;

export const SpreadsheetPushResponseSchema = z.object({
  companyId: z.string().uuid(),
  source: SpreadsheetSourceSchema,
  fiscalYear: z.number().int(),
  scenarioId: z.string().uuid(),
  scenarioName: NonEmptyTextSchema,
  previousVersionNo: z.number().int().positive(),
  planVersionId: z.string().uuid(),
  versionNo: z.number().int().positive(),
  appliedCount: z.number().int().positive(),
  updatedCells: z.array(SpreadsheetUpdatedCellSchema),
  auditEntryId: z.string().uuid(),
  idempotencyKey: NonEmptyTextSchema,
});
export type SpreadsheetPushResponse = z.infer<typeof SpreadsheetPushResponseSchema>;

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeJsString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Pure Office.js Add-in XML manifest builder (WI-0057B).
 * Points Microsoft Excel's taskpane strictly at the authenticated OneFP&A web app and REST API.
 * Contains zero calculation logic — all numbers originate from server Decimal strings.
 */
export function buildExcelOfficeManifestXml(options: {
  readonly originUrl: string;
  readonly companyId?: string | null;
}): string {
  const cleanOrigin = options.originUrl.trim().replace(/\/+$/, '') || 'https://app.onefpa.example';
  const taskpaneUrl = options.companyId
    ? `${cleanOrigin}/model-grid?tab=planning&bridge=excel&companyId=${encodeURIComponent(options.companyId)}`
    : `${cleanOrigin}/model-grid?tab=planning&bridge=excel`;

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<OfficeApp xmlns="http://schemas.microsoft.com/office/appforoffice/1.1"',
    '  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    '  xmlns:bt="http://schemas.microsoft.com/office/officeappbasictypes/1.0"',
    '  xmlns:ov="http://schemas.microsoft.com/office/taskpaneappversionoverrides"',
    '  xsi:type="TaskPaneApp">',
    '  <Id>8d42d5a4-39e2-4f2d-9f40-7b25f14f0057</Id>',
    '  <Version>1.0.0.0</Version>',
    '  <ProviderName>OneFP&amp;A</ProviderName>',
    '  <DefaultLocale>en-US</DefaultLocale>',
    '  <DisplayName DefaultValue="OneFP&amp;A Excel Add-in" />',
    '  <Description DefaultValue="Two-way Excel workbook bridge for OneFP&amp;A server-authoritative plans (WI-0057B)." />',
    `  <SupportUrl DefaultValue="${escapeXml(`${cleanOrigin}/model-grid?tab=planning`)}" />`,
    '  <AppDomains>',
    `    <AppDomain>${escapeXml(cleanOrigin)}</AppDomain>`,
    '  </AppDomains>',
    '  <Hosts>',
    '    <Host Name="Workbook" />',
    '  </Hosts>',
    '  <DefaultSettings>',
    `    <SourceLocation DefaultValue="${escapeXml(taskpaneUrl)}" />`,
    '  </DefaultSettings>',
    '  <Permissions>ReadWriteDocument</Permissions>',
    '</OfficeApp>',
    '',
  ].join('\n');
}

/**
 * Pure Google Apps Script (`Code.gs`) adapter generator (WI-0058B).
 * Performs zero local floating-point math; delegates all plan version locking, period lock checks,
 * Idempotency-Key deduplication, and Decimal storage to `/api/companies/:companyId/spreadsheets/sheets/*`.
 */
export function buildGoogleAppsScriptAdapter(options: {
  readonly apiBaseUrl: string;
  readonly companyId: string;
  readonly scenarioName: string;
  readonly fiscalYear: number;
}): string {
  const cleanBase = options.apiBaseUrl.trim().replace(/\/+$/, '') || 'https://app.onefpa.example';
  const companyEsc = escapeJsString(options.companyId);
  const scenarioEsc = escapeJsString(options.scenarioName);
  const yearNum = Math.trunc(options.fiscalYear);

  return [
    '// OneFP&A Two-Way Google Sheets Add-on Adapter (WI-0058B)',
    '// Zero client arithmetic: canonical (accountCode::periodCode) Decimal strings only.',
    `var ONEFPA_API_BASE = '${escapeJsString(cleanBase)}';`,
    `var ONEFPA_COMPANY_ID = '${companyEsc}';`,
    `var ONEFPA_SCENARIO_NAME = '${scenarioEsc}';`,
    `var ONEFPA_FISCAL_YEAR = ${String(yearNum)};`,
    '',
    'function pullOneFpaPlan(bearerToken) {',
    "  var url = ONEFPA_API_BASE + '/api/companies/' + encodeURIComponent(ONEFPA_COMPANY_ID) +",
    "    '/spreadsheets/sheets/pull?year=' + ONEFPA_FISCAL_YEAR + '&scenario=' + encodeURIComponent(ONEFPA_SCENARIO_NAME);",
    '  var res = UrlFetchApp.fetch(url, {',
    "    method: 'get',",
    "    headers: { 'Authorization': 'Bearer ' + bearerToken, 'Accept': 'application/json' },",
    '    muteHttpExceptions: true',
    '  });',
    '  var payload = JSON.parse(res.getContentText());',
    '  if (res.getResponseCode() >= 400) {',
    "    throw new Error((payload.error && payload.error.code ? payload.error.code : 'HTTP_' + res.getResponseCode()) + ': ' + (payload.error && payload.error.userMessage ? payload.error.userMessage : 'Pull failed'));",
    '  }',
    '  return payload;',
    '}',
    '',
    'function pushOneFpaEdits(bearerToken, expectedVersion, edits, idempotencyKey) {',
    "  var key = idempotencyKey || ('gs-' + Utilities.getUuid());",
    "  var url = ONEFPA_API_BASE + '/api/companies/' + encodeURIComponent(ONEFPA_COMPANY_ID) + '/spreadsheets/sheets/push';",
    '  var res = UrlFetchApp.fetch(url, {',
    "    method: 'post',",
    "    contentType: 'application/json',",
    '    headers: {',
    "      'Authorization': 'Bearer ' + bearerToken,",
    "      'Idempotency-Key': key,",
    "      'Accept': 'application/json'",
    '    },',
    '    payload: JSON.stringify({',
    '      fiscalYear: ONEFPA_FISCAL_YEAR,',
    '      scenarioName: ONEFPA_SCENARIO_NAME,',
    '      expectedVersion: expectedVersion,',
    '      edits: edits',
    '    }),',
    '    muteHttpExceptions: true',
    '  });',
    '  var payload = JSON.parse(res.getContentText());',
    '  if (res.getResponseCode() === 409) {',
    "    throw new Error((payload.error && payload.error.code ? payload.error.code : 'CONFLICT') + ': reload latest version before pushing.');",
    '  }',
    '  if (res.getResponseCode() >= 400) {',
    "    throw new Error((payload.error && payload.error.code ? payload.error.code : 'HTTP_' + res.getResponseCode()) + ': ' + (payload.error && payload.error.userMessage ? payload.error.userMessage : 'Push failed'));",
    '  }',
    '  return payload;',
    '}',
    '',
  ].join('\n');
}
