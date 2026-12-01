/**
 * OneFP&A Server-Side AI Egress Chokepoint (`/server/ai/chokepoint.ts`)
 * MASTER_PROMPT §10.3, SPEC.md §7.3 WI-0048B, §7.4 R2.
 *
 * Enforces egress policy (`checkEgressPolicy`), rate limiting, sensitive data redaction,
 * facts-only prompt wrapping, Gemini REST transport with primary->secondary fallback + timeout,
 * deterministic fail-closed fallback, and cited commentary validation (`AI1–AI8`, `MG1–MG4`).
 */

import {
  AI_ALLOWED_HOSTS,
  AI_DISCLOSURE_LABEL,
  AI_MODEL_CARDS,
  buildDeterministicVarianceCommentary,
  buildFactsOnlyPrompt,
  checkEgressPolicy,
  compileNaturalLanguageQuery,
  evaluateGuardedFormula,
  redactSensitiveText,
  validateCitedCommentary,
  type CommentarySentence,
  type CommentaryValidationResult,
  type EngineFact,
  type FormulaAstResult,
} from '../../core/ai/index.js';

const DEFAULT_PERIODS = ['P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08', 'P09', 'P10', 'P11', 'P12', 'P13'];
const UPSTREAM_TIMEOUT_MS = 5_000;

export interface AiEgressOptions {
  readonly companyId: string;
  readonly actorId?: string;
  readonly feature: 'variance_commentary' | 'nlq_query' | 'formula_builder';
  readonly aiEnabled: boolean;
  readonly maxRequestsPerHour: number;
  readonly currentRequestCount: number;
  readonly untrustedUserText?: string;
  readonly facts: readonly EngineFact[];
  readonly extraFormulaValues?: Readonly<Record<string, string>>;
  readonly availablePeriods?: readonly string[];
  readonly currencyScale?: 0 | 2 | 3;
  readonly mockLlmResponse?: string;
  readonly fetchImpl?: typeof fetch;
  readonly apiKey?: string;
  readonly upstreamHost?: string;
  readonly killSwitchEnabled?: boolean;
}

export interface AiEgressResult {
  readonly mode: 'llm' | 'deterministic_fallback';
  readonly modelUsed: string;
  readonly promptBytes: number;
  readonly redactionCount: number;
  readonly fallbackReason?: string;
  readonly promptHash: string;
  readonly disclosure: string;
  readonly sentences: readonly CommentarySentence[];
  readonly responseText: string;
  readonly validation?: CommentaryValidationResult;
  readonly parsedNlq?: ReturnType<typeof compileNaturalLanguageQuery>;
  readonly evaluatedFormula?: FormulaAstResult;
}

function buildFormulaFactRecord(options: AiEgressOptions): Record<string, string> {
  const factRecord: Record<string, string> = {};
  if (options.extraFormulaValues) {
    for (const [key, val] of Object.entries(options.extraFormulaValues)) {
      factRecord[key] = val;
    }
  }
  for (const f of options.facts) {
    factRecord[f.citationKey] = f.value;
    factRecord[f.statementLineKey] = f.value;
  }
  return factRecord;
}

function extractInlineCitationKeys(text: string): string[] {
  const keys = new Set<string>();
  for (const match of text.matchAll(/\[cite:([^\]]+)\]/g)) {
    const key = match[1]?.trim();
    if (key) keys.add(key);
  }
  return Array.from(keys);
}

function extractGeminiCandidateText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const first = candidates[0] as { content?: { parts?: Array<{ text?: unknown }> } } | undefined;
  const text = first?.content?.parts?.[0]?.text;
  return typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
}

