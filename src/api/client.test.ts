import { describe, expect, it } from 'vitest';
import { PeriodDateSchema } from '../../shared/temporal.js';
import { ApiClientError, createApiClient } from './client.js';

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | null;
}

function fakeFetch(
  responder: (request: RecordedRequest) => { status: number; body: unknown },
): { fetchImpl: typeof fetch; calls: RecordedRequest[] } {
  const calls: RecordedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request: RecordedRequest = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : null,
    };
    calls.push(request);
    const result = responder(request);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const COMPANY: Record<string, unknown> = {
  companyId: '11111111-1111-4111-8111-111111111111',
  companyName: 'Wire Co',
  baseCurrency: 'USD',
  currencyScale: 2,
  calendarKind: '12month',
  periods: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      code: 'P01',
      label: 'P01 (Jan 2026)',
      fiscalYear: 2026,
      periodNo: 1,
      quarter: 1,
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      isAdjustment: false,
    },
  ],
  entities: [{ id: '33333333-3333-4333-8333-333333333333', code: 'ENT-1', name: 'Wire Co HQ' }],
};

describe('WI-0019 browser API client (relative URLs, typed errors, string money)', () => {
  it('signs in through the sandbox token route without sending an Authorization header', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 201,
      body: { token: 'sandbox.jwt.token', tokenType: 'sandbox-hmac', expiresInSeconds: 3600 },
    }));
    const client = createApiClient({ getToken: () => null, fetchImpl });

    const minted = await client.signInSandboxToken({
      email: 'owner@onefpa.test',
      displayName: 'Owner',
    });

    expect(minted.token).toBe('sandbox.jwt.token');
    expect(minted.expiresInSeconds).toBe(3600);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/api/session/sandbox-token');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers['authorization']).toBeUndefined();
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      email: 'owner@onefpa.test',
      displayName: 'Owner',
      ttlSeconds: 3600,
    });
  });

  it('refuses to call a protected route without a token, and never touches the network', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: {} }));
    const client = createApiClient({ getToken: () => null, fetchImpl });

    let caught: unknown = null;
    try {
      await client.getSessionWorkspace();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiClientError);
    expect((caught as ApiClientError).code).toBe('SESSION_REQUIRED');
    expect((caught as ApiClientError).httpStatus).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('sends the bearer token and returns the workspace with money-safe period data intact', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 200,
      body: {
        authenticated: true,
        identity: { email: 'owner@onefpa.test', displayName: 'Owner' },
        companies: [{ id: COMPANY['companyId'], name: 'Wire Co', baseCurrency: 'USD' }],
        workspace: COMPANY,
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const session = await client.getSessionWorkspace();

    expect(session.authenticated).toBe(true);
    expect(session.companies[0]?.name).toBe('Wire Co');
    expect(session.workspace?.periods[0]?.code).toBe('P01');
    expect(session.workspace?.periods[0]?.startDate).toBe('2026-01-01');
    expect(calls[0]?.headers['authorization']).toBe('Bearer token-123');
    expect(calls[0]?.headers['accept']).toBe('application/json');
  });

  it('maps a typed server envelope onto ApiClientError instead of inventing a message', async () => {
    const { fetchImpl } = fakeFetch(() => ({
      status: 403,
      body: {
        error: {
          code: 'TENANT_FORBIDDEN',
          userMessage: 'You are not a member of that company.',
          httpStatus: 403,
          details: { companyId: COMPANY['companyId'] },
        },
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    let caught: unknown = null;
    try {
      await client.getCompanyWorkspace(String(COMPANY['companyId']));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiClientError);
    const error = caught as ApiClientError;
    expect(error.code).toBe('TENANT_FORBIDDEN');
    expect(error.httpStatus).toBe(403);
    expect(error.message).toBe('You are not a member of that company.');
    expect(error.details['companyId']).toBe(COMPANY['companyId']);
  });

  it('creates a company through the API and URL-encodes company ids on later reads', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 201, body: COMPANY }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const created = await client.createCompany({
      companyName: 'Wire Co',
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode: 'ENT-1',
      entityName: 'Wire Co HQ',
    });
    expect(created.companyId).toBe(COMPANY['companyId']);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toBe('/api/setup/company');

    await client.getCompanyWorkspace('id with space');
    expect(calls[1]?.url).toBe('/api/companies/id%20with%20space/workspace');
  });

  it('surfaces a non-JSON failure as a typed INTERNAL_ERROR rather than throwing a parse error', async () => {
    const fetchImpl = (async () =>
      new Response('<html>gateway</html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      })) as unknown as typeof fetch;
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    let caught: unknown = null;
    try {
      await client.getSessionWorkspace();
    } catch (error) {
      caught = error;
    }
    // A gateway HTML body is not JSON, so the client reports a typed envelope rather than a SyntaxError.
    expect(caught).toBeInstanceOf(ApiClientError);
    expect((caught as ApiClientError).code).toBe('INTERNAL_ERROR');
    expect((caught as ApiClientError).httpStatus).toBe(502);
  });

  it('asks for statements with period scoping and passes money strings through untouched', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 200,
      body: {
        companyId: COMPANY['companyId'],
        range: { fromPeriodCode: 'P01', throughPeriodCode: 'P03', fiscalYear: 2026 },
        pnl: { revenue: '1000.00', netIncome: '1000.00' },
        balanceSheet: { totalAssets: '1000.00', isBalanced: true },
        cashFlow: { endingCash: '1000.00' },
        retainedEarnings: { opening: '0.00', closingTotal: '1000.00', rollForwardValid: true },
        articulation: { valid: true, checks: [] },
        sources: [{ sourceFilename: 'cash_sale.csv', sourceHash: 'a'.repeat(64) }],
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const statements = await client.getStatements(String(COMPANY['companyId']), {
      period: 'P03',
      fiscalYear: 2026,
    });

    expect(calls[0]?.url).toBe(
      `/api/companies/${COMPANY['companyId']}/statements?period=P03&year=2026`,
    );
    expect(statements.pnl.revenue).toBe('1000.00');
    expect(typeof statements.pnl.netIncome).toBe('string');
    expect(statements.articulation.valid).toBe(true);
    expect(statements.sources[0]?.sourceFilename).toBe('cash_sale.csv');
  });

  it('previews an import on the company-scoped route with only the CSV and string money', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 200,
      body: {
        companyId: '11111111-1111-4111-8111-111111111111',
        rowsIn: 3,
        entryCount: 1,
        importedCount: 2,
        quarantinedCount: 1,
        duplicatesDetected: 0,
        totalDebits: '2500.00',
        totalCredits: '2500.00',
        imported: [
          {
            rowNo: 2,
            entryRef: 'JE-1',
            postingDate: '2026-01-04',
            accountCode: '001200',
            description: 'Bank',
            debit: '2500.00',
            credit: '0.00',
          },
        ],
        quarantined: [{ rowNo: 3, reason: 'UNMAPPED_ACCOUNT:9999' }],
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const preview = await client.previewImport('11111111-1111-4111-8111-111111111111', {
      csvText: 'entry_ref,date,account_code\nJE-1,2026-01-04,001200\n',
    });

    expect(calls[0]?.url).toBe(
      '/api/companies/11111111-1111-4111-8111-111111111111/import/preview',
    );
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers['authorization']).toBe('Bearer token-123');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      csvText: 'entry_ref,date,account_code\nJE-1,2026-01-04,001200\n',
    });
    expect(preview.importedCount + preview.quarantinedCount).toBe(preview.rowsIn);
    expect(preview.totalDebits).toBe('2500.00');
    expect(preview.quarantined[0]?.reason).toBe('UNMAPPED_ACCOUNT:9999');
  });

  it('commits an import on the company-scoped route and keeps the row accounting verbatim', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 201,
      body: {
        batchId: '44444444-4444-4444-8444-444444444444',
        replacedBatchId: '55555555-5555-4555-8555-555555555555',
        rowsIn: 11,
        importedCount: 2,
        quarantinedCount: 9,
        duplicatesDetected: 0,
        totalDebits: '2500.00',
        totalCredits: '2500.00',
        entryCount: 1,
        sourceHash: 'b'.repeat(64),
        quarantined: [{ rowNo: 4, reason: 'UNBALANCED_ENTRY:JE-2' }],
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const committed = await client.commitImport('11111111-1111-4111-8111-111111111111', {
      kind: 'actuals',
      sourceFilename: 'erp_mixed_gl.csv',
      csvText: 'x',
    });

    expect(calls[0]?.url).toBe(
      '/api/companies/11111111-1111-4111-8111-111111111111/import/commit',
    );
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      kind: 'actuals',
      sourceFilename: 'erp_mixed_gl.csv',
      csvText: 'x',
    });
    expect(committed.importedCount + committed.quarantinedCount).toBe(committed.rowsIn);
    expect(committed.replacedBatchId).toBe('55555555-5555-4555-8555-555555555555');
    expect(committed.entryCount).toBe(1);
  });

  it('reads the trial balance with optional period scoping and preserves leading-zero account codes', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 200,
      body: {
        companyId: '11111111-1111-4111-8111-111111111111',
        throughPeriodCode: 'P03',
        rows: [
          {
            accountId: '66666666-6666-4666-8666-666666666666',
            code: '001200',
            name: 'Operating bank account',
            type: 'asset',
            normalSide: 'debit',
            statementLineKey: 'bs.cash',
            totalDebit: '2500.00',
            totalCredit: '0.00',
            naturalActivity: '2500.00',
            sheetContribution: '2500.00',
          },
        ],
        totalDebit: '2500.00',
        totalCredit: '2500.00',
        isBalanced: true,
        unbalancedEntryIds: [],
        sources: [
          {
            batchId: '44444444-4444-4444-8444-444444444444',
            sourceFilename: 'erp_mixed_gl.csv',
            sourceHash: 'c'.repeat(64),
            importedAt: '2026-11-25T12:00:00.000Z',
          },
        ],
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const scoped = await client.getTrialBalance('11111111-1111-4111-8111-111111111111', {
      period: 'P03',
    });
    const unscoped = await client.getTrialBalance('11111111-1111-4111-8111-111111111111');

    expect(calls[0]?.url).toBe('/api/companies/11111111-1111-4111-8111-111111111111/trial-balance?period=P03');
    expect(calls[1]?.url).toBe('/api/companies/11111111-1111-4111-8111-111111111111/trial-balance');
    expect(scoped.rows[0]?.code).toBe('001200');
    expect(typeof scoped.rows[0]?.naturalActivity).toBe('string');
    expect(scoped.isBalanced).toBe(true);
    expect(unscoped.sources[0]?.sourceFilename).toBe('erp_mixed_gl.csv');
  });

  it('drills to source with the account code URL-encoded and reports the typed server failure', async () => {
    const drillBody = {
      companyId: '11111111-1111-4111-8111-111111111111',
      accountCode: '001200',
      accountName: 'Operating bank account',
      throughPeriodCode: 'P03',
      rows: [
        {
          entryId: '77777777-7777-4777-8777-777777777777',
          entryDate: '2026-01-04',
          sourceRef: 'JE-1',
          periodCode: 'P01',
          debit: '2500.00',
          credit: '0.00',
          batchId: '44444444-4444-4444-8444-444444444444',
          sourceFilename: 'erp_mixed_gl.csv',
          sourceHash: 'd'.repeat(64),
          rowNo: 2,
          rawCells: ['JE-1', '2026-01-04', '001200', 'Bank', '2500.00', ''],
        },
      ],
      totalDebit: '2500.00',
      totalCredit: '0.00',
      naturalActivity: '2500.00',
    };
    let call = 0;
    const { fetchImpl, calls } = fakeFetch(() => {
      call += 1;
      return call === 1
        ? { status: 200, body: drillBody }
        : {
            status: 422,
            body: {
              error: {
                code: 'PERIOD_NOT_FOUND',
                userMessage: 'No fiscal period matches P99.',
                httpStatus: 422,
                details: { period: 'P99' },
              },
            },
          };
    });
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const drill = await client.getAccountDrilldown(
      '11111111-1111-4111-8111-111111111111',
      '001200',
      { period: 'P03' },
    );

    expect(calls[0]?.url).toBe(
      '/api/companies/11111111-1111-4111-8111-111111111111/accounts/001200/drill?period=P03',
    );
    expect(drill.totalDebit).toBe('2500.00');
    expect(drill.rows[0]?.rawCells).toHaveLength(6);
    expect(drill.rows[0]?.rowNo).toBe(2);

    let caught: unknown = null;
    try {
      await client.getAccountDrilldown('11111111-1111-4111-8111-111111111111', '001200', {
        period: 'P99',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiClientError);
    expect((caught as ApiClientError).code).toBe('PERIOD_NOT_FOUND');
    expect((caught as ApiClientError).httpStatus).toBe(422);
  });

  it('reads the chart of accounts and imports a chart CSV through the company-scoped routes', async () => {
    const account = {
      code: '001200',
      name: 'Operating bank account',
      type: 'asset',
      normalSide: 'debit',
      isContra: false,
      isPostable: true,
      statementLineKey: 'bs.asset.cash',
      parentCode: null,
      active: true,
      version: 1,
    };
    let call = 0;
    const { fetchImpl, calls } = fakeFetch(() => {
      call += 1;
      return call === 1
        ? { status: 200, body: { companyId: '11111111-1111-4111-8111-111111111111', accounts: [account] } }
        : {
            status: 201,
            body: {
              companyId: '11111111-1111-4111-8111-111111111111',
              rowCount: 1,
              inserted: 1,
              updated: 0,
              accounts: [account],
            },
          };
    });
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const chart = await client.getChart('11111111-1111-4111-8111-111111111111');
    const imported = await client.importChart('11111111-1111-4111-8111-111111111111', {
      csvText: 'code,name,type,normal_side,statement_line_key\n001200,Bank,asset,debit,bs.asset.cash\n',
    });

    expect(calls[0]?.url).toBe('/api/companies/11111111-1111-4111-8111-111111111111/accounts');
    expect(calls[1]?.url).toBe(
      '/api/companies/11111111-1111-4111-8111-111111111111/chart/import',
    );
    expect(JSON.parse(calls[1]?.body ?? '{}')).toEqual({
      csvText: 'code,name,type,normal_side,statement_line_key\n001200,Bank,asset,debit,bs.asset.cash\n',
    });
    // Leading zeros survive the wire in both directions.
    expect(chart.accounts[0]?.code).toBe('001200');
    expect(imported.inserted).toBe(1);
    expect(imported.rowCount).toBe(1);
    expect(imported.accounts[0]?.statementLineKey).toBe('bs.asset.cash');
  });

  it('reads and imports a fiscal-year budget through the company-scoped routes', async () => {
    const budget = {
      companyId: '11111111-1111-4111-8111-111111111111',
      fiscalYear: 2026,
      scenarioId: null,
      scenarioName: null,
      planVersionId: null,
      versionNo: null,
      lineCount: 0,
      totalAmount: '0.00',
      lines: [],
      accounts: [],
    };
    let call = 0;
    const { fetchImpl, calls } = fakeFetch(() => {
      call += 1;
      return call === 1
        ? { status: 200, body: budget }
        : { status: 201, body: { ...budget, rowCount: 1, lineCount: 1, totalAmount: '12500.00' } };
    });
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    await client.getBudget('11111111-1111-4111-8111-111111111111', { fiscalYear: 2026 });
    const imported = await client.importBudget('11111111-1111-4111-8111-111111111111', {
      csvText: 'account_code,period,amount\n4000,P01,12500.00\n',
      fiscalYear: 2026,
      sourceFilename: 'fy2026-budget.csv',
    });

    expect(calls[0]?.url).toBe(
      '/api/companies/11111111-1111-4111-8111-111111111111/budget?year=2026',
    );
    expect(calls[1]?.url).toBe(
      '/api/companies/11111111-1111-4111-8111-111111111111/budget/import',
    );
    expect(JSON.parse(calls[1]?.body ?? '{}')).toEqual({
      csvText: 'account_code,period,amount\n4000,P01,12500.00\n',
      fiscalYear: 2026,
      sourceFilename: 'fy2026-budget.csv',
    });
    expect(imported.totalAmount).toBe('12500.00');
    expect(imported.rowCount).toBe(1);
  });

  it('reads Budget-vs-Actual for a period without inventing a plan for unplanned accounts', async () => {
    const report = {
      companyId: '11111111-1111-4111-8111-111111111111',
      fiscalYear: 2026,
      throughPeriodCode: 'P04',
      scenarioId: '22222222-2222-4222-8222-222222222222',
      scenarioName: 'Budget FY2026',
      planVersionId: '33333333-3333-4333-8333-333333333333',
      versionNo: 2,
      hasPlan: true,
      rows: [
        {
          accountCode: '4000',
          accountName: 'Service revenue',
          accountType: 'revenue',
          actual: '750.25',
          plan: '38000.00',
          varianceAmount: '-37249.75',
          variancePctKind: 'computed',
          variancePctFormatted: '-98.03%',
          favorability: 'unfavorable',
        },
        {
          accountCode: '1000',
          accountName: 'Cash',
          accountType: 'asset',
          actual: '750.25',
          plan: null,
          varianceAmount: null,
          variancePctKind: 'null',
          variancePctFormatted: null,
          favorability: 'na',
        },
      ],
      totals: {
        actual: '1500.50',
        plan: '38000.00',
        unplannedActual: '750.25',
        varianceAmount: '-37249.75',
        plannedRows: 1,
        unplannedRows: 1,
        favorable: 0,
        unfavorable: 1,
        neutral: 0,
        na: 1,
      },
      byType: [{ accountType: 'revenue', actual: '750.25', plan: '38000.00', varianceAmount: '-37249.75' }],
    };
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: report }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const bva = await client.getBva('11111111-1111-4111-8111-111111111111', {
      period: 'P04',
      fiscalYear: 2026,
    });

    expect(calls[0]?.url).toBe(
      '/api/companies/11111111-1111-4111-8111-111111111111/bva?period=P04&year=2026',
    );
    expect(bva.rows[0]?.varianceAmount).toBe('-37249.75');
    expect(bva.rows[1]?.plan).toBeNull();
    expect(bva.rows[1]?.favorability).toBe('na');
    expect(bva.totals.unplannedActual).toBe('750.25');
  });

  it('surfaces a rejected chart file with its row-level issues so the screen can show them verbatim', async () => {
    const { fetchImpl } = fakeFetch(() => ({
      status: 422,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          userMessage: 'The chart file has 2 rejected row(s); nothing was written.',
          httpStatus: 422,
          details: { issues: ['row 3: INVALID_TYPE:bank', 'row 4: DUPLICATE_CODE:1000'] },
        },
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    let caught: unknown = null;
    try {
      await client.importChart('11111111-1111-4111-8111-111111111111', { csvText: 'code\n1000' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiClientError);
    expect((caught as ApiClientError).code).toBe('VALIDATION_FAILED');
    expect((caught as ApiClientError).details['issues']).toEqual([
      'row 3: INVALID_TYPE:bank',
      'row 4: DUPLICATE_CODE:1000',
    ]);
  });

  it('loads the canonical board pack from the server with period/year on the URL', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 200,
      body: {
        companyId: COMPANY['companyId'],
        companyName: 'Wire Co',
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
        ],
        articulation: { valid: true, checks: [] },
        sources: [],
        hasPlan: false,
        basis: 'Year to date P01 to P04, FY2026; plan basis: no current plan version',
        disclosure: 'All figures are engine output.',
        bva: {
          companyId: COMPANY['companyId'],
          fiscalYear: 2026,
          throughPeriodCode: 'P04',
          scenarioId: null,
          scenarioName: null,
          planVersionId: null,
          versionNo: null,
          hasPlan: false,
          rows: [],
          totals: {
            actual: '0.00',
            plan: '0.00',
            unplannedActual: '0.00',
            varianceAmount: '0.00',
            plannedRows: 0,
            unplannedRows: 0,
            favorable: 0,
            unfavorable: 0,
            neutral: 0,
            na: 0,
          },
          byType: [],
        },
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const pack = await client.getBoardPack(String(COMPANY['companyId']), {
      period: 'P04',
      fiscalYear: 2026,
    });

    expect(pack.rows[0]?.value).toBe('1234.56');
    expect(pack.rows[0]?.detail).toBe('Year to date P01 to P04, FY2026');
    expect(calls[0]?.url).toBe(
      `/api/companies/${String(COMPANY['companyId'])}/board-pack?period=P04&year=2026`,
    );
    expect(calls[0]?.headers['authorization']).toBe('Bearer token-123');
  });

  it('downloads a real binary artifact with the session token and a validated format', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const binaryFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response(new Blob(['%PDF-1.3 board pack']), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    }) as unknown as typeof fetch;
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl: binaryFetch });

    const blob = await client.downloadBoardPack(String(COMPANY['companyId']), {
      period: 'P12',
      format: 'pdf',
    });

    expect(await blob.text()).toBe('%PDF-1.3 board pack');
    expect(calls[0]?.url).toBe(
      `/api/companies/${String(COMPANY['companyId'])}/board-pack/export?period=P12&format=pdf`,
    );
    expect(calls[0]?.headers['authorization']).toBe('Bearer token-123');

    const pptxBlob = await client.downloadBoardPack(String(COMPANY['companyId']), {
      period: 'P12',
      fiscalYear: 2026,
      format: 'pptx',
    });
    expect(await pptxBlob.text()).toBe('%PDF-1.3 board pack');
    expect(calls[1]?.url).toBe(
      `/api/companies/${String(COMPANY['companyId'])}/board-pack/export?period=P12&year=2026&format=pptx`,
    );
    expect(calls[1]?.headers['authorization']).toBe('Bearer token-123');
  });

  it('reads and commits versioned source mappings through tenant-scoped relative URLs', async () => {
    const report = {
      companyId: COMPANY['companyId'],
      sourceSystem: 'csv',
      effectiveFrom: '2026-11-25',
      mappings: [
        {
          sourceSystem: 'csv',
          sourceCode: 'BANK-EXT',
          accountCode: '1000',
          accountName: 'Operating bank',
          mappingVersion: 2,
          effectiveFrom: '2026-11-25',
          status: 'mapped',
          quarantineReason: null,
          targetConflict: false,
          rowCount: 3,
          sampleValues: ['receipt'],
        },
      ],
      availableAccounts: [{ code: '1000', name: 'Operating bank' }],
      mappedCount: 1,
      quarantinedCount: 0,
      unmappedCount: 0,
      conflictCount: 0,
    };
    const { fetchImpl, calls } = fakeFetch((request) => ({
      status: request.method === 'POST' ? 201 : 200,
      body: request.method === 'POST' ? { ...report, written: 1, unchanged: 0 } : report,
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const loaded = await client.getCoaMappings(String(COMPANY['companyId']), { asOfDate: '2026-11-25' });
    expect(loaded.mappings[0]?.mappingVersion).toBe(2);
    expect(calls[0]?.url).toBe(
      `/api/companies/${String(COMPANY['companyId'])}/coa-mapping?asOfDate=2026-11-25`,
    );
    expect(calls[0]?.headers['authorization']).toBe('Bearer token-123');

    const committed = await client.commitCoaMappings(String(COMPANY['companyId']), {
      entries: [
        {
          sourceCode: 'BANK-EXT',
          status: 'mapped',
          accountCode: '1000',
          quarantineReason: null,
        },
      ],
    });
    expect(committed.written).toBe(1);
    expect(calls[1]?.url).toBe(
      `/api/companies/${String(COMPANY['companyId'])}/coa-mapping/commit`,
    );
    expect(JSON.parse(calls[1]?.body ?? '{}')).toEqual({
      entries: [
        {
          sourceCode: 'BANK-EXT',
          status: 'mapped',
          accountCode: '1000',
          quarantineReason: null,
        },
      ],
    });
  });

  it('surfaces a rejected mapping batch with the server typed code', async () => {
    const { fetchImpl } = fakeFetch(() => ({
      status: 422,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          userMessage: 'The mapping batch has 1 rejected row(s); nothing was written.',
          httpStatus: 422,
          details: { issues: ['row 1: UNKNOWN_ACCOUNT:9999'] },
        },
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    await expect(
      client.commitCoaMappings(String(COMPANY['companyId']), {
        entries: [
          { sourceCode: 'BANK-EXT', status: 'mapped', accountCode: '9999', quarantineReason: null },
        ],
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: ['row 1: UNKNOWN_ACCOUNT:9999'] },
    });
  });

  it('maps a foreign-tenant export rejection onto the server typed code', async () => {
    const { fetchImpl } = fakeFetch(() => ({
      status: 403,
      body: {
        error: {
          code: 'TENANT_FORBIDDEN',
          userMessage: 'That company is outside your workspace.',
          httpStatus: 403,
          details: {},
        },
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    await expect(
      client.downloadBoardPack(String(COMPANY['companyId']), { period: 'P12', format: 'xlsx' }),
    ).rejects.toMatchObject({ code: 'TENANT_FORBIDDEN', httpStatus: 403 });
  });

  it('calls M2 planning endpoints with relative URLs and preserves string-only money (WI-0031)', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    let step = 0;
    const { fetchImpl, calls } = fakeFetch(() => {
      step += 1;
      if (step === 1) {
        return {
          status: 200,
          body: {
            companyId,
            scenarios: [
              {
                scenarioId: '22222222-2222-4222-8222-222222222222',
                name: 'Base Forecast',
                kind: 'forecast',
                currentVersionNo: 1,
                currentVersionLabel: 'Base Forecast v1',
              },
            ],
          },
        };
      }
      if (step === 2) {
        return {
          status: 200,
          body: {
            fiscalYear: 2026,
            currencyScale: 2,
            periods: ['P01'],
            lines: [],
            totalsByAccount: { '4000': '1000.00' },
            totalsByPeriod: { P01: '1000.00' },
            grandTotal: '1000.00',
          },
        };
      }
      if (step === 3) {
        return {
          status: 201,
          body: {
            scenarioId: '22222222-2222-4222-8222-222222222222',
            scenarioName: 'Base Forecast',
            scenarioKind: 'forecast',
            planVersionId: '33333333-3333-4333-8333-333333333333',
            versionNo: 1,
            lineCount: 1,
            grandTotal: '1000.00',
            totalsByAccount: { '4000': '1000.00' },
          },
        };
      }
      if (step === 4) {
        return {
          status: 200,
          body: {
            companyId,
            fiscalYear: 2026,
            scenarioName: 'Base Forecast',
            planVersionNo: 1,
            cutoffPeriod: 'P01',
            periods: ['P01', 'P02'],
            actualPeriods: ['P01'],
            forecastPeriods: ['P02'],
            rows: [],
            totalActual: '1200.00',
            totalForecast: '1100.00',
            totalFullHorizon: '2300.00',
            totalMissingCells: 0,
          },
        };
      }
      return {
        status: 200,
        body: {
          companyId,
          fiscalYear: 2026,
          baseScenarioName: 'Base Forecast',
          targetScenarioName: 'Upside Forecast',
          rows: [],
          totalBase: '4303.00',
          totalTarget: '5850.00',
          totalDelta: '1547.00',
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const scenarios = await client.listPlanningScenarios(companyId);
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/planning/scenarios`);
    expect(scenarios.scenarios[0]?.name).toBe('Base Forecast');

    const preview = await client.previewDriverPlan(companyId, {
      fiscalYear: 2026,
      periods: ['P01'],
      drivers: [
        {
          kind: 'fixed',
          driverKey: 'd1',
          accountCode: '4000',
          assumptionLabel: 'Flat',
          amount: '1000.00',
        },
      ],
    });
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/planning/drivers/preview`);
    expect(typeof preview.grandTotal).toBe('string');
    expect(preview.grandTotal).toBe('1000.00');

    const committed = await client.commitDriverPlan(companyId, {
      fiscalYear: 2026,
      scenarioName: 'Base Forecast',
      scenarioKind: 'forecast',
      periods: ['P01'],
      drivers: [
        {
          kind: 'fixed',
          driverKey: 'd1',
          accountCode: '4000',
          assumptionLabel: 'Flat',
          amount: '1000.00',
        },
      ],
    });
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/planning/drivers/commit`);
    expect(committed.versionNo).toBe(1);

    const rf = await client.getRollingForecast(companyId, {
      year: 2026,
      scenario: 'Base Forecast',
      cutoffPeriod: 'P01',
    });
    expect(calls[3]?.url).toBe(
      `/api/companies/${companyId}/planning/rolling-forecast?year=2026&scenario=Base+Forecast&cutoffPeriod=P01`,
    );
    expect(rf.totalFullHorizon).toBe('2300.00');

    const cmp = await client.compareScenarios(companyId, {
      year: 2026,
      base: 'Base Forecast',
      target: 'Upside Forecast',
    });
    expect(calls[4]?.url).toBe(
      `/api/companies/${companyId}/planning/compare?year=2026&base=Base+Forecast&target=Upside+Forecast`,
    );
    expect(cmp.totalDelta).toBe('1547.00');
  });

  it('calls M2 workflow endpoints with relative URLs and typed payloads (WI-0034)', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const versionId = '22222222-2222-4222-8222-222222222222';
    const taskId = '33333333-3333-4333-8333-333333333333';
    const commentId = '44444444-4444-4444-8444-444444444444';
    const notifId = '55555555-5555-4555-8555-555555555555';
    const userId = '66666666-6666-4666-8666-666666666666';

    let step = 0;
    const { fetchImpl, calls } = fakeFetch(() => {
      step += 1;
      if (step === 1) {
        return {
          status: 200,
          body: {
            companyId,
            actorRole: 'owner',
            members: [],
            planVersions: [],
            tasks: [],
            comments: [],
            notifications: [],
          },
        };
      }
      if (step === 2) {
        return {
          status: 201,
          body: { userId, email: 'rev@onefpa.test', displayName: 'Reviewer', role: 'reviewer' },
        };
      }
      if (step === 3 || step === 4) {
        return {
          status: step === 3 ? 201 : 200,
          body: {
            id: taskId,
            companyId,
            scenarioId: versionId,
            scenarioName: 'Base Forecast',
            planVersionId: versionId,
            versionNo: 1,
            versionLabel: 'Base Forecast v1',
            title: 'Approve Q1',
            status: step === 3 ? 'draft' : 'submitted',
            version: step === 3 ? 1 : 2,
            createdBy: userId,
            createdByName: 'Owner',
            assigneeId: null,
            assigneeName: null,
            submittedBy: step === 3 ? null : userId,
            submittedAt: step === 3 ? null : '2026-11-25T12:00:00.000Z',
            decidedBy: null,
            decidedByName: null,
            decidedAt: null,
            decisionReason: null,
            createdAt: '2026-11-25T12:00:00.000Z',
            updatedAt: '2026-11-25T12:00:00.000Z',
          },
        };
      }
      if (step === 5) {
        return {
          status: 201,
          body: {
            id: commentId,
            companyId,
            planVersionId: versionId,
            versionNo: 1,
            scenarioName: 'Base Forecast',
            anchorKind: 'cell',
            anchorKey: 'cell:4000:P01',
            accountCode: '4000',
            periodCode: 'P01',
            statementLineKey: null,
            authorId: userId,
            authorName: 'Owner',
            authorEmail: 'owner@onefpa.test',
            body: 'Check @rev@onefpa.test',
            mentionedUserIds: [userId],
            createdAt: '2026-11-25T12:00:00.000Z',
          },
        };
      }
      return {
        status: 200,
        body: {
          id: notifId,
          companyId,
          recipientId: userId,
          jobId: versionId,
          eventKind: 'mention',
          planVersionId: versionId,
          taskId: null,
          commentId,
          title: 'Mentioned on cell:4000:P01',
          body: 'Check @rev@onefpa.test',
          readAt: '2026-11-25T12:01:00.000Z',
          createdAt: '2026-11-25T12:00:00.000Z',
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const overview = await client.getWorkflowOverview(companyId, { scenario: 'Base Forecast' });
    expect(overview.actorRole).toBe('owner');
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/workflow?scenario=Base+Forecast`);

    const member = await client.addCompanyMember(companyId, {
      email: 'rev@onefpa.test',
      displayName: 'Reviewer',
      role: 'reviewer',
    });
    expect(member.role).toBe('reviewer');
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/members`);

    const createdTask = await client.createApprovalTask(companyId, {
      planVersionId: versionId,
      title: 'Approve Q1',
    });
    expect(createdTask.status).toBe('draft');
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/workflow/approvals`);

    const submitted = await client.transitionApprovalTask(companyId, taskId, {
      targetStatus: 'submitted',
      expectedVersion: 1,
    });
    expect(submitted.status).toBe('submitted');
    expect(calls[3]?.url).toBe(`/api/companies/${companyId}/workflow/approvals/${taskId}/transition`);

    const comment = await client.createWorkflowComment(companyId, {
      planVersionId: versionId,
      anchor: { kind: 'cell', accountCode: '4000', periodCode: 'P01' },
      body: 'Check @rev@onefpa.test',
    });
    expect(comment.anchorKey).toBe('cell:4000:P01');
    expect(calls[4]?.url).toBe(`/api/companies/${companyId}/workflow/comments`);

    const readNotif = await client.markNotificationRead(companyId, notifId);
    expect(readNotif.readAt).toBe('2026-11-25T12:01:00.000Z');
    expect(calls[5]?.url).toBe(
      `/api/companies/${companyId}/workflow/notifications/${notifId}/read`,
    );
  });

  it('calls the Workforce workspace, save, preview, and commit routes with canonical string decimal payloads (WI-0035)', async () => {
    const companyId = String(COMPANY['companyId']);
    const posId = '44444444-4444-4444-8444-444444444444';
    const scenarioId = '55555555-5555-4555-8555-555555555555';
    const planVersionId = '66666666-6666-4666-8666-666666666666';

    const sampleWorkspace = {
      companyId,
      fiscalYear: 2026,
      currency: 'USD',
      currencyScale: 2,
      actorRole: 'owner',
      moduleSpec: {
        moduleKey: 'workforce',
        moduleName: 'Workforce & Headcount Compensation',
        version: '2.0.0',
        dimensions: ['department', 'position', 'account'],
        driverKinds: ['fixed'],
        recommendedStatementLineKeys: ['pl.opex.payroll'],
        inputColumns: [],
        reportPackSections: ['headcount_fte'],
      },
      periods: ['P01', 'P02'],
      accounts: [{ code: '5100', name: 'Direct Engineering Payroll', type: 'expense' }],
      positions: [
        {
          id: posId,
          positionCode: 'ENG-001',
          title: 'Senior Engineer',
          departmentName: 'Engineering',
          accountCode: '5100',
          accountName: 'Direct Engineering Payroll',
          startPeriodCode: 'P01',
          endPeriodCode: null,
          fte: '1.00',
          annualSalary: '120000.00',
          burdenRate: '0.20',
          bonusRate: '0.00',
          rampFirstPeriodPct: '1.00',
          meritPeriodCode: null,
          meritIncreasePct: '0.00',
          status: 'active',
          createdAt: '2026-11-25T12:00:00.000Z',
          updatedAt: '2026-11-25T12:00:00.000Z',
        },
      ],
    };

    const samplePreview = {
      companyId,
      fiscalYear: 2026,
      currency: 'USD',
      currencyScale: 2,
      periods: ['P01', 'P02'],
      positionPeriodRows: [],
      positionSummaries: [],
      departmentSummaries: [],
      fteByPeriod: { P01: '1.00', P02: '1.00' },
      costByPeriod: { P01: '12000.00', P02: '12000.00' },
      grandTotalFteMonths: '2.00',
      grandTotalCost: '24000.00',
      compiledDrivers: [],
      driverPlan: {
        fiscalYear: 2026,
        currencyScale: 2,
        periods: ['P01', 'P02'],
        lines: [],
        totalsByAccount: { '5100': '24000.00' },
        totalsByPeriod: { P01: '12000.00', P02: '12000.00' },
        grandTotal: '24000.00',
      },
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.url.includes('/workforce/commit')) {
        return {
          status: 201,
          body: {
            preview: samplePreview,
            commit: {
              scenarioId,
              scenarioName: 'Budget FY2026',
              scenarioKind: 'budget',
              planVersionId,
              versionNo: 1,
              lineCount: 2,
              grandTotal: '24000.00',
              totalsByAccount: { '5100': '24000.00' },
            },
          },
        };
      }
      if (req.url.includes('/workforce/preview')) {
        return { status: 200, body: samplePreview };
      }
      return { status: 200, body: sampleWorkspace };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const ws = await client.getWorkforceWorkspace(companyId, { year: 2026 });
    expect(ws.fiscalYear).toBe(2026);
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/workforce?year=2026`);

    const saved = await client.saveWorkforcePositions(companyId, {
      fiscalYear: 2026,
      positions: ws.positions.map(({ id: _id, accountName: _an, createdAt: _c, updatedAt: _u, ...p }) => p),
    });
    expect(saved.positions[0]?.annualSalary).toBe('120000.00');
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/workforce/positions`);

    const preview = await client.previewWorkforcePlan(companyId, { fiscalYear: 2026 });
    expect(preview.grandTotalCost).toBe('24000.00');
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/workforce/preview`);

    const committed = await client.commitWorkforcePlan(companyId, {
      fiscalYear: 2026,
      scenarioName: 'Budget FY2026',
      scenarioKind: 'budget',
      saveRoster: true,
    });
    expect(committed.commit.grandTotal).toBe('24000.00');
    expect(calls[3]?.url).toBe(`/api/companies/${companyId}/workforce/commit`);
  });

  it('calls M2 Flux Analysis and PVM Bridge endpoints with relative URLs and canonical decimal strings (WI-0036)', async () => {
    const companyId = String(COMPANY['companyId']);
    let step = 0;
    const { fetchImpl, calls } = fakeFetch(() => {
      step += 1;
      if (step === 1) {
        return {
          status: 200,
          body: {
            companyId,
            fiscalYear: 2026,
            throughPeriodCode: 'P01',
            scenarioId: null,
            scenarioName: 'Budget FY2026',
            planVersionId: null,
            versionNo: 1,
            hasPlan: true,
            minAbsVariance: '100.00',
            topN: 5,
            totalPlannedAccounts: 2,
            materialCount: 1,
            otherPlannedCount: 1,
            drivers: [
              {
                rank: 1,
                accountCode: '4000',
                accountName: 'Service revenue',
                accountType: 'revenue',
                actual: '11850.00',
                plan: '10000.00',
                varianceAmount: '1850.00',
                absVarianceAmount: '1850.00',
                variancePctKind: 'computed',
                variancePctFormatted: '18.50%',
                shareOfAbsVariancePct: '75.00%',
                favorability: 'favorable',
                isMaterial: true,
              },
            ],
            unplannedAccounts: [],
            bridge: {
              planTotal: '16000.00',
              topDriversVariance: '1850.00',
              otherPlannedVariance: '-100.00',
              plannedVarianceTotal: '1750.00',
              plannedActualTotal: '17750.00',
              unplannedActualTotal: '0.00',
              actualTotal: '17750.00',
              totalAbsPlannedVariance: '1950.00',
              revenueVariance: '1850.00',
              expenseVariance: '-100.00',
              netOperatingVariance: '1950.00',
              tieOutValid: true,
            },
          },
        };
      }
      return {
        status: 200,
        body: {
          companyId,
          fiscalYear: 2026,
          periodCode: 'P01',
          baseCurrency: 'USD',
          scenarioName: null,
          totalPlanUnits: '200.00',
          totalActualUnits: '230.00',
          totalPlanRevenue: '3000.00',
          totalActualRevenue: '3410.00',
          totalVariance: '410.00',
          variancePct: '13.67%',
          variancePctStatus: 'computed',
          priceVariance: '10.00',
          volumeVariance: '450.00',
          mixVariance: '-50.00',
          invariantPassed: true,
          invariantDelta: '0',
          items: [
            {
              key: 'SKU_A',
              label: 'Enterprise Seat',
              planUnits: '100.00',
              planPrice: '10.00',
              actualUnits: '120.00',
              actualPrice: '11.00',
              planRevenue: '1000.00',
              actualRevenue: '1320.00',
              totalVariance: '320.00',
              priceEffect: '120.00',
              volumeAtPlanPrice: '200.00',
              mixContribution: '-25.00',
              favorability: 'favorable',
            },
          ],
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const flux = await client.getFluxAnalysis(companyId, {
      period: 'P01',
      fiscalYear: 2026,
      minAbs: '100.00',
      topN: 5,
    });
    expect(calls[0]?.url).toBe(
      `/api/companies/${companyId}/variance/flux?period=P01&year=2026&minAbs=100.00&topN=5`,
    );
    expect(flux.bridge.tieOutValid).toBe(true);
    expect(flux.drivers[0]?.shareOfAbsVariancePct).toBe('75.00%');

    const pvm = await client.computePvmBridge(companyId, {
      periodCode: 'P01',
      fiscalYear: 2026,
      items: [
        {
          key: 'SKU_A',
          label: 'Enterprise Seat',
          planUnits: '100',
          planPrice: '10.00',
          actualUnits: '120',
          actualPrice: '11.00',
        },
      ],
    });
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/variance/pvm`);
    expect(calls[1]?.method).toBe('POST');
    expect(pvm.invariantPassed).toBe(true);
    expect(pvm.priceVariance).toBe('10.00');
    expect(pvm.mixVariance).toBe('-50.00');
  });

  it('fetches Dashboards v1 summary with period/year/template query params and preserves money strings', async () => {
    const companyId = String(COMPANY['companyId']);
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 200,
      body: {
        companyId,
        companyName: 'Northwind Holdings Inc.',
        baseCurrency: 'USD',
        currencyScale: 2,
        range: { fromPeriodCode: 'P01', throughPeriodCode: 'P04', fiscalYear: 2026 },
        hasActuals: true,
        hasPlan: true,
        scenarioName: 'Budget FY2026',
        versionNo: 1,
        articulation: { valid: true, checks: [] },
        kpis: [
          {
            key: 'pnl.revenue',
            label: 'Revenue (YTD)',
            category: 'profitability',
            formula: 'SUM(pl.revenue.*)',
            sourceKeys: ['pl.revenue.product'],
            boardPackKey: 'statement:pnl.revenue',
            unit: 'currency',
            format: 'currency',
            basis: 'ytd',
            phase: 'M2',
            value: '1200.00',
            formattedValue: '1200.00',
            status: 'computed',
          },
        ],
        trend: [
          {
            periodCode: 'P01',
            periodNo: 1,
            fiscalYear: 2026,
            revenue: '300.00',
            ebitda: '90.00',
            netIncome: '63.00',
            operatingCashFlow: '75.00',
            endingCash: '500.00',
            revenueBarPct: 60,
            ebitdaBarPct: 18,
            cashBarPct: 100,
            ebitdaPositive: true,
            cashPositive: true,
          },
        ],
        reportBuilder: {
          templateId: 'cash_and_runway',
          templateLabel: 'Cash & Liquidity Brief',
          blockCount: 1,
          citedBlockCount: 1,
          unlinkedBlockCount: 0,
          citationCoveragePct: '100.00%',
          blocks: [
            {
              id: 'cash-end',
              kind: 'metric',
              title: 'Ending Cash Balance',
              citationKey: 'cf.ending_cash',
              unit: 'currency',
              value: '500.00',
              formattedValue: '500.00',
              status: 'computed',
              cited: true,
            },
          ],
        },
        sources: [],
      },
    }));

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const summary = await client.getDashboardSummary(companyId, {
      period: 'P04',
      fiscalYear: 2026,
      template: 'cash_and_runway',
    });

    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url).toBe(
      `/api/companies/${companyId}/dashboards?period=P04&year=2026&template=cash_and_runway`,
    );
    expect(calls[0]?.headers['authorization']).toBe('Bearer token-123');
    expect(typeof summary.kpis[0]?.value).toBe('string');
    expect(summary.kpis[0]?.formattedValue).toBe('1200.00');
    expect(summary.reportBuilder.citationCoveragePct).toBe('100.00%');
  });

  it('lists and applies M2 data-only industry packs via relative endpoints', async () => {
    const companyId = String(COMPANY['companyId']);
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.method === 'GET') {
        return {
          status: 200,
          body: {
            companyId,
            packs: [
              {
                key: 'saas',
                name: 'SaaS / Tech',
                version: '2.1.1',
                description: 'SaaS revenue and unit economics template.',
                defaultCalendar: '12month',
                defaultCurrencyHint: 'USD',
                localeHint: 'en-US',
                dataOnly: true,
                sha256ManifestHash: 'a'.repeat(64),
                accounts: [],
                drivers: [],
                kpis: [],
                layouts: [],
              },
            ],
          },
        };
      }
      return {
        status: 201,
        body: {
          companyId,
          packKey: 'saas',
          packVersion: '2.1.1',
          inserted: 7,
          updated: 0,
          accounts: [],
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const catalog = await client.listIndustryPacks(companyId);
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/packs`);
    expect(catalog.packs[0]?.dataOnly).toBe(true);

    const applied = await client.applyIndustryPack(companyId, 'saas');
    expect(calls[1]?.method).toBe('POST');
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/packs/saas/apply`);
    expect(applied.inserted).toBe(7);
  });

  it('calls M2 Connectors endpoints with relative URLs, write-only secrets, and string decimal totals (WI-0040)', async () => {
    const companyId = String(COMPANY['companyId']);
    const connectorId = '77777777-7777-4777-8777-777777777777';
    const runId = '88888888-8888-4888-8888-888888888888';
    const connectorSummary = {
      id: connectorId,
      companyId,
      sourceSystem: 'google_sheets' as const,
      name: 'Sheets Primary GL',
      externalRef: 'sheet-abc-123',
      syncCursor: null,
      status: 'active' as const,
      lastSyncedAt: null,
      createdAt: '2026-11-26T00:00:00.000Z',
      updatedAt: '2026-11-26T00:00:00.000Z',
    };
    const runSummary = {
      id: runId,
      companyId,
      connectorId,
      sourceSystem: 'google_sheets' as const,
      connectorName: 'Sheets Primary GL',
      mode: 'incremental' as const,
      status: 'completed' as const,
      cursorBefore: null,
      cursorAfter: '2026-04-30',
      sourceHash: 'e'.repeat(64),
      rowsPulled: 2,
      rowsImported: 2,
      rowsQuarantined: 0,
      totalDebits: '1500.00',
      totalCredits: '1500.00',
      reconciliationStatus: 'matched' as const,
      reconciliationReason: null,
      importBatchId: '99999999-9999-4999-8999-999999999999',
      replacedRunId: null,
      startedAt: '2026-11-26T00:01:00.000Z',
      completedAt: '2026-11-26T00:01:01.000Z',
    };

    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.url.endsWith('/connectors') && call.method === 'GET') {
        return {
          status: 200,
          body: {
            companyId,
            baseCurrency: 'USD',
            connectors: [connectorSummary],
            recentRuns: [runSummary],
          },
        };
      }
      if (call.url.endsWith('/connectors') && call.method === 'POST') {
        return { status: 201, body: connectorSummary };
      }
      if (call.url.endsWith(`/connectors/${connectorId}/runs`)) {
        return { status: 200, body: { companyId, connector: connectorSummary, runs: [runSummary] } };
      }
      if (call.url.endsWith(`/connectors/${connectorId}/sync`)) {
        return {
          status: 201,
          body: {
            companyId,
            connector: { ...connectorSummary, syncCursor: '2026-04-30' },
            run: runSummary,
            normalizedEntries: [],
            importResult: null,
          },
        };
      }
      return {
        status: 403,
        body: {
          error: {
            code: 'TENANT_FORBIDDEN',
            userMessage: 'Only workspace owners or editors may configure or run external connectors.',
            httpStatus: 403,
            details: {},
          },
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const overview = await client.listConnectors(companyId);
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/connectors`);
    expect(overview.recentRuns[0]?.totalDebits).toBe('1500.00');
    expect(typeof overview.recentRuns[0]?.totalDebits).toBe('string');

    const created = await client.createConnector(companyId, {
      sourceSystem: 'google_sheets',
      name: 'Sheets Primary GL',
      externalRef: 'sheet-abc-123',
      credentialSecret: 'sandbox-oauth-token-sheets-001',
    });
    expect(calls[1]?.method).toBe('POST');
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/connectors`);
    expect(JSON.stringify(created)).not.toContain('sandbox-oauth-token-sheets-001');
    expect(JSON.stringify(created)).not.toContain('credential_ref');

    const runs = await client.listConnectorRuns(companyId, connectorId);
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/connectors/${connectorId}/runs`);
    expect(runs.runs).toHaveLength(1);

    const synced = await client.syncConnector(companyId, connectorId, {
      mode: 'incremental',
      cursor: '2026-04-30',
      payload: {
        sourceSystem: 'google_sheets',
        rows: [
          {
            entryRef: 'GS-1',
            date: '2026-04-05',
            period: 'P04',
            accountCode: '001200',
            description: 'Cash receipt',
            debit: '1500.00',
            credit: '',
            dims: {},
          },
          {
            entryRef: 'GS-1',
            date: '2026-04-05',
            period: 'P04',
            accountCode: '4000',
            description: 'Revenue',
            debit: '',
            credit: '1500.00',
            dims: {},
          },
        ],
      },
    });
    expect(calls[3]?.method).toBe('POST');
    expect(calls[3]?.url).toBe(`/api/companies/${companyId}/connectors/${connectorId}/sync`);
    expect(synced.run.status).toBe('completed');

    await expect(client.listConnectorRuns(companyId, 'forbidden-connector')).rejects.toMatchObject({
      code: 'TENANT_FORBIDDEN',
      httpStatus: 403,
    });
  });

  it('calls NetSuite & Dynamics 365 M3 ERP connector endpoints with write-only secrets and string decimal totals (WI-0055C)', async () => {
    const companyId = String(COMPANY['companyId']);
    const nsId = '77777777-7777-4777-8777-777777777778';
    const d365Id = '77777777-7777-4777-8777-777777777779';
    const nsSummary = {
      id: nsId,
      companyId,
      sourceSystem: 'netsuite' as const,
      name: 'NetSuite US Parent',
      externalRef: '9001234_SB1',
      syncCursor: null,
      status: 'active' as const,
      lastSyncedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const d365Run = {
      id: '88888888-8888-4888-8888-888888888889',
      companyId,
      connectorId: d365Id,
      sourceSystem: 'dynamics_365' as const,
      connectorName: 'D365 Finance USMF',
      mode: 'incremental' as const,
      status: 'completed' as const,
      cursorBefore: null,
      cursorAfter: 'd365-cursor-01',
      sourceHash: 'd'.repeat(64),
      rowsPulled: 4,
      rowsImported: 4,
      rowsQuarantined: 0,
      totalDebits: '3625.75',
      totalCredits: '3625.75',
      reconciliationStatus: 'matched' as const,
      reconciliationReason: null,
      importBatchId: '99999999-9999-4999-8999-999999999998',
      replacedRunId: null,
      startedAt: '2026-12-01T00:01:00.000Z',
      completedAt: '2026-12-01T00:01:01.000Z',
    };

    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.url.endsWith('/connectors') && call.method === 'POST') {
        return { status: 201, body: nsSummary };
      }
      if (call.url.endsWith(`/connectors/${d365Id}/sync`) && call.method === 'POST') {
        return {
          status: 201,
          body: {
            companyId,
            connector: { ...nsSummary, id: d365Id, sourceSystem: 'dynamics_365', name: 'D365 Finance USMF' },
            run: d365Run,
            normalizedEntries: [],
            importResult: null,
          },
        };
      }
      return {
        status: 422,
        body: {
          error: {
            code: 'VALIDATION_FAILED',
            userMessage: 'Invalid sourceSystem',
            httpStatus: 422,
            details: {},
          },
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const createdNs = await client.createConnector(companyId, {
      sourceSystem: 'netsuite',
      name: 'NetSuite US Parent',
      externalRef: '9001234_SB1',
      credentialSecret: 'sandbox-netsuite-tba-secret-01',
    });
    expect(calls[0]?.method).toBe('POST');
    expect(createdNs.sourceSystem).toBe('netsuite');
    expect(JSON.stringify(createdNs)).not.toContain('sandbox-netsuite-tba-secret-01');

    const syncedD365 = await client.syncConnector(companyId, d365Id, {
      mode: 'incremental',
      cursor: 'd365-cursor-01',
      payload: {
        sourceSystem: 'dynamics_365',
        currency: 'USD',
        journals: [
          {
            journalBatchNumber: 'D365-BATCH-0041',
            journalNumber: 'D365-2026-041',
            transDate: '2026-04-09',
            period: 'P04',
            currencyCode: 'USD',
            description: 'US operating payroll run',
            lines: [
              {
                mainAccount: '5000',
                amountCurDebit: '3200.00',
                amountCurCredit: '0.00',
                dimensions: { CostCenter: 'ENG' },
                text: 'Cloud payroll',
              },
              {
                mainAccount: '001200',
                amountCurDebit: '0.00',
                amountCurCredit: '3200.00',
                dimensions: { CostCenter: 'CORP' },
                text: 'Cash payout',
              },
            ],
          },
        ],
      },
    });
    expect(syncedD365.run.sourceSystem).toBe('dynamics_365');
    expect(typeof syncedD365.run.totalDebits).toBe('string');
    expect(syncedD365.run.totalDebits).toBe('3625.75');
  });

  it('calls M2 Onboarding pipeline endpoints with relative URLs and string money (WI-0042)', async () => {
    const companyId = String(COMPANY['companyId']);
    const sampleValidation = {
      companyId,
      sourceHash: 'f'.repeat(64),
      asOfDate: '2026-11-26',
      rowsIn: 10,
      importableCount: 8,
      quarantinedCount: 2,
      rowAccountingTies: true,
      duplicatesDetected: 0,
      entryCount: 4,
      totalDebits: '58000.00',
      totalCredits: '58000.00',
      coveredPeriods: ['FY2026 P01', 'FY2026 P02', 'FY2026 P04'],
      missingInteriorPeriods: ['FY2026 P03'],
      leadingZeroCollisions: [],
      quarantineBreakdown: [
        { category: 'BLANK_ROW', count: 1 },
        { category: 'SUMMARY_TOTAL_ROW', count: 1 },
      ],
      quarantined: [
        { rowNo: 10, reason: 'BLANK_ROW' },
        { rowNo: 11, reason: 'SUMMARY_TOTAL_ROW' },
      ],
      anomalies: [],
      suggestions: [
        {
          sourceCode: 'OPS-CASH',
          rowCount: 3,
          sampleValues: ['Customer collection'],
          currentStatus: 'unmapped' as const,
          currentAccountCode: null,
          suggestedAccountCode: '1000',
          suggestedAccountName: 'Operating Cash',
          matchRule: 'token_name_match' as const,
          confidenceScore: 74,
          reason: 'Deterministic keyword match with 1000 — Operating Cash',
          requiresHumanApproval: true as const,
        },
      ],
      availableAccounts: [{ code: '1000', name: 'Operating Cash' }],
      goLiveStatus: 'ready_with_warnings' as const,
      blockers: [],
      warnings: ['Potential exception — review: missing P03'],
    };

    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.url.endsWith('/onboarding/validate')) {
        return { status: 200, body: sampleValidation };
      }
      if (call.url.endsWith('/onboarding/mappings/approve')) {
        return {
          status: 201,
          body: {
            companyId,
            effectiveFrom: '2026-11-26',
            written: 1,
            unchanged: 0,
            validation: sampleValidation,
          },
        };
      }
      return {
        status: 200,
        body: {
          companyId,
          mode: 'dry_run',
          rehearsalHash: 'c'.repeat(64),
          sourceHash: 'f'.repeat(64),
          validation: sampleValidation,
          committed: null,
          trialBalanceAfter: {
            isBalanced: true,
            totalDebit: '58000.00',
            totalCredit: '58000.00',
            accountCount: 4,
          },
          executedAt: '2026-11-26T05:30:00.000Z',
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const validated = await client.validateOnboarding(companyId, {
      csvText: 'entry_ref,date,account_code,description,debit,credit\n',
    });
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/onboarding/validate`);
    expect(validated.rowAccountingTies).toBe(true);
    expect(typeof validated.totalDebits).toBe('string');

    const approved = await client.approveOnboardingMappings(companyId, {
      csvText: 'entry_ref,date,account_code,description,debit,credit\n',
      entries: [
        {
          sourceCode: 'OPS-CASH',
          status: 'mapped',
          accountCode: '1000',
          quarantineReason: null,
        },
      ],
    });
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/onboarding/mappings/approve`);
    expect(approved.written).toBe(1);

    const rehearsed = await client.rehearseOnboarding(companyId, {
      mode: 'dry_run',
      sourceFilename: 'partner.csv',
      csvText: 'entry_ref,date,account_code,description,debit,credit\n',
    });
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/onboarding/rehearse`);
    expect(rehearsed.trialBalanceAfter.totalDebit).toBe('58000.00');

    const sampleChecklist = {
      companyId,
      actorRole: 'owner',
      steps: [
        { id: 'company_setup', done: true, evidence: '12 periods active.', actionPath: '/setup' },
        { id: 'chart_of_accounts', done: true, evidence: '6 accounts active.', actionPath: '/coa-mapper' },
        { id: 'actuals_import', done: true, evidence: '1 actuals batch.', actionPath: '/import' },
        { id: 'plan_baseline', done: true, evidence: '1 current plan.', actionPath: '/model-grid' },
        { id: 'owner_signoff', done: true, evidence: 'Signed off.', actionPath: '/setup' },
      ],
      completedCount: 5,
      totalCount: 5,
      readyForSignoff: true,
      isComplete: true,
      signedOffAt: '2026-11-26T05:40:00.000Z',
      signedOffByName: 'Owner',
    };
    const { fetchImpl: checklistFetch, calls: checklistCalls } = fakeFetch(() => ({
      status: 200,
      body: sampleChecklist,
    }));
    const checklistClient = createApiClient({ getToken: () => 'token-123', fetchImpl: checklistFetch });
    const loadedChecklist = await checklistClient.getOnboardingChecklist(companyId);
    const signedChecklist = await checklistClient.signOffOnboardingChecklist(companyId);
    expect(checklistCalls[0]?.url).toBe(`/api/companies/${companyId}/onboarding/checklist`);
    expect(checklistCalls[1]?.url).toBe(`/api/companies/${companyId}/onboarding/checklist/signoff`);
    expect(loadedChecklist.completedCount).toBe(5);
    expect(signedChecklist.isComplete).toBe(true);
  });

  it('calls M3 close management endpoints with relative URLs and surfaces PERIOD_LOCKED (WI-0045)', async () => {
    const companyId = String(COMPANY['companyId']);
    const periodId = '55555555-5555-4555-8555-555555555555';
    const cycleId = '66666666-6666-4666-8666-666666666666';
    const taskId = '77777777-7777-4777-8777-777777777777';

    const sampleCloseWorkspace = {
      companyId,
      actorRole: 'owner',
      selectedFiscalYear: 2026,
      selectedPeriodCode: 'P01',
      selectedPeriodId: periodId,
      periods: [
        {
          periodId,
          fiscalYear: 2026,
          periodNo: 1,
          periodCode: 'P01',
          label: 'Jan 2026',
          startDate: '2026-01-01',
          endDate: '2026-01-31',
          lockStatus: 'open',
          lockUpdatedAt: null,
          hasCycle: true,
          derivedStatus: 'in_progress',
          completionPct: '50.00',
          signedOffCount: 1,
          totalTasks: 2,
        },
      ],
      templates: [],
      cycle: {
        id: cycleId,
        periodId,
        periodCode: 'P01',
        fiscalYear: 2026,
        createdAt: '2026-11-26T00:00:00.000Z',
      },
      statusSummary: {
        derivedStatus: 'in_progress',
        lockStatus: 'open',
        totalTasks: 2,
        signedOffCount: 1,
        inProgressCount: 0,
        pendingCount: 1,
        reopenedCount: 0,
        completionPct: '50.00',
        reconciliationPassed: true,
        readyForHardClose: false,
        incompleteTaskKeys: ['reconcile_tb'],
      },
      reconciliation: {
        passed: true,
        trialBalanceBalanced: true,
        unmappedOrQuarantinedCount: 0,
        statementArticulationValid: true,
        hasActualsInPeriod: true,
        issues: [],
      },
      tasks: [],
      lockEvents: [],
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.url.endsWith('/close/templates')) {
        return { status: 200, body: { companyId, templates: [] } };
      }
      return { status: 200, body: sampleCloseWorkspace };
    });
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const ws = await client.getCloseWorkspace(companyId, { year: 2026, period: 'P01' });
    await client.upsertCloseTemplates(companyId, {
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
    });
    await client.initializeCloseCycle(companyId, { fiscalYear: 2026, periodCode: 'P01' });
    await client.transitionCloseTask(companyId, cycleId, taskId, {
      action: 'sign_off',
      expectedVersion: 1,
      note: 'Verified',
    });
    await client.transitionPeriodLock(companyId, periodId, {
      action: 'soft_close',
      reason: 'Close window started',
    });

    expect(ws.statusSummary.completionPct).toBe('50.00');
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/close?year=2026&period=P01`);
    expect(calls[1]?.method).toBe('PUT');
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/close/templates`);
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/close/cycles`);
    expect(calls[3]?.url).toBe(
      `/api/companies/${companyId}/close/cycles/${cycleId}/tasks/${taskId}/transition`,
    );
    expect(calls[4]?.url).toBe(`/api/companies/${companyId}/close/periods/${periodId}/lock`);

    const { fetchImpl: lockedFetch } = fakeFetch(() => ({
      status: 409,
      body: {
        error: {
          code: 'PERIOD_LOCKED',
          userMessage: 'Period P02 is hard-closed.',
          details: {},
        },
      },
    }));
    const lockedClient = createApiClient({ getToken: () => 'token-123', fetchImpl: lockedFetch });
    await expect(
      lockedClient.commitImport(companyId, {
        kind: 'actuals',
        sourceFilename: 'late.csv',
        csvText: 'a,b',
      }),
    ).rejects.toMatchObject({ code: 'PERIOD_LOCKED' });
  });

  it('calls M3 exception-inbox, scan, transition, and rectification routes through tenant-scoped relative URLs (WI-0046)', async () => {
    const companyId = String(COMPANY['companyId']);
    const findingId = '44444444-4444-4444-8444-444444444444';
    const sampleWorkspace = {
      companyId,
      actorRole: 'owner',
      selectedFiscalYear: 2026,
      selectedPeriodCode: 'P04',
      selectedPeriodId: '22222222-2222-4222-8222-222222222222',
      periods: [],
      members: [],
      catalog: [],
      metrics: {
        totalFindings: 1,
        openCount: 1,
        highSeverityOpenCount: 0,
        unassignedOpenCount: 1,
        correctedPendingVerifyCount: 0,
        waivedCount: 0,
        closedOrVerifiedCount: 0,
      },
      lastScan: null,
      findings: [],
      recentEvents: [],
    };
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: sampleWorkspace }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    const ws = await client.getExceptionsWorkspace(companyId, { year: 2026, period: 'P04' });
    await client.scanCompanyExceptions(companyId, { fiscalYear: 2026, periodCode: 'P04' });
    await client.transitionExceptionFinding(companyId, findingId, {
      action: 'acknowledge',
      expectedVersion: 1,
    });
    await client.rectifyExceptionFinding(companyId, findingId, {
      mode: 'post_reversal',
      expectedVersion: 2,
      targetPeriodCode: 'P04',
    });

    expect(ws.selectedPeriodCode).toBe('P04');
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/exceptions?year=2026&period=P04`);
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/exceptions/scan`);
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/exceptions/${findingId}/transition`);
    expect(calls[3]?.url).toBe(`/api/companies/${companyId}/exceptions/${findingId}/rectify`);
  });

  it('calls M3 consolidation entity, ownership, fx-rate, ic-rule, revaluation, and run routes (WI-0047)', async () => {
    const companyId = String(COMPANY['companyId']);
    const { fetchImpl, calls } = fakeFetch(() => ({
      status: 200,
      body: {
        companyId,
        baseCurrency: 'USD',
        entities: [],
        ownerships: [],
        fxRates: [],
        icRules: [],
        latestRun: null,
        recentRuns: [],
      },
    }));
    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });

    await client.getConsolidationWorkspace(companyId);
    await client.createConsolidationEntity(companyId, {
      code: 'ENT-UK',
      name: 'UK Sub',
      currency: 'GBP',
      parentEntityCode: 'ENT-US',
    });
    await client.upsertEntityOwnership(companyId, {
      parentEntityCode: 'ENT-US',
      childEntityCode: 'ENT-UK',
      ownershipPct: '80',
      method: 'full',
      effectiveFrom: PeriodDateSchema.parse('2026-01-01'),
    });
    await client.upsertFxRate(companyId, {
      baseCurrency: 'GBP',
      quoteCurrency: 'USD',
      rateType: 'closing',
      asOfDate: PeriodDateSchema.parse('2026-01-31'),
      rate: '1.2800',
      source: 'ecb',
    });
    await client.createIntercompanyRule(companyId, {
      fromEntityCode: 'ENT-US',
      fromAccountCode: '1150',
      toEntityCode: 'ENT-UK',
      toAccountCode: '2150',
      ruleType: 'ic_receivable_payable',
      description: 'US-UK AR/AP',
    });
    await client.previewFxRevaluation(companyId, {
      functionalCurrency: 'USD',
      items: [
        {
          itemKey: 'AR-1',
          entityCode: 'ENT-US',
          accountCode: '1100',
          accountType: 'asset',
          foreignCurrency: 'EUR',
          functionalCurrency: 'USD',
          foreignAmount: '1000.00',
          bookingRate: '1.0800',
          periodEndRate: '1.1000',
          settled: false,
        },
      ],
    });
    await client.runConsolidation(companyId, { periodCode: 'P01', fiscalYear: 2026 });

    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/consolidation`);
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/consolidation/entities`);
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/consolidation/ownerships`);
    expect(calls[3]?.url).toBe(`/api/companies/${companyId}/consolidation/fx-rates`);
    expect(calls[4]?.url).toBe(`/api/companies/${companyId}/consolidation/ic-rules`);
    expect(calls[5]?.url).toBe(`/api/companies/${companyId}/consolidation/fx-revaluation`);
    expect(calls[6]?.url).toBe(`/api/companies/${companyId}/consolidation/runs`);
  });

  it('calls all 6 M3 AI intelligence endpoints with string-only Zod validation and typed 429/403 errors (WI-R6)', async () => {
    const companyId = String(COMPANY['companyId']);
    const policyId = '55555555-5555-4555-8555-555555555555';
    const commentaryId = '66666666-6666-4666-8666-666666666666';
    const periodId = '77777777-7777-4777-8777-777777777777';
    const userId = '88888888-8888-4888-8888-888888888888';

    const samplePolicy = {
      id: policyId,
      companyId,
      aiEnabled: false,
      consentNoticeVersion: 'v1',
      consentRecordedAt: null,
      consentRecordedBy: null,
      maxRequestsPerHour: 60,
      updatedAt: '2026-11-28T00:00:00.000Z',
    };
    const sampleCommentary = {
      id: commentaryId,
      companyId,
      periodId,
      statementLineKey: 'pl.revenue',
      versionNo: 1,
      status: 'ai_draft',
      provenance: 'deterministic_fallback',
      disclosure: 'AI-drafted — verify before use',
      sentences: [
        {
          text: 'Revenue for P12 is 12500.00 [cite:statement:pl.revenue:P12].',
          citationKeys: ['statement:pl.revenue:P12'],
        },
      ],
      citationCoveragePct: '100.00%',
      createdAt: '2026-11-28T00:00:00.000Z',
      approvedAt: null,
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.url.endsWith('/ai/policy')) {
        const isPut = req.method === 'PUT';
        return {
          status: 200,
          body: {
            ...samplePolicy,
            aiEnabled: isPut,
            consentRecordedAt: isPut ? '2026-11-28T01:00:00.000Z' : null,
            consentRecordedBy: isPut ? userId : null,
          },
        };
      }
      if (req.url.endsWith('/ai/commentary/generate')) {
        return {
          status: 201,
          body: {
            commentary: sampleCommentary,
            mode: 'deterministic_fallback',
            redactionCount: 0,
          },
        };
      }
      if (req.url.endsWith('/transition')) {
        return {
          status: 200,
          body: {
            ...sampleCommentary,
            status: 'approved',
            approvedAt: '2026-11-28T02:00:00.000Z',
          },
        };
      }
      if (req.url.endsWith('/ai/nlq')) {
        return {
          status: 200,
          body: {
            intent: 'statement_metric',
            targetKeys: ['pl.revenue'],
            periodCode: 'P12',
            fiscalYear: 2026,
            answerText: 'Revenue (P12): 12500.00 [cite:statement:pl.revenue:P12]',
            facts: [
              {
                citationKey: 'statement:pl.revenue:P12',
                statementLineKey: 'pl.revenue',
                periodCode: 'P12',
                label: 'Revenue',
                value: '12500.00',
                basis: 'YTD',
              },
            ],
            rejectedReason: null,
          },
        };
      }
      return {
        status: 200,
        body: {
          valid: true,
          normalizedFormula: '(pl.revenue - pl.cogs) / pl.revenue * 100',
          referencedKeys: ['pl.revenue', 'pl.cogs'],
          value: '60.00',
          errorCode: null,
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const policy = await client.getAiPolicy(companyId);
    const updatedPolicy = await client.updateAiPolicy(companyId, { aiEnabled: true });
    const generated = await client.generateAiCommentary(companyId, {
      periodCode: 'P12',
      statementLineKey: 'pl.revenue',
      basis: 'YTD',
    });
    const approved = await client.transitionNarrativeCommentary(companyId, commentaryId, {
      targetStatus: 'approved',
    });
    const nlq = await client.runAiNlq(companyId, {
      question: 'What is Revenue in P12?',
      periodCode: 'P12',
    });
    const formula = await client.evaluateGuardedFormula(companyId, {
      expression: '(pl.revenue - pl.cogs) / pl.revenue * 100',
      periodCode: 'P12',
      currencyScale: 2,
    });

    expect(policy.aiEnabled).toBe(false);
    expect(updatedPolicy.aiEnabled).toBe(true);
    expect(generated.commentary.disclosure).toBe('AI-drafted — verify before use');
    expect(approved.status).toBe('approved');
    expect(nlq.facts[0]?.value).toBe('12500.00');
    expect(formula.value).toBe('60.00');

    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/ai/policy`);
    expect(calls[1]?.method).toBe('PUT');
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/ai/commentary/generate`);
    expect(calls[3]?.url).toBe(`/api/companies/${companyId}/ai/commentary/${commentaryId}/transition`);
    expect(calls[4]?.url).toBe(`/api/companies/${companyId}/ai/nlq`);
    expect(calls[5]?.url).toBe(`/api/companies/${companyId}/ai/formula/evaluate`);

    const { fetchImpl: rateLimitFetch } = fakeFetch(() => ({
      status: 429,
      body: {
        error: {
          code: 'RATE_LIMITED',
          userMessage: 'AI rate limit exceeded.',
          details: {},
        },
      },
    }));
    const limitedClient = createApiClient({ getToken: () => 'token-123', fetchImpl: rateLimitFetch });
    await expect(
      limitedClient.generateAiCommentary(companyId, { periodCode: 'P12', statementLineKey: 'pl.revenue' }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', httpStatus: 429 });

    const { fetchImpl: forbiddenFetch } = fakeFetch(() => ({
      status: 403,
      body: {
        error: {
          code: 'TENANT_FORBIDDEN',
          userMessage: 'Only company owners can update AI policy configuration.',
          details: {},
        },
      },
    }));
    const forbiddenClient = createApiClient({ getToken: () => 'token-123', fetchImpl: forbiddenFetch });
    await expect(forbiddenClient.updateAiPolicy(companyId, { aiEnabled: true })).rejects.toMatchObject({
      code: 'TENANT_FORBIDDEN',
      httpStatus: 403,
    });
  });

  it('unwraps and Zod-validates M3 CapEx client methods and surfaces typed 403/409 envelopes (WI-0049C)', async () => {
    const companyId = String(COMPANY['companyId']);
    const assetId = '44444444-4444-4444-8444-444444444444';
    const scenarioId = '55555555-5555-4555-8555-555555555555';
    const planVersionId = '66666666-6666-4666-8666-666666666666';
    const eventId = '77777777-7777-4777-8777-777777777777';

    const sampleAsset = {
      id: assetId,
      companyId,
      assetCode: 'AST-001',
      description: 'Server Rack Alpha',
      assetClass: 'it_hardware' as const,
      entityCode: 'ENT-1',
      departmentCode: null,
      inServicePeriodCode: 'P01',
      usefulLifeMonths: 12,
      method: 'straight_line' as const,
      costGross: '12000.00',
      salvageValue: '0.00',
      accumDeprOpening: '0.00',
      disposalPeriodCode: null,
      disposalProceeds: '0.00',
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.url.endsWith('/capex/assets') && req.method === 'GET') {
        return { status: 200, body: { assets: [sampleAsset] } };
      }
      if (req.url.endsWith('/capex/assets') && req.method === 'POST') {
        return { status: 200, body: sampleAsset };
      }
      if (req.url.endsWith('/capex/schedule')) {
        return {
          status: 200,
          body: {
            summaries: [
              {
                assetId,
                assetCode: 'AST-001',
                lines: [
                  {
                    periodCode: 'P01',
                    costGross: '12000.00',
                    salvageValue: '0.00',
                    openingNbv: '12000.00',
                    depreciationAmount: '1000.00',
                    accumDeprEnding: '1000.00',
                    nbvEnding: '11000.00',
                    capexCashOutflow: '12000.00',
                    disposalProceeds: '0.00',
                    disposalGainLoss: '0.00',
                    active: true,
                  },
                ],
                totalDepreciation: '1000.00',
                finalNbv: '11000.00',
              },
            ],
          },
        };
      }
      return {
        status: 201,
        body: {
          eventId,
          driversCount: 4,
          lineCount: 48,
          totalDepreciation: '12000.00',
          scenarioId,
          planVersionId,
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const created = await client.createCapexAsset(companyId, sampleAsset);
    const listed = await client.listCapexAssets(companyId);
    const schedules = await client.computeCapexSchedule(companyId, {
      periods: ['P01'],
      currencyDecimals: 2,
    });
    const committed = await client.commitCapexSchedule(companyId, {
      scenarioId,
      currencyDecimals: 2,
    });

    expect(created.assetCode).toBe('AST-001');
    expect(listed).toHaveLength(1);
    expect(listed[0]?.costGross).toBe('12000.00');
    expect(schedules).toHaveLength(1);
    expect(schedules[0]?.totalDepreciation).toBe('1000.00');
    expect(committed.lineCount).toBe(48);
    expect(committed.totalDepreciation).toBe('12000.00');
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST /api/companies/${companyId}/capex/assets`,
      `GET /api/companies/${companyId}/capex/assets`,
      `POST /api/companies/${companyId}/capex/schedule`,
      `POST /api/companies/${companyId}/capex/commit`,
    ]);

    const { fetchImpl: lockFetch } = fakeFetch(() => ({
      status: 409,
      body: {
        error: {
          code: 'MODEL_VERSION_LOCKED',
          userMessage: 'Locked version cannot accept CapEx commits.',
          details: {},
        },
      },
    }));
    const lockedClient = createApiClient({ getToken: () => 'token-123', fetchImpl: lockFetch });
    await expect(
      lockedClient.commitCapexSchedule(companyId, { scenarioId, currencyDecimals: 2 }),
    ).rejects.toMatchObject({ code: 'MODEL_VERSION_LOCKED', httpStatus: 409 });
  });

  it('serializes and validates M3 Treasury client methods and surfaces typed 422/403 envelopes (WI-0050C)', async () => {
    const companyId = String(COMPANY['companyId']);
    const scenarioId = '55555555-5555-4555-8555-555555555555';
    const planVersionId = '66666666-6666-4666-8666-666666666666';

    const sampleWeeks = Array.from({ length: 13 }, (_, idx) => ({
      weekIndex: idx + 1,
      weekLabel: `W${String(idx + 1).padStart(2, '0')}`,
      cashReceipts: '10000.00',
      cashDisbursements: '12000.00',
      openingCash: '125000.00',
      netOperatingCashflow: '-2000.00',
      preFinancingEndingCash: '123000.00',
      revolverDraw: '0.00',
      revolverPaydown: '0.00',
      endingCash: '123000.00',
      revolverDrawnEnding: '0.00',
      covenantBreach: false,
    }));

    const facilityBody = {
      facilityName: 'Silicon Revolver',
      commitmentLimit: '100000.00',
      currentDrawn: '0.00',
      interestRatePct: '6.5000',
      minCashBuffer: '25000.00',
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'GET' && req.url.includes('/treasury/forecast')) {
        return {
          status: 200,
          body: {
            companyId,
            scenarioId,
            planVersionId,
            openingCash: '125000.00',
            openingCashPeriodCode: 'P12',
            hasPostedCash: true,
            hasPersistedFacility: true,
            hasPersistedWeeks: true,
            facility: facilityBody,
            rows: sampleWeeks,
            breaches: [],
            runway: {
              cashBalance: '125000.00',
              averageMonthlyBurn: '8666.67',
              runwayMonths: 14.4,
              runwayDisplay: '14.4 months',
            },
          },
        };
      }
      if (req.url.endsWith('/treasury/facility')) {
        return { status: 200, body: facilityBody };
      }
      return {
        status: 200,
        body: { ok: true, scenarioId, planVersionId, savedCount: 13 },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const forecast = await client.getTreasuryForecast(companyId, { scenarioId });
    const savedFacility = await client.saveCreditFacility(companyId, facilityBody);
    const savedWeeks = await client.saveWeeklyCashLines(companyId, {
      scenarioId,
      planVersionId,
      lines: sampleWeeks.map((w) => ({
        weekIndex: w.weekIndex,
        weekLabel: w.weekLabel,
        cashReceipts: w.cashReceipts,
        cashDisbursements: w.cashDisbursements,
      })),
    });

    expect(forecast.openingCash).toBe('125000.00');
    expect(forecast.rows).toHaveLength(13);
    expect(savedFacility.commitmentLimit).toBe('100000.00');
    expect(savedWeeks.savedCount).toBe(13);
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/treasury/forecast?scenarioId=${scenarioId}`);
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/treasury/facility`);
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/treasury/weeks`);

    const { fetchImpl: badFetch } = fakeFetch(() => ({
      status: 422,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          userMessage: 'Current revolver drawn cannot exceed facility commitment limit.',
          details: {},
        },
      },
    }));
    const badClient = createApiClient({ getToken: () => 'token-123', fetchImpl: badFetch });
    await expect(badClient.saveCreditFacility(companyId, facilityBody)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      httpStatus: 422,
    });
  });

  it('calls M3 Sales Quotas & Commission Accrual endpoints cleanly with string decimals (WI-0051C)', async () => {
    const companyId = String(COMPANY['companyId']);
    const scenarioId = '55555555-5555-4555-8555-555555555555';
    const planVersionId = '66666666-6666-4666-8666-666666666666';
    const sampleQuota = {
      repCode: 'AE-US-01',
      repName: 'Maya Lin',
      segment: 'Enterprise',
      entityCode: 'HQ',
      startPeriodCode: 'P01',
      rampMonths: 3,
      monthlyQuota: '60000.00',
      attainmentRatio: '1.0000',
      bookingsByPeriod: { P04: '84000.00' },
      revenueAccountCode: '4000',
      commissionAccountCode: '6300',
    };
    const sampleTier = {
      tierCode: 'T1_BASE',
      minAttainmentPct: '0.00',
      maxAttainmentPct: null,
      commissionRate: '0.0800',
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'GET' && req.url.includes('/sales/workspace')) {
        return {
          status: 200,
          body: {
            companyId,
            baseCurrency: 'USD',
            currencyScale: 2,
            fiscalYear: 2026,
            actorRole: 'owner',
            periods: ['P01', 'P02'],
            quotas: [sampleQuota],
            tiers: [sampleTier],
            availableAccounts: [
              { code: '4000', name: 'Bookings Revenue', statementLineKey: 'pl.revenue.product' },
              { code: '6300', name: 'Sales Commissions', statementLineKey: 'pl.opex.sm' },
            ],
            computation: {
              periods: ['P01', 'P02'],
              currencyScale: 2,
              totalEffectiveQuota: '60000.00',
              totalProjectedBookings: '60000.00',
              totalCommissionAccrual: '4800.00',
              blendedAttainmentPct: '100.00',
              blendedAttainmentDisplay: '100.00%',
              totalsByPeriod: {
                P01: { effectiveQuota: '20000.00', projectedBookings: '20000.00', commissionAccrual: '1600.00' },
                P02: { effectiveQuota: '40000.00', projectedBookings: '40000.00', commissionAccrual: '3200.00' },
              },
              rows: [],
            },
          },
        };
      }
      if (req.url.endsWith('/sales/quotas')) {
        return { status: 200, body: { quotas: [sampleQuota] } };
      }
      if (req.url.endsWith('/sales/tiers')) {
        return { status: 200, body: { tiers: [sampleTier] } };
      }
      return {
        status: 201,
        body: {
          scenarioId,
          scenarioName: 'FY26 Sales Forecast',
          planVersionId,
          versionNo: 1,
          driversCount: 2,
          lineCount: 4,
          totalBookingsCommitted: '60000.00',
          totalCommissionsCommitted: '4800.00',
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const ws = await client.getSalesWorkspace(companyId, { fiscalYear: 2026 });
    const savedQ = await client.saveSalesQuotas(companyId, { quotas: [sampleQuota] });
    const savedT = await client.saveCommissionTiers(companyId, { tiers: [sampleTier] });
    const committed = await client.commitSalesPlan(companyId, {
      scenarioName: 'FY26 Sales Forecast',
      scenarioKind: 'forecast',
      fiscalYear: 2026,
      currencyDecimals: 2,
    });

    expect(ws.computation?.totalProjectedBookings).toBe('60000.00');
    expect(savedQ.quotas).toHaveLength(1);
    expect(savedT.tiers).toHaveLength(1);
    expect(committed.lineCount).toBe(4);
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/sales/workspace?fiscalYear=2026`);
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/sales/quotas`);
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/sales/tiers`);
    expect(calls[3]?.url).toBe(`/api/companies/${companyId}/sales/commit`);
  });

  it('calls M3 SaaS Cohort workspace & upsert endpoints preserving string decimals and 422 errors (WI-0052C)', async () => {
    const companyId = String(COMPANY['companyId']);
    const sampleCohort = {
      cohortMonth: '2026-01',
      periodCode: 'P04',
      startingArr: '100000.00',
      expansionArr: '15000.00',
      contractionArr: '2000.00',
      churnArr: '3000.00',
      endingArr: '110000.00',
      startingLogos: 20,
      newLogos: 4,
      churnedLogos: 1,
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'GET') {
        return {
          status: 200,
          body: {
            companyId,
            baseCurrency: 'USD',
            currencyScale: 2,
            fiscalYear: 2026,
            actorRole: 'owner',
            cohorts: [sampleCohort],
            financialContext: {
              smExpense: '20000.00',
              priorQuarterSmSpend: '18000.00',
              priorArr: '100000.00',
              grossMarginPct: '80.00',
              fcfMarginPct: '15.00',
            },
            summary: {
              hasData: true,
              currencyScale: 2,
              latestPeriodCode: 'P04',
              totalEndingArr: '110000.00',
              netNewArr: '10000.00',
              nrrPct: '110.00',
              grrPct: '95.00',
              logoChurnPct: '5.00',
              cac: '5000.00',
              ltv: '80000.00',
              ltvToCac: '16.00',
              magicNumber: '2.22',
              ruleOf40: '25.00',
              periods: [
                {
                  periodCode: 'P04',
                  startingArr: '100000.00',
                  expansionArr: '15000.00',
                  contractionArr: '2000.00',
                  churnArr: '3000.00',
                  endingArr: '110000.00',
                  retainedEndingArr: '110000.00',
                  startingLogos: 20,
                  newLogos: 4,
                  churnedLogos: 1,
                  endingLogos: 23,
                },
              ],
            },
            evaluatedKpis: [
              {
                key: 'saas.arr',
                label: 'Ending ARR',
                category: 'saas',
                formula: 'SUM(endingArr)',
                sourceKeys: ['saas_cohort_fact'],
                boardPackKey: 'saas:saas.arr',
                unit: 'currency',
                format: 'currency',
                basis: 'point_in_time',
                phase: 'M3',
                value: '110000.00',
                formattedValue: '110000.00',
                status: 'computed',
              },
            ],
          },
        };
      }
      return { status: 200, body: { cohorts: [sampleCohort] } };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const ws = await client.getSaasCohorts(companyId, {
      fiscalYear: 2026,
      throughPeriodCode: 'P04',
    });
    const saved = await client.saveSaasCohorts(companyId, {
      cohorts: [
        {
          cohortMonth: '2026-01',
          periodCode: 'P04',
          startingArr: '100000.00',
          expansionArr: '15000.00',
          contractionArr: '2000.00',
          churnArr: '3000.00',
          startingLogos: 20,
          newLogos: 4,
          churnedLogos: 1,
        },
      ],
    });

    expect(ws.summary.totalEndingArr).toBe('110000.00');
    expect(typeof ws.summary.cac).toBe('string');
    expect(ws.evaluatedKpis[0]?.key).toBe('saas.arr');
    expect(saved.cohorts[0]?.endingArr).toBe('110000.00');
    expect(calls[0]?.url).toBe(
      `/api/companies/${companyId}/saas/cohorts?fiscalYear=2026&throughPeriodCode=P04`,
    );
    expect(calls[1]?.method).toBe('PUT');
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/saas/cohorts`);

    const { fetchImpl: invalidFetch } = fakeFetch(() => ({
      status: 422,
      body: {
        error: {
          code: 'VALIDATION_FAILED',
          userMessage: 'churnedLogos cannot exceed startingLogos.',
          details: {},
        },
      },
    }));
    const badClient = createApiClient({ getToken: () => 'token-123', fetchImpl: invalidFetch });
    await expect(badClient.saveSaasCohorts(companyId, { cohorts: [] })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      httpStatus: 422,
    });
  });

  it('calls M3 Dimensional Profitability rules & evaluate endpoints preserving string decimals and ALLOCATION_ZERO_WEIGHTS (WI-0053C)', async () => {
    const companyId = String(COMPANY['companyId']);
    const sampleRule = {
      ruleKey: 'shared_ga',
      dimensionType: 'project' as const,
      sourceAccountPattern: '62*',
      allocationMethod: 'revenue_share' as const,
      poolAmountOverride: null,
      active: true,
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'GET') {
        return {
          status: 200,
          body: {
            companyId,
            baseCurrency: 'USD',
            currencyScale: 2,
            fiscalYear: 2026,
            throughPeriodCode: 'P04',
            actorRole: 'owner',
            rules: [sampleRule],
            availableOverheadAccounts: [
              { code: '6200', name: 'Shared G&A', statementLineKey: 'pl.opex.ga', balance: '100.00' },
            ],
            totalGlOverheadPool: '100.00',
          },
        };
      }
      if (req.method === 'PUT') {
        return { status: 200, body: { rules: [sampleRule] } };
      }
      return {
        status: 200,
        body: {
          dimensionType: 'project',
          currencyScale: 2,
          totalRevenue: '300.00',
          totalDirectCost: '90.00',
          totalGrossContribution: '210.00',
          totalPoolAmount: '100.00',
          totalAllocatedOverhead: '100.00',
          totalNetContribution: '110.00',
          allocationTieOutDelta: '0.00',
          tieOutValid: true,
          glOverheadPoolTotal: '150.00',
          unallocatedGlOverhead: '50.00',
          poolBreakdowns: [
            {
              ruleKey: 'shared_ga',
              sourceAccountPattern: '62*',
              allocationMethod: 'revenue_share',
              poolAmount: '100.00',
              allocatedTotal: '100.00',
              tieOutDelta: '0.00',
              tieOutValid: true,
            },
          ],
          rows: [
            {
              dimensionValue: 'PRJ-A',
              revenue: '100.00',
              directCost: '20.00',
              grossContribution: '80.00',
              grossMarginPct: '80.00',
              grossMarginDisplay: '80.00%',
              allocatedOverhead: '33.34',
              allocatedByRule: { shared_ga: '33.34' },
              netContribution: '46.66',
              netMarginPct: '46.66',
              netMarginDisplay: '46.66%',
              rank: 1,
            },
          ],
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const ws = await client.getProfitabilityRules(companyId, {
      fiscalYear: 2026,
      throughPeriodCode: 'P04',
    });
    const saved = await client.saveProfitabilityRules(companyId, { rules: [sampleRule] });
    const report = await client.evaluateProfitability(companyId, {
      fiscalYear: 2026,
      throughPeriodCode: 'P04',
      dimensionType: 'project',
      slices: [{ dimensionValue: 'PRJ-A', revenue: '100.00', directCost: '20.00' }],
    });

    expect(ws.totalGlOverheadPool).toBe('100.00');
    expect(saved.rules).toHaveLength(1);
    expect(report.allocationTieOutDelta).toBe('0.00');
    expect(report.rows[0]?.allocatedOverhead).toBe('33.34');
    expect(calls[0]?.url).toBe(
      `/api/companies/${companyId}/profitability/rules?fiscalYear=2026&throughPeriodCode=P04`,
    );
    expect(calls[1]?.method).toBe('PUT');
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/profitability/rules`);
    expect(calls[2]?.method).toBe('POST');
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/profitability/evaluate`);

    const { fetchImpl: zeroFetch } = fakeFetch(() => ({
      status: 422,
      body: {
        error: {
          code: 'ALLOCATION_ZERO_WEIGHTS',
          userMessage: 'Cannot allocate across buckets whose weights all equal zero.',
          details: {},
        },
      },
    }));
    const zeroClient = createApiClient({ getToken: () => 'token-123', fetchImpl: zeroFetch });
    await expect(
      zeroClient.evaluateProfitability(companyId, {
        dimensionType: 'project',
        slices: [{ dimensionValue: 'PRJ-Z', revenue: '0.00', directCost: '10.00' }],
      }),
    ).rejects.toMatchObject({ code: 'ALLOCATION_ZERO_WEIGHTS', httpStatus: 422 });
  });

  it('calls M3 Long-Range Plan get/save/approve endpoints preserving string decimals and lock errors (WI-0054C)', async () => {
    const companyId = String(COMPANY['companyId']);
    const planId = '8ba7b810-9dad-11d1-80b4-00c04fd430c8';
    const openingBalanceSheet = {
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
    const assumptions = [2027, 2028, 2029].map((fiscalYear) => ({
      fiscalYear,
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
    const evaluation = {
      planName: '3Yr Base Case',
      horizonYears: 3 as const,
      currencyScale: 2 as const,
      allYearsArticulate: true,
      totalCumulativeRevenue: '3641.00',
      totalCumulativeEbitda: '1092.30',
      totalCumulativeFreeCashFlow: '566.54',
      terminalEndingCash: '696.18',
      terminalNetPpe: '472.24',
      terminalRetainedEarnings: '757.52',
      revenueCagrPct: '10.00',
      revenueCagrDisplay: '10.00%',
      years: [
        {
          fiscalYear: 2027,
          revenue: '1100.00',
          cogs: '440.00',
          grossProfit: '660.00',
          opex: '330.00',
          ebitda: '330.00',
          depreciation: '50.00',
          ebit: '280.00',
          interestExpense: '10.00',
          ebt: '270.00',
          taxExpense: '67.50',
          netIncome: '202.50',
          operatingCashFlow: '242.50',
          investingCashFlow: '-88.00',
          financingCashFlow: '0.00',
          netChangeInCash: '154.50',
          freeCashFlow: '154.50',
          openingCash: '200.00',
          endingCash: '354.50',
          workingCapital: '110.00',
          grossPpe: '588.00',
          accumDepr: '150.00',
          netPpe: '438.00',
          totalAssets: '902.50',
          debt: '200.00',
          totalLiabilities: '200.00',
          commonStock: '300.00',
          retainedEarnings: '402.50',
          totalEquity: '702.50',
          imbalance: '0.00',
          articulationValid: true,
        },
      ],
      mdaBridge: [
        {
          stepKey: 'rev_bridge_2027',
          fiscalYear: 2027,
          label: 'FY2027 Revenue Expansion & Operating Bridge',
          deltaAmount: '100.00',
          endingValue: '1100.00',
          citationToken: '[cite:lrp:year:2027:revenue]',
          sentence:
            'FY2027 revenue moves +100.00 to 1100.00 [cite:lrp:year:2027:revenue], generating EBITDA of 330.00 [cite:lrp:year:2027:ebitda], Free Cash Flow of 154.50 [cite:lrp:year:2027:free_cash_flow], and Balance Sheet imbalance 0.00 [cite:lrp:year:2027:imbalance].',
        },
      ],
    };

    const storedPlan = {
      id: planId,
      planName: '3Yr Base Case',
      horizonYears: 3 as const,
      status: 'draft' as const,
      openingBalanceSheet,
      assumptions,
      approvedBy: null,
      approvedAt: null,
      updatedAt: '2026-11-30T00:00:00.000Z',
      evaluation,
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'GET') {
        return {
          status: 200,
          body: {
            companyId,
            baseCurrency: 'USD',
            currencyScale: 2,
            actorRole: 'owner',
            activePlan: storedPlan,
            defaultOpeningBalanceSheet: openingBalanceSheet,
          },
        };
      }
      if (req.method === 'PUT') {
        return { status: 200, body: storedPlan };
      }
      return {
        status: 200,
        body: { ...storedPlan, status: 'approved', approvedAt: '2026-11-30T01:00:00.000Z' },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const ws = await client.getLongRangePlan(companyId);
    const saved = await client.saveLongRangePlan(companyId, {
      planName: '3Yr Base Case',
      horizonYears: 3,
      openingBalanceSheet,
      assumptions,
    });
    const approved = await client.approveLongRangePlan(companyId, planId, {
      targetStatus: 'approved',
    });

    expect(ws.activePlan?.planName).toBe('3Yr Base Case');
    expect(saved.evaluation.allYearsArticulate).toBe(true);
    expect(approved.status).toBe('approved');
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/planning/lrp`);
    expect(calls[1]?.method).toBe('PUT');
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/planning/lrp/${planId}/approve`);

    const { fetchImpl: lockedFetch } = fakeFetch(() => ({
      status: 409,
      body: {
        error: {
          code: 'MODEL_VERSION_LOCKED',
          userMessage: 'Locked plan cannot be edited.',
          details: {},
        },
      },
    }));
    const lockedClient = createApiClient({ getToken: () => 'token-123', fetchImpl: lockedFetch });
    await expect(
      lockedClient.approveLongRangePlan(companyId, planId, { targetStatus: 'locked' }),
    ).rejects.toMatchObject({ code: 'MODEL_VERSION_LOCKED', httpStatus: 409 });
  });

  it('WI-0056C: loads stored multi-hop statement lineage, forwards dqPolicy on commitImport, and preserves 403/422 errors', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const batchId = '22222222-2222-4222-8222-222222222222';
    const syncRunId = '33333333-3333-4333-8333-333333333333';
    const graphPayload = {
      companyId,
      statementLineKey: 'pl.revenue.product',
      throughPeriodCode: 'P04',
      fiscalYear: 2026,
      currency: 'USD',
      totalAmount: '1250.50',
      lineageMatched: true,
      nodes: [],
      edges: [],
      breadcrumbs: [
        {
          depth: 0,
          kind: 'import_batch',
          nodeKey: `import_batch:${batchId}`,
          label: 'Batch netsuite_sync.csv',
          sourceHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
          connectorSystem: 'netsuite',
          batchId,
          periodCode: 'P04',
          accountCode: null,
          amount: '1250.50',
          detail: 'SHA-256 a1b2c3d4e5f6…',
        },
        {
          depth: 1,
          kind: 'connector_sync',
          nodeKey: `connector_sync:${syncRunId}`,
          label: 'Connector Sync · netsuite',
          sourceHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
          connectorSystem: 'netsuite',
          batchId,
          periodCode: 'P04',
          accountCode: null,
          amount: '1250.50',
          detail: `Sync run ${syncRunId}`,
        },
        {
          depth: 2,
          kind: 'coa_mapping',
          nodeKey: 'coa_mapping:44444444-4444-4444-8444-444444444444',
          label: 'CoA Mapping (NS-REV-400 -> 4000)',
          sourceHash: null,
          connectorSystem: null,
          batchId,
          periodCode: 'P04',
          accountCode: '4000',
          amount: '1250.50',
          detail: '1 mapped posting(s)',
        },
      ],
      upstreamBatches: [
        {
          batchId,
          sourceFilename: 'netsuite_sync.csv',
          sourceHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
          syncRunId,
          sourceSystem: 'netsuite',
        },
      ],
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'GET') {
        return { status: 200, body: graphPayload };
      }
      return {
        status: 422,
        body: {
          error: {
            code: 'VALIDATION_FAILED',
            userMessage: 'Pre-commit data quality check blocked import.',
            details: { findingRules: ['DQ-RNG-001:EXC-026'] },
          },
        },
      };
    });

    const client = createApiClient({ getToken: () => 'token-123', fetchImpl });
    const lineage = await client.getStatementLineLineage(companyId, 'pl.revenue.product', {
      period: 'P04',
      fiscalYear: 2026,
    });
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/lineage/pl.revenue.product?period=P04&year=2026`);
    expect(lineage.breadcrumbs.map((b) => b.kind)).toEqual([
      'import_batch',
      'connector_sync',
      'coa_mapping',
    ]);
    expect(lineage.upstreamBatches[0]?.sourceSystem).toBe('netsuite');

    await expect(
      client.commitImport(companyId, {
        kind: 'actuals',
        sourceFilename: 'bad.csv',
        csvText: 'entry_ref,date,account_code,description,debit,credit\nX,2026-04-01,1000,Out,9999999999.00,0.00',
        dqPolicy: { maxSingleLineAmount: '10000.00' },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', httpStatus: 422 });
    expect(JSON.parse(calls[1]?.body ?? '{}')).toMatchObject({
      dqPolicy: { maxSingleLineAmount: '10000.00' },
    });

    const { fetchImpl: forbiddenFetch } = fakeFetch(() => ({
      status: 403,
      body: { error: { code: 'TENANT_FORBIDDEN', userMessage: 'Forbidden', details: {} } },
    }));
    const forbiddenClient = createApiClient({ getToken: () => 'token-123', fetchImpl: forbiddenFetch });
    await expect(
      forbiddenClient.getStatementLineLineage(companyId, 'pl.revenue.product'),
    ).rejects.toMatchObject({ code: 'TENANT_FORBIDDEN', httpStatus: 403 });
  });

  it('WI-0057A & WI-0058A: pulls and pushes Excel & Google Sheets workbooks with query params, Idempotency-Key header, and 409 conflict preservation', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const scenarioId = '22222222-2222-4222-8222-222222222222';
    const planVersionId = '33333333-3333-4333-8333-333333333333';
    const auditEntryId = '44444444-4444-4444-8444-444444444444';

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'GET' && req.url.includes('/spreadsheets/excel/pull')) {
        return {
          status: 200,
          body: {
            companyId,
            source: 'excel',
            fiscalYear: 2026,
            baseCurrency: 'USD',
            currencyScale: 2,
            scenarioId,
            scenarioName: 'Excel Plan 2026',
            scenarioKind: 'budget',
            scenarioStatus: 'draft',
            planVersionId,
            versionNo: 1,
            lockedAt: null,
            isEditable: true,
            availableScenarios: ['Excel Plan 2026'],
            periods: ['P01', 'P02'],
            cells: [
              {
                canonicalKey: '4000::P01',
                accountCode: '4000',
                accountName: 'Revenue',
                statementLineKey: 'pl.revenue.service',
                periodCode: 'P01',
                periodLockStatus: 'open',
                amount: '10000.00',
                readOnly: false,
              },
            ],
          },
        };
      }
      if (req.method === 'GET' && req.url.includes('/spreadsheets/sheets/pull')) {
        return {
          status: 200,
          body: {
            companyId,
            source: 'sheets',
            fiscalYear: 2026,
            baseCurrency: 'USD',
            currencyScale: 2,
            scenarioId,
            scenarioName: 'Sheets Plan 2026',
            scenarioKind: 'budget',
            scenarioStatus: 'draft',
            planVersionId,
            versionNo: 1,
            lockedAt: null,
            isEditable: true,
            availableScenarios: ['Sheets Plan 2026'],
            periods: ['P01'],
            cells: [],
          },
        };
      }
      if (req.url.includes('/spreadsheets/excel/push')) {
        return {
          status: 200,
          body: {
            companyId,
            source: 'excel',
            fiscalYear: 2026,
            scenarioId,
            scenarioName: 'Excel Plan 2026',
            previousVersionNo: 1,
            planVersionId,
            versionNo: 2,
            appliedCount: 1,
            updatedCells: [
              {
                canonicalKey: '4000::P01',
                accountCode: '4000',
                periodCode: 'P01',
                previousAmount: '10000.00',
                newAmount: '11250.50',
              },
            ],
            auditEntryId,
            idempotencyKey: 'excel-key-1',
          },
        };
      }
      return {
        status: 409,
        body: {
          error: {
            code: 'MODEL_VERSION_LOCKED',
            userMessage: 'Stale version 1: server is now on version 2.',
            details: { currentVersion: 2, expectedVersion: 1 },
          },
        },
      };
    });

    const client = createApiClient({ getToken: () => 'tok-123', fetchImpl });
    const excelPull = await client.pullExcelWorkbook(companyId, { year: 2026, scenario: 'Excel Plan 2026' });
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/spreadsheets/excel/pull?year=2026&scenario=Excel+Plan+2026`);
    expect(excelPull.cells[0]?.amount).toBe('10000.00');

    const sheetsPull = await client.pullSheetsWorkbook(companyId, { year: 2026, scenario: 'Sheets Plan 2026' });
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/spreadsheets/sheets/pull?year=2026&scenario=Sheets+Plan+2026`);
    expect(sheetsPull.source).toBe('sheets');

    const excelPush = await client.pushExcelWorkbook(
      companyId,
      {
        fiscalYear: 2026,
        scenarioName: 'Excel Plan 2026',
        expectedVersion: 1,
        edits: [{ accountCode: '4000', periodCode: 'P01', amount: '11250.50' }],
      },
      'excel-key-1',
    );
    expect(calls[2]?.headers['Idempotency-Key']).toBe('excel-key-1');
    expect(excelPush.versionNo).toBe(2);

    await expect(
      client.pushSheetsWorkbook(
        companyId,
        {
          fiscalYear: 2026,
          scenarioName: 'Sheets Plan 2026',
          expectedVersion: 1,
          edits: [{ accountCode: '4000', periodCode: 'P01', amount: '16500.25' }],
        },
        'sheets-key-stale',
      ),
    ).rejects.toMatchObject({ code: 'MODEL_VERSION_LOCKED', httpStatus: 409 });
    expect(calls[3]?.headers['Idempotency-Key']).toBe('sheets-key-stale');
  });

  it('WI-0098A: reads desktop sync status and drives push/pull with explicit conflict resolution', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const hash = 'a'.repeat(64);
    const checkpoint = {
      id: '22222222-2222-4222-8222-222222222222',
      companyId,
      remoteLabel: 'OneFP&A Cloud',
      direction: 'push',
      lastAuditHash: 'audit-checked:2',
      localSnapshotSha256: hash,
      remoteSnapshotSha256: hash,
      conflictPolicy: 'manual_review',
      status: 'in_sync',
      syncedAt: '2026-12-06T17:00:00.000Z',
    };
    const calls: Array<{ url: string; method: string; body: string | null }> = [];
    const jsonResponse = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : null,
      });
      if (url.includes('/desktop/sync/status')) {
        return jsonResponse(200, {
          companyId,
          firstSync: false,
          checkpoint,
          evaluation: { state: 'local_ahead', action: 'push_ready' },
          conflictNotice: null,
        });
      }
      if (url.includes('/desktop/sync/push')) {
        return jsonResponse(201, {
          checkpoint: { ...checkpoint, direction: 'push' },
          state: 'in_sync',
          action: 'push_ready',
          replayed: false,
        });
      }
      if (url.includes('/desktop/sync/pull')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { resolution?: string };
        if (parsed.resolution === undefined) {
          return jsonResponse(409, {
            error: {
              code: 'SYNC_CONFLICT_MANUAL_REVIEW',
              userMessage: 'Local and remote snapshots have diverged.',
              details: { availableResolutions: ['prefer_local', 'prefer_remote'] },
            },
          });
        }
        return jsonResponse(201, {
          checkpoint: { ...checkpoint, direction: 'pull', conflictPolicy: parsed.resolution },
          state: 'in_sync',
          action: 'pull_ready',
          replayed: false,
        });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', userMessage: 'Not found.' } });
    }) as unknown as typeof fetch;

    const client = createApiClient({ getToken: () => 'tok-123', fetchImpl });

    const status = await client.getDesktopSyncStatus(companyId, {
      localSnapshotSha256: hash,
      remoteSnapshotSha256: hash,
    });
    expect(calls[0]?.url).toBe(
      `/api/companies/${companyId}/desktop/sync/status?localSnapshotSha256=${hash}&remoteSnapshotSha256=${hash}`,
    );
    expect(status.evaluation.action).toBe('push_ready');
    expect(status.checkpoint?.remoteLabel).toBe('OneFP&A Cloud');

    const pushed = await client.pushDesktopSync(companyId, {
      remoteLabel: 'OneFP&A Cloud',
      localSnapshotSha256: hash,
      remoteSnapshotSha256: hash,
    });
    expect(calls[1]?.method).toBe('POST');
    expect(pushed.checkpoint.direction).toBe('push');

    // Divergence without a resolution is a real 409 the caller must handle.
    await expect(
      client.pullDesktopSync(companyId, {
        remoteLabel: 'OneFP&A Cloud',
        localSnapshotSha256: hash,
        remoteSnapshotSha256: 'b'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: 'SYNC_CONFLICT_MANUAL_REVIEW', httpStatus: 409 });

    const resolved = await client.pullDesktopSync(companyId, {
      remoteLabel: 'OneFP&A Cloud',
      localSnapshotSha256: hash,
      remoteSnapshotSha256: 'b'.repeat(64),
      resolution: 'prefer_remote',
    });
    expect(resolved.checkpoint.conflictPolicy).toBe('prefer_remote');
    expect(JSON.parse(String(calls[3]?.body)).resolution).toBe('prefer_remote');
  });

  it('WI-0097B: fetches the loopback desktop Excel manifest and surfaces a server refusal', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const calls: Array<{ url: string; method: string }> = [];
    const jsonResponse = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({ url, method: init?.method ?? 'GET' });
      const parsed = new URL(url, 'http://127.0.0.1:43123');
      const origin = parsed.searchParams.get('origin');
      if (origin !== 'http://127.0.0.1:43123') {
        return jsonResponse(422, {
          error: {
            code: 'VALIDATION_FAILED',
            userMessage: 'The desktop Excel add-in may only be served from the local loopback sidecar.',
            details: { issues: ['SPREADSHEET_LOOPBACK_ORIGIN_INVALID'] },
          },
        });
      }
      return jsonResponse(200, {
        manifestXml:
          '<?xml version="1.0"?><OfficeApp><AppDomain>http://127.0.0.1:43123</AppDomain></OfficeApp>',
        loopbackOrigin: origin,
        instructions: [
          'Run the OneFP&A desktop installer, or use the bundled sideload script (no administrator rights).',
        ],
      });
    }) as unknown as typeof fetch;

    const client = createApiClient({ getToken: () => 'tok-123', fetchImpl });

    const manifest = await client.getDesktopExcelManifest(companyId, 'http://127.0.0.1:43123');
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url).toBe(
      `/api/companies/${companyId}/spreadsheets/excel/desktop-manifest?origin=http%3A%2F%2F127.0.0.1%3A43123`,
    );
    expect(manifest.loopbackOrigin).toBe('http://127.0.0.1:43123');
    expect(manifest.manifestXml).toContain('http://127.0.0.1:43123');
    expect(manifest.instructions.length).toBeGreaterThan(0);

    await expect(
      client.getDesktopExcelManifest(companyId, 'http://192.168.1.50:43123'),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', httpStatus: 422 });
  });

  it('WI-0060C: executes, lists, and fetches persisted Monte Carlo runs with Idempotency-Key and verbatim decimal strings', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const runId = '77777777-7777-4777-8777-777777777777';
    const jobId = '88888888-8888-4888-8888-888888888888';
    const userId = '99999999-9999-4999-8999-999999999999';
    const checksum = 'a'.repeat(64);

    const oracleRun = {
      runId,
      companyId,
      jobId,
      fiscalYear: 2026,
      scenarioName: 'FY26 Base',
      idempotencyKey: 'mc-seed42-iter10',
      status: 'completed' as const,
      progressPct: 100,
      replayed: false,
      createdBy: userId,
      createdAt: '2026-12-04T00:00:00.000Z',
      completedAt: '2026-12-04T00:00:01.000Z',
      disclosure: 'Simulated Assumption Distribution' as const,
      seed: 42,
      iterationCount: 10,
      currencyScale: 2 as const,
      targetAccountCode: null,
      baseOutcome: '2400.00',
      percentiles: {
        min: '2000.74',
        p10: '2127.86',
        p50: '2353.62',
        p90: '2690.70',
        max: '2695.56',
        mean: '2376.14',
        spreadP90P10: '562.84',
      },
      tornadoRows: [
        {
          driverKey: 'rev.product',
          accountCode: 'pl.revenue.product',
          assumptionLabel: 'Monthly Product Revenue',
          parameter: 'amount' as const,
          lowFactor: '0.800000',
          highFactor: '1.200000',
          lowOutput: '2000.00',
          baseOutput: '2400.00',
          highOutput: '2800.00',
          swingRange: '800.00',
        },
        {
          driverKey: 'opex.ga',
          accountCode: 'pl.opex.ga',
          assumptionLabel: 'Monthly G&A Spend',
          parameter: 'amount' as const,
          lowFactor: '0.900000',
          highFactor: '1.100000',
          lowOutput: '2360.00',
          baseOutput: '2400.00',
          highOutput: '2440.00',
          swingRange: '80.00',
        },
      ],
      histogramBuckets: [
        { bucketIndex: 0, fromInclusive: '2000.74', toInclusive: '2348.15', count: 5 },
        { bucketIndex: 1, fromInclusive: '2348.15', toInclusive: '2695.56', count: 5 },
      ],
      resultChecksum: checksum,
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'POST' && req.url.endsWith('/simulations/run') && req.body?.includes('"seed":99')) {
        return {
          status: 422,
          body: {
            error: {
              code: 'IDEMPOTENCY_KEY_MISMATCH',
              userMessage: 'Idempotency key reused with different simulation parameters.',
              httpStatus: 422,
              details: {},
            },
          },
        };
      }
      if (req.method === 'POST' && req.url.endsWith('/simulations/run')) {
        return { status: 201, body: oracleRun };
      }
      if (req.method === 'GET' && req.url.includes('/simulations?limit=25')) {
        return { status: 200, body: { companyId, runs: [oracleRun] } };
      }
      if (req.method === 'GET' && req.url.endsWith(`/simulations/${runId}`)) {
        return { status: 200, body: oracleRun };
      }
      return {
        status: 404,
        body: {
          error: {
            code: 'NOT_FOUND',
            userMessage: 'Unexpected route.',
            httpStatus: 404,
            details: {},
          },
        },
      };
    });

    const client = createApiClient({ getToken: () => 'tok-mc', fetchImpl });
    const created = await client.runMonteCarloSimulation(companyId, 'mc-seed42-iter10', {
      fiscalYear: 2026,
      scenarioName: 'FY26 Base',
      periods: ['2026-01', '2026-02'],
      drivers: [
        {
          kind: 'fixed',
          driverKey: 'rev.product',
          accountCode: 'pl.revenue.product',
          assumptionLabel: 'Monthly Product Revenue',
          amount: '1000.00',
        },
        {
          kind: 'fixed',
          driverKey: 'opex.ga',
          accountCode: 'pl.opex.ga',
          assumptionLabel: 'Monthly G&A Spend',
          amount: '200.00',
        },
      ],
      assumptions: [
        {
          driverKey: 'rev.product',
          parameter: 'amount',
          distribution: 'uniform',
          minFactor: '0.800000',
          modeFactor: '1.000000',
          maxFactor: '1.200000',
          stdDevFactor: '0.100000',
        },
      ],
      seed: 42,
      iterationCount: 10,
      targetAccountCode: null,
    });
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/simulations/run`);
    expect(calls[0]?.headers['Idempotency-Key']).toBe('mc-seed42-iter10');
    expect(created.disclosure).toBe('Simulated Assumption Distribution');
    expect(typeof created.percentiles.p50).toBe('string');
    expect(created.percentiles.p50).toBe('2353.62');
    expect(created.tornadoRows[0]?.swingRange).toBe('800.00');

    const listed = await client.listMonteCarloRuns(companyId, { limit: 25 });
    expect(calls[1]?.url).toBe(`/api/companies/${companyId}/simulations?limit=25`);
    expect(listed.runs).toHaveLength(1);

    const detail = await client.getMonteCarloRun(companyId, runId);
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/simulations/${runId}`);
    expect(detail.resultChecksum).toBe(checksum);

    await expect(
      client.runMonteCarloSimulation(companyId, 'mc-seed42-iter10', {
        fiscalYear: 2026,
        periods: ['2026-01'],
        drivers: [
          {
            kind: 'fixed',
            driverKey: 'rev.product',
            accountCode: 'pl.revenue.product',
            assumptionLabel: 'Monthly Product Revenue',
            amount: '1000.00',
          },
        ],
        assumptions: [
          {
            driverKey: 'rev.product',
            parameter: 'amount',
            distribution: 'uniform',
            minFactor: '0.800000',
            modeFactor: '1.000000',
            maxFactor: '1.200000',
            stdDevFactor: '0.100000',
          },
        ],
        seed: 99,
        iterationCount: 10,
        targetAccountCode: null,
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_MISMATCH', httpStatus: 422 });
  });

  it('calls paged trial balance, includeArchived recall, retention SLA, and archive/restore routes (WI-0061B)', async () => {
    const companyId = '11111111-1111-4111-8111-111111111111';
    const userId = '22222222-2222-4222-8222-222222222222';
    const policyId = '33333333-3333-4333-8333-333333333333';
    const archiveId = '44444444-4444-4444-8444-444444444444';
    const batchId = '55555555-5555-4555-8555-555555555555';
    const accountId = '66666666-6666-4666-8666-666666666666';

    const samplePaged = {
      companyId,
      throughPeriodCode: 'P12',
      fiscalYear: 2026,
      offset: 25,
      limit: 25,
      search: 'Cash',
      includeArchived: true,
      totalRows: 120,
      rows: [
        {
          accountId,
          code: '1000',
          name: 'Operating Cash',
          type: 'asset',
          normalSide: 'debit',
          statementLineKey: 'bs.asset.cash',
          totalDebit: '8000.00',
          totalCredit: '0.00',
          naturalActivity: '8000.00',
          sheetContribution: '8000.00',
        },
      ],
      totalDebit: '8000.00',
      totalCredit: '8000.00',
      isBalanced: true,
      unbalancedEntryIds: [],
      archivedFiscalYears: [2025],
      excludedArchivedYears: [],
      queryDurationMs: 4.5,
      sources: [
        {
          batchId,
          sourceFilename: 'fy2026.csv',
          sourceHash: 'a'.repeat(64),
          importedAt: '2026-12-04T00:00:00.000Z',
        },
      ],
    };

    const sampleOverview = {
      companyId,
      policies: [
        {
          id: policyId,
          companyId,
          dataClass: 'gl_actuals',
          activeRetentionDays: 365,
          archiveAfterDays: 1095,
          deleteAfterDays: 3650,
          holdLegal: false,
          updatedBy: userId,
          updatedAt: '2026-12-04T00:00:00.000Z',
        },
      ],
      fiscalYears: [
        {
          fiscalYear: 2025,
          periodCount: 12,
          hardClosedCount: 12,
          allHardClosed: true,
          isArchived: true,
          canArchive: false,
          canRestore: true,
          activeArchiveId: archiveId,
        },
        {
          fiscalYear: 2026,
          periodCount: 12,
          hardClosedCount: 0,
          allHardClosed: false,
          isArchived: false,
          canArchive: false,
          canRestore: false,
          activeArchiveId: null,
        },
      ],
      archives: [],
      multiYearSummary: [
        {
          fiscalYear: 2025,
          sourceTier: 'cold_archive',
          entryCount: 1,
          rowCount: 2,
          totalDebit: '5000.00',
          totalCredit: '5000.00',
          revenueTotal: '5000.00',
          netIncome: '5000.00',
          closingCash: '5000.00',
        },
      ],
      summaryQueryDurationMs: 2.1,
    };

    const sampleArchiveRecord = {
      id: archiveId,
      companyId,
      fiscalYear: 2025,
      status: 'archived' as const,
      storageTier: 'cold_archive' as const,
      entryCount: 1,
      rowCount: 2,
      totalDebit: '5000.00',
      totalCredit: '5000.00',
      revenueTotal: '5000.00',
      netIncome: '5000.00',
      closingCash: '5000.00',
      byLine: { 'pl.revenue.product': '5000.00' },
      archiveChecksum: 'b'.repeat(64),
      reason: 'Year-end cold archive',
      archivedBy: userId,
      archivedAt: '2026-12-04T00:00:00.000Z',
      restoredBy: null,
      restoredAt: null,
      restoreReason: null,
    };

    const { fetchImpl, calls } = fakeFetch((req) => {
      if (req.method === 'GET' && req.url.includes('/trial-balance/paged')) {
        return { status: 200, body: samplePaged };
      }
      if (req.method === 'GET' && req.url.includes('/trial-balance?')) {
        return {
          status: 200,
          body: {
            companyId,
            throughPeriodCode: 'P12',
            rows: [],
            totalDebit: '8000.00',
            totalCredit: '8000.00',
            isBalanced: true,
            unbalancedEntryIds: [],
            sources: [],
          },
        };
      }
      if (req.method === 'GET' && req.url.endsWith('/archiving')) {
        return { status: 200, body: sampleOverview };
      }
      if (req.method === 'POST' && req.url.endsWith('/archiving/policies')) {
        return { status: 200, body: sampleOverview.policies[0] };
      }
      if (req.method === 'POST' && req.url.endsWith('/archiving/archive')) {
        return { status: 201, body: { archive: sampleArchiveRecord, overview: sampleOverview } };
      }
      if (req.method === 'POST' && req.url.endsWith('/archiving/restore')) {
        return {
          status: 200,
          body: {
            archive: { ...sampleArchiveRecord, status: 'restored', storageTier: 'warm_restored' },
            overview: sampleOverview,
          },
        };
      }
      return {
        status: 404,
        body: {
          error: { code: 'NOT_FOUND', userMessage: 'Unexpected route.', httpStatus: 404, details: {} },
        },
      };
    });

    const client = createApiClient({ getToken: () => 'tok-arch', fetchImpl });

    const paged = await client.getPagedTrialBalance(companyId, {
      offset: 25,
      limit: 25,
      search: 'Cash',
      period: 'P12',
      fiscalYear: 2026,
      includeArchived: true,
    });
    expect(calls[0]?.url).toBe(
      `/api/companies/${companyId}/trial-balance/paged?offset=25&limit=25&search=Cash&period=P12&year=2026&includeArchived=true`,
    );
    expect(paged.totalDebit).toBe('8000.00');
    expect(paged.queryDurationMs).toBe(4.5);

    await client.getTrialBalance(companyId, {
      period: 'P12',
      fiscalYear: 2025,
      includeArchived: true,
    });
    expect(calls[1]?.url).toBe(
      `/api/companies/${companyId}/trial-balance?period=P12&year=2025&includeArchived=true`,
    );

    const overview = await client.getArchivingOverview(companyId);
    expect(calls[2]?.url).toBe(`/api/companies/${companyId}/archiving`);
    expect(overview.fiscalYears[0]?.isArchived).toBe(true);

    const policy = await client.upsertRetentionPolicy(companyId, {
      dataClass: 'gl_actuals',
      activeRetentionDays: 365,
      archiveAfterDays: 1095,
      deleteAfterDays: 3650,
      holdLegal: false,
    });
    expect(calls[3]?.url).toBe(`/api/companies/${companyId}/archiving/policies`);
    expect(policy.dataClass).toBe('gl_actuals');

    const archived = await client.archiveFiscalYear(companyId, {
      fiscalYear: 2025,
      reason: 'Year-end cold archive',
    });
    expect(calls[4]?.url).toBe(`/api/companies/${companyId}/archiving/archive`);
    expect(archived.archive.status).toBe('archived');

    const restored = await client.restoreFiscalYear(companyId, {
      fiscalYear: 2025,
      reason: 'Audit restore',
    });
    expect(calls[5]?.url).toBe(`/api/companies/${companyId}/archiving/restore`);
    expect(restored.archive.status).toBe('restored');
  });

  it('WI-0070B: lists, creates, revokes API keys, manages webhooks/ping, toggles feature flags, and surfaces 403 errors', async () => {
    const companyId = '00000000-0000-4000-8000-000000000070';
    const keyId = '11111111-1111-4111-8111-111111111170';
    const webhookId = '22222222-2222-4222-8222-222222222270';
    const userId = '33333333-3333-4333-8333-333333333370';

    const sampleKey = {
      id: keyId,
      companyId,
      name: 'BI Sync Key',
      keyPrefix: 'ofpa_live_1234',
      scopes: ['read:statements', 'read:trial-balance'],
      revokedAt: null,
      createdBy: userId,
      createdAt: '2026-12-05T00:00:00.000Z',
    };

    const sampleWebhook = {
      id: webhookId,
      companyId,
      url: 'https://hooks.example.com/fpa',
      events: ['plan.approved'],
      status: 'active' as const,
      createdBy: userId,
      createdAt: '2026-12-05T00:00:00.000Z',
    };

    let forceForbidden = false;
    const { fetchImpl, calls } = fakeFetch((req) => {
      if (forceForbidden) {
        return {
          status: 403,
          body: {
            error: {
              code: 'TENANT_FORBIDDEN',
              userMessage: 'Only workspace owners may manage API keys, webhooks, or feature flags.',
              httpStatus: 403,
              details: {},
            },
          },
        };
      }
      if (req.method === 'GET' && req.url.endsWith('/developer/keys')) {
        return { status: 200, body: { keys: [sampleKey] } };
      }
      if (req.method === 'POST' && req.url.endsWith('/developer/keys')) {
        return { status: 201, body: { record: sampleKey, rawToken: 'ofpa_live_1234_secret_once' } };
      }
      if (req.method === 'DELETE' && req.url.endsWith(`/developer/keys/${keyId}`)) {
        return { status: 200, body: { revoked: true } };
      }
      if (req.method === 'GET' && req.url.endsWith('/developer/webhooks')) {
        return { status: 200, body: { subscriptions: [sampleWebhook] } };
      }
      if (req.method === 'POST' && req.url.endsWith('/developer/webhooks')) {
        return { status: 201, body: sampleWebhook };
      }
      if (req.method === 'POST' && req.url.endsWith(`/developer/webhooks/${webhookId}/ping`)) {
        return {
          status: 200,
          body: {
            status: 'delivered',
            signature: 't=1700000000,v1=' + 'a'.repeat(64),
          },
        };
      }
      if (req.method === 'GET' && req.url.endsWith('/developer/flags')) {
        return { status: 200, body: { flags: { 'public-api-v1': true } } };
      }
      if (req.method === 'PUT' && req.url.endsWith('/developer/flags')) {
        return { status: 200, body: { updated: true } };
      }
      return {
        status: 404,
        body: {
          error: { code: 'NOT_FOUND', userMessage: 'Unexpected route.', httpStatus: 404, details: {} },
        },
      };
    });

    const client = createApiClient({ getToken: () => 'tok-dev', fetchImpl });

    const listedKeys = await client.listApiKeys(companyId);
    expect(listedKeys).toHaveLength(1);
    expect(calls[0]?.url).toBe(`/api/companies/${companyId}/developer/keys`);

    const createdKey = await client.createApiKey(companyId, {
      name: 'BI Sync Key',
      scopes: ['read:statements'],
    });
    expect(createdKey.rawToken).toBe('ofpa_live_1234_secret_once');

    await client.revokeApiKey(companyId, keyId);
    expect(calls[2]?.method).toBe('DELETE');

    const webhooks = await client.listWebhooks(companyId);
    expect(webhooks[0]?.url).toBe('https://hooks.example.com/fpa');

    const createdHook = await client.createWebhook(companyId, {
      url: 'https://hooks.example.com/fpa',
      secret: '1234567890abcdef',
      events: ['plan.approved'],
    });
    expect(createdHook.id).toBe(webhookId);

    const ping = await client.pingWebhook(companyId, webhookId);
    expect(ping.signature).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

    const flags = await client.listFeatureFlags(companyId);
    expect(flags['public-api-v1']).toBe(true);

    const toggled = await client.setFeatureFlag(companyId, { flagKey: 'public-api-v1', enabled: false });
    expect(toggled.updated).toBe(true);

    forceForbidden = true;
    await expect(
      client.createApiKey(companyId, { name: 'Blocked', scopes: ['read:statements'] }),
    ).rejects.toMatchObject({ code: 'TENANT_FORBIDDEN', httpStatus: 403 });
  });
});

