import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import {
  buildExcelOfficeManifestXml,
  buildGoogleAppsScriptAdapter,
} from '../../shared/spreadsheets.js';
import {
  ApiClientError,
  createApiClient,
  type DesktopExcelManifestResponse,
  type SpreadsheetCellEdit,
  type SpreadsheetPullResponse,
  type SpreadsheetPushResponse,
  type SpreadsheetSource,
} from '../api/client.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';
import {
  buildPickerConfig,
  openGoogleSpreadsheetPicker,
  resolvePickerOrigin,
} from '../services/googlePicker.js';
import {
  fetchSpreadsheetMetadata,
  readSheetTabValues,
  writeCanonicalTabsToSpreadsheet,
  type SpreadsheetMetadata,
} from '../services/googleSheetsClient.js';
import {
  getCachedGoogleAccessToken,
  requestGoogleWorkspaceScopes,
} from '../services/firebaseAuth.js';

export interface SpreadsheetConflictState {
  readonly code: string;
  readonly message: string;
  readonly localVersionNo: number | null;
  readonly serverVersionNo: number | null;
  readonly blockedPeriodCode?: string | null;
}

export interface SpreadsheetAddinPanelProps {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly fiscalYear: number;
  readonly initialMode?: SpreadsheetSource;
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialWorkbook?: SpreadsheetPullResponse | null;
  readonly initialConflict?: SpreadsheetConflictState | null;
  readonly initialGoogleSheet?: SpreadsheetMetadata | null;
  readonly initialGoogleToken?: string | null;
  readonly onSynced?: () => void;
  readonly onOpenImport?: () => void;
}

const DECIMAL_CELL_PATTERN = /^[+-]?\d+(?:\.\d{1,6})?$/;

function createClientIdempotencyKey(
  prefix: SpreadsheetSource,
  versionNo: number | null,
  seq: number,
): string {
  const versionPart = versionNo === null ? 'v0' : `v${String(versionNo)}`;
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `${prefix}-${versionPart}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${versionPart}-${String(seq)}`;
}

function lockBadgeClasses(lockStatus: 'open' | 'soft_closed' | 'hard_closed'): string {
  if (lockStatus === 'hard_closed') return 'border-red-300 bg-red-50 text-red-900';
  if (lockStatus === 'soft_closed') return 'border-amber-300 bg-amber-50 text-amber-900';
  return 'border-slate-300 bg-slate-50 text-slate-700';
}

/**
 * Two-Way Spreadsheet Bridges: Excel Office.js Taskpane & Google Sheets Sidebar Adapter
 * (`SPEC §7.13` WI-0057B DEC-036 + `SPEC §7.14` WI-0058B DEC-037).
 *
 * Mounted cleanly inside `/model-grid?tab=planning` (DEC-015):
 * - Server-authoritative only: cells are canonical `(accountCode, periodCode)` Decimal strings.
 * - Zero client money arithmetic and zero `.rounded-full` status pills (TASTE1/TASTE2).
 * - Preserves optimistic concurrency (`expectedVersion`), hard-closed `PERIOD_LOCKED`, and
 *   `Idempotency-Key` replay on retry.
 */
