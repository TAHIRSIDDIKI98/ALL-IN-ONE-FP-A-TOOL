import React, { useEffect, useState, useTransition, type ReactElement } from 'react';
import type { ApiClient } from '../api/client.js';
import type { DsrRequest } from '../../shared/privacy.js';

interface PrivacyDsrPanelProps {
  readonly companyId: string;
  readonly companyName: string;
  readonly client: ApiClient;
  readonly isOwner: boolean;
}

export function PrivacyDsrPanel(props: PrivacyDsrPanelProps): ReactElement {
  const { companyId, companyName, client, isOwner } = props;
  const [requests, setRequests] = useState<readonly DsrRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  // New request form
  const [requestKind, setRequestKind] = useState<'access' | 'rectify' | 'port' | 'erase'>('access');
  const [subjectEmail, setSubjectEmail] = useState('');
  const [confirmCompanyName, setConfirmCompanyName] = useState('');

  const loadRequests = async (): Promise<void> => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await client.listDsrRequests(companyId);
      setRequests(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load Data Subject Rights requests.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadRequests();
  }, [companyId]);

  const handleCreate = (e: React.FormEvent): void => {
    e.preventDefault();
    if (requestKind === 'erase' && confirmCompanyName.trim() !== companyName.trim()) {
      setErrorMsg('Confirmation company name does not match. Erasure cancelled.');
      return;
    }
    setErrorMsg(null);
    setSuccessMsg(null);

    startTransition(async () => {
      try {
        await client.createDsrRequest(companyId, {
          requestKind,
          subjectEmail: subjectEmail.trim(),
        });
        setSuccessMsg(`DSR request (${requestKind.toUpperCase()}) submitted successfully.`);
        setSubjectEmail('');
        setConfirmCompanyName('');
        await loadRequests();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to submit DSR request.');
      }
    });
  };

  const handleExecute = (requestId: string): void => {
    setErrorMsg(null);
    setSuccessMsg(null);

    startTransition(async () => {
      try {
        await client.executeDsrRequest(companyId, requestId);
        setSuccessMsg('DSR request executed successfully with cascade / audit logging.');
        await loadRequests();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to execute DSR request.');
      }
    });
  };

  const handleDownload = (requestId: string): void => {
    setErrorMsg(null);
    setSuccessMsg(null);

    startTransition(async () => {
      try {
        const data = await client.downloadDsrExport(companyId, requestId);
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        if (typeof URL.createObjectURL === 'function') {
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = `onefpa-dsr-export-${requestId}.json`;
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          URL.revokeObjectURL(url);
        }
        setSuccessMsg(`Export downloaded (${data.recordsExported} records).`);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to download the DSR export.');
      }
    });
  };

  if (loading) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">Data Subject Rights (DSR) &amp; Privacy Portal</h2>
        <p className="mt-2 text-sm text-slate-600">Loading privacy portal and DSR requests...</p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Data Subject Rights (DSR) &amp; Privacy Portal</h2>
        <p className="mt-1 text-sm text-slate-600">
          Manage GDPR/CCPA data subject requests, 30-day SLA countdowns, and verified erasure cascade (§8.7).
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

      {!isOwner ? (
        <div className="rounded border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
          Only company owners can submit and execute Data Subject Rights (DSR) requests.
        </div>
      ) : (
        <div className="space-y-6">
          <form onSubmit={handleCreate} className="space-y-4 rounded border border-slate-200 bg-slate-50 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">Submit New DSR Request</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="dsr-request-kind" className="block text-xs font-medium text-slate-700">Request Kind</label>
                <select
                  id="dsr-request-kind"
                  value={requestKind}
                  onChange={(e) => setRequestKind(e.target.value as 'access' | 'rectify' | 'port' | 'erase')}
                  className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs"
                >
                  <option value="access">Access (Art. 15 GDPR)</option>
                  <option value="rectify">Rectification (Art. 16 GDPR)</option>
                  <option value="port">Data Portability (Art. 20 GDPR)</option>
                  <option value="erase">Erasure / Right to be Forgotten (Art. 17 GDPR)</option>
                </select>
              </div>
              <div>
                <label htmlFor="dsr-subject-email" className="block text-xs font-medium text-slate-700">Subject Email</label>
                <input
                  id="dsr-subject-email"
                  type="email"
                  value={subjectEmail}
                  onChange={(e) => setSubjectEmail(e.target.value)}
                  placeholder="subject@example.com"
                  required
                  className="mt-1 w-full rounded border border-slate-300 px-3 py-1.5 text-xs font-mono"
                />
              </div>
            </div>

            {requestKind === 'erase' && (
              <div className="rounded border border-amber-200 bg-amber-50 p-3 space-y-2 text-xs text-amber-900">
                <p className="font-semibold">Destructive Action Warning:</p>
                <label htmlFor="dsr-confirm-company" className="block">
                  Executing an erasure request will scrub PII display names and author comments across this tenant while preserving tamper-evident audit logs. Type company name <strong>{companyName}</strong> to confirm:
                </label>
                <input
                  id="dsr-confirm-company"
                  type="text"
                  value={confirmCompanyName}
                  onChange={(e) => setConfirmCompanyName(e.target.value)}
                  placeholder={`Type "${companyName}"`}
                  className="w-full rounded border border-amber-300 bg-white px-3 py-1.5 font-mono text-xs"
                  required
                />
              </div>
            )}

            <div>
              <button
                type="submit"
                disabled={requestKind === 'erase' && confirmCompanyName.trim() !== companyName.trim()}
                className="rounded bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Submit DSR Request
              </button>
            </div>
          </form>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-800">Submitted DSR Requests ({requests.length})</h3>
            {requests.length === 0 ? (
              <p className="text-xs text-slate-500">No active Data Subject Rights requests.</p>
            ) : (
              <div className="overflow-x-auto rounded border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-left font-medium text-slate-700">
                    <tr>
                      <th className="px-3 py-2">Kind</th>
                      <th className="px-3 py-2 font-mono">Subject Hash</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">SLA Due Date</th>
                      <th className="px-3 py-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {requests.map((req) => (
                      <tr key={req.id}>
                        <td className="px-3 py-2 font-semibold uppercase">{req.requestKind}</td>
                        <td className="px-3 py-2 font-mono text-[10px] text-slate-500 truncate max-w-[120px]" title={req.subjectEmailHash}>
                          {req.subjectEmailHash}
                        </td>
                        <td className="px-3 py-2 font-medium">
                          <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-800">
                            {req.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-slate-600">{new Date(req.dueAt).toLocaleDateString()}</td>
                        <td className="px-3 py-2">
                          {req.status !== 'completed' && req.status !== 'rejected' ? (
                            <button
                              type="button"
                              onClick={() => handleExecute(req.id)}
                              className="rounded bg-indigo-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-indigo-700"
                            >
                              Execute
                            </button>
                          ) : (
                            <span className="text-slate-400 font-medium">Completed</span>
                          )}
                          {req.status === 'completed' && (req.requestKind === 'access' || req.requestKind === 'port') && (
                            <button
                              type="button"
                              onClick={() => handleDownload(req.id)}
                              className="ml-2 rounded border border-slate-300 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Download export
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