describe('M5-A07 M5 client methods (BI, residency, benchmarks, marketplace, ERP codes, mobile)', () => {
  const client = () =>
    createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl: currentFetch.fetchImpl });

  let currentFetch: ReturnType<typeof fakeFetch>;

  const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
  const ENTITY_ID = '33333333-3333-4333-8333-333333333333';

  it('lists and upserts ERP company-code mappings with the exact route and body', async () => {
    currentFetch = fakeFetch((request) => {
      if (request.method === 'POST') {
        return {
          status: 201,
          body: {
            id: '44444444-4444-4444-8444-444444444444',
            companyId: COMPANY_ID,
            provider: 'sap_s4hana',
            externalCompanyCode: '1000',
            entityId: ENTITY_ID,
            createdAt: '2026-12-06T00:00:00Z',
          },
        };
      }
      return { status: 200, body: [] };
    });

    expect(await client().listErpCompanyCodeMaps(COMPANY_ID)).toEqual([]);
    const created = await client().upsertErpCompanyCodeMap(COMPANY_ID, {
      provider: 'sap_s4hana',
      externalCompanyCode: '1000',
      entityId: ENTITY_ID,
    });
    expect(created.provider).toBe('sap_s4hana');
    expect(created.entityId).toBe(ENTITY_ID);

    expect(currentFetch.calls[0]!.url).toBe(`/api/companies/${COMPANY_ID}/connectors/erp-company-codes`);
    expect(currentFetch.calls[0]!.method).toBe('GET');
    expect(currentFetch.calls[1]!.method).toBe('POST');
    expect(JSON.parse(currentFetch.calls[1]!.body ?? '{}')).toEqual({
      provider: 'sap_s4hana',
      externalCompanyCode: '1000',
      entityId: ENTITY_ID,
    });

    await client().listErpCompanyCodeMaps(COMPANY_ID, 'oracle_fusion');
    expect(currentFetch.calls[2]!.url).toBe(
      `/api/companies/${COMPANY_ID}/connectors/erp-company-codes?provider=oracle_fusion`,
    );
  });

  it('reads residency, benchmarks and marketplace routes without client-side money math', async () => {
    currentFetch = fakeFetch((request) => {
      if (request.url.endsWith('/residency')) {
        return { status: 200, body: { dataRegion: 'eu', events: [] } };
      }
      if (request.url.includes('/benchmarks/publish')) {
        return {
          status: 200,
          body: {
            result: {
              metricKey: 'gross_margin_pct',
              vertical: 'saas',
              status: 'published',
              cohortSize: 6,
              errorCode: null,
              p25: '62.00',
              p50: '65.00',
              p75: '68.00',
              mean: '65.00',
            },
            record: {
              id: '55555555-5555-4555-8555-555555555555',
              companyId: COMPANY_ID,
              vertical: 'saas',
              metricKey: 'gross_margin_pct',
              cohortSize: 6,
              p25: '62.00',
              p50: '65.00',
              p75: '68.00',
              meanValue: '65.00',
              status: 'published',
              vintage: '2026-12',
              createdAt: '2026-12-06T00:00:00Z',
            },
          },
        };
      }
      if (request.url.endsWith('/benchmarks')) {
        return { status: 200, body: { series: [] } };
      }
      if (request.url.includes('/marketplace/listings')) {
        return { status: 200, body: { listings: [] } };
      }
      return { status: 200, body: { installs: [] } };
    });

    expect(await client().getDataResidency(COMPANY_ID)).toEqual({ dataRegion: 'eu', events: [] });
    expect(await client().listBenchmarks(COMPANY_ID)).toEqual({ series: [] });
    const published = await client().publishBenchmarkCohort(COMPANY_ID, {
      metricKey: 'gross_margin_pct',
      vertical: 'saas',
      samples: ['60.00', '62.00', '64.00', '66.00', '68.00', '70.00'],
      minCohortSize: 5,
    });
    // Percentiles stay canonical decimal strings end-to-end (E11) — never JSON numbers.
    expect(published.result.p50).toBe('65.00');
    expect(typeof published.result.p50).toBe('string');
    expect(await client().listMarketplaceListings(COMPANY_ID)).toEqual({ listings: [] });
    expect(await client().listMarketplaceInstalls(COMPANY_ID)).toEqual({ installs: [] });

    for (const call of currentFetch.calls) {
      expect(call.url.startsWith('/api/companies/')).toBe(true);
      expect(call.headers['authorization']).toBe('Bearer sandbox.jwt.token');
    }
  });
});

