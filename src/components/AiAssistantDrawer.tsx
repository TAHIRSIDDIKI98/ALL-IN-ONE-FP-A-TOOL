import { useState, type ReactElement } from 'react';
import { sendAiChat, analyzeDocument, evaluateDecision, semanticSearch, type ChatMessage } from '../services/aiClient.js';

export interface AiAssistantDrawerProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly authToken: string | null;
}

export function AiAssistantDrawer({ isOpen, onClose, authToken }: AiAssistantDrawerProps): ReactElement | null {
  const [activeTab, setActiveTab] = useState<'chat' | 'docs' | 'decisions' | 'search'>('chat');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Chat state
  const [chatInput, setChatInput] = useState('');
  const [chatModel, setChatModel] = useState<'gemini-4-hydrogen' | 'gemini-3.1-flash-lite'>('gemini-4-hydrogen');
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const [chatOutput, setChatOutput] = useState<string | null>(null);

  // Doc analyzer state
  const [docPrompt, setDocPrompt] = useState('Extract financial summary, revenue figures, and key risks from this document.');
  const [docFileBase64, setDocFileBase64] = useState<string | null>(null);
  const [docFileName, setDocFileName] = useState<string | null>(null);
  const [docMimeType, setDocMimeType] = useState<string>('application/pdf');
  const [docAnalysis, setDocAnalysis] = useState<string | null>(null);

  // Decisions state
  const [decisionInput, setDecisionInput] = useState('Operating expense variance exceeded 15% budget threshold in Q3 marketing.');
  const [decisionResult, setDecisionResult] = useState<string | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState('Q3 SaaS subscription growth and churn');
  const [searchCorpusText, setSearchCorpusText] = useState('Q3 ARR grew by 24% driven by enterprise tier expansions.\nQ3 net revenue retention stood at 112% with churn stabilizing.\nHeadcount additions focused on R&D and engineering.');
  const [searchResults, setSearchResults] = useState<readonly { readonly text: string; readonly score: number }[] | null>(null);

  if (!isOpen) return null;

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const userMsg: ChatMessage = { role: 'user', parts: [{ text: chatInput.trim() }] };
      const nextHistory = [...messages, userMsg];
      const reply = await sendAiChat({
        message: chatInput.trim(),
        history: messages,
        model: chatModel,
        token: authToken
      });
      const modelMsg: ChatMessage = { role: 'model', parts: [{ text: reply }] };
      setMessages([...nextHistory, modelMsg]);
      setChatOutput(reply);
      setChatInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chat request failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setDocFileName(file.name);
    setDocMimeType(file.type || 'application/pdf');
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      setDocFileBase64(base64 ?? null);
    };
    reader.readAsDataURL(file);
  };

  const handleAnalyzeDoc = async () => {
    if (!docFileBase64) {
      setError('Please select a document file first.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const analysis = await analyzeDocument({
        fileDataB64: docFileBase64,
        mimeType: docMimeType,
        prompt: docPrompt,
        token: authToken
      });
      setDocAnalysis(analysis);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Document analysis failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleEvaluateDecision = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await evaluateDecision({
        input: decisionInput,
        questions: {
          requires_audit: {
            type: 'noul',
            instructions: 'Does this variance require immediate executive audit review?'
          },
          category: {
            type: 'choice',
            instructions: 'Which financial category is most impacted?',
            criteria: {
              marketing: 'Marketing and customer acquisition spend',
              payroll: 'Salaries, benefits, and headcount',
              infrastructure: 'Hosting, software, and IT services',
              other: 'Miscellaneous operational expenses'
            }
          },
          severity_score: {
            type: 'score',
            instructions: 'Rate the financial materiality severity on a 4-level scale.',
            criteria: [
              'Immaterial variance (<2%)',
              'Moderate variance (2-5%)',
              'Significant variance (5-15%)',
              'Critical variance (>15%)'
            ]
          }
        },
        token: authToken
      });
      setDecisionResult(JSON.stringify(res, null, 2));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision evaluation failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleSemanticSearch = async () => {
    setLoading(true);
    setError(null);
    try {
      const corpus = searchCorpusText.split('\n').map(s => s.trim()).filter(Boolean);
      const results = await semanticSearch({
        query: searchQuery,
        corpus,
        token: authToken
      });
      setSearchResults(results);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Semantic search failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-xs">
      <div className="w-full max-w-xl bg-white shadow-2xl flex flex-col h-full border-s border-slate-200">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-900 text-white">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-base">OneFP&amp;A AI Suite</span>
            <span className="text-xs bg-slate-800 text-slate-300 px-2 py-0.5 rounded font-mono">Gemini Server-Side</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white text-lg font-bold px-2 py-1 rounded"
          >
            &times;
          </button>
        </div>

        <div className="flex border-b border-slate-200 bg-slate-100 px-4 py-2 gap-2 text-xs font-medium">
          <button
            type="button"
            onClick={() => setActiveTab('chat')}
            className={`px-3 py-1.5 rounded transition ${activeTab === 'chat' ? 'bg-white text-slate-900 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
          >
            Copilot Chat
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('docs')}
            className={`px-3 py-1.5 rounded transition ${activeTab === 'docs' ? 'bg-white text-slate-900 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
          >
            Doc Analyzer
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('decisions')}
            className={`px-3 py-1.5 rounded transition ${activeTab === 'decisions' ? 'bg-white text-slate-900 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
          >
            Decisions API
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('search')}
            className={`px-3 py-1.5 rounded transition ${activeTab === 'search' ? 'bg-white text-slate-900 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
          >
            Semantic Search
          </button>
        </div>

        {error && (
          <div className="mx-6 mt-4 p-3 bg-red-50 border border-red-200 rounded text-xs text-red-800">
            <strong>Error:</strong> {error}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {activeTab === 'chat' && (
            <div className="space-y-4 flex flex-col h-full">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span>Model:</span>
                <select
                  value={chatModel}
                  onChange={(e) => setChatModel(e.target.value as 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite')}
                  className="rounded border border-slate-300 px-2 py-1 text-xs bg-white"
                >
                  <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Balanced)</option>
                  <option value="gemini-3.1-flash-lite">Gemini 3.1 Flash Lite (Fast)</option>
                </select>
              </div>

              <div className="flex-1 border border-slate-200 rounded-lg p-4 bg-slate-50 space-y-3 overflow-y-auto min-h-[300px] max-h-[420px]">
                {messages.length === 0 ? (
                  <p className="text-xs text-slate-500 italic text-center py-12">
                    Ask OneFP&amp;A AI Copilot about your financial statements, budget variances, forecasts, or cash flow strategies.
                  </p>
                ) : (
                  messages.map((m, idx) => (
                    <div key={idx} className={`p-3 rounded-lg text-xs ${m.role === 'user' ? 'bg-slate-900 text-white ml-8' : 'bg-white border border-slate-200 text-slate-800 mr-8'}`}>
                      <div className="font-semibold mb-1 opacity-75">{m.role === 'user' ? 'You' : 'FP&A Copilot'}</div>
                      <div className="whitespace-pre-wrap">{m.parts[0]?.text}</div>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleSendChat} className="flex gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Ask about revenue, headcount, variances..."
                  className="flex-1 rounded border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:border-slate-900"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="rounded bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {loading ? 'Thinking...' : 'Send'}
                </button>
              </form>
            </div>
          )}

          {activeTab === 'docs' && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Upload Financial Document (PDF, XLSX, DOCX)</label>
                <input
                  type="file"
                  onChange={handleFileChange}
                  className="w-full text-xs text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded file:border-0 file:text-xs file:font-semibold file:bg-slate-900 file:text-white hover:file:bg-slate-800"
                />
                {docFileName && <p className="mt-1 text-xs text-slate-600 font-mono">Selected: {docFileName}</p>}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Analysis Prompt</label>
                <textarea
                  value={docPrompt}
                  onChange={(e) => setDocPrompt(e.target.value)}
                  rows={3}
                  className="w-full rounded border border-slate-300 p-2 text-xs focus:outline-none focus:border-slate-900"
                />
              </div>

              <button
                type="button"
                onClick={handleAnalyzeDoc}
                disabled={loading || !docFileBase64}
                className="w-full rounded bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {loading ? 'Analyzing document...' : 'Analyze Document with Gemini'}
              </button>

              {docAnalysis && (
                <div className="mt-4 p-4 rounded border border-slate-200 bg-slate-50">
                  <h4 className="text-xs font-semibold text-slate-900 mb-2">Analysis Result</h4>
                  <div className="text-xs text-slate-700 whitespace-pre-wrap">{docAnalysis}</div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'decisions' && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Financial Statement / Event Input</label>
                <textarea
                  value={decisionInput}
                  onChange={(e) => setDecisionInput(e.target.value)}
                  rows={4}
                  className="w-full rounded border border-slate-300 p-2 text-xs focus:outline-none focus:border-slate-900"
                />
              </div>

              <button
                type="button"
                onClick={handleEvaluateDecision}
                disabled={loading}
                className="w-full rounded bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {loading ? 'Evaluating Decisions API...' : 'Run Calibrated Decisions (gemini-decision-1)'}
              </button>

              {decisionResult && (
                <div className="mt-4 p-4 rounded border border-slate-200 bg-slate-50 font-mono text-xs overflow-x-auto">
                  <h4 className="font-sans font-semibold text-slate-900 mb-2">Decision Probabilities & Scores</h4>
                  <pre>{decisionResult}</pre>
                </div>
              )}
            </div>
          )}

          {activeTab === 'search' && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Search Query</label>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:border-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Financial Corpus (One line per document chunk)</label>
                <textarea
                  value={searchCorpusText}
                  onChange={(e) => setSearchCorpusText(e.target.value)}
                  rows={5}
                  className="w-full rounded border border-slate-300 p-2 text-xs font-mono focus:outline-none focus:border-slate-900"
                />
              </div>

              <button
                type="button"
                onClick={handleSemanticSearch}
                disabled={loading}
                className="w-full rounded bg-slate-900 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {loading ? 'Computing embeddings...' : 'Run Semantic Similarity Search (gemini-embedding-2)'}
              </button>

              {searchResults && (
                <div className="space-y-2 mt-4">
                  <h4 className="text-xs font-semibold text-slate-900">Ranked Results (Cosine Similarity)</h4>
                  {searchResults.map((r, i) => (
                    <div key={i} className="p-3 rounded border border-slate-200 bg-slate-50 flex items-start justify-between gap-3 text-xs">
                      <span className="text-slate-800">{r.text}</span>
                      <span className="font-mono bg-slate-200 text-slate-800 px-2 py-0.5 rounded shrink-0">
                        {(r.score * 100).toFixed(1)}%
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