async function callGeminiEndpoint(params: {
  readonly fetchFn: typeof fetch;
  readonly host: string;
  readonly model: string;
  readonly apiKey: string;
  readonly systemInstruction: string;
  readonly delimitedUserContext: string;
}): Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string }> {
  const url = `https://${params.host}/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  try {
    const res = await params.fetchFn(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': params.apiKey,
        'User-Agent': 'aistudio-build',
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemInstruction }] },
        contents: [{ role: 'user', parts: [{ text: params.delimitedUserContext }] }],
        generationConfig: { temperature: 0.1 },
      }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { ok: false, reason: `UPSTREAM_HTTP_${res.status}` };
    }
    const body = (await res.json()) as unknown;
    const text = extractGeminiCandidateText(body);
    if (!text) {
      return { ok: false, reason: 'UPSTREAM_EMPTY_CANDIDATE' };
    }
    return { ok: true, text };
  } catch {
    return { ok: false, reason: 'UPSTREAM_REQUEST_FAILED' };
  }
}

export async function executeAiChokepoint(options: AiEgressOptions): Promise<AiEgressResult> {
  const modelCard = AI_MODEL_CARDS.find((m) => m.feature === options.feature) ?? AI_MODEL_CARDS[0]!;
  const upstreamHost = options.upstreamHost ?? AI_ALLOWED_HOSTS[0];
  const killSwitchEnabled = options.killSwitchEnabled ?? process.env['AI_KILL_SWITCH'] === 'true';

  const policyCheck = checkEgressPolicy({
    killSwitchEnabled,
    companyAiEnabled: options.aiEnabled,
    host: upstreamHost,
    model: modelCard.primaryModel,
    recentRequestCount: options.currentRequestCount,
    maxRequestsPerWindow: options.maxRequestsPerHour,
  });

  if (!policyCheck.allowed) {
    const fallback = getDeterministicFallback(options);
    return {
      mode: 'deterministic_fallback',
      modelUsed: modelCard.primaryModel,
      promptBytes: 0,
      redactionCount: 0,
      fallbackReason: policyCheck.reason ?? 'EGRESS_POLICY_BLOCKED',
      promptHash: policyCheck.reason ? policyCheck.reason.toLowerCase() : 'blocked',
      ...fallback,
    };
  }

  const rawText = options.untrustedUserText || '';
  const redaction = redactSensitiveText(rawText);
  const prompt = buildFactsOnlyPrompt({
    feature: options.feature,
    facts: options.facts,
    untrustedUserText: redaction.redactedText,
  });

  const promptBytes = Buffer.byteLength(prompt.systemInstruction + prompt.delimitedUserContext, 'utf8');
  const periods = options.availablePeriods && options.availablePeriods.length > 0 ? options.availablePeriods : DEFAULT_PERIODS;
  const scale = options.currencyScale ?? 2;

  let rawResponse: string | undefined = options.mockLlmResponse;
  let modelUsed = modelCard.primaryModel;
  let upstreamFailureReason: string | undefined;

  if (rawResponse === undefined) {
    const apiKey = options.apiKey ?? process.env['GEMINI_API_KEY'];
    const fetchFn = options.fetchImpl ?? (apiKey ? globalThis.fetch : undefined);

    if (apiKey && fetchFn) {
      const candidateModels = [modelCard.primaryModel, modelCard.secondaryModel];
      for (const candidateModel of candidateModels) {
        const attempt = await callGeminiEndpoint({
          fetchFn,
          host: upstreamHost,
          model: candidateModel,
          apiKey,
          systemInstruction: prompt.systemInstruction,
          delimitedUserContext: prompt.delimitedUserContext,
        });
        if (attempt.ok) {
          rawResponse = attempt.text;
          modelUsed = candidateModel;
          break;
        }
        upstreamFailureReason = attempt.reason;
      }
    } else {
      upstreamFailureReason = 'NO_UPSTREAM_KEY_OR_TEST_MODE';
    }
  }

  if (rawResponse === undefined) {
    const fallback = getDeterministicFallback(options);
    return {
      mode: 'deterministic_fallback',
      modelUsed,
      promptBytes,
      redactionCount: redaction.redactionCount,
      fallbackReason: upstreamFailureReason ?? 'NO_UPSTREAM_KEY_OR_TEST_MODE',
      promptHash: prompt.promptHash,
      ...fallback,
    };
  }

  if (options.feature === 'variance_commentary') {
    const inlineCitations = extractInlineCitationKeys(rawResponse);
    const sentences: CommentarySentence[] = [{ text: rawResponse, citationKeys: inlineCitations }];
    const validation = validateCitedCommentary(sentences, options.facts);
    if (!validation.valid) {
      const fallback = getDeterministicFallback(options);
      const reasonParts: string[] = [];
      if (validation.uncitedNumerals.length > 0) {
        reasonParts.push(`AI_UNCITED_NUMERAL_REJECTED:${validation.uncitedNumerals.join(',')}`);
      } else if (validation.unknownCitationKeys.length > 0) {
        reasonParts.push(`AI_UNKNOWN_CITATION_REJECTED:${validation.unknownCitationKeys.join(',')}`);
      } else {
        reasonParts.push('AI_MISSING_CITATION_REJECTED');
      }
      return {
        mode: 'deterministic_fallback',
        modelUsed,
        promptBytes,
        redactionCount: redaction.redactionCount,
        fallbackReason: reasonParts.join(';'),
        promptHash: prompt.promptHash,
        ...fallback,
      };
    }
    return {
      mode: 'llm',
      modelUsed,
      promptBytes,
      redactionCount: redaction.redactionCount,
      promptHash: prompt.promptHash,
      disclosure: AI_DISCLOSURE_LABEL,
      sentences,
      responseText: rawResponse,
      validation,
    };
  }

  if (options.feature === 'nlq_query') {
    const parsedNlq = compileNaturalLanguageQuery(rawResponse || options.untrustedUserText || '', periods);
    return {
      mode: 'llm',
      modelUsed,
      promptBytes,
      redactionCount: redaction.redactionCount,
      promptHash: prompt.promptHash,
      disclosure: AI_DISCLOSURE_LABEL,
      sentences: [],
      responseText: JSON.stringify(parsedNlq),
      parsedNlq,
    };
  }

  const factRecord = buildFormulaFactRecord(options);
  const evaluatedFormula = evaluateGuardedFormula(rawResponse || options.untrustedUserText || '0', factRecord, scale);
  return {
    mode: 'llm',
    modelUsed,
    promptBytes,
    redactionCount: redaction.redactionCount,
    promptHash: prompt.promptHash,
    disclosure: AI_DISCLOSURE_LABEL,
    sentences: [],
    responseText: evaluatedFormula.value || evaluatedFormula.errorCode || 'error',
    evaluatedFormula,
  };
}

function getDeterministicFallback(options: AiEgressOptions): {
  readonly disclosure: string;
  readonly sentences: readonly CommentarySentence[];
  readonly responseText: string;
  readonly validation?: CommentaryValidationResult;
  readonly parsedNlq?: ReturnType<typeof compileNaturalLanguageQuery>;
  readonly evaluatedFormula?: FormulaAstResult;
} {
  const periods = options.availablePeriods && options.availablePeriods.length > 0 ? options.availablePeriods : DEFAULT_PERIODS;
  const scale = options.currencyScale ?? 2;

  if (options.feature === 'variance_commentary') {
    const fallback = buildDeterministicVarianceCommentary(
      options.facts,
      options.facts[0]?.periodCode || 'P01',
      options.untrustedUserText || 'YTD',
    );
    const responseText = fallback.sentences.map((s) => s.text).join(' ');
    return {
      disclosure: fallback.disclosure,
      sentences: fallback.sentences,
      responseText,
      validation: validateCitedCommentary(fallback.sentences, options.facts),
    };
  }

  if (options.feature === 'nlq_query') {
    const parsedNlq = compileNaturalLanguageQuery(options.untrustedUserText || '', periods);
    return {
      disclosure: AI_DISCLOSURE_LABEL,
      sentences: [],
      responseText: JSON.stringify(parsedNlq),
      parsedNlq,
    };
  }

  const factRecord = buildFormulaFactRecord(options);
  const evaluatedFormula = evaluateGuardedFormula(options.untrustedUserText || '0', factRecord, scale);
  return {
    disclosure: AI_DISCLOSURE_LABEL,
    sentences: [],
    responseText: evaluatedFormula.value || evaluatedFormula.errorCode || '0.00',
    evaluatedFormula,
  };
}