export function SpreadsheetAddinPanel({
  companyId,
  authToken,
  fiscalYear,
  initialMode,
  forcedState,
  initialWorkbook,
  initialConflict = null,
  initialGoogleSheet = null,
  initialGoogleToken = null,
  onSynced,
  onOpenImport,
}: SpreadsheetAddinPanelProps): ReactElement {
  const [desktopManifest, setDesktopManifest] = useState<DesktopExcelManifestResponse | null>(null);
  const [desktopManifestState, setDesktopManifestState] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  );
  const [desktopManifestError, setDesktopManifestError] = useState<string | null>(null);
  const [mode, setMode] = useState<SpreadsheetSource>(
    initialMode ?? initialWorkbook?.source ?? 'excel',
  );
  const excelTabRef = useRef<HTMLButtonElement | null>(null);
  const sheetsTabRef = useRef<HTMLButtonElement | null>(null);
  const [workbook, setWorkbook] = useState<SpreadsheetPullResponse | null>(
    initialWorkbook === undefined ? null : initialWorkbook,
  );
  const [selectedScenario, setSelectedScenario] = useState<string>(
    initialWorkbook?.scenarioName ?? '',
  );
  const [loadState, setLoadState] = useState<'loading' | 'idle' | 'error'>(
    forcedState === 'loading'
      ? 'loading'
      : forcedState === 'error'
        ? 'error'
        : forcedState === 'empty' || initialWorkbook !== undefined
          ? 'idle'
          : 'loading',
  );
  const [loadError, setLoadError] = useState<{
    readonly code: string;
    readonly message: string;
  } | null>(
    forcedState === 'error'
      ? {
          code: 'SPREADSHEET_BRIDGE_UNAVAILABLE',
          message: 'Unable to load the spreadsheet two-way bridge from the server.',
        }
      : null,
  );

  const [draftCells, setDraftCells] = useState<Record<string, string>>({});
  const [pendingKeySeq, setPendingKeySeq] = useState<number>(1);
  const [activeIdempotencyKey, setActiveIdempotencyKey] = useState<string | null>(null);

  const [pushBusy, setPushBusy] = useState<boolean>(false);
  const [conflict, setConflict] = useState<SpreadsheetConflictState | null>(initialConflict);
  const [pushError, setPushError] = useState<{
    readonly code: string;
    readonly message: string;
  } | null>(null);
  const [lastPush, setLastPush] = useState<SpreadsheetPushResponse | null>(null);
  const [showAdapterArtifact, setShowAdapterArtifact] = useState<boolean>(false);
  const [artifactNotice, setArtifactNotice] = useState<string | null>(null);
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(
    () => initialGoogleToken ?? getCachedGoogleAccessToken(),
  );
  const [googleSheetMeta, setGoogleSheetMeta] = useState<SpreadsheetMetadata | null>(
    initialGoogleSheet,
  );
  const [selectedGoogleTab, setSelectedGoogleTab] = useState<string>(
    initialGoogleSheet?.tabs[0]?.title ?? '',
  );
  const [googleSheetRows, setGoogleSheetRows] = useState<readonly (readonly string[])[] | null>(
    null,
  );
  const [googleBusy, setGoogleBusy] = useState<boolean>(false);
  const [googleStatus, setGoogleStatus] = useState<string | null>(null);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const [confirmGoogleOverwrite, setConfirmGoogleOverwrite] = useState<boolean>(false);

  const loadWorkbook = useCallback(
    async (overrideScenario?: string, overrideMode?: SpreadsheetSource): Promise<void> => {
      if (!companyId || !authToken) return;
      const activeMode = overrideMode ?? mode;
      setLoadState('loading');
      setLoadError(null);
      setConflict(null);
      setPushError(null);
      const client = createApiClient({ getToken: () => authToken });
      const scenarioQuery =
        overrideScenario !== undefined
          ? overrideScenario
          : selectedScenario.trim().length > 0
            ? selectedScenario.trim()
            : null;
      try {
        const result =
          activeMode === 'sheets'
            ? await client.pullSheetsWorkbook(companyId, {
                year: fiscalYear,
                scenario: scenarioQuery,
              })
            : await client.pullExcelWorkbook(companyId, {
                year: fiscalYear,
                scenario: scenarioQuery,
              });
        setWorkbook(result);
        setSelectedScenario(result.scenarioName ?? result.availableScenarios[0] ?? '');
        setDraftCells({});
        setActiveIdempotencyKey(null);
        setLoadState('idle');
      } catch (error: unknown) {
        setLoadState('error');
        setLoadError(
          error instanceof ApiClientError
            ? { code: error.code, message: error.message }
            : {
                code: 'INTERNAL_ERROR',
                message:
                  error instanceof Error
                    ? error.message
                    : 'Failed to load spreadsheet workbook snapshot.',
              },
        );
      }
    },
    [companyId, authToken, fiscalYear, mode, selectedScenario],
  );

  useEffect(() => {
    if (forcedState !== undefined || initialWorkbook !== undefined) return;
    if (!companyId || !authToken) return;
    void loadWorkbook();
  }, [forcedState, initialWorkbook, companyId, authToken, loadWorkbook]);

  const switchMode = (nextMode: SpreadsheetSource): void => {
    if (nextMode === mode) return;
    setMode(nextMode);
    setArtifactNotice(null);
    setDraftCells({});
    setConflict(null);
    setPushError(null);
    setActiveIdempotencyKey(null);
    if (initialWorkbook === undefined && forcedState === undefined) {
      void loadWorkbook(selectedScenario, nextMode);
    }
  };

  const bridgeHeading =
    mode === 'sheets'
      ? 'Google Sheets Two-Way Add-on & Apps Script Bridge'
      : 'Excel Two-Way Add-in & Office.js Bridge';
  const bridgeArtifactLabel =
    mode === 'sheets' ? 'Apps Script Adapter (Code.gs)' : 'Office.js Manifest XML';
  const artifactFilename =
    mode === 'sheets' ? 'onefpa-sheets-Code.gs' : 'onefpa-excel-manifest.xml';

  if (forcedState === 'loading' || loadState === 'loading') {
    return (
      <section
        className="rounded-lg border border-slate-200 bg-white p-6"
        data-testid="spreadsheet-addin-panel"
      >
        <LoadingState
          label={
            mode === 'sheets'
              ? 'Loading Google Sheets two-way sidebar workbook from the server...'
              : 'Loading Excel two-way workbook bridge from the server...'
          }
        />
      </section>
    );
  }

  if (forcedState === 'error' || loadState === 'error') {
    return (
      <section
        className="rounded-lg border border-slate-200 bg-white p-6"
        data-testid="spreadsheet-addin-panel"
      >
        <InlineErrorState
          code={loadError?.code ?? 'SPREADSHEET_BRIDGE_UNAVAILABLE'}
          message={
            loadError?.message ??
            'Unable to load the spreadsheet two-way bridge from the server.'
          }
          onRetry={() => void loadWorkbook()}
        />
      </section>
    );
  }

  const originUrl =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://app.onefpa.example';

  const artifactContent =
    mode === 'sheets'
      ? buildGoogleAppsScriptAdapter({
          apiBaseUrl: originUrl,
          companyId: companyId ?? '00000000-0000-0000-0000-000000000000',
          scenarioName: workbook?.scenarioName ?? 'Budget FY2026',
          fiscalYear,
        })
      : buildExcelOfficeManifestXml({ originUrl, companyId });

  const handleModeTabKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    event.preventDefault();
    const nextMode: SpreadsheetSource =
      event.key === 'Home'
        ? 'excel'
        : event.key === 'End'
          ? 'sheets'
          : mode === 'excel'
            ? 'sheets'
            : 'excel';
    switchMode(nextMode);
    (nextMode === 'excel' ? excelTabRef : sheetsTabRef).current?.focus();
  };

  const modeTabs = (
    <div
      role="tablist"
      aria-label="Spreadsheet bridge mode"
      onKeyDown={handleModeTabKeyDown}
      className="flex gap-1.5"
    >
      <button
        ref={excelTabRef}
        id="spreadsheet-tab-excel"
        type="button"
        role="tab"
        aria-selected={mode === 'excel'}
        aria-controls="spreadsheet-bridge-panel"
        tabIndex={mode === 'excel' ? 0 : -1}
        onClick={() => switchMode('excel')}
        className={`rounded px-2.5 py-1 text-xs font-medium ${
          mode === 'excel'
            ? 'bg-slate-900 text-white'
            : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        Excel Taskpane
      </button>
      <button
        ref={sheetsTabRef}
        id="spreadsheet-tab-sheets"
        type="button"
        role="tab"
        aria-selected={mode === 'sheets'}
        aria-controls="spreadsheet-bridge-panel"
        tabIndex={mode === 'sheets' ? 0 : -1}
        onClick={() => switchMode('sheets')}
        className={`rounded px-2.5 py-1 text-xs font-medium ${
          mode === 'sheets'
            ? 'bg-slate-900 text-white'
            : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
        }`}
      >
        Google Sheets Sidebar
      </button>
    </div>
  );

  const desktopSideload = (
    <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-slate-700">Local Desktop Excel Sideloader (HKCU)</p>
        <button
          type="button"
          onClick={() => {
            void handleLoadDesktopManifest();
          }}
          disabled={companyId === null || authToken === null || desktopManifestState === 'loading'}
          className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {desktopManifestState === 'loading'
            ? 'Fetching loopback manifest…'
            : 'Prepare local Excel manifest'}
        </button>
      </div>
      <p className="text-[11px] text-slate-600">
        Registers a trusted catalog under HKEY_CURRENT_USER only — no administrator rights, no UAC.
        The manifest is generated by the local sidecar and can only reference
        http://127.0.0.1:&lt;port&gt;.
      </p>
      {desktopManifestState === 'ready' && desktopManifest !== null && (
        <div className="space-y-1">
          <p className="text-[11px] text-slate-700">
            Loopback origin: <span className="font-mono">{desktopManifest.loopbackOrigin}</span>
          </p>
          <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-slate-600">
            {desktopManifest.instructions.map((instruction) => (
              <li key={instruction}>{instruction}</li>
            ))}
          </ul>
        </div>
      )}
      {desktopManifestState === 'error' && desktopManifestError !== null && (
        <p className="text-[11px] text-red-800">{desktopManifestError}</p>
      )}
    </div>
  );

  const resolveActiveGoogleToken = (): string | null =>
    googleAccessToken ?? getCachedGoogleAccessToken();

  const handleConnectGoogleWorkspace = async (): Promise<void> => {
    setGoogleBusy(true);
    setGoogleError(null);
    try {
      const token = await requestGoogleWorkspaceScopes([
        'https://www.googleapis.com/auth/drive.file',
        'https://www.googleapis.com/auth/drive.metadata.readonly',
        'https://www.googleapis.com/auth/spreadsheets',
      ]);
      if (!token) {
        setGoogleError('Google Workspace authorization completed without an in-memory access token.');
        return;
      }
      setGoogleAccessToken(token);
      setGoogleStatus('Google Workspace connected in memory.');
    } catch (err: unknown) {
      setGoogleError(
        err instanceof Error ? err.message : 'Unable to obtain Google Workspace authorization.',
      );
    } finally {
      setGoogleBusy(false);
    }
  };

  const handlePickGoogleSheet = async (): Promise<void> => {
    const token = resolveActiveGoogleToken();
    if (!token) {
      setGoogleError('Connect Google Workspace scope before picking a Google Sheet.');
      return;
    }
    const pickerConfig = buildPickerConfig(token, resolvePickerOrigin());
    setGoogleBusy(true);
    setGoogleError(null);
    setConfirmGoogleOverwrite(false);
    try {
      await openGoogleSpreadsheetPicker(pickerConfig.oauthToken, async (doc) => {
        const metadata = await fetchSpreadsheetMetadata(doc.id, pickerConfig.oauthToken);
        setGoogleSheetMeta(metadata);
        const firstTab = metadata.tabs[0]?.title ?? '';
        setSelectedGoogleTab(firstTab);
        setGoogleStatus(
          `Selected "${metadata.title}" (${String(metadata.tabs.length)} tab(s)) from ${pickerConfig.origin}.`,
        );
      });
    } catch (err: unknown) {
      setGoogleError(
        err instanceof Error ? err.message : 'Failed to pick Google Sheet or inspect its tabs.',
      );
    } finally {
      setGoogleBusy(false);
    }
  };

  const handlePullGoogleSheetTab = async (): Promise<void> => {
    const token = resolveActiveGoogleToken();
    if (!token) {
      setGoogleError('Connect Google Workspace scope before pulling sheet tabs.');
      return;
    }
    if (!googleSheetMeta) {
      setGoogleError('Pick Google Sheet first before pulling tab values.');
      return;
    }
    setGoogleBusy(true);
    setGoogleError(null);
    try {
      const metadata = await fetchSpreadsheetMetadata(googleSheetMeta.spreadsheetId, token);
      setGoogleSheetMeta(metadata);
      const targetTab =
        metadata.tabs.find((t) => t.title === selectedGoogleTab)?.title ??
        metadata.tabs[0]?.title ??
        '';
      if (!targetTab) {
        setGoogleError('Selected spreadsheet has no readable tabs.');
        return;
      }
      setSelectedGoogleTab(targetTab);
      const rows = await readSheetTabValues(metadata.spreadsheetId, targetTab, token);
      setGoogleSheetRows(rows);
      setGoogleStatus(
        `Pulled ${String(rows.length)} row(s) from "${targetTab}" in "${metadata.title}".`,
      );
    } catch (err: unknown) {
      setGoogleError(err instanceof Error ? err.message : 'Failed to pull Google Sheet tab.');
    } finally {
      setGoogleBusy(false);
    }
  };

  const handlePushGridToGoogleSheet = async (): Promise<void> => {
    const token = resolveActiveGoogleToken();
    if (!token) {
      setGoogleError('Connect Google Workspace scope before pushing grid data.');
      return;
    }
    if (!googleSheetMeta || !workbook) {
      setGoogleError('Pick Google Sheet and load a canonical workbook before pushing.');
      return;
    }
    const targetTab =
      selectedGoogleTab || googleSheetMeta.tabs[0]?.title || `OneFPA_${String(workbook.fiscalYear)}`;
    setGoogleBusy(true);
    setGoogleError(null);
    try {
      const header = ['Canonical Key', 'Account Code', 'Account Name', 'Period', 'Amount', 'Lock Status'];
      const rows = workbook.cells.map((cell) => [
        cell.canonicalKey,
        cell.accountCode,
        cell.accountName,
        cell.periodCode,
        cell.amount ?? '',
        cell.periodLockStatus,
      ]);
      const result = await writeCanonicalTabsToSpreadsheet(
        googleSheetMeta.spreadsheetId,
        [{ title: targetTab, values: [header, ...rows] }],
        token,
      );
      setConfirmGoogleOverwrite(false);
      setGoogleStatus(
        `Pushed ${String(workbook.cells.length)} cell(s) to "${targetTab}" (${String(result.processedTabs)} tab updated).`,
      );
    } catch (err: unknown) {
      setGoogleError(
        err instanceof Error ? err.message : 'Failed to write canonical grid to Google Sheet.',
      );
    } finally {
      setGoogleBusy(false);
    }
  };

  const sheetsWorkspaceBridge =
    mode === 'sheets' ? (
      <div
        className="space-y-3 rounded border border-slate-200 bg-slate-50 p-3"
        data-testid="google-sheets-live-bridge"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800">
              Google Workspace Sheets Live Connection
            </p>
            <p className="text-[11px] text-slate-600">
              Uses keyless Google Picker and dynamic spreadsheet tab metadata (in-memory OAuth token only).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {resolveActiveGoogleToken() === null && (
              <button
                type="button"
                disabled={googleBusy}
                onClick={() => void handleConnectGoogleWorkspace()}
                className="rounded border border-indigo-300 bg-white px-3 py-1.5 text-xs font-medium text-indigo-900 hover:bg-indigo-50 disabled:opacity-50"
              >
                Connect Google Workspace scope
              </button>
            )}
            <button
              type="button"
              disabled={googleBusy}
              onClick={() => void handlePickGoogleSheet()}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
            >
              Pick Google Sheet
            </button>
          </div>
        </div>

        {googleSheetMeta !== null && (
          <div className="flex flex-wrap items-end justify-between gap-3 border-t border-slate-200 pt-2">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <p className="text-[11px] font-medium text-slate-600">Selected Spreadsheet</p>
                <p className="font-mono text-xs text-slate-900">
                  {googleSheetMeta.title} ({googleSheetMeta.spreadsheetId})
                </p>
              </div>
              <div>
                <label
                  htmlFor="google-sheets-tab-select"
                  className="block text-xs font-medium text-slate-700"
                >
                  Sheet Tab
                </label>
                <select
                  id="google-sheets-tab-select"
                  value={selectedGoogleTab}
                  onChange={(e) => {
                    setSelectedGoogleTab(e.target.value);
                    setConfirmGoogleOverwrite(false);
                  }}
                  className="mt-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
                >
                  {googleSheetMeta.tabs.map((tab) => (
                    <option key={tab.sheetId} value={tab.title}>
                      {tab.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={googleBusy}
                onClick={() => void handlePullGoogleSheetTab()}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50"
              >
                Pull Sheet Tabs
              </button>
              {workbook !== null && workbook.cells.length > 0 && (
                confirmGoogleOverwrite ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={googleBusy}
                      onClick={() => void handlePushGridToGoogleSheet()}
                      className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      Confirm Write to "{selectedGoogleTab || googleSheetMeta.tabs[0]?.title || 'tab'}"
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmGoogleOverwrite(false)}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={() => setConfirmGoogleOverwrite(true)}
                    className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    Push Grid to Google Sheet
                  </button>
                )
              )}
            </div>
          </div>
        )}

        {googleError !== null && (
          <div role="alert" className="rounded border border-red-300 bg-red-50 p-2.5 text-xs text-red-900">
            {googleError}
          </div>
        )}

        {googleStatus !== null && (
          <p role="status" className="text-xs text-slate-700">
            {googleStatus}
          </p>
        )}

        {googleSheetRows !== null && (
          <p className="font-mono text-[11px] tabular-nums text-slate-600">
            Preview rows read from Google Sheet: {String(googleSheetRows.length)}
          </p>
        )}
      </div>
    ) : null;

  if (
    forcedState === 'empty' ||
    workbook === null ||
    workbook.scenarioId === null ||
    workbook.cells.length === 0
  ) {
    return (
      <section
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-6"
        data-testid="spreadsheet-addin-panel"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{bridgeHeading}</h2>
            <p className="text-xs text-slate-600">
              Sync canonical plan cells (`accountCode::periodCode`) with version locking, period
              lock guards, and idempotent replay.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {modeTabs}
            <button
              type="button"
              onClick={() => setShowAdapterArtifact((prev) => !prev)}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              {showAdapterArtifact
                ? `Hide ${mode === 'sheets' ? 'Apps Script' : 'Office.js Manifest'}`
                : `Inspect ${mode === 'sheets' ? 'Apps Script Code.gs' : 'Office.js Manifest'}`}
            </button>
          </div>
        </div>

        <div
          id="spreadsheet-bridge-panel"
          role="tabpanel"
          aria-labelledby={`spreadsheet-tab-${mode}`}
          className="space-y-4"
        >
          {sheetsWorkspaceBridge}

          <InlineEmptyState
            disclosure={`No editable planning scenario workbook is ready for ${mode === 'sheets' ? 'Google Sheets' : 'Excel'} sync yet. Import a budget or commit a driver plan first so spreadsheet cells have a server plan version.`}
            ctaLabel="Import a Budget in Import Wizard"
            onAction={() => onOpenImport?.()}
          />

          {desktopSideload}

          {showAdapterArtifact && (
            <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3">
              <p className="text-xs font-medium text-slate-700">{bridgeArtifactLabel}</p>
              <pre className="max-h-48 overflow-auto rounded border border-slate-200 bg-white p-2 font-mono text-[11px] text-slate-700">
                {artifactContent}
              </pre>
            </div>
          )}
        </div>
      </section>
    );
  }

  const pendingEdits: SpreadsheetCellEdit[] = [];
  const validationIssues: string[] = [];
  for (const cell of workbook.cells) {
    const edited = draftCells[cell.canonicalKey];
    if (edited === undefined) continue;
    const trimmed = edited.trim();
    const baseline = cell.amount ?? '';
    if (trimmed === baseline) continue;
    if (!DECIMAL_CELL_PATTERN.test(trimmed)) {
      validationIssues.push(
        `${cell.canonicalKey}: "${trimmed}" must be a canonical decimal string (up to 6 decimal places).`,
      );
      continue;
    }
    pendingEdits.push({
      accountCode: cell.accountCode,
      periodCode: cell.periodCode,
      amount: trimmed,
    });
  }

  const readOnlyCellCount = workbook.cells.filter((cell) => cell.readOnly).length;
  const hardClosedCount = workbook.cells.filter(
    (cell) => cell.periodLockStatus === 'hard_closed',
  ).length;
  const isPartialReadOnly = !workbook.isEditable || readOnlyCellCount > 0;

  const handleLoadDesktopManifest = async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'http://127.0.0.1:0';
    // Only a loopback origin can produce a manifest; the hosted web app explains the desktop path.
    if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(origin)) {
      setDesktopManifestState('error');
      setDesktopManifestError(
        'The local sideloader is only available when onefpa is served by the desktop sidecar at http://127.0.0.1:<port>. Open the packaged app to register the catalog.',
      );
      setDesktopManifest(null);
      return;
    }
    setDesktopManifestState('loading');
    setDesktopManifestError(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const manifest = await client.getDesktopExcelManifest(companyId, origin);
      setDesktopManifest(manifest);
      setDesktopManifestState('ready');
    } catch (error) {
      setDesktopManifest(null);
      setDesktopManifestState('error');
      setDesktopManifestError(
        error instanceof ApiClientError
          ? error.message
          : 'Unable to build the local Excel manifest from the sidecar.',
      );
    }
  };

  const updateCellDraft = (canonicalKey: string, nextValue: string): void => {
    setDraftCells((prev) => ({ ...prev, [canonicalKey]: nextValue }));
    setConflict(null);
    setPushError(null);
    const nextSeq = pendingKeySeq + 1;
    setPendingKeySeq(nextSeq);
    setActiveIdempotencyKey(createClientIdempotencyKey(mode, workbook.versionNo, nextSeq));
  };

  const handlePushEdits = async (): Promise<void> => {
    if (!companyId || !authToken || !workbook.scenarioName || workbook.versionNo === null) return;
    if (pendingEdits.length === 0 || validationIssues.length > 0) return;

    const key =
      activeIdempotencyKey ?? createClientIdempotencyKey(mode, workbook.versionNo, pendingKeySeq);
    if (activeIdempotencyKey === null) {
      setActiveIdempotencyKey(key);
    }

    setPushBusy(true);
    setConflict(null);
    setPushError(null);
    const client = createApiClient({ getToken: () => authToken });
    const payload = {
      fiscalYear: workbook.fiscalYear,
      scenarioName: workbook.scenarioName,
      expectedVersion: workbook.versionNo,
      edits: pendingEdits,
    };

    try {
      const response =
        mode === 'sheets'
          ? await client.pushSheetsWorkbook(companyId, payload, key)
          : await client.pushExcelWorkbook(companyId, payload, key);
      setLastPush(response);
      setDraftCells({});
      setActiveIdempotencyKey(null);
      await loadWorkbook(workbook.scenarioName, mode);
      onSynced?.();
    } catch (error: unknown) {
      if (error instanceof ApiClientError) {
        if (error.httpStatus === 409) {
          const rawServerVer = error.details['currentVersion'] ?? error.details['serverVersionNo'];
          const serverVersionNo = typeof rawServerVer === 'number' ? rawServerVer : null;
          const rawPeriod = error.details['periodCode'];
          const blockedPeriodCode = typeof rawPeriod === 'string' ? rawPeriod : null;
          setConflict({
            code: error.code,
            message: error.message,
            localVersionNo: workbook.versionNo,
            serverVersionNo,
            blockedPeriodCode,
          });
        } else {
          setPushError({ code: error.code, message: error.message });
        }
      } else {
        setPushError({
          code: 'INTERNAL_ERROR',
          message:
            error instanceof Error
              ? error.message
              : 'Failed to push spreadsheet edits to the server.',
        });
      }
    } finally {
      setPushBusy(false);
    }
  };

  const handleDownloadArtifact = (): void => {
    if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
      setShowAdapterArtifact(true);
      setArtifactNotice(`${artifactFilename} preview opened below.`);
      return;
    }
    const mime = mode === 'sheets' ? 'text/plain;charset=utf-8' : 'application/xml;charset=utf-8';
    const blob = new Blob([artifactContent], { type: mime });
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = artifactFilename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(href);
    setArtifactNotice(`Downloaded ${artifactFilename}.`);
  };

  const handleCopyArtifact = async (): Promise<void> => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setShowAdapterArtifact(true);
      setArtifactNotice(`Clipboard unavailable — copy ${artifactFilename} directly below.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(artifactContent);
      setArtifactNotice(`Copied ${artifactFilename} to clipboard.`);
    } catch {
      setShowAdapterArtifact(true);
      setArtifactNotice(`Clipboard permission denied — copy ${artifactFilename} below.`);
    }
  };

  return (
    <section
      className="space-y-4 rounded-lg border border-slate-200 bg-white p-6"
      data-testid="spreadsheet-addin-panel"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">{bridgeHeading}</h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Canonical {mode === 'sheets' ? 'Google Sheets sidebar' : 'Excel taskpane'} sync
            (`accountCode::periodCode`). All values stay server Decimal strings in{' '}
            {workbook.baseCurrency}; pushing increments immutable plan versions with optimistic
            concurrency and period lock guards.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
          {modeTabs}
          <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-slate-800">
            FY{String(workbook.fiscalYear)} · {workbook.scenarioName}
          </span>
          <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-slate-800">
            {workbook.versionNo !== null ? `v${String(workbook.versionNo)}` : 'no-version'} ·{' '}
            {workbook.isEditable ? 'editable' : 'locked'}
          </span>
          <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-slate-800">
            {workbook.baseCurrency}
          </span>
        </div>
      </div>

      <div
        id="spreadsheet-bridge-panel"
        role="tabpanel"
        aria-labelledby={`spreadsheet-tab-${mode}`}
        className="space-y-4"
      >
      <div className="flex flex-wrap items-end justify-between gap-3 rounded border border-slate-200 bg-slate-50 p-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label
              htmlFor="spreadsheet-bridge-scenario"
              className="block text-xs font-medium text-slate-700"
            >
              Workbook Scenario
            </label>
            <select
              id="spreadsheet-bridge-scenario"
              value={workbook.scenarioName ?? ''}
              onChange={(event) => {
                const next = event.target.value;
                setSelectedScenario(next);
                void loadWorkbook(next, mode);
              }}
              className="mt-1 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              {workbook.availableScenarios.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={() => void loadWorkbook(workbook.scenarioName ?? undefined, mode)}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            Pull Latest from Server
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowAdapterArtifact((prev) => !prev)}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {showAdapterArtifact ? `Hide ${bridgeArtifactLabel}` : bridgeArtifactLabel}
          </button>
          <button
            type="button"
            onClick={handleDownloadArtifact}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {mode === 'sheets' ? 'Download Code.gs' : 'Download manifest.xml'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopyArtifact()}
            className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {mode === 'sheets' ? 'Copy Code.gs' : 'Copy Manifest XML'}
          </button>
          <button
            type="button"
            disabled={
              pushBusy ||
              !workbook.isEditable ||
              pendingEdits.length === 0 ||
              validationIssues.length > 0
            }
            onClick={() => void handlePushEdits()}
            className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-400"
          >
            {pushBusy
              ? 'Pushing to Server…'
              : `Push ${String(pendingEdits.length)} Edit(s) to Server`}
          </button>
        </div>
      </div>

      {isPartialReadOnly && (
        <PartialBanner
          detail={
            !workbook.isEditable
              ? `Plan version ${workbook.versionNo !== null ? `v${String(workbook.versionNo)}` : ''} is locked (${workbook.scenarioStatus ?? 'locked'}). All cells are read-only in ${mode === 'sheets' ? 'Google Sheets' : 'Excel'} until a new unlocked draft version is active.`
              : `${String(readOnlyCellCount)} cell(s) across ${String(hardClosedCount > 0 ? hardClosedCount : readOnlyCellCount)} period locks are read-only (hard_closed periods cannot be modified from ${mode === 'sheets' ? 'Google Sheets' : 'Excel'}).`
          }
        />
      )}

      {conflict !== null && (
        <div
          role="alert"
          className="space-y-2 rounded border border-red-300 bg-red-50 p-4 text-xs text-red-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono font-semibold">
              {conflict.code} · {conflict.code === 'PERIOD_LOCKED' ? 'Period Lock Conflict Diff' : 'Version Conflict Diff'}
            </span>
            <button
              type="button"
              onClick={() => void loadWorkbook(workbook.scenarioName ?? undefined, mode)}
              className="rounded border border-red-400 bg-white px-3 py-1 font-medium text-red-900 hover:bg-red-100"
            >
              Reload Latest Version
            </button>
          </div>
          <p>{conflict.message}</p>
          <p className="font-mono tabular-nums">
            Local expected version: {conflict.localVersionNo !== null ? `v${String(conflict.localVersionNo)}` : 'unknown'} · Server version:{' '}
            {conflict.serverVersionNo !== null ? `v${String(conflict.serverVersionNo)}` : 'locked / newer'}
            {conflict.blockedPeriodCode ? ` · Blocked period: ${conflict.blockedPeriodCode}` : ''} · Pending local edits: {String(pendingEdits.length)}
          </p>
        </div>
      )}

      {pushError !== null && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-xs text-red-900"
        >
          <span className="font-mono font-semibold">{pushError.code}: </span>
          {pushError.message}
        </div>
      )}

      {validationIssues.length > 0 && (
        <div
          role="alert"
          className="rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
        >
          <p className="font-semibold">Invalid decimal string input:</p>
          <ul className="mt-1 list-disc pl-4 font-mono">
            {validationIssues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      )}

      {lastPush !== null && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-950"
        >
          Pushed {String(lastPush.appliedCount)} cell edit(s) via{' '}
          {lastPush.source === 'sheets' ? 'Google Sheets' : 'Excel'} to {lastPush.scenarioName} (v
          {String(lastPush.previousVersionNo)} → v{String(lastPush.versionNo)}) · Audit entry{' '}
          <span className="font-mono">{lastPush.auditEntryId}</span> · Key{' '}
          <span className="font-mono">{lastPush.idempotencyKey}</span>.
        </div>
      )}

      {artifactNotice !== null && (
        <p role="status" className="text-xs text-slate-700">
          {artifactNotice}
        </p>
      )}

      {sheetsWorkspaceBridge}

      {desktopSideload}

      {showAdapterArtifact && (
        <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-800">{bridgeArtifactLabel}</span>
            <span className="font-mono text-[11px] text-slate-600">
              {mode === 'sheets'
                ? `/api/companies/${companyId ?? '<companyId>'}/spreadsheets/sheets/{pull,push}`
                : `${originUrl}/model-grid?tab=planning&bridge=excel`}
            </span>
          </div>
          <pre className="max-h-56 overflow-auto rounded border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-700">
            {artifactContent}
          </pre>
        </div>
      )}

      <div className="overflow-x-auto rounded border border-slate-200">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <caption className="sr-only">
            Canonical {mode === 'sheets' ? 'Google Sheets' : 'Excel'} two-way sync cells for{' '}
            {workbook.scenarioName} FY{String(workbook.fiscalYear)}
          </caption>
          <thead className="bg-slate-50 text-left font-medium text-slate-700">
            <tr>
              <th scope="col" className="px-3 py-2">
                Canonical Key
              </th>
              <th scope="col" className="px-3 py-2">
                Account
              </th>
              <th scope="col" className="px-3 py-2">
                Period
              </th>
              <th scope="col" className="px-3 py-2">
                Lock Status
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                Server Amount ({workbook.baseCurrency})
              </th>
              <th scope="col" className="px-3 py-2 text-right">
                {mode === 'sheets' ? 'Sheets Sidebar Edit' : 'Excel Taskpane Edit'}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {workbook.cells.map((cell) => {
              const currentDraft = draftCells[cell.canonicalKey] ?? cell.amount ?? '';
              const isDirty =
                draftCells[cell.canonicalKey] !== undefined &&
                draftCells[cell.canonicalKey]?.trim() !== (cell.amount ?? '');
              return (
                <tr key={cell.canonicalKey} className={isDirty ? 'bg-amber-50/40' : undefined}>
                  <td className="px-3 py-2 font-mono text-slate-700">{cell.canonicalKey}</td>
                  <td className="px-3 py-2 text-slate-900">
                    <span className="font-mono">{cell.accountCode}</span> · {cell.accountName}
                  </td>
                  <td className="px-3 py-2 font-mono text-slate-700">{cell.periodCode}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[11px] ${lockBadgeClasses(cell.periodLockStatus)}`}
                    >
                      {cell.periodLockStatus}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                    {cell.amount ?? '—'}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {cell.readOnly ? (
                      <span className="font-mono tabular-nums text-slate-500">
                        {cell.amount ?? '—'} (read-only)
                      </span>
                    ) : (
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Edit amount for ${cell.canonicalKey}`}
                        value={currentDraft}
                        onChange={(event) => updateCellDraft(cell.canonicalKey, event.target.value)}
                        className="w-32 rounded border border-slate-300 px-2 py-1 text-right font-mono text-xs tabular-nums text-slate-900"
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      </div>
    </section>
  );
}
