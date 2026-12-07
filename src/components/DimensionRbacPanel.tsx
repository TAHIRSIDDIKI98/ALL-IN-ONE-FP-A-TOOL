import React, { useEffect, useState, useTransition } from 'react';
import type { ApiClient } from '../api/client.js';
import type { DimensionAccessPolicy, DimensionKind, PolicyEffect } from '../../shared/dimRbac.js';

interface DimensionRbacPanelProps {
  readonly companyId: string;
  readonly client: ApiClient;
  readonly isOwner: boolean;
  readonly currentUserId: string;
}

export const DimensionRbacPanel: React.FC<DimensionRbacPanelProps> = ({
  companyId,
  client,
  isOwner,
  currentUserId,
}) => {
  const [policies, setPolicies] = useState<readonly DimensionAccessPolicy[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  // Form state
  const [targetUserId, setTargetUserId] = useState(currentUserId);
  const [dimensionKind, setDimensionKind] = useState<DimensionKind>('department');
  const [dimensionCode, setDimensionCode] = useState('');
  const [effect, setEffect] = useState<PolicyEffect>('allow');

  const loadPolicies = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await client.listDimensionPolicies(companyId);
      setPolicies(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load dimension access policies.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPolicies();
  }, [companyId]);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dimensionCode.trim()) {
      setErrorMsg('Dimension code is required.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      try {
        await client.createDimensionPolicy(companyId, {
          userId: targetUserId.trim() || currentUserId,
          dimensionKind,
          dimensionCode: dimensionCode.trim(),
          effect,
        });
        setSuccessMsg('Dimension access policy created successfully.');
        setDimensionCode('');
        await loadPolicies();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to create policy.');
      }
    });
  };

  const handleDelete = (policyId: string) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    startTransition(async () => {
      try {
        await client.deleteDimensionPolicy(companyId, policyId);
        setSuccessMsg('Dimension access policy deleted successfully.');
        await loadPolicies();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to delete policy.');
      }
    });
  };

  if (loading) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">Dimension Access Control (RBAC)</h2>
        <p className="mt-2 text-sm text-slate-600">Loading dimension policies...</p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Dimension Access Control (RBAC)</h2>
        <p className="mt-1 text-sm text-slate-600">
          Enforce row-level read security across departments and entities (§8.5).
        </p>
      </div>

      {errorMsg && (
        <div className="rounded border border-red-300 bg-red-50 p-3 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div className="rounded border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-800">
          {successMsg}
        </div>
      )}

      {isOwner && (
        <form onSubmit={handleCreate} className="rounded border border-slate-200 bg-slate-50 p-4 space-y-4">
          <h3 className="text-sm font-medium text-slate-800">Add Dimension Access Policy</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="dimrbac-target-user" className="block text-xs font-medium text-slate-700">Target User UUID</label>
              <input
                id="dimrbac-target-user"
                type="text"
                value={targetUserId}
                onChange={(e) => setTargetUserId(e.target.value)}
                required
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor="dimrbac-dimension-kind" className="block text-xs font-medium text-slate-700">Dimension Kind</label>
              <select
                id="dimrbac-dimension-kind"
                value={dimensionKind}
                onChange={(e) => setDimensionKind(e.target.value as DimensionKind)}
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              >
                <option value="department">Department</option>
                <option value="entity">Entity</option>
              </select>
            </div>
            <div>
              <label htmlFor="dimrbac-dimension-code" className="block text-xs font-medium text-slate-700">Dimension Code / Name</label>
              <input
                id="dimrbac-dimension-code"
                type="text"
                value={dimensionCode}
                onChange={(e) => setDimensionCode(e.target.value)}
                placeholder="e.g. Engineering"
                required
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
            <div>
              <label htmlFor="dimrbac-effect" className="block text-xs font-medium text-slate-700">Effect</label>
              <select
                id="dimrbac-effect"
                value={effect}
                onChange={(e) => setEffect(e.target.value as PolicyEffect)}
                className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
              >
                <option value="allow">Allow</option>
                <option value="deny">Deny</option>
              </select>
            </div>
          </div>
          <div>
            <button
              type="submit"
              className="rounded bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Create Policy
            </button>
          </div>
        </form>
      )}

      {policies.length === 0 ? (
        <div className="rounded border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          No dimension access policies configured. All users have unrestricted view access.
        </div>
      ) : (
        <div className="overflow-x-auto rounded border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-left font-medium text-slate-700">
              <tr>
                <th className="px-3 py-2">User UUID</th>
                <th className="px-3 py-2">Kind</th>
                <th className="px-3 py-2">Code</th>
                <th className="px-3 py-2">Effect</th>
                <th className="px-3 py-2">Created At</th>
                {isOwner && <th className="px-3 py-2 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {policies.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-mono text-slate-600">{p.userId}</td>
                  <td className="px-3 py-2 capitalize text-slate-800">{p.dimensionKind}</td>
                  <td className="px-3 py-2 font-medium text-slate-900">{p.dimensionCode}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded-sm border px-2 py-0.5 text-xs font-medium ${
                        p.effect === 'allow'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                          : 'border-red-300 bg-red-50 text-red-800'
                      }`}
                    >
                      {p.effect}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-500">{new Date(p.createdAt).toLocaleString()}</td>
                  {isOwner && (
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => handleDelete(p.id)}
                        className="rounded border border-red-300 bg-red-50 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                      >
                        Revoke
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
