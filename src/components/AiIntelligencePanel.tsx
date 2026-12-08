import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';
import {
  ApiClientError,
  createApiClient,
  type AiPolicyConfigDto,
  type FormulaEvalResponse,
  type NarrativeCommentaryDto,
  type NarrativeStatus,
  type NlqResponse,
} from '../api/client.js';
import type { CopilotSessionRecord } from '../../shared/ai.js';
import {
  InlineEmptyState,
  InlineErrorState,
  LoadingState,
  PartialBanner,
} from './StateFrame.js';
import {
  analyzeDocument,
  listAiThreads,
  sendAiChat,
  type AiChatThreadRow,
  type ChatMessage,
} from '../services/aiClient.js';

const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

export interface AiIntelligencePanelProps {
  readonly companyId: string;
  readonly authToken: string;
  readonly periodCode: string;
  readonly forcedState?: 'loading' | 'error';
  readonly initialPolicy?: AiPolicyConfigDto | null;
  readonly initialCommentary?: NarrativeCommentaryDto | null;
  readonly initialCommentaryMode?: 'llm' | 'deterministic_fallback' | null;
  readonly initialRedactionCount?: number | null;
  readonly initialNlq?: NlqResponse | null;
  readonly initialFormula?: FormulaEvalResponse | null;
  readonly initialCopilotSessions?: readonly CopilotSessionRecord[] | null;
  readonly initialChatThreads?: readonly AiChatThreadRow[] | null;
  readonly canApplyCopilot?: boolean;
  readonly onSelectCitation?: (citationKey: string) => void;
  readonly onOpenImport?: () => void;
}

const STATEMENT_LINE_OPTIONS = [
  { key: 'pl.revenue', label: 'Revenue (pl.revenue)' },
  { key: 'pl.cogs', label: 'Cost of Goods Sold (pl.cogs)' },
  { key: 'pl.gross_profit', label: 'Gross Profit (pl.gross_profit)' },
  { key: 'pl.opex', label: 'Operating Expenses (pl.opex)' },
  { key: 'pl.ebitda', label: 'EBITDA (pl.ebitda)' },
  { key: 'pl.net_income', label: 'Net Income (pl.net_income)' },
  { key: 'bs.totalAssets', label: 'Total Assets (bs.totalAssets)' },
  { key: 'cf.operatingCashFlow', label: 'Operating Cash Flow (cf.operatingCashFlow)' },
] as const;

function statusBadgeClasses(status: NarrativeStatus): string {
  switch (status) {
    case 'approved':
    case 'locked':
      return 'border-emerald-300 bg-emerald-50 text-emerald-900';
    case 'human_edited':
      return 'border-amber-300 bg-amber-50 text-amber-900';
    case 'ai_draft':
      return 'border-indigo-300 bg-indigo-50 text-indigo-900';
  }
}

