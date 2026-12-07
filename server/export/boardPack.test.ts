import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { BvaReportSchema } from '../../shared/bva.js';
import {
  BoardPackExportFormatSchema,
  BoardPackReportSchema,
  NOT_PLANNED,
  type BoardPackReport,
} from '../../shared/boardPack.js';
import { attachApprovedCommentariesToRows, buildFormulaBoardPackSheetData, renderBoardPack } from './boardPack.js';
import { getApprovedCommentaries, type NarrativeCommentaryRow } from '../db/repositories/ai.js';
import * as fsSync from 'node:fs';
import * as pathModule from 'node:path';

const desktopOracle = JSON.parse(
  fsSync.readFileSync(
    pathModule.resolve(process.cwd(), 'fixtures/oracles/desktop/desktop_parity_oracle.json'),
    'utf8',
  ),
);
import type { SqlExecutor } from '../db/migrate.js';

/**
 * Independent cross-artifact expectations (MASTER_PROMPT §5.6 A6, §7.5, U5/G7).
 * The expected strings below are hand-written, NOT recomputed by the renderer; this test reads the
 * ACTUAL XLSX workbook and the ACTUAL PDF content stream rather than trusting a document model.
 */

const pack: BoardPackReport = BoardPackReportSchema.parse({
  companyId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  companyName: 'Export Test Co',
  baseCurrency: 'USD',
  range: { fromPeriodCode: 'P01', throughPeriodCode: 'P04', fiscalYear: 2026 },
  rows: [
    {
      section: 'cover',
      key: 'statement:pnl.revenue',
      label: 'Revenue (YTD)',
      value: '1234.56',
      detail: 'Year to date P01 to P04, FY2026',
    },
    {
      section: 'pl',
      key: 'statement:pnl.netIncome',
      label: 'Net income',
      value: '300.00',
      detail: null,
    },
    {
      section: 'bva',
      key: 'bva:4000',
      label: '4000 - Service revenue',
      value: '750.25',
      detail: 'Plan 1000.00; variance -249.75; -24.98%; unfavorable',
    },
    {
      section: 'bva',
      key: 'bva:1000',
      label: '1000 - Cash',
      value: '750.25',
      detail: `Plan ${NOT_PLANNED}; variance ${NOT_PLANNED}; ${NOT_PLANNED}; na`,
    },
  ],
  articulation: {
    valid: true,
    checks: [{ id: 'A1', name: 'Trial balance', passed: true, delta: '0.00', detail: 'balanced' }],
  },
  sources: [
    {
      batchId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
      sourceFilename: 'export_test.csv',
      sourceHash: 'a'.repeat(64),
      importedAt: '2026-11-25T00:00:00.000Z',
    },
  ],
  hasPlan: true,
  basis: 'Year to date P01 to P04, FY2026; plan basis: Budget FY2026 v1',
  disclosure: 'All figures are engine output.',
  bva: BvaReportSchema.parse({
    companyId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    fiscalYear: 2026,
    throughPeriodCode: 'P04',
    scenarioId: '6ba7b811-9dad-11d1-80b4-00c04fd430c8',
    scenarioName: 'Budget FY2026',
    planVersionId: '6ba7b812-9dad-11d1-80b4-00c04fd430c8',
    versionNo: 1,
    hasPlan: true,
    rows: [],
    totals: {
      actual: '0.00',
      plan: '1000.00',
      unplannedActual: '0.00',
      varianceAmount: '-1000.00',
      plannedRows: 1,
      unplannedRows: 0,
      favorable: 0,
      unfavorable: 1,
      neutral: 0,
      na: 0,
    },
    byType: [],
  }),
});

/** Read the actual XLSX bytes from disk (exceljs' bundled Buffer declaration is not compatible). */
async function loadWorkbook(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const directory = mkdtempSync(join(tmpdir(), 'onefpa-board-pack-'));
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

function extractPdfText(buffer: Uint8Array): string {
  const latin = Buffer.from(buffer).toString('latin1');
  const streams = latin.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g);
  let decoded = '';
  for (const stream of streams) {
    const content = stream[1] ?? '';
    for (const token of content.matchAll(/<([0-9A-Fa-f]+)>/g)) {
      decoded += Buffer.from(token[1] ?? '', 'hex').toString('latin1');
    }
    decoded += '\n';
  }
  return decoded;
}

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'");
}