describe('WI-0089C / WI-0090B M&A and plugin runtime client methods', () => {
  const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
  const LISTING_ID = '22222222-2222-4222-8222-222222222222';

  it('lists M&A deals and cap-table rounds from the exact tenant routes', async () => {
    const currentFetch = fakeFetch((request) => {
      if (request.url.endsWith('/ma/transactions')) {
        return {
          status: 200,
          body: [
            {
              id: '33333333-3333-4333-8333-333333333333',
              companyId: COMPANY_ID,
              dealName: 'Project Titan',
              purchasePrice: '1000000.00',
              cashConsideration: '600000.00',
              stockConsideration: '400000.00',
              goodwill: '450000.00',
              proFormaEps: '3.30',
              accretionStatus: 'accretive',
              createdAt: '2026-12-06T00:00:00Z',
            },
          ],
        };
      }
      return {
        status: 200,
        body: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            companyId: COMPANY_ID,
            roundName: 'Series B',
            preMoneyValuation: '10000000.00',
            newMoneyInvested: '5000000.00',
            postRoundTotalShares: '2000000',
            founderOwnershipPct: '50.00',
            createdAt: '2026-12-06T00:00:00Z',
          },
        ],
      };
    });
    const client = createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl: currentFetch.fetchImpl });

    const transactions = await client.listMaTransactions(COMPANY_ID);
    expect(transactions[0]!.goodwill).toBe('450000.00');
    expect(typeof transactions[0]!.proFormaEps).toBe('string');
    const rounds = await client.listEquityRounds(COMPANY_ID);
    expect(rounds[0]!.founderOwnershipPct).toBe('50.00');

    expect(currentFetch.calls[0]!.url).toBe(`/api/companies/${COMPANY_ID}/ma/transactions`);
    expect(currentFetch.calls[1]!.url).toBe(`/api/companies/${COMPANY_ID}/ma/rounds`);
    for (const call of currentFetch.calls) {
      expect(call.method).toBe('GET');
      expect(call.headers['authorization']).toBe('Bearer sandbox.jwt.token');
    }
  });

  it('posts a deal and a round with the request body untouched, returning the engine result', async () => {
    const currentFetch = fakeFetch((request) => {
      if (request.url.endsWith('/ma/transactions')) {
        return {
          status: 201,
          body: {
            record: {
              id: '33333333-3333-4333-8333-333333333333',
              companyId: COMPANY_ID,
              dealName: 'Project Titan',
              purchasePrice: '1000000.00',
              cashConsideration: '600000.00',
              stockConsideration: '400000.00',
              goodwill: '450000.00',
              proFormaEps: '3.30',
              accretionStatus: 'accretive',
              createdAt: '2026-12-06T00:00:00Z',
            },
            result: { goodwill: '450000.00', proFormaEps: '3.30', accretionStatus: 'accretive' },
          },
        };
      }
      return {
        status: 201,
        body: {
          record: {
            id: '44444444-4444-4444-8444-444444444444',
            companyId: COMPANY_ID,
            roundName: 'Series B',
            preMoneyValuation: '10000000.00',
            newMoneyInvested: '5000000.00',
            postRoundTotalShares: '2000000',
            founderOwnershipPct: '50.00',
            createdAt: '2026-12-06T00:00:00Z',
          },
          result: { founderOwnershipPct: '50.00', postRoundTotalShares: '2000000' },
        },
      };
    });
    const client = createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl: currentFetch.fetchImpl });

    const deal = { dealName: 'Project Titan', input: { purchasePrice: '1000000.00' } } as never;
    const created = await client.createMaTransaction(COMPANY_ID, deal);
    expect(created.record.accretionStatus).toBe('accretive');
    expect(created.result.proFormaEps).toBe('3.30');

    const round = { roundName: 'Series B', input: { preMoneyShares: '1000000' } } as never;
    const createdRound = await client.createEquityRound(COMPANY_ID, round);
    expect(createdRound.result.founderOwnershipPct).toBe('50.00');

    expect(currentFetch.calls[0]!.method).toBe('POST');
    expect(currentFetch.calls[0]!.url).toBe(`/api/companies/${COMPANY_ID}/ma/transactions`);
    expect(JSON.parse(currentFetch.calls[0]!.body ?? '{}')).toEqual(deal);
    expect(currentFetch.calls[1]!.url).toBe(`/api/companies/${COMPANY_ID}/ma/rounds`);
    expect(JSON.parse(currentFetch.calls[1]!.body ?? '{}')).toEqual(round);
  });

  it('lists plugin runs and evaluates a program on the exact listing route', async () => {
    const run = {
      id: '55555555-5555-4555-8555-555555555555',
      companyId: COMPANY_ID,
      listingId: LISTING_ID,
      fuelLimit: 100,
      fuelUsed: 5,
      status: 'ok',
      outputJson: { status: 'ok', value: '175000.00', fuelUsed: 5 },
      errorCode: null,
      createdAt: '2026-12-06T00:00:00Z',
    };
    const currentFetch = fakeFetch((request) =>
      request.method === 'POST'
        ? { status: 201, body: { run, evaluation: { status: 'ok', value: '175000.00', fuelUsed: 5 } } }
        : { status: 200, body: [run] },
    );
    const client = createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl: currentFetch.fetchImpl });

    const runs = await client.listPluginRuns(COMPANY_ID);
    expect(runs[0]!.fuelUsed).toBe(5);

    const evaluated = await client.evaluatePlugin(COMPANY_ID, LISTING_ID, {
      program: { op: 'mul', left: { lit: '1.00' }, right: { lit: '2.00' } },
      inputs: {},
      fuelLimit: 100,
    });
    expect(evaluated.evaluation.status).toBe('ok');
    expect(evaluated.run.status).toBe('ok');

    expect(currentFetch.calls[0]!.url).toBe(`/api/companies/${COMPANY_ID}/plugins/runs`);
    expect(currentFetch.calls[1]!.url).toBe(
      `/api/companies/${COMPANY_ID}/plugins/${LISTING_ID}/evaluate`,
    );
    expect(JSON.parse(currentFetch.calls[1]!.body ?? '{}').fuelLimit).toBe(100);
  });
});

