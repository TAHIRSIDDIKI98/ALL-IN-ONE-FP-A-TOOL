import { ApiClientError } from '../api/client.js';

export interface ChatMessage {
  readonly role: 'user' | 'model';
  readonly parts: readonly { readonly text: string }[];
}

export interface AiChatThreadRow {
  readonly id: string;
  readonly company_id: string;
  readonly thread_id: string;
  readonly user_id: string;
  readonly messages_json: string;
  readonly updated_at: string;
}

interface ServerErrorShape {
  readonly error?: {
    readonly code?: string;
    readonly userMessage?: string;
    readonly message?: string;
  };
}

function readServerError(data: ServerErrorShape, fallbackCode: string, fallbackMsg: string, httpStatus: number): ApiClientError {
  return new ApiClientError({
    code: data.error?.code ?? fallbackCode,
    userMessage: data.error?.userMessage ?? data.error?.message ?? fallbackMsg,
    httpStatus,
    details: {},
  });
}

export async function sendAiChat(params: {
  readonly message: string;
  readonly history?: readonly ChatMessage[];
  readonly model?: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';
  readonly companyId?: string;
  readonly threadId?: string;
  readonly token: string | null;
}): Promise<string> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {}),
    },
    body: JSON.stringify({
      message: params.message,
      history: params.history ?? [],
      model: params.model ?? 'gemini-4-hydrogen',
      ...(params.companyId ? { companyId: params.companyId } : {}),
      ...(params.threadId ? { threadId: params.threadId } : {}),
    }),
  });
  const data = (await res.json()) as { text?: string } & ServerErrorShape;
  if (!res.ok) {
    throw readServerError(data, 'AI_CHAT_FAILED', 'AI chat request failed.', res.status);
  }
  return data.text ?? '';
}

export async function listAiThreads(params: {
  readonly companyId: string;
  readonly token: string | null;
}): Promise<readonly AiChatThreadRow[]> {
  const res = await fetch(`/api/ai/threads/${encodeURIComponent(params.companyId)}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {}),
    },
  });
  const data = (await res.json()) as { threads?: readonly AiChatThreadRow[] } & ServerErrorShape;
  if (!res.ok) {
    throw readServerError(data, 'AI_THREADS_FAILED', 'Failed to load AI chat threads.', res.status);
  }
  return (data.threads ?? []).filter((t) => !t.thread_id.startsWith('__sys:'));
}

export async function analyzeDocument(params: {
  readonly fileDataB64: string;
  readonly mimeType: string;
  readonly prompt: string;
  readonly companyId?: string;
  readonly token: string | null;
}): Promise<string> {
  const res = await fetch('/api/ai/analyze-document', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {}),
    },
    body: JSON.stringify({
      fileDataB64: params.fileDataB64,
      mimeType: params.mimeType,
      prompt: params.prompt,
      ...(params.companyId ? { companyId: params.companyId } : {}),
    }),
  });
  const data = (await res.json()) as { analysis?: string } & ServerErrorShape;
  if (!res.ok) {
    throw readServerError(data, 'AI_ANALYSIS_FAILED', 'Document analysis failed.', res.status);
  }
  return data.analysis ?? '';
}

export async function evaluateDecision(params: {
  readonly input: string;
  readonly questions: Record<string, unknown>;
  readonly companyId?: string;
  readonly token: string | null;
}): Promise<unknown> {
  const res = await fetch('/api/ai/decisions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {}),
    },
    body: JSON.stringify({
      input: params.input,
      questions: params.questions,
      ...(params.companyId ? { companyId: params.companyId } : {}),
    }),
  });
  const data = (await res.json()) as { answers?: unknown } & ServerErrorShape;
  if (!res.ok) {
    throw readServerError(data, 'AI_DECISION_FAILED', 'Decision evaluation failed.', res.status);
  }
  return data;
}

export async function semanticSearch(params: {
  readonly query: string;
  readonly corpus: readonly string[];
  readonly companyId?: string;
  readonly token: string | null;
}): Promise<readonly { readonly text: string; readonly score: number }[]> {
  const res = await fetch('/api/ai/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {}),
    },
    body: JSON.stringify({
      query: params.query,
      corpus: params.corpus,
      ...(params.companyId ? { companyId: params.companyId } : {}),
    }),
  });
  const data = (await res.json()) as {
    results?: readonly { readonly text: string; readonly score: number }[];
  } & ServerErrorShape;
  if (!res.ok) {
    throw readServerError(data, 'AI_SEARCH_FAILED', 'Semantic search failed.', res.status);
  }
  return data.results ?? [];
}
