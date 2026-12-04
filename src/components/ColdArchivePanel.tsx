import { useState, type ReactElement } from 'react';
import {
  ApiClientError,
  createApiClient,
  type ArchivingOverviewResponse,
  type RetentionDataClass,
} from '../api/client.js';
import { PartialBanner } from './StateFrame.js';

export interface ColdArchivePanelProps {
  readonly companyId: string;
  readonly authToken: string;
  readonly currency: string;
  readonly overview: ArchivingOverviewResponse | null;
  readonly overviewError: string | null;
  readonly onUpdated: (nextOverview: ArchivingOverviewResponse) => void;
  readonly onReloadOverview: () => void;
}

const DATA_CLASS_OPTIONS: readonly { readonly id: RetentionDataClass; readonly label: string }[] = [
  { id: 'gl_actuals', label: 'GL Actuals (gl_actuals)' },
  { id: 'plan_scenarios', label: 'Plan Scenarios (plan_scenarios)' },
  { id: 'audit_trail', label: 'Audit Trail (audit_trail — min 2,555 days)' },
  { id: 'import_raw', label: 'Raw Import Rows (import_raw)' },
  { id: 'simulation_runs', label: 'Simulation Runs (simulation_runs)' },
];

function extractFailureText(error: unknown): string {
  if (error instanceof ApiClientError) {
    return `${error.code}: ${error.message}`;
  }
  return error instanceof Error ? error.message : 'Archiving action failed.';
}

/**
 * Cold Fiscal-Year Archive, Materialized Multi-Year Rollup, and Retention Policy SLA controls
 * inside `/model-grid?tab=actuals` (SPEC §8.2 WI-0061B, RETN1–RETN3, TASTE1–TASTE2).
 */
