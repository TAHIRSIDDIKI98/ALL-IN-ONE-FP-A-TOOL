import React from 'react';
import type { SpineRoutePath } from '../../shared/spine.js';

interface MobileCompanionBarProps {
  readonly onNavigate: (path: SpineRoutePath) => void;
  readonly pendingApprovalsCount?: number;
  readonly runwayMonths?: string;
  readonly activeAlertsCount?: number;
}

export function MobileCompanionBar({
  onNavigate,
  pendingApprovalsCount = 0,
  runwayMonths = '—',
  activeAlertsCount = 0,
}: MobileCompanionBarProps) {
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

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="p-2 bg-slate-800 rounded">
          <p className="text-[10px] text-slate-400">Approvals</p>
          <p className="text-sm font-mono font-bold text-white">{pendingApprovalsCount}</p>
        </div>
        <div className="p-2 bg-slate-800 rounded">
          <p className="text-[10px] text-slate-400">Runway</p>
          <p className="text-sm font-mono font-bold text-white">{runwayMonths} mo</p>
        </div>
        <div className="p-2 bg-slate-800 rounded">
          <p className="text-[10px] text-slate-400">Alerts</p>
          <p className="text-sm font-mono font-bold text-white">{activeAlertsCount}</p>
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