function extractPptxSlides(bytes: Uint8Array): {
  readonly slideCount: number;
  readonly runs: readonly string[];
  readonly joined: string;
} {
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
  let slideCount = 0;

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
    slideCount += 1;
    expect(buf.readUInt32LE(localOffset)).toBe(0x04034b50);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataPos = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buf.subarray(dataPos, dataPos + compSize);
    const xml = (method === 8 ? inflateRawSync(compressed) : compressed).toString('utf8');
    for (const match of xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)) {
      runs.push(decodeXmlEntities(match[1] ?? ''));
    }
  }

  return { slideCount, runs, joined: runs.join('\n') };
}

describe('Board-pack cross-artifact tie-out (A6, U5, G7)', () => {
  it('prints every canonical row verbatim in the actual XLSX, PDF, and PPTX artifacts', async () => {
    const xlsx = await renderBoardPack(pack, 'xlsx');
    const workbook = await loadWorkbook(xlsx);
    const cells: string[] = [];
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        const values = row === null ? [] : row.values;
        for (const cell of Array.isArray(values) ? values : Object.values(values)) {
          if (typeof cell === 'string') cells.push(cell);
        }
      });
    }

    const pdfText = extractPdfText(await renderBoardPack(pack, 'pdf'));
    expect(pdfText.length).toBeGreaterThan(0);

    const pptx = await renderBoardPack(pack, 'pptx');
    const pptxSlides = extractPptxSlides(pptx);
    expect(pptxSlides.slideCount).toBe(7);

    for (const row of pack.rows) {
      expect(cells, `xlsx label ${row.key}`).toContain(row.label);
      expect(cells, `xlsx value ${row.key}`).toContain(row.value);
      expect(pdfText, `pdf label ${row.key}`).toContain(row.label);
      expect(pdfText, `pdf value ${row.key}`).toContain(row.value);
      expect(pptxSlides.runs, `pptx label ${row.key}`).toContain(row.label);
      expect(pptxSlides.runs, `pptx value ${row.key}`).toContain(row.value);
      if (row.detail !== null) {
        expect(cells, `xlsx detail ${row.key}`).toContain(row.detail);
        expect(pdfText, `pdf detail ${row.key}`).toContain(row.detail);
        expect(pptxSlides.runs, `pptx detail ${row.key}`).toContain(row.detail);
      }
    }
    expect(cells).toContain(pack.basis);
    expect(cells).toContain(pack.disclosure);
    expect(pdfText).toContain(pack.basis);
    expect(pptxSlides.runs).toContain(pack.basis);
    expect(pptxSlides.runs).toContain(pack.disclosure);
    expect(pptxSlides.runs).toContain(pack.companyName);
    expect(pptxSlides.runs).toContain(pack.baseCurrency);
    expect(pptxSlides.runs).toContain(`${pack.sources[0]?.sourceFilename} - ${pack.sources[0]?.sourceHash}`);
    expect(pptxSlides.runs).toContain('A1 pass 0.00');
  });

  it('keeps the no-plan display token instead of writing an invented zero (§5.2 null law)', async () => {
    const xlsx = await renderBoardPack(pack, 'xlsx');
    const workbook = await loadWorkbook(xlsx);
    const cells: string[] = [];
    for (const sheet of workbook.worksheets) {
      for (const row of sheet.getSheetValues()) {
        if (!Array.isArray(row)) continue;
        for (const cell of row) {
          if (typeof cell === 'string') cells.push(cell);
        }
      }
    }
    const pptxSlides = extractPptxSlides(await renderBoardPack(pack, 'pptx'));
    expect(cells).toContain(`Plan ${NOT_PLANNED}; variance ${NOT_PLANNED}; ${NOT_PLANNED}; na`);
    expect(pptxSlides.runs).toContain(`Plan ${NOT_PLANNED}; variance ${NOT_PLANNED}; ${NOT_PLANNED}; na`);
    // The engine value 0.00 appears elsewhere in the pack, but this specific BvA line has no plan.
    expect(pack.rows.find((row) => row.key === 'bva:1000')?.value).toBe('750.25');
  });

  it('paginates long board-pack sections cleanly across multiple PPTX slides without dropping rows', async () => {
    const manyBvaRows = Array.from({ length: 28 }, (_, index) => {
      const code = String(4000 + index);
      return {
        section: 'bva' as const,
        key: `bva:${code}`,
        label: `${code} - Line ${code}`,
        value: `${index + 100}.00`,
        detail: `Plan ${index + 90}.00; variance 10.00; 11.11%; favorable`,
      };
    });
    const largePack = BoardPackReportSchema.parse({ ...pack, rows: [...pack.rows.slice(0, 2), ...manyBvaRows] });
    const pptxSlides = extractPptxSlides(await renderBoardPack(largePack, 'pptx'));
    // 1 title + 1 cover + 1 pl + 1 bs + 1 cf + 3 bva (28 rows / 13 per slide) + 1 provenance = 9 slides
    expect(pptxSlides.slideCount).toBe(9);
    for (const row of manyBvaRows) {
      expect(pptxSlides.runs).toContain(row.label);
      expect(pptxSlides.runs).toContain(row.value);
      expect(pptxSlides.runs).toContain(row.detail);
    }
  });

  it('refuses an unknown export format at the shared contract boundary', () => {
    expect(BoardPackExportFormatSchema.safeParse('docx').success).toBe(false);
    expect(BoardPackExportFormatSchema.safeParse('xlsx').success).toBe(true);
    expect(BoardPackExportFormatSchema.safeParse('pdf').success).toBe(true);
    expect(BoardPackExportFormatSchema.safeParse('pptx').success).toBe(true);
  });

  it('links Board Pack cover KPIs to canonical /core/metrics definitions via boardPackKey (RPT1)', async () => {
    const { METRIC_CATALOG_BY_KEY } = await import('../../core/metrics/index.js');
    const coverMetric = METRIC_CATALOG_BY_KEY.get('pnl.revenue');
    expect(coverMetric?.boardPackKey).toBe('statement:pnl.revenue');
    expect(METRIC_CATALOG_BY_KEY.get('pnl.net_income')?.boardPackKey).toBe('statement:pnl.netIncome');
    expect(METRIC_CATALOG_BY_KEY.get('bs.total_assets')?.boardPackKey).toBe('statement:bs.totalAssets');
    expect(METRIC_CATALOG_BY_KEY.get('cf.ending_cash')?.boardPackKey).toBe('statement:cf.endingCash');
  });

  it('excludes ai_draft/human_edited commentary and renders only approved/locked commentary across XLSX, PDF, and PPTX (NAR2)', async () => {
    let capturedSql = '';
    const mockRow: NarrativeCommentaryRow = {
      id: '7ba7b810-9dad-11d1-80b4-00c04fd430c8',
      company_id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      period_id: '8ba7b810-9dad-11d1-80b4-00c04fd430c8',
      statement_line_key: 'pnl.netIncome',
      version_no: 2,
      status: 'approved',
      provenance: 'ai_draft',
      disclosure: 'AI-drafted — verify before use',
      sentences_json: [
        {
          text: 'Approved net income held steady at 300.00 [cite:statement:pnl.netIncome:P04].',
          citationKeys: ['statement:pnl.netIncome:P04'],
        },
      ],
      citation_coverage_pct: '100.00%',
      created_by: null,
      approved_by: null,
      approved_at: '2026-11-28T00:00:00.000Z',
      created_at: '2026-11-28T00:00:00.000Z',
    };
    const draftRow: NarrativeCommentaryRow = {
      ...mockRow,
      id: '9ba7b810-9dad-11d1-80b4-00c04fd430c8',
      statement_line_key: 'pnl.netIncome',
      version_no: 1,
      status: 'ai_draft',
      sentences_json: [
        { text: 'UNAPPROVED DRAFT SHOULD NEVER EXPORT.', citationKeys: ['statement:pnl.netIncome:P04'] },
      ],
    };
    const editedRow: NarrativeCommentaryRow = {
      ...mockRow,
      id: 'aba7b810-9dad-11d1-80b4-00c04fd430c8',
      statement_line_key: 'pnl.netIncome',
      version_no: 3,
      status: 'human_edited',
      sentences_json: [
        { text: 'UNAPPROVED HUMAN EDIT SHOULD NEVER EXPORT.', citationKeys: ['statement:pnl.netIncome:P04'] },
      ],
    };

    const mockSql: SqlExecutor = {
      async exec(): Promise<void> {},
      async query<T extends Record<string, unknown>>(sql: string): Promise<{ rows: T[] }> {
        capturedSql = sql;
        return { rows: [mockRow as unknown as T] };
      },
    };

    const approvedFromSql = await getApprovedCommentaries(mockSql, mockRow.company_id, mockRow.period_id);
    expect(capturedSql).toContain("status IN ('approved', 'locked')");

    // Negative: passing draft + human_edited rows must leave row.detail === null
    const excludedRows = attachApprovedCommentariesToRows(pack.rows, [draftRow, editedRow]);
    const excludedNi = excludedRows.find((r) => r.key === 'statement:pnl.netIncome');
    expect(excludedNi?.detail).toBeNull();

    // Positive: approved commentary attaches verbatim with AI disclosure and renders across XLSX, PDF, PPTX
    const mergedRows = attachApprovedCommentariesToRows(pack.rows, [draftRow, ...approvedFromSql, editedRow]);
    const mergedNi = mergedRows.find((r) => r.key === 'statement:pnl.netIncome');
    expect(mergedNi?.detail).toBe(
      'Approved net income held steady at 300.00 [cite:statement:pnl.netIncome:P04]. (AI-drafted — verify before use)',
    );

    const exportedPack = BoardPackReportSchema.parse({ ...pack, rows: mergedRows });
    const workbook = await loadWorkbook(await renderBoardPack(exportedPack, 'xlsx'));
    const xlsxCells: string[] = [];
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        const values = row.values;
        for (const cell of Array.isArray(values) ? values : Object.values(values)) {
          if (typeof cell === 'string') xlsxCells.push(cell);
        }
      });
    }
    const pdfText = extractPdfText(await renderBoardPack(exportedPack, 'pdf'));
    const pptxSlides = extractPptxSlides(await renderBoardPack(exportedPack, 'pptx'));

    expect(xlsxCells).toContain(mergedNi!.detail!);
    expect(pdfText).toContain('Approved net income held steady at 300.00');
    expect(pptxSlides.runs).toContain(mergedNi!.detail!);
    expect(xlsxCells.join('\n')).not.toContain('UNAPPROVED DRAFT SHOULD NEVER EXPORT');
    expect(pdfText).not.toContain('UNAPPROVED DRAFT SHOULD NEVER EXPORT');
    expect(pptxSlides.joined).not.toContain('UNAPPROVED DRAFT SHOULD NEVER EXPORT');
  });

  it('WI-0054B: renders approved LRP summary and cited MD&A rows identically across XLSX, PDF, and PPTX', async () => {
    const lrpPack = BoardPackReportSchema.parse({
      ...pack,
      rows: [
        ...pack.rows,
        {
          section: 'lrp',
          key: 'lrp:summary.cagr',
          label: '3Yr Base LRP (3Yr Revenue CAGR)',
          value: '10.00%',
          detail: 'Status approved; cumulative EBITDA 1655.00; terminal cash 910.00',
        },
        {
          section: 'lrp',
          key: 'lrp:mda.rev_bridge_2027',
          label: 'FY2027 Revenue Expansion & Operating Bridge',
          value: '1100.00',
          detail:
            'FY2027 revenue moves +100.00 to 1100.00 [cite:lrp:year:2027:revenue], generating EBITDA of 330.00 [cite:lrp:year:2027:ebitda].',
        },
      ],
    });

    const workbook = await loadWorkbook(await renderBoardPack(lrpPack, 'xlsx'));
    expect(workbook.worksheets.map((w) => w.name)).toContain('Long-Range Plan & Cited MD&A');
    const xlsxCells: string[] = [];
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        const values = row.values;
        for (const cell of Array.isArray(values) ? values : Object.values(values)) {
          if (typeof cell === 'string') xlsxCells.push(cell);
        }
      });
    }

    const pdfText = extractPdfText(await renderBoardPack(lrpPack, 'pdf'));
    const pptxSlides = extractPptxSlides(await renderBoardPack(lrpPack, 'pptx'));
    // 1 title + 1 cover + 1 pl + 1 bs + 1 cf + 1 bva + 1 lrp + 1 provenance = 8 slides
    expect(pptxSlides.slideCount).toBe(8);

    expect(xlsxCells).toContain('3Yr Base LRP (3Yr Revenue CAGR)');
    expect(xlsxCells).toContain('10.00%');
    expect(pdfText).toContain('3Yr Base LRP (3Yr Revenue CAGR)');
    expect(pdfText).toContain('[cite:lrp:year:2027:revenue]');
    expect(pptxSlides.runs).toContain('3Yr Base LRP (3Yr Revenue CAGR)');
    expect(pptxSlides.runs).toContain('10.00%');
    expect(pptxSlides.joined).toContain('[cite:lrp:year:2027:revenue]');
  });
});