describe('WI-0091C AI copilot client methods', () => {
  const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
  const SESSION_ID = '66666666-6666-4666-8666-666666666666';

  const session = {
    id: SESSION_ID,
    companyId: COMPANY_ID,
    promptSummary: 'pl.revenue.product P01 stress -10.00%',
    stepCount: 3,
    proposal: {
      statementLineKey: 'pl.revenue.product',
      periodCode: 'P01',
      baseAmount: '100000.00',
      stressPct: '-10.00',
      deltaAmount: '-10000.00',
      proposedAmount: '90000.00',
      steps: [],
      stepCount: 3,
      requiredCitation: '[cite:pl.revenue.product:P01]',
      allNumeralsCited: true,
      mutatesDatabaseOnPropose: false,
      disclosure: 'AI-drafted — verify before use',
    },
    status: 'proposed',
    appliedBy: null,
    appliedAt: null,
    createdAt: '2026-12-06T00:00:00Z',
  };

  it('reads sessions, proposes a stress scenario and applies it on the exact routes', async () => {
    const currentFetch = fakeFetch((request) => {
      if (request.url.endsWith('/sessions')) return { status: 200, body: [session] };
      if (request.url.endsWith('/propose')) {
        return { status: 201, body: { session, proposal: session.proposal } };
      }
      return { status: 200, body: { ...session, status: 'applied', appliedBy: 'a'.repeat(8) } };
    });
    const client = createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl: currentFetch.fetchImpl });

    const sessions = await client.listCopilotSessions(COMPANY_ID);
    expect(sessions[0]!.proposal.proposedAmount).toBe('90000.00');
    expect(typeof sessions[0]!.proposal.deltaAmount).toBe('string');

    const proposed = await client.proposeCopilotStress(COMPANY_ID, {
      statementLineKey: 'pl.revenue.product',
      periodCode: 'P01',
      baseAmount: '100000.00',
      stressPct: '-10.00',
      requestedSteps: 3,
    });
    expect(proposed.proposal.mutatesDatabaseOnPropose).toBe(false);
    expect(proposed.proposal.disclosure).toBe('AI-drafted — verify before use');

    const applied = await client.applyCopilotSession(COMPANY_ID, SESSION_ID);
    expect(applied.status).toBe('applied');

    expect(currentFetch.calls[0]!.url).toBe(`/api/companies/${COMPANY_ID}/ai/copilot/sessions`);
    expect(currentFetch.calls[1]!.url).toBe(`/api/companies/${COMPANY_ID}/ai/copilot/propose`);
    expect(currentFetch.calls[1]!.method).toBe('POST');
    expect(JSON.parse(currentFetch.calls[1]!.body ?? '{}').requestedSteps).toBe(3);
    expect(currentFetch.calls[2]!.url).toBe(
      `/api/companies/${COMPANY_ID}/ai/copilot/${SESSION_ID}/apply`,
    );
  });
});

