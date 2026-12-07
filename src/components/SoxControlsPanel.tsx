import React, { useEffect, useState, type ReactElement } from 'react';
import type { SpineRoutePath } from '../../shared/spine.js';
import { createApiClient } from '../api/client.js';
import type { ApprovalMatrixRule, ControlAttestation } from '../../shared/sox.js';
import { InlineEmptyState, InlineErrorState, LoadingState } from './StateFrame.js';

interface SoxControlsPanelProps {
  readonly companyId: string | null;
  readonly authToken: string | null;
  readonly onNavigate?: (path: SpineRoutePath) => void;
  readonly forcedState?: 'loading' | 'empty' | 'error';
  readonly initialRules?: readonly ApprovalMatrixRule[];
  readonly initialAttestations?: readonly ControlAttestation[];
}

export function SoxControlsPanel(props: SoxControlsPanelProps): ReactElement {
  const { companyId, authToken, onNavigate, forcedState, initialRules, initialAttestations } = props;
  const hasInitial = initialRules !== undefined || initialAttestations !== undefined;
  const [rules, setRules] = useState<readonly ApprovalMatrixRule[]>(initialRules ?? []);
  const [attestations, setAttestations] = useState<readonly ControlAttestation[]>(initialAttestations ?? []);
  const [loading, setLoading] = useState(!hasInitial && forcedState === undefined && companyId !== null && authToken !== null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // New rule form
  const [actionKind, setActionKind] = useState<'plan_approval' | 'period_unlock' | 'rectification'>('plan_approval');
  const [minAmount, setMinAmount] = useState('0.00');
  const [maxAmount, setMaxAmount] = useState('');
  const [requiredRole, setRequiredRole] = useState<'approver' | 'owner'>('approver');

  // New attestation form
  const [fiscalPeriodCode, setFiscalPeriodCode] = useState('P01');
  const [controlKey, setControlKey] = useState('SOX-CTRL-01');
  const [statementText, setStatementText] = useState('');

  const loadData = async (): Promise<void> => {
    if (companyId === null || authToken === null) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      const [r, a] = await Promise.all([
        client.listSoxRules(companyId),
        client.listControlAttestations(companyId),
      ]);
      setRules(r);
      setAttestations(a);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load SOX compliance controls.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!hasInitial && forcedState === undefined) {
      void loadData();
    }
  }, [companyId, authToken]);

  const handleCreateRule = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (companyId === null || authToken === null) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      await client.createSoxRule(companyId, {
        actionKind,
        minAmount: minAmount.trim() || '0.00',
        maxAmount: maxAmount.trim().length > 0 ? maxAmount.trim() : null,
        requiredRole,
      });
      setSuccessMsg('SOX approval matrix rule created successfully.');
      setMinAmount('0.00');
      setMaxAmount('');
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create rule.');
    }
  };

  const handleCreateAttestation = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (companyId === null || authToken === null) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const client = createApiClient({ getToken: () => authToken });
      await client.createControlAttestation(companyId, {
        fiscalPeriodCode,
        controlKey,
        statementText,
        attestedAt: new Date().toISOString(),
      });
      setSuccessMsg('Quarterly control attestation recorded successfully with cryptographic SHA-256 digest.');
      setStatementText('');
      await loadData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to record attestation.');
    }
  };

  if (forcedState === 'loading' || loading) {
    return <LoadingState label="Loading SOX controls, segregation of duties matrix, and audit attestations..." />;
  }
  if (forcedState === 'error' || errorMsg !== null) {
    return <InlineErrorState code="SOX_CONTROLS_ERROR" message={errorMsg ?? 'Failed to load SOX controls.'} onRetry={() => void loadData()} />;
  }
  if (forcedState === 'empty' || companyId === null || authToken === null) {
    return (
      <InlineEmptyState
        disclosure="Sign in and configure a company workspace to inspect SOX controls and control attestations."
        ctaLabel="Go to Sign In"
        onAction={() => onNavigate?.('/sign-in')}
      />
    );
  }

  return (
    <div className="space-y-6 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
      <div className="border-b border-slate-200 pb-4">
        <h2 className="text-lg font-semibold text-slate-900">SOX Compliance &amp; Segregation of Duties (SoD)</h2>
        <p className="mt-1 text-sm text-slate-600">
          Enforce approval matrix thresholds, role-based segregation of duties, and cryptographic control attestations (§8.7).
        </p>
      </div>

      <div className="rounded border border-blue-200 bg-blue-50 p-4 text-xs text-blue-900 space-y-1">
        <strong className="font-semibold">Segregation of Duties Enforced:</strong> Preparers cannot approve their own submitted plans, period locks, or rectification journals. All approvals are verified against the approval matrix threshold rules.
      </div>

      {successMsg && (
        <div className="rounded border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-800">
          {successMsg}
        </div>
      )}

      {errorMsg && (
        <div className="rounded border border-red-300 bg-red-50 p-3 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      <div className="space-y-4">
        <h3 className="text-sm font-semibold text-slate-800">Approval Matrix Rules</h3>
        {rules.length === 0 ? (
          <p className="text-xs text-slate-500">No approval matrix rules configured. Default roles apply.</p>
        ) : (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-700">
                <tr>
                  <th className="px-3 py-2">Action Kind</th>
                  <th className="px-3 py-2 text-right">Min Amount</th>
                  <th className="px-3 py-2 text-right">Max Amount</th>
                  <th className="px-3 py-2">Required Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {rules.map((rule) => (
                  <tr key={rule.id}>
                    <td className="px-3 py-2 font-mono text-slate-800">{rule.actionKind}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{rule.minAmount}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{rule.maxAmount ?? 'Unlimited'}</td>
                    <td className="px-3 py-2">
                      <span className="rounded-sm border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-800">
                        {rule.requiredRole}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <form onSubmit={handleCreateRule} className="rounded border border-slate-200 bg-slate-50 p-4 space-y-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Add Approval Matrix Rule (Owner)</h4>
          <div className="grid gap-3 sm:grid-cols-4">
            <div>
              <label htmlFor="sox-rule-action-kind" className="block text-xs font-medium text-slate-700">Action Kind</label>
              <select
                id="sox-rule-action-kind"
                value={actionKind}
                onChange={(e) => setActionKind(e.target.value as 'plan_approval' | 'period_unlock' | 'rectification')}
                className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs"
              >
                <option value="plan_approval">Plan Approval</option>
                <option value="period_unlock">Period Unlock</option>
                <option value="rectification">Rectification</option>
              </select>
            </div>
            <div>
              <label htmlFor="sox-rule-min-amount" className="block text-xs font-medium text-slate-700">Min Amount</label>
              <input
                id="sox-rule-min-amount"
                type="text"
                value={minAmount}
                onChange={(e) => setMinAmount(e.target.value)}
                required
                className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="sox-rule-max-amount" className="block text-xs font-medium text-slate-700">Max Amount (optional)</label>
              <input
                id="sox-rule-max-amount"
                type="text"
                value={maxAmount}
                onChange={(e) => setMaxAmount(e.target.value)}
                placeholder="Leave blank for none"
                className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="sox-rule-required-role" className="block text-xs font-medium text-slate-700">Required Role</label>
              <select
                id="sox-rule-required-role"
                value={requiredRole}
                onChange={(e) => setRequiredRole(e.target.value as 'approver' | 'owner')}
                className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs"
              >
                <option value="approver">Approver</option>
                <option value="owner">Owner</option>
              </select>
            </div>
          </div>
          <div>
            <button type="submit" className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800">
              Create Rule
            </button>
          </div>
        </form>
      </div>

      <div className="space-y-4 pt-4 border-t border-slate-200">
        <h3 className="text-sm font-semibold text-slate-800">Quarterly Control Attestations</h3>
        {attestations.length === 0 ? (
          <p className="text-xs text-slate-500">No quarterly control attestations recorded yet.</p>
        ) : (
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-medium text-slate-700">
                <tr>
                  <th className="px-3 py-2">Period</th>
                  <th className="px-3 py-2">Control Key</th>
                  <th className="px-3 py-2">Statement</th>
                  <th className="px-3 py-2 font-mono">SHA-256 Digest</th>
                  <th className="px-3 py-2">Attested At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {attestations.map((att) => (
                  <tr key={att.id}>
                    <td className="px-3 py-2 font-mono">{att.fiscalPeriodCode}</td>
                    <td className="px-3 py-2 font-medium">{att.controlKey}</td>
                    <td className="px-3 py-2 text-slate-700">{att.statementText}</td>
                    <td className="px-3 py-2 font-mono text-[10px] text-slate-500 truncate max-w-[140px]" title={att.sha256_digest}>
                      {att.sha256_digest}
                    </td>
                    <td className="px-3 py-2 text-slate-500">{new Date(att.attestedAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <form onSubmit={handleCreateAttestation} className="rounded border border-slate-200 bg-slate-50 p-4 space-y-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Record Control Attestation</h4>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="sox-att-period-code" className="block text-xs font-medium text-slate-700">Fiscal Period Code</label>
              <input
                id="sox-att-period-code"
                type="text"
                value={fiscalPeriodCode}
                onChange={(e) => setFiscalPeriodCode(e.target.value)}
                required
                className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor="sox-att-control-key" className="block text-xs font-medium text-slate-700">Control Key</label>
              <input
                id="sox-att-control-key"
                type="text"
                value={controlKey}
                onChange={(e) => setControlKey(e.target.value)}
                required
                className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono"
              />
            </div>
            <div className="sm:col-span-3">
              <label htmlFor="sox-att-statement" className="block text-xs font-medium text-slate-700">Control Effectiveness Statement</label>
              <textarea
                id="sox-att-statement"
                value={statementText}
                onChange={(e) => setStatementText(e.target.value)}
                placeholder="I attest that financial control was operating effectively..."
                rows={2}
                required
                className="mt-1 w-full rounded border border-slate-300 p-2 text-xs"
              />
            </div>
          </div>
          <div>
            <button type="submit" className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800">
              Record Cryptographic Attestation
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