export function AiIntelligencePanel({
  companyId,
  authToken,
  periodCode,
  forcedState,
  initialPolicy,
  initialCommentary,
  initialCommentaryMode = null,
  initialRedactionCount = null,
  initialNlq = null,
  initialFormula = null,
  initialCopilotSessions = null,
  initialChatThreads = null,
  canApplyCopilot = true,
  onSelectCitation,
  onOpenImport,
}: AiIntelligencePanelProps): ReactElement {
  const [policy, setPolicy] = useState<AiPolicyConfigDto | null>(
    initialPolicy === undefined ? null : initialPolicy,
  );
  const [loadState, setLoadState] = useState<'loading' | 'idle' | 'error'>(
    forcedState === 'loading'
      ? 'loading'
      : forcedState === 'error'
        ? 'error'
        : initialPolicy !== undefined
          ? 'idle'
          : 'loading',
  );
  const [loadError, setLoadError] = useState<{ code: string; message: string } | null>(
    forcedState === 'error'
      ? { code: 'AI_POLICY_LOAD_FAILED', message: 'Unable to load AI governance policy.' }
      : null,
  );
  const [actionError, setActionError] = useState<{ code: string; message: string } | null>(null);
  const [lastAction, setLastAction] = useState<(() => Promise<void>) | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [statementLineKey, setStatementLineKey] = useState('pl.revenue');
  const [basisInput, setBasisInput] = useState('YTD');
  const [commentary, setCommentary] = useState<NarrativeCommentaryDto | null>(
    initialCommentary ?? null,
  );
  const [commentaryMode, setCommentaryMode] = useState<'llm' | 'deterministic_fallback' | null>(
    initialCommentaryMode,
  );
  const [redactionCount, setRedactionCount] = useState<number | null>(initialRedactionCount);
  const [editedText, setEditedText] = useState('');

  const [nlqQuestion, setNlqQuestion] = useState('What is Revenue in P12?');
  const [nlqResult, setNlqResult] = useState<NlqResponse | null>(initialNlq);

  const [formulaExpr, setFormulaExpr] = useState('(pl.revenue - pl.cogs) / pl.revenue * 100');
  const [formulaScale, setFormulaScale] = useState<0 | 2 | 3>(2);
  const [formulaResult, setFormulaResult] = useState<FormulaEvalResponse | null>(initialFormula);
  const [copilotSessions, setCopilotSessions] = useState<readonly CopilotSessionRecord[]>(
    initialCopilotSessions ?? [],
  );
  const [copilotState, setCopilotState] = useState<'loading' | 'ready' | 'error'>(
    initialCopilotSessions !== null ? 'ready' : 'loading',
  );
  const [copilotBusy, setCopilotBusy] = useState(false);
  const [copilotNotice, setCopilotNotice] = useState<string | null>(null);

  const [chatThreads, setChatThreads] = useState<readonly AiChatThreadRow[]>(
    initialChatThreads ?? [],
  );
  const [selectedThreadId, setSelectedThreadId] = useState<string>(
    initialChatThreads?.[0]?.thread_id ?? 'board-review',
  );
  const [chatInput, setChatInput] = useState('');
  const [chatHistory, setChatHistory] = useState<readonly ChatMessage[]>(() => {
    const raw = initialChatThreads?.[0]?.messages_json;
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as ChatMessage[]) : [];
    } catch {
      return [];
    }
  });
  const [docFile, setDocFile] = useState<{ name: string; mimeType: string; b64: string; size: number } | null>(null);
  const [docPrompt, setDocPrompt] = useState('Extract key financial variances, commitments, and risks.');
  const [docAnalysis, setDocAnalysis] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [threadError, setThreadError] = useState<string | null>(null);

  const loadPolicy = useCallback(async () => {
    setLoadState('loading');
    setLoadError(null);
    try {
      const nextPolicy = await createApiClient({ getToken: () => authToken }).getAiPolicy(companyId);
      setPolicy(nextPolicy);
      setLoadState('idle');
    } catch (error: unknown) {
      setLoadState('error');
      setLoadError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message: error instanceof Error ? error.message : 'Unable to load AI governance policy.',
            },
      );
    }
  }, [companyId, authToken]);

  useEffect(() => {
    if (forcedState !== undefined || initialPolicy !== undefined) return;
    void loadPolicy();
  }, [forcedState, initialPolicy, loadPolicy]);

  const loadCopilotSessions = useCallback(async (): Promise<void> => {
    try {
      const rows = await createApiClient({ getToken: () => authToken }).listCopilotSessions(companyId);
      setCopilotSessions(rows);
      setCopilotState('ready');
    } catch {
      setCopilotState('error');
    }
  }, [authToken, companyId]);

  useEffect(() => {
    // Pre-seeded sessions (tests/deep links) are authoritative; otherwise read the real route.
    if (initialCopilotSessions !== null) return;
    void loadCopilotSessions();
  }, [initialCopilotSessions, loadCopilotSessions]);

  const loadChatThreads = useCallback(async (): Promise<void> => {
    try {
      setThreadError(null);
      const rows = await listAiThreads({ companyId, token: authToken });
      setChatThreads(rows);
      if (rows.length > 0 && !rows.some((r) => r.thread_id === selectedThreadId)) {
        setSelectedThreadId(rows[0]!.thread_id);
        try {
          const parsed: unknown = JSON.parse(rows[0]!.messages_json);
          setChatHistory(Array.isArray(parsed) ? (parsed as ChatMessage[]) : []);
        } catch {
          setChatHistory([]);
        }
      }
    } catch (err: unknown) {
      setThreadError(
        err instanceof Error ? err.message : 'Unable to load saved Copilot chat threads.',
      );
    }
  }, [authToken, companyId, selectedThreadId]);

  useEffect(() => {
    if (initialChatThreads !== null || forcedState !== undefined || initialPolicy === null) return;
    void loadChatThreads();
  }, [forcedState, initialChatThreads, initialPolicy, loadChatThreads]);

  const handleProposeCopilot = (): void => {
    setCopilotBusy(true);
    setCopilotNotice(null);
    void executeAction(async () => {
      const res = await createApiClient({ getToken: () => authToken }).proposeCopilotStress(companyId, {
        statementLineKey,
        periodCode,
        baseAmount: '100000.00',
        stressPct: '-10.00',
        requestedSteps: 3,
      });
      setCopilotSessions((current) => [res.session, ...current]);
      setCopilotNotice('Proposal drafted. Nothing was applied — review the trace, then apply explicitly.');
    }).finally(() => setCopilotBusy(false));
  };

  const handleApplyCopilot = (sessionId: string): void => {
    setCopilotBusy(true);
    setCopilotNotice(null);
    void executeAction(async () => {
      const updated = await createApiClient({ getToken: () => authToken }).applyCopilotSession(
        companyId,
        sessionId,
      );
      setCopilotSessions((current) => current.map((row) => (row.id === updated.id ? updated : row)));
      setCopilotNotice(`Proposal ${updated.id.slice(0, 8)} applied by explicit owner action.`);
    }).finally(() => setCopilotBusy(false));
  };

  const executeAction = async (fn: () => Promise<void>): Promise<void> => {
    setSubmitting(true);
    setActionError(null);
    setLastAction(() => fn);
    try {
      await fn();
    } catch (error: unknown) {
      setActionError(
        error instanceof ApiClientError
          ? { code: error.code, message: error.message }
          : {
              code: 'INTERNAL_ERROR',
              message: error instanceof Error ? error.message : 'AI request failed.',
            },
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleTogglePolicy = (): void => {
    if (policy === null) return;
    const targetEnabled = !policy.aiEnabled;
    void executeAction(async () => {
      const updated = await createApiClient({ getToken: () => authToken }).updateAiPolicy(companyId, {
        aiEnabled: targetEnabled,
      });
      setPolicy(updated);
    });
  };

  const handleGenerateCommentary = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const basisTrimmed = basisInput.trim();
    void executeAction(async () => {
      const res = await createApiClient({ getToken: () => authToken }).generateAiCommentary(companyId, {
        periodCode,
        statementLineKey,
        ...(basisTrimmed.length > 0 ? { basis: basisTrimmed } : {}),
      });
      setCommentary(res.commentary);
      setCommentaryMode(res.mode);
      setRedactionCount(res.redactionCount);
      setEditedText(res.commentary.sentences.map((s) => s.text).join(' '));
    });
  };

  const handleTransitionCommentary = (targetStatus: NarrativeStatus): void => {
    if (commentary === null) return;
    const trimmedEdit = editedText.trim();
    void executeAction(async () => {
      const updated = await createApiClient({
        getToken: () => authToken,
      }).transitionNarrativeCommentary(companyId, commentary.id, {
        targetStatus,
        ...(targetStatus === 'human_edited' && trimmedEdit.length > 0
          ? { editedText: trimmedEdit }
          : {}),
      });
      setCommentary(updated);
    });
  };

  const handleRunNlq = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = nlqQuestion.trim();
    if (trimmed.length === 0) return;
    void executeAction(async () => {
      const res = await createApiClient({ getToken: () => authToken }).runAiNlq(companyId, {
        question: trimmed,
        periodCode,
      });
      setNlqResult(res);
    });
  };

  const handleEvaluateFormula = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = formulaExpr.trim();
    if (trimmed.length === 0) return;
    void executeAction(async () => {
      const res = await createApiClient({ getToken: () => authToken }).evaluateGuardedFormula(
        companyId,
        {
          expression: trimmed,
          periodCode,
          currencyScale: formulaScale,
        },
      );
      setFormulaResult(res);
    });
  };

  const handleSelectChatThread = (threadId: string): void => {
    setSelectedThreadId(threadId);
    const match = chatThreads.find((t) => t.thread_id === threadId);
    if (!match) {
      setChatHistory([]);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(match.messages_json);
      setChatHistory(Array.isArray(parsed) ? (parsed as ChatMessage[]) : []);
    } catch {
      setChatHistory([]);
    }
  };

  const handleSendCopilotChat = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const message = chatInput.trim();
    const activeThreadId = selectedThreadId.trim() || 'board-review';
    if (message.length === 0) return;
    void executeAction(async () => {
      const reply = await sendAiChat({
        message,
        history: chatHistory,
        companyId,
        threadId: activeThreadId,
        token: authToken,
      });
      setChatHistory((prev) => [
        ...prev,
        { role: 'user', parts: [{ text: message }] },
        { role: 'model', parts: [{ text: reply }] },
      ]);
      setChatInput('');
      await loadChatThreads();
    });
  };

  const handleDocumentFileSelect = (file: File | null): void => {
    setDocError(null);
    if (!file) {
      setDocFile(null);
      return;
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      setDocFile(null);
      setDocError('Selected file exceeds the 20 MB upload cap.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = raw.indexOf(',');
      const b64 = commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw;
      setDocFile({
        name: file.name,
        mimeType: file.type || 'application/pdf',
        b64,
        size: file.size,
      });
    };
    reader.onerror = () => {
      setDocError('Failed to read selected file.');
    };
    reader.readAsDataURL(file);
  };

  const handleAnalyzeSelectedDocument = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!docFile) {
      setDocError('Select a PDF, CSV, or text document up to 20 MB first.');
      return;
    }
    setDocError(null);
    void executeAction(async () => {
      const analysis = await analyzeDocument({
        companyId,
        fileDataB64: docFile.b64,
        mimeType: docFile.mimeType,
        prompt: docPrompt.trim() || 'Analyze financial document.',
        token: authToken,
      });
      setDocAnalysis(analysis);
    });
  };

  if (loadState === 'loading') {
    return <LoadingState label="Loading AI governance policy and commentary workspace..." />;
  }

  if (loadState === 'error') {
    return (
      <InlineErrorState
        code={loadError?.code ?? 'AI_POLICY_LOAD_FAILED'}
        message={loadError?.message ?? 'Unable to load AI governance policy.'}
        onRetry={() => {
          void loadPolicy();
        }}
      />
    );
  }

  if (
    policy === null &&
    commentary === null &&
    nlqResult === null &&
    formulaResult === null &&
    copilotSessions.length === 0
  ) {
    return (
      <InlineEmptyState
        disclosure="No AI policy or commentary artifacts have been initialized for this company workspace yet."
        ctaLabel={onOpenImport !== undefined ? 'Open Import Wizard' : 'Initialize AI Policy View'}
        onAction={
          onOpenImport !== undefined
            ? onOpenImport
            : () => {
                void loadPolicy();
              }
        }
      />
    );
  }

  return (
    <div
      role="tabpanel"
      aria-label="AI and Commentary view"
      className="space-y-5 border-t border-slate-200 pt-4"
    >
      <div className="rounded border-l-4 border-indigo-700 bg-indigo-50 px-4 py-3 text-sm text-indigo-950">
        <p className="font-semibold">AI-drafted — verify before use</p>
        <p className="mt-1 text-xs text-indigo-900">
          Every figure, variance citation, and formula result resolves strictly from server-side engine facts; raw GL secrets and unapproved drafts never leave the governance boundary.
        </p>
      </div>

      {policy !== null && !policy.aiEnabled && (
        <PartialBanner detail="Per-company AI egress is disabled (Kill Switch ON). Commentary generation runs in fail-closed deterministic fallback mode with 100% cited engine facts." />
      )}

      {actionError !== null && (
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          <p>
            <span className="font-mono font-semibold">[{actionError.code}]</span>{' '}
            {actionError.message}
          </p>
          {lastAction !== null && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => {
                void executeAction(lastAction);
              }}
              className="mt-2 rounded bg-red-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-800 disabled:opacity-50"
            >
              Retry failed action
            </button>
          )}
        </div>
      )}

      {policy !== null && (
        <section className="rounded border border-slate-200 bg-slate-50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Per-Company AI Governance &amp; Kill Switch
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Consent notice {policy.consentNoticeVersion} · Rate cap{' '}
                <span className="font-mono tabular-nums">{policy.maxRequestsPerHour}</span> req/hr ·
                Recorded {policy.consentRecordedAt ?? 'Not yet consented'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded border px-2 py-0.5 font-mono text-xs font-semibold uppercase ${
                  policy.aiEnabled
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                    : 'border-amber-300 bg-amber-50 text-amber-900'
                }`}
              >
                {policy.aiEnabled ? 'AI Egress Enabled' : 'Kill Switch ON'}
              </span>
              <button
                type="button"
                disabled={submitting}
                onClick={handleTogglePolicy}
                className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-100 disabled:opacity-50"
              >
                {policy.aiEnabled ? 'Disable AI (Kill Switch)' : 'Enable AI Egress (Owner Consent)'}
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="rounded border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">
            Cited Variance Commentary ({periodCode})
          </h2>
          {commentary !== null && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`rounded border px-2 py-0.5 font-mono font-semibold uppercase ${statusBadgeClasses(commentary.status)}`}
              >
                {commentary.status}
              </span>
              <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 font-mono text-slate-800">
                provenance: {commentary.provenance}
              </span>
              <span className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 font-mono tabular-nums text-slate-800">
                v{commentary.versionNo} · {commentary.citationCoveragePct} cited
              </span>
            </div>
          )}
        </div>

        <form onSubmit={handleGenerateCommentary} className="grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="ai-line-key" className="block text-xs font-medium text-slate-700">
              Statement Line Key
            </label>
            <select
              id="ai-line-key"
              value={statementLineKey}
              onChange={(e) => setStatementLineKey(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            >
              {STATEMENT_LINE_OPTIONS.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ai-basis" className="block text-xs font-medium text-slate-700">
              Context / Basis Note
            </label>
            <input
              id="ai-basis"
              type="text"
              value={basisInput}
              onChange={(e) => setBasisInput(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Generate Cited Commentary
            </button>
          </div>
        </form>

        {commentary === null ? (
          <InlineEmptyState
            disclosure="Select a canonical statement line key above to draft cited variance commentary backed by committed ledger figures."
            ctaLabel="Draft Revenue Commentary"
            onAction={() => {
              void executeAction(async () => {
                const res = await createApiClient({ getToken: () => authToken }).generateAiCommentary(
                  companyId,
                  { periodCode, statementLineKey, basis: basisInput.trim() || 'YTD' },
                );
                setCommentary(res.commentary);
                setCommentaryMode(res.mode);
                setRedactionCount(res.redactionCount);
                setEditedText(res.commentary.sentences.map((s) => s.text).join(' '));
              });
            }}
          />
        ) : (
          <div className="space-y-3 rounded border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs font-medium text-slate-700">
              {commentary.disclosure} · Key{' '}
              <span className="font-mono">{commentary.statementLineKey}</span>
              {commentaryMode !== null ? ` · Transport: ${commentaryMode}` : ''}
              {redactionCount !== null ? ` · Redactions: ${redactionCount}` : ''}
            </p>
            <ul className="space-y-2 text-sm text-slate-900">
              {commentary.sentences.map((sentence, idx) => (
                <li key={`${commentary.id}-s-${idx}`} className="rounded border border-slate-200 bg-white p-2.5">
                  <p>{sentence.text}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {sentence.citationKeys.map((key) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => onSelectCitation?.(key)}
                        className="rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 font-mono text-xs font-medium text-indigo-900 hover:bg-indigo-100"
                      >
                        [cite:{key}]
                      </button>
                    ))}
                  </div>
                </li>
              ))}
            </ul>

            <div className="space-y-2 border-t border-slate-200 pt-3">
              <label htmlFor="ai-human-edit" className="block text-xs font-medium text-slate-700">
                Reviewer Edit / Narrative Override (creates new immutable version)
              </label>
              <textarea
                id="ai-human-edit"
                rows={2}
                value={editedText}
                onChange={(e) => setEditedText(e.target.value)}
                disabled={submitting || commentary.status === 'locked'}
                className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={submitting || commentary.status === 'locked' || editedText.trim().length === 0}
                  onClick={() => handleTransitionCommentary('human_edited')}
                  className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-100 disabled:opacity-50"
                >
                  Save Human Edit (New Version)
                </button>
                <button
                  type="button"
                  disabled={submitting || commentary.status === 'approved' || commentary.status === 'locked'}
                  onClick={() => handleTransitionCommentary('approved')}
                  className="rounded bg-emerald-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-900 disabled:opacity-50"
                >
                  Approve Narrative
                </button>
                <button
                  type="button"
                  disabled={submitting || commentary.status !== 'approved'}
                  onClick={() => handleTransitionCommentary('locked')}
                  className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  Lock for Board Pack
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded border border-slate-200 bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Natural Language Query (Fact-Verified NLQ)
          </h2>
          <form onSubmit={handleRunNlq} className="flex flex-wrap gap-2">
            <label htmlFor="ai-nlq-question" className="sr-only">
              Finance Question
            </label>
            <input
              id="ai-nlq-question"
              type="text"
              value={nlqQuestion}
              onChange={(e) => setNlqQuestion(e.target.value)}
              className="min-w-[220px] flex-1 rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            />
            <button
              type="submit"
              disabled={submitting || nlqQuestion.trim().length === 0}
              className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Run NLQ
            </button>
          </form>

          {nlqResult !== null && (
            <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-slate-800">
                  intent: {nlqResult.intent}
                </span>
                <span className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-slate-800">
                  period: {nlqResult.periodCode ?? '—'}
                </span>
              </div>
              {nlqResult.rejectedReason !== null && (
                <p role="alert" className="rounded border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs font-mono text-red-900">
                  Rejected: {nlqResult.rejectedReason}
                </p>
              )}
              <p className="text-slate-900">{nlqResult.answerText}</p>
              {nlqResult.facts.length > 0 && (
                <div className="overflow-x-auto rounded border border-slate-200 bg-white">
                  <table className="min-w-full divide-y divide-slate-200 text-xs">
                    <thead className="bg-slate-50 text-left text-slate-600">
                      <tr>
                        <th scope="col" className="px-3 py-1.5">Metric</th>
                        <th scope="col" className="px-3 py-1.5 text-right">Value</th>
                        <th scope="col" className="px-3 py-1.5">Citation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {nlqResult.facts.map((fact) => (
                        <tr key={fact.citationKey}>
                          <td className="px-3 py-1.5 text-slate-800">{fact.label}</td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-900">
                            {fact.value}
                          </td>
                          <td className="px-3 py-1.5">
                            <button
                              type="button"
                              onClick={() => onSelectCitation?.(fact.citationKey)}
                              className="rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] text-indigo-900 hover:bg-indigo-100"
                            >
                              [cite:{fact.citationKey}]
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="rounded border border-slate-200 bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">Cited Multi-Step Investigation</h2>
          <p className="text-xs text-slate-600">
            AI-drafted — verify before use. A proposal is inert until an owner or editor presses Apply;
            the trace below is the engine&apos;s own bounded step list with one citation per step.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={copilotBusy}
              onClick={handleProposeCopilot}
              className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Draft stress proposal
            </button>
            <span className="text-xs text-slate-500">
              Server-capped at 5 steps · proposing never writes actuals or plans
            </span>
          </div>
          {copilotNotice !== null && (
            <p role="status" className="rounded border border-slate-200 bg-slate-50 p-2 text-xs text-slate-700">
              {copilotNotice}
            </p>
          )}
          {copilotState === 'error' && (
            <p role="alert" className="rounded border border-red-300 bg-red-50 p-2 text-xs text-red-900">
              Copilot sessions could not be read. No proposal is shown.
            </p>
          )}
          {copilotState === 'ready' && copilotSessions.length === 0 && (
            <p className="text-xs text-slate-600">
              No copilot proposal exists for {periodCode} yet. Draft one to see the cited trace, or leave
              the section empty rather than inventing a scenario.
            </p>
          )}
          {copilotSessions.length > 0 && (
            <table className="min-w-full divide-y divide-slate-200 text-xs tabular-nums">
              <caption className="text-left text-xs text-slate-500">
                Review-Before-Apply scenario diff, newest first.
              </caption>
              <thead>
                <tr className="text-left text-slate-500">
                  <th scope="col" className="py-1 pr-3">Proposal</th>
                  <th scope="col" className="py-1 pr-3">Base</th>
                  <th scope="col" className="py-1 pr-3">Delta</th>
                  <th scope="col" className="py-1 pr-3">Proposed</th>
                  <th scope="col" className="py-1 pr-3">Status</th>
                  <th scope="col" className="py-1">Action</th>
                </tr>
              </thead>
              <tbody>
                {copilotSessions.map((session) => (
                  <tr key={session.id} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-3">
                      <span className="font-mono">{session.proposal.statementLineKey}</span>
                      <span className="text-slate-500"> · {session.proposal.periodCode}</span>
                      <ol className="mt-1 list-decimal space-y-0.5 pl-4 text-slate-600">
                        {session.proposal.steps.map((step) => (
                          <li key={`${session.id}-${step.index}`}>
                            {step.narrative}{' '}
                            <span className="font-mono text-[11px] text-indigo-900">{step.citation}</span>
                          </li>
                        ))}
                      </ol>
                    </td>
                    <td className="py-1.5 pr-3 font-mono">{session.proposal.baseAmount}</td>
                    <td className="py-1.5 pr-3 font-mono">{session.proposal.deltaAmount}</td>
                    <td className="py-1.5 pr-3 font-mono">{session.proposal.proposedAmount}</td>
                    <td className="py-1.5 pr-3">{session.status === 'applied' ? 'Applied' : 'Proposed'}</td>
                    <td className="py-1.5">
                      {session.status === 'proposed' ? (
                        <button
                          type="button"
                          disabled={copilotBusy || !canApplyCopilot}
                          onClick={() => handleApplyCopilot(session.id)}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          Apply Proposal
                        </button>
                      ) : (
                        <span className="text-slate-500">Applied explicitly</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="rounded border border-slate-200 bg-white p-4 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Guarded Decimal Formula Evaluator (Dry-Run)
          </h2>
          <form onSubmit={handleEvaluateFormula} className="space-y-2">
            <div>
              <label htmlFor="ai-formula-expr" className="block text-xs font-medium text-slate-700">
                Expression (read-only against period {periodCode} facts)
              </label>
              <input
                id="ai-formula-expr"
                type="text"
                value={formulaExpr}
                onChange={(e) => setFormulaExpr(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-sm"
              />
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <div>
                <label htmlFor="ai-formula-scale" className="block text-xs font-medium text-slate-700">
                  Currency Scale
                </label>
                <select
                  id="ai-formula-scale"
                  value={formulaScale}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    setFormulaScale(num === 0 ? 0 : num === 3 ? 3 : 2);
                  }}
                  className="mt-1 rounded border border-slate-300 px-2.5 py-1.5 text-sm"
                >
                  <option value={2}>2 decimals (USD)</option>
                  <option value={0}>0 decimals (JPY)</option>
                  <option value={3}>3 decimals (KWD)</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={submitting || formulaExpr.trim().length === 0}
                className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                Evaluate Formula
              </button>
            </div>
          </form>

          {formulaResult !== null && (
            <div className="space-y-1.5 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-xs font-semibold uppercase ${
                    formulaResult.valid
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                      : 'border-red-300 bg-red-50 text-red-900'
                  }`}
                >
                  {formulaResult.valid ? 'VALID AST' : formulaResult.errorCode ?? 'REJECTED'}
                </span>
                <span className="font-mono text-base font-semibold tabular-nums text-slate-900">
                  {formulaResult.value ?? 'null'}
                </span>
              </div>
              {formulaResult.normalizedFormula !== null && (
                <p className="font-mono text-xs text-slate-600">
                  AST: {formulaResult.normalizedFormula}
                </p>
              )}
              {formulaResult.referencedKeys.length > 0 && (
                <p className="text-xs text-slate-600">
                  Keys: <span className="font-mono">{formulaResult.referencedKeys.join(', ')}</span>
                </p>
              )}
            </div>
          )}
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section
          className="rounded border border-slate-200 bg-white p-4 space-y-3"
          data-testid="ai-copilot-threads-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Persisted Copilot Chat Threads
            </h2>
            <span className="font-mono text-[11px] text-slate-600">
              AI-drafted — verify before use
            </span>
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label htmlFor="ai-thread-select" className="block text-xs font-medium text-slate-700">
                Saved Threads ({String(chatThreads.length)})
              </label>
              <select
                id="ai-thread-select"
                value={selectedThreadId}
                onChange={(e) => handleSelectChatThread(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="board-review">board-review (active)</option>
                {chatThreads
                  .filter((t) => t.thread_id !== 'board-review')
                  .map((t) => (
                    <option key={t.id} value={t.thread_id}>
                      {t.thread_id}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label htmlFor="ai-thread-id" className="block text-xs font-medium text-slate-700">
                Thread ID
              </label>
              <input
                id="ai-thread-id"
                type="text"
                value={selectedThreadId}
                onChange={(e) => setSelectedThreadId(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>

          <div className="max-h-48 space-y-2 overflow-y-auto rounded border border-slate-200 bg-slate-50 p-3 text-xs">
            {threadError !== null && (
              <p role="alert" className="rounded border border-red-300 bg-red-50 p-2 text-red-900">
                {threadError}
              </p>
            )}
            {chatHistory.length === 0 ? (
              <p className="text-slate-600">No persisted messages in this Copilot thread yet.</p>
            ) : (
              chatHistory.map((msg, idx) => (
                <div key={`${selectedThreadId}-${String(idx)}`} className="rounded border border-slate-200 bg-white p-2">
                  <p className="font-mono text-[11px] font-semibold uppercase text-slate-600">
                    {msg.role === 'user' ? 'Analyst' : 'AI Copilot'}
                  </p>
                  <p className="mt-0.5 text-slate-900">
                    {msg.parts.map((p) => p.text).join(' ')}
                  </p>
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleSendCopilotChat} className="flex flex-wrap gap-2">
            <label htmlFor="ai-copilot-chat-input" className="sr-only">
              Copilot Chat Message
            </label>
            <input
              id="ai-copilot-chat-input"
              type="text"
              placeholder="Ask Copilot about margin drivers or forecast risk..."
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              className="min-w-[200px] flex-1 rounded border border-slate-300 px-2.5 py-1.5 text-sm"
            />
            <button
              type="submit"
              disabled={submitting || chatInput.trim().length === 0}
              className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Send to Copilot
            </button>
          </form>
        </section>

        <section
          className="rounded border border-slate-200 bg-white p-4 space-y-3"
          data-testid="ai-document-analyzer-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              Document Analyzer (PDF / CSV / Text · 20 MB max)
            </h2>
            <span className="font-mono text-[11px] text-slate-600">
              AI-drafted — verify before use
            </span>
          </div>

          <form onSubmit={handleAnalyzeSelectedDocument} className="space-y-2">
            <div>
              <label htmlFor="ai-doc-upload" className="block text-xs font-medium text-slate-700">
                Upload Financial Document
              </label>
              <input
                id="ai-doc-upload"
                type="file"
                accept=".pdf,.csv,.txt,.json,.md"
                onChange={(e) => handleDocumentFileSelect(e.target.files?.[0] ?? null)}
                className="mt-1 block w-full text-xs text-slate-700 file:mr-3 file:rounded file:border file:border-slate-300 file:bg-slate-50 file:px-3 file:py-1 file:text-xs file:font-medium file:text-slate-800 hover:file:bg-slate-100"
              />
              {docFile !== null && (
                <p className="mt-1 font-mono text-[11px] tabular-nums text-slate-600">
                  Staged: {docFile.name} ({String(Math.round(docFile.size / 1024))} KB)
                </p>
              )}
            </div>
            <div>
              <label htmlFor="ai-doc-prompt" className="block text-xs font-medium text-slate-700">
                Extraction / Analysis Prompt
              </label>
              <input
                id="ai-doc-prompt"
                type="text"
                value={docPrompt}
                onChange={(e) => setDocPrompt(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              Analyze Document
            </button>
          </form>

          {docError !== null && (
            <p role="alert" className="rounded border border-red-300 bg-red-50 p-2.5 text-xs text-red-900">
              {docError}
            </p>
          )}

          {docAnalysis !== null && (
            <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-900 space-y-1">
              <p className="font-semibold text-slate-700">AI-drafted — verify before use</p>
              <p className="whitespace-pre-wrap">{docAnalysis}</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