describe('WI-0092B ecosystem admin client methods', () => {
  const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
  const PUBLISHER_ID = '88888888-8888-4888-8888-888888888888';

  const publisher = {
    id: PUBLISHER_ID,
    companyId: COMPANY_ID,
    publisherKey: 'onefpa-labs',
    displayName: 'OneFPA Labs',
    kycStatus: 'verified',
    status: 'active',
    revokedAt: null,
    createdAt: '2026-12-06T00:00:00Z',
  };
  const payout = {
    id: '99999999-9999-4999-8999-999999999999',
    companyId: COMPANY_ID,
    publisherId: PUBLISHER_ID,
    periodCode: 'P01',
    grossAmount: '1000.00',
    publisherAmount: '800.00',
    platformAmount: '200.00',
    payoutStatus: 'eligible',
    createdAt: '2026-12-06T00:00:00Z',
  };

  it('reads publishers/payouts and drives the revoke kill switch on the exact routes', async () => {
    const currentFetch = fakeFetch((request) => {
      if (request.url.endsWith('/publishers') && request.method === 'GET') {
        return { status: 200, body: [publisher] };
      }
      if (request.url.endsWith('/publishers') && request.method === 'POST') {
        return { status: 201, body: publisher };
      }
      if (request.url.endsWith('/revoke')) {
        return { status: 200, body: { publisher: { ...publisher, status: 'revoked' }, revokedInstalls: 1 } };
      }
      if (request.url.endsWith('/payouts') && request.method === 'GET') {
        return { status: 200, body: [payout] };
      }
      return {
        status: 201,
        body: {
          record: payout,
          split: {
            grossAmount: '1000.00',
            publisherAmount: '800.00',
            platformAmount: '200.00',
            sumCheck: '1000.00',
            payoutStatus: 'eligible',
          },
        },
      };
    });
    const client = createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl: currentFetch.fetchImpl });

    expect((await client.listPublishers(COMPANY_ID))[0]!.kycStatus).toBe('verified');
    const created = await client.createPublisher(COMPANY_ID, {
      publisherKey: 'onefpa-labs',
      displayName: 'OneFPA Labs',
      kycStatus: 'verified',
    });
    expect(created.publisherKey).toBe('onefpa-labs');

    const revoked = await client.revokePublisher(COMPANY_ID, PUBLISHER_ID);
    expect(revoked.publisher.status).toBe('revoked');
    expect(revoked.revokedInstalls).toBe(1);

    expect((await client.listMarketplacePayouts(COMPANY_ID))[0]!.publisherAmount).toBe('800.00');
    const createdPayout = await client.createMarketplacePayout(COMPANY_ID, {
      publisherId: PUBLISHER_ID,
      periodCode: 'P01',
      grossAmount: '1000.00',
      publisherShareBps: 8000,
      platformShareBps: 2000,
    });
    expect(createdPayout.split.sumCheck).toBe('1000.00');
    expect(typeof createdPayout.record.platformAmount).toBe('string');

    expect(currentFetch.calls[0]!.url).toBe(`/api/companies/${COMPANY_ID}/marketplace/publishers`);
    expect(currentFetch.calls[2]!.url).toBe(
      `/api/companies/${COMPANY_ID}/marketplace/publishers/${PUBLISHER_ID}/revoke`,
    );
    expect(currentFetch.calls[4]!.url).toBe(`/api/companies/${COMPANY_ID}/marketplace/payouts`);
    expect(JSON.parse(currentFetch.calls[4]!.body ?? '{}').publisherShareBps).toBe(8000);
  });
});