export function ColdArchivePanel({
  companyId,
  authToken,
  currency,
  overview,
  overviewError,
  onUpdated,
  onReloadOverview,
}: ColdArchivePanelProps): ReactElement {
  const [expanded, setExpanded] = useState(
    () => (overview?.fiscalYears.some((y) => y.isArchived) ?? false) || overview !== null,
  );
  const [reason, setReason] = useState('Year-end cold storage migration');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [policyClass, setPolicyClass] = useState<RetentionDataClass>('gl_actuals');
  const [activeDaysText, setActiveDaysText] = useState('365');
  const [archiveAfterDaysText, setArchiveAfterDaysText] = useState('1095');
  const [deleteAfterDaysText, setDeleteAfterDaysText] = useState('');
  const [holdLegal, setHoldLegal] = useState(false);

  const runArchive = async (fiscalYear: number): Promise<void> => {
    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const res = await client.archiveFiscalYear(companyId, {
        fiscalYear,
        reason: reason.trim(),
      });
      setActionNotice(
        `Moved FY${String(res.archive.fiscalYear)} to cold archive (checksum ${res.archive.archiveChecksum.slice(0, 12)}…). Live recalculation excludes this year until restored.`,
      );
      onUpdated(res.overview);
    } catch (error) {
      setActionError(extractFailureText(error));
    } finally {
      setActionBusy(false);
    }
  };

  const runRestore = async (fiscalYear: number): Promise<void> => {
    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const res = await client.restoreFiscalYear(companyId, {
        fiscalYear,
        reason: reason.trim(),
      });
      setActionNotice(
        `Restored FY${String(res.archive.fiscalYear)} to active warm storage. All live reports now include FY${String(res.archive.fiscalYear)} again.`,
      );
      onUpdated(res.overview);
    } catch (error) {
      setActionError(extractFailureText(error));
    } finally {
      setActionBusy(false);
    }
  };

  const savePolicy = async (): Promise<void> => {
    const activeRetentionDays = Number.parseInt(activeDaysText.trim(), 10);
    const archiveAfterDays = Number.parseInt(archiveAfterDaysText.trim(), 10);
    const deleteTrimmed = deleteAfterDaysText.trim();
    const deleteAfterDays = deleteTrimmed.length === 0 ? null : Number.parseInt(deleteTrimmed, 10);
    if (
      !Number.isInteger(activeRetentionDays) ||
      !Number.isInteger(archiveAfterDays) ||
      (deleteAfterDays !== null && !Number.isInteger(deleteAfterDays))
    ) {
      setActionError('VALIDATION_FAILED: Retention day fields must be whole integers.');
      return;
    }

    setActionBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const saved = await client.upsertRetentionPolicy(companyId, {
        dataClass: policyClass,
        activeRetentionDays,
        archiveAfterDays,
        deleteAfterDays,
        holdLegal,
      });
      setActionNotice(
        `Saved retention SLA for ${saved.dataClass}: active ${String(saved.activeRetentionDays)}d, archive after ${String(saved.archiveAfterDays)}d.`,
      );
      onReloadOverview();
    } catch (error) {
      setActionError(extractFailureText(error));
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <section
      aria-label="Cold Fiscal-Year Archive & Multi-Year Rollup"
      className="space-y-3 rounded border border-slate-200 bg-slate-50 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Cold Fiscal-Year Archive &amp; Multi-Year Rollup
          </h2>
          <p className="text-xs text-slate-600">
            Only 100% hard-closed fiscal years can enter cold storage. Active cold-archived years are
            read-only and excluded from default recalculation unless recalled.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {overview !== null && (
            <span className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-xs tabular-nums text-slate-700">
              Multi-year summary: {String(overview.summaryQueryDurationMs)}ms
            </span>
          )}
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {expanded ? 'Hide Archive Controls' : 'Show Archive Controls'}
          </button>
        </div>
      </div>

      {overviewError !== null && (
        <PartialBanner
          detail={`Archiving policy status could not be loaded (${overviewError}). Actuals grid paging stays operational.`}
        />
      )}

      {actionError !== null && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900"
        >
          {actionError}
        </div>
      )}

      {actionNotice !== null && (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"
        >
          {actionNotice}
        </div>
      )}

      {expanded && overview !== null && (
        <div className="space-y-4">
          {overview.multiYearSummary.length > 0 && (
            <div className="overflow-x-auto rounded border border-slate-200 bg-white">
              <table className="min-w-full divide-y divide-slate-200 text-xs">
                <caption className="sr-only">
                  Multi-year active and cold-archive financial summary ({currency})
                </caption>
                <thead className="bg-slate-100 text-left font-medium text-slate-700">
                  <tr>
                    <th scope="col" className="px-3 py-2">Fiscal Year</th>
                    <th scope="col" className="px-3 py-2">Storage Tier</th>
                    <th scope="col" className="px-3 py-2 text-right">Entries / Rows</th>
                    <th scope="col" className="px-3 py-2 text-right">Debit ({currency})</th>
                    <th scope="col" className="px-3 py-2 text-right">Credit ({currency})</th>
                    <th scope="col" className="px-3 py-2 text-right">Revenue</th>
                    <th scope="col" className="px-3 py-2 text-right">Net Income</th>
                    <th scope="col" className="px-3 py-2 text-right">Closing Cash</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.multiYearSummary.map((summary) => (
                    <tr key={`${String(summary.fiscalYear)}-${summary.sourceTier}`}>
                      <td className="px-3 py-2 font-mono font-medium text-slate-900">
                        FY{String(summary.fiscalYear)}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[11px] ${
                            summary.sourceTier === 'cold_archive'
                              ? 'border-amber-300 bg-amber-50 text-amber-900'
                              : 'border-emerald-300 bg-emerald-50 text-emerald-900'
                          }`}
                        >
                          {summary.sourceTier === 'cold_archive' ? 'Cold Archive' : 'Active GL'}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700">
                        {String(summary.entryCount)} / {String(summary.rowCount)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{summary.totalDebit}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{summary.totalCredit}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{summary.revenueTotal}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{summary.netIncome}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{summary.closingCash}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2 rounded border border-slate-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-900">
                  Fiscal-Year Archive &amp; Restore Lifecycle
                </h3>
              </div>
              <div>
                <label htmlFor="archive-reason" className="block text-[11px] font-medium text-slate-600">
                  Audit reason (required for archive or restore)
                </label>
                <input
                  id="archive-reason"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1 text-xs"
                  placeholder="Minimum 3 characters"
                />
              </div>

              {overview.fiscalYears.length === 0 ? (
                <p className="text-xs text-slate-600">No fiscal years configured in calendar.</p>
              ) : (
                <div className="divide-y divide-slate-100 rounded border border-slate-200">
                  {overview.fiscalYears.map((fy) => (
                    <div
                      key={fy.fiscalYear}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-mono font-semibold text-slate-900">
                          FY{String(fy.fiscalYear)}
                        </span>{' '}
                        <span className="text-slate-600">
                          ({String(fy.hardClosedCount)}/{String(fy.periodCount)} hard-closed)
                        </span>{' '}
                        <span
                          className={`inline-block rounded border px-1.5 py-0.5 text-[11px] ${
                            fy.isArchived
                              ? 'border-amber-300 bg-amber-50 text-amber-900'
                              : fy.allHardClosed
                                ? 'border-slate-300 bg-slate-100 text-slate-800'
                                : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          {fy.isArchived
                            ? 'Cold Archived (Read-Only)'
                            : fy.allHardClosed
                              ? 'Eligible for Cold Archive'
                              : 'Active / Open'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {fy.isArchived ? (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void runRestore(fy.fiscalYear)}
                            className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                          >
                            Restore FY{String(fy.fiscalYear)}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={actionBusy || !fy.allHardClosed}
                            title={
                              fy.allHardClosed
                                ? 'Move hard-closed fiscal year into cold archive'
                                : 'Hard-close all periods in the Close tab before archiving'
                            }
                            onClick={() => void runArchive(fy.fiscalYear)}
                            className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                          >
                            Archive FY{String(fy.fiscalYear)}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2 rounded border border-slate-200 bg-white p-3">
              <h3 className="text-xs font-semibold text-slate-900">Retention SLAs (RETN1)</h3>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="col-span-2">
                  <label htmlFor="retention-class" className="block text-[11px] font-medium text-slate-600">
                    Data Class
                  </label>
                  <select
                    id="retention-class"
                    value={policyClass}
                    onChange={(e) => setPolicyClass(e.target.value as RetentionDataClass)}
                    className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs"
                  >
                    {DATA_CLASS_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="retention-active-days" className="block text-[11px] font-medium text-slate-600">
                    Active days
                  </label>
                  <input
                    id="retention-active-days"
                    type="number"
                    min={1}
                    value={activeDaysText}
                    onChange={(e) => setActiveDaysText(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 px-2 py-1 font-mono text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="retention-archive-days" className="block text-[11px] font-medium text-slate-600">
                    Archive after days
                  </label>
                  <input
                    id="retention-archive-days"
                    type="number"
                    min={1}
                    value={archiveAfterDaysText}
                    onChange={(e) => setArchiveAfterDaysText(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-300 px-2 py-1 font-mono text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="retention-delete-days" className="block text-[11px] font-medium text-slate-600">
                    Delete after days (optional)
                  </label>
                  <input
                    id="retention-delete-days"
                    type="number"
                    min={1}
                    value={deleteAfterDaysText}
                    onChange={(e) => setDeleteAfterDaysText(e.target.value)}
                    placeholder="Indefinite"
                    className="mt-1 w-full rounded border border-slate-300 px-2 py-1 font-mono text-xs tabular-nums"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={holdLegal}
                      onChange={(e) => setHoldLegal(e.target.checked)}
                    />
                    Legal hold
                  </label>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void savePolicy()}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                >
                  Save Retention Policy
                </button>
                <span className="font-mono text-[11px] text-slate-600">
                  {String(overview.policies.length)} policy rule(s)
                </span>
              </div>
              {overview.policies.length > 0 && (
                <ul className="divide-y divide-slate-100 rounded border border-slate-200 text-[11px]">
                  {overview.policies.map((pol) => (
                    <li key={pol.id} className="flex flex-wrap justify-between gap-2 px-2.5 py-1.5 font-mono">
                      <span className="font-semibold text-slate-800">{pol.dataClass}</span>
                      <span className="tabular-nums text-slate-600">
                        active {String(pol.activeRetentionDays)}d · archive {String(pol.archiveAfterDays)}d · delete{' '}
                        {pol.deleteAfterDays === null ? 'never' : `${String(pol.deleteAfterDays)}d`}
                        {pol.holdLegal ? ' · LEGAL HOLD' : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
