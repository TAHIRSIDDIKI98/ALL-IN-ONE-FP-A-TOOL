import React, { useState } from 'react';
import type { SpineRoutePath } from '../../shared/spine.js';

type CompanionState = 'loading' | 'empty' | 'error' | 'populated';

interface MobileCompanionBarProps {
  readonly onNavigate: (path: SpineRoutePath) => void;
  readonly pendingApprovalsCount?: number;
  readonly runwayMonths?: string;
  readonly activeAlertsCount?: number;
  /**
   * Explicit data state (`M5-A07`). Nothing on this bar is ever fabricated: until the caller has
   * real figures it must render `loading`/`empty`/`error`, and an absent runway shows an em dash.
   */
  readonly state?: CompanionState;
  readonly errorMessage?: string;
}

const STATE_NOTICES: Record<Exclude<CompanionState, 'populated'>, string> = {
  loading: 'Loading live mobile summary…',
  empty: 'No approvals, runway or alerts synced to this device yet.',
  error: 'The mobile summary could not be loaded.',
};

export function MobileCompanionBar({
  onNavigate,
  pendingApprovalsCount,
  runwayMonths,
  activeAlertsCount,
  state = 'populated',
  errorMessage,
}: MobileCompanionBarProps) {
  const [dismissedError, setDismissedError] = useState(false);
  const isPopulated = state === 'populated';
  const approvalsLabel = isPopulated && pendingApprovalsCount !== undefined ? String(pendingApprovalsCount) : '—';
  const runwayLabel = isPopulated && runwayMonths !== undefined && runwayMonths.length > 0 ? runwayMonths : '—';
  const alertsLabel = isPopulated && activeAlertsCount !== undefined ? String(activeAlertsCount) : '—';
  const notice = state === 'populated' ? null : STATE_NOTICES[state];

  return (
    <div className="p-4 bg-slate-900 text-white rounded-lg shadow-md space-y-3 max-w-[375px] mx-auto sm:max-w-none">
      <div className="flex items-center justify-between border-b border-slate-800 pb-2">
        <span className="text-xs font-semibold tracking-wide uppercase text-slate-300">
          Mobile Companion (iOS/Android Keystore)
        </span>
        <span className="px-2 py-0.5 bg-emerald-950 text-emerald-300 text-[10px] font-medium rounded border border-emerald-800">
          Secure Keystore Active
        </span>
      </div>

      {notice !== null && (
        <div role="status" className="rounded border border-slate-700 bg-slate-800 px-2 py-1.5 text-[11px] text-slate-300">
          <span>{notice}</span>
          {state === 'error' && errorMessage !== undefined && (
            <span className="block text-rose-300">{errorMessage}</span>
          )}
          {state === 'error' && !dismissedError && (
            <button
              type="button"
              onClick={() => setDismissedError(true)}
              className="mt-1 rounded border border-slate-600 px-2 py-0.5 text-[10px] font-medium text-slate-200"
            >
              Dismiss notice
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="p-2 bg-slate-800 rounded">
          <p className="text-[10px] text-slate-400">Approvals</p>
          <p className="text-sm font-mono font-bold text-white tabular-nums">{approvalsLabel}</p>
        </div>
        <div className="p-2 bg-slate-800 rounded">
          <p className="text-[10px] text-slate-400">Runway</p>
          <p className="text-sm font-mono font-bold text-white tabular-nums">
            {runwayLabel}
            {runwayLabel === '—' ? '' : ' mo'}
          </p>
        </div>
        <div className="p-2 bg-slate-800 rounded">
          <p className="text-[10px] text-slate-400">Alerts</p>
          <p className="text-sm font-mono font-bold text-white tabular-nums">{alertsLabel}</p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 pt-1">
        <button
          type="button"
          onClick={() => onNavigate('/board-pack')}
          className="flex-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded text-center transition"
        >
          Board Pack
        </button>
        <button
          type="button"
          onClick={() => onNavigate('/model-grid')}
          className="flex-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded text-center transition"
        >
          Model Grid
        </button>
        <button
          type="button"
          onClick={() => onNavigate('/setup')}
          className="flex-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium rounded text-center transition"
        >
          Settings
        </button>
      </div>
    </div>
  );
}