describe('WI-0093B licensed partner benchmark client methods', () => {
  const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
  const feed = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    companyId: COMPANY_ID,
    partnerName: 'Meritech Synthetic Index',
    licenseId: 'LIC-SYN-2026-01',
    vintage: '2026-Q1',
    vertical: 'saas',
    payloadSha256: 'b'.repeat(64),
    status: 'active',
    points: [
      { metricKey: 'gross_margin_pct', p25: '71.50', p50: '76.00', p75: '81.25', cohortSize: 48 },
    ],
    createdAt: '2026-12-06T00:00:00Z',
  };

  it('reads and ingests partner feeds on the exact route with attribution intact', async () => {
    const currentFetch = fakeFetch((request) =>
      request.method === 'POST' ? { status: 201, body: feed } : { status: 200, body: [feed] },
    );
    const client = createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl: currentFetch.fetchImpl });

    const feeds = await client.listPartnerBenchmarkFeeds(COMPANY_ID);
    expect(feeds[0]!.partnerName).toBe('Meritech Synthetic Index');
    expect(typeof feeds[0]!.points[0]!.p50).toBe('string');

    const ingested = await client.ingestPartnerBenchmarkFeed(COMPANY_ID, {
      partnerName: feed.partnerName,
      licenseId: feed.licenseId,
      vintage: feed.vintage,
      vertical: feed.vertical,
      payloadSha256: feed.payloadSha256,
      points: feed.points,
    });
    expect(ingested.licenseId).toBe('LIC-SYN-2026-01');
    expect(ingested.points[0]!.p50).toBe('76.00');

    expect(currentFetch.calls[0]!.url).toBe(
      `/api/companies/${COMPANY_ID}/benchmarks/partner-feeds`,
    );
    expect(currentFetch.calls[1]!.method).toBe('POST');
    expect(JSON.parse(currentFetch.calls[1]!.body ?? '{}').vintage).toBe('2026-Q1');
  });
});

