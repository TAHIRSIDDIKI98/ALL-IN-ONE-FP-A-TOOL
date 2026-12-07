import { ApiClientError } from '../api/client.js';

export interface ChatMessage {
  readonly role: 'user' | 'model';
  readonly parts: readonly { readonly text: string }[];
}

export async function sendAiChat(params: {
  readonly message: string;
  readonly history?: readonly ChatMessage[];
  readonly model?: 'gemini-4-hydrogen' | 'gemini-3.1-flash-lite';
  readonly token: string | null;
}): Promise<string> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {})
    },
    body: JSON.stringify({
      message: params.message,
      history: params.history ?? [],
      model: params.model ?? 'gemini-4-hydrogen'
    })
  });
  const data = await res.json() as { text?: string; error?: { message?: string; code?: string } };
  if (!res.ok) {
    throw new ApiClientError({
      code: data.error?.code ?? 'AI_CHAT_FAILED',
      userMessage: data.error?.message ?? 'AI chat request failed.',
      httpStatus: res.status,
      details: {}
    });
  }
  return data.text ?? '';
}

export async function analyzeDocument(params: {
  readonly fileDataB64: string;
  readonly mimeType: string;
  readonly prompt: string;
  readonly token: string | null;
}): Promise<string> {
  const res = await fetch('/api/ai/analyze-document', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {})
    },
    body: JSON.stringify(params)
  });
  const data = await res.json() as { analysis?: string; error?: { message?: string; code?: string } };
  if (!res.ok) {
    throw new ApiClientError({
      code: data.error?.code ?? 'AI_ANALYSIS_FAILED',
      userMessage: data.error?.message ?? 'Document analysis failed.',
      httpStatus: res.status,
      details: {}
    });
  }
  return data.analysis ?? '';
}

export async function evaluateDecision(params: {
  readonly input: string;
  readonly questions: Record<string, unknown>;
  readonly token: string | null;
}): Promise<unknown> {
  const res = await fetch('/api/ai/decisions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {})
    },
    body: JSON.stringify(params)
  });
  const data = await res.json() as { answers?: unknown; error?: { message?: string; code?: string } };
  if (!res.ok) {
    throw new ApiClientError({
      code: data.error?.code ?? 'AI_DECISION_FAILED',
      userMessage: data.error?.message ?? 'Decision evaluation failed.',
      httpStatus: res.status,
      details: {}
    });
  }
  return data;
}

export async function semanticSearch(params: {
  readonly query: string;
  readonly corpus: readonly string[];
  readonly token: string | null;
}): Promise<readonly { readonly text: string; readonly score: number }[]> {
  const res = await fetch('/api/ai/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(params.token ? { Authorization: `Bearer ${params.token}` } : {})
    },
    body: JSON.stringify(params)
  });
  const data = await res.json() as { results?: readonly { readonly text: string; readonly score: number }[]; error?: { message?: string; code?: string } };
  if (!res.ok) {
    throw new ApiClientError({
      code: data.error?.code ?? 'AI_SEARCH_FAILED',
      userMessage: data.error?.message ?? 'Semantic search failed.',
      httpStatus: res.status,
      details: {}
    });
  }
  return data.results ?? [];
}