describe('WI-0096A native live XLSX formulas (DESK2, E10)', () => {
  const oracle = desktopOracle as {
    xlsxFormulaExpectations: {
      statementSample: {
        currency: string;
        revenue: string;
        cogs: string;
        opex: string;
        expectedGrossProfitFormula: string;
        expectedGrossProfitCached: string;
        expectedOperatingIncomeFormula: string;
        expectedOperatingIncomeCached: string;
        expectedGrossMarginFormula: string;
        expectedGrossMarginCached: string;
      };
      bvaVarianceSample: {
        actual: string;
        plan: string;
        expectedVarianceFormula: string;
        expectedVarianceCached: string;
        expectedVariancePctFormula: string;
        expectedVariancePctCached: string;
      };
    };
  };

  it('writes real Excel formula cells with exact cached strings from the oracle', async () => {
    const s = oracle.xlsxFormulaExpectations.statementSample;
    const v = oracle.xlsxFormulaExpectations.bvaVarianceSample;
    const formulaData = buildFormulaBoardPackSheetData({
      currency: s.currency,
      revenue: s.revenue,
      cogs: s.cogs,
      opex: s.opex,
      grossProfitFormula: s.expectedGrossProfitFormula,
      grossProfitCached: s.expectedGrossProfitCached,
      operatingIncomeFormula: s.expectedOperatingIncomeFormula,
      operatingIncomeCached: s.expectedOperatingIncomeCached,
      grossMarginFormula: s.expectedGrossMarginFormula,
      grossMarginCached: s.expectedGrossMarginCached,
      varianceFormula: v.expectedVarianceFormula,
      varianceCached: v.expectedVarianceCached,
      variancePctFormula: v.expectedVariancePctFormula,
      variancePctCached: v.expectedVariancePctCached,
    });

    const withFormulas: BoardPackReport = BoardPackReportSchema.parse({
      ...pack,
      formulaSheet: { rows: formulaData.rows },
    });

    const workbook = await loadWorkbook(await renderBoardPack(withFormulas, 'xlsx'));
    const sheet = workbook.getWorksheet('Model Formulas');
    expect(sheet).toBeTruthy();

    const formulas: string[] = [];
    const cached: string[] = [];
    sheet!.eachRow((row) => {
      const values = row.values as unknown[];
      for (const value of Array.isArray(values) ? values : []) {
        if (value !== null && typeof value === 'object' && 'formula' in (value as object)) {
          const cell = value as { formula: string; result?: unknown };
          formulas.push(cell.formula);
          cached.push(String(cell.result));
        }
      }
    });

    // Both the live formula AND its exact cached decimal string survive the round trip.
    expect(formulas).toContain(s.expectedGrossProfitFormula);
    expect(formulas).toContain(s.expectedOperatingIncomeFormula);
    expect(formulas).toContain(v.expectedVarianceFormula);
    expect(formulas).toContain(v.expectedVariancePctFormula);
    expect(cached).toContain(s.expectedGrossProfitCached);
    expect(cached).toContain(s.expectedOperatingIncomeCached);
    expect(cached).toContain(v.expectedVarianceCached);
    expect(cached).toContain(v.expectedVariancePctCached);

    // The cached results reconstruct the sample arithmetic exactly (no float path anywhere).
    expect(s.expectedGrossProfitCached).toBe('155000.00');
    expect(s.expectedOperatingIncomeCached).toBe('72500.00');
    expect(v.expectedVarianceCached).toBe('25000.00');
  });

  it('keeps every prior section sheet and row intact when formulas are present', async () => {
    const s = oracle.xlsxFormulaExpectations.statementSample;
    const v = oracle.xlsxFormulaExpectations.bvaVarianceSample;
    const withFormulas: BoardPackReport = BoardPackReportSchema.parse({
      ...pack,
      formulaSheet: {
        rows: buildFormulaBoardPackSheetData({
          currency: s.currency,
          revenue: s.revenue,
          cogs: s.cogs,
          opex: s.opex,
          grossProfitFormula: s.expectedGrossProfitFormula,
          grossProfitCached: s.expectedGrossProfitCached,
          operatingIncomeFormula: s.expectedOperatingIncomeFormula,
          operatingIncomeCached: s.expectedOperatingIncomeCached,
          grossMarginFormula: s.expectedGrossMarginFormula,
          grossMarginCached: s.expectedGrossMarginCached,
          varianceFormula: v.expectedVarianceFormula,
          varianceCached: v.expectedVarianceCached,
          variancePctFormula: v.expectedVariancePctFormula,
          variancePctCached: v.expectedVariancePctCached,
        }).rows,
      },
    });

    const workbook = await loadWorkbook(await renderBoardPack(withFormulas, 'xlsx'));
    const cells: string[] = [];
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => {
        const values = row.values as unknown[];
        for (const cell of Array.isArray(values) ? values : []) {
          if (typeof cell === 'string') cells.push(cell);
        }
      });
    }
    for (const row of pack.rows) {
      expect(cells, `xlsx label ${row.key}`).toContain(row.label);
      expect(cells, `xlsx value ${row.key}`).toContain(row.value);
    }
    // A pack without formula rows keeps working unchanged.
    const plainWorkbook = await loadWorkbook(await renderBoardPack(pack, 'xlsx'));
    expect(plainWorkbook.getWorksheet('Model Formulas')).toBeTruthy();
    expect(plainWorkbook.getWorksheet('Provenance')).toBeTruthy();
  });

  it('FIX-04: escapes spreadsheet formula-prefixed text in XLSX cells while keeping live Model Formulas intact', async () => {
    const s = oracle.xlsxFormulaExpectations.statementSample;
    const v = oracle.xlsxFormulaExpectations.bvaVarianceSample;
    const maliciousPack = BoardPackReportSchema.parse({
      ...pack,
      companyName: '=HYPERLINK("https://evil.example","Click")',
      basis: '+cmd|calc',
      disclosure: ' @SUM(1,2)',
      rows: [
        {
          section: 'cover',
          key: 'statement:pnl.revenue',
          label: '=1+1',
          value: '100.00',
          detail: '-2+3',
        },
      ],
      sources: [
        {
          batchId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
          sourceFilename: '@evil.csv',
          sourceHash: 'a'.repeat(64),
          importedAt: '2026-11-25T00:00:00.000Z',
        },
      ],
      formulaSheet: {
        rows: buildFormulaBoardPackSheetData({
          currency: s.currency,
          revenue: s.revenue,
          cogs: s.cogs,
          opex: s.opex,
          grossProfitFormula: s.expectedGrossProfitFormula,
          grossProfitCached: s.expectedGrossProfitCached,
          operatingIncomeFormula: s.expectedOperatingIncomeFormula,
          operatingIncomeCached: s.expectedOperatingIncomeCached,
          grossMarginFormula: s.expectedGrossMarginFormula,
          grossMarginCached: s.expectedGrossMarginCached,
          varianceFormula: v.expectedVarianceFormula,
          varianceCached: v.expectedVarianceCached,
          variancePctFormula: v.expectedVariancePctFormula,
          variancePctCached: v.expectedVariancePctCached,
        }).rows,
      },
    });

    const workbook = await loadWorkbook(await renderBoardPack(maliciousPack, 'xlsx'));
    const textCells: string[] = [];
    for (const sheet of workbook.worksheets) {
      if (sheet.name === 'Model Formulas') continue;
      sheet.eachRow((row) => {
        const values = row.values as unknown[];
        for (const cell of Array.isArray(values) ? values : []) {
          if (typeof cell === 'string') textCells.push(cell);
        }
      });
    }

    expect(textCells).toContain('\'=HYPERLINK("https://evil.example","Click")');
    expect(textCells).toContain("'+cmd|calc");
    expect(textCells).toContain("' @SUM(1,2)");
    expect(textCells).toContain("'=1+1");
    expect(textCells).toContain("'-2+3");
    expect(textCells.some((c) => c.startsWith("'@evil.csv"))).toBe(true);

    // Live Model Formulas sheet preserves native formula objects unescaped
    const formulaSheet = workbook.getWorksheet('Model Formulas');
    const formulas: string[] = [];
    formulaSheet?.eachRow((row) => {
      const values = row.values as unknown[];
      for (const value of Array.isArray(values) ? values : []) {
        if (value !== null && typeof value === 'object' && 'formula' in (value as object)) {
          formulas.push((value as { formula: string }).formula);
        }
      }
    });
    expect(formulas).toContain(s.expectedGrossProfitFormula);
  });
});