describe('WI-0067B DSR export download (audit F-02)', () => {
  const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
  const REQUEST_ID = '44444444-4444-4444-8444-444444444444';
  const exportBody = {
    requestId: REQUEST_ID,
    requestKind: 'access',
    subjectEmailHash: 'a'.repeat(64),
    generatedAt: '2026-12-08T00:00:00.000Z',
    recordsExported: 1,
    exportBundleSha256: 'b'.repeat(64),
    exportBundle: {
      profiles: [
        {
          userId: '55555555-5555-4555-8555-555555555555',
          displayName: 'Carol Probe',
          role: 'editor',
          emailMasked: 'c***@probe.test',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      comments: [],
      approvalTasks: [],
      dsrRequests: [],
      recordsExported: 1,
    },
  };

  it('downloads the on-demand bundle from the export route and validates its shape', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: exportBody }));
    const client = createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl });

    const download = await client.downloadDsrExport(COMPANY_ID, REQUEST_ID);

    expect(download.recordsExported).toBe(1);
    expect(download.exportBundle.profiles[0]?.emailMasked).toBe('c***@probe.test');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url).toBe(`/api/companies/${COMPANY_ID}/dsr/${REQUEST_ID}/export`);
  });

  it('rejects a bundle whose digest is not a SHA-256 hex string', async () => {
    const { fetchImpl } = fakeFetch(() => ({
      status: 200,
      body: { ...exportBody, exportBundleSha256: 'not-a-digest' },
    }));
    const client = createApiClient({ getToken: () => 'sandbox.jwt.token', fetchImpl });

    await expect(client.downloadDsrExport(COMPANY_ID, REQUEST_ID)).rejects.toThrow();
  });
});
