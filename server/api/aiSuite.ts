import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction, Application, RequestHandler } from 'express';
import { z } from 'zod';
import { GoogleGenAI } from '@google/genai';
import { parseBudgetCsv, sumBudgetAmounts } from '../../core/budget/index.js';
import { money, round, scaleForCurrency, serialize, STORAGE_SCALE } from '../../core/money/index.js';
import { AppError } from '../../shared/errors.js';
import { BudgetExtractRequestSchema, BudgetExtractResponseSchema } from '../../shared/wave11Sync.js';
import { upsertAiChatThread, listAiChatThreads } from '../db/repositories/wave11Sync.js';
import { getCompanyWorkspace } from '../db/repositories/setup.js';
import type { SqlExecutor } from '../db/migrate.js';

const AI_DISCLOSURE = 'AI-drafted — verify before use' as const;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ChatMessageSchema = z.object({
  message: z.string().min(1).max(10000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'model']),
        parts: z.array(z.object({ text: z.string() })),
      }),
    )
    .optional(),
  model: z.enum(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']).default('gemini-4-hydrogen'),
  companyId: z.string().uuid().optional(),
  threadId: z.string().min(1).max(128).optional(),
});

const DocumentAnalysisSchema = z.object({
  companyId: z.string().uuid().optional(),
  fileDataB64: z.string().min(1),
  mimeType: z.string().min(1),
  prompt: z.string().min(1).max(5000),
});

const DecisionScoringSchema = z.object({
  companyId: z.string().uuid().optional(),
  input: z.string().min(1),
  questions: z.record(
    z.string(),
    z.object({
      type: z.enum(['noul', 'choice', 'score']),
      instructions: z.string().min(1),
      criteria: z
        .union([
          z.object({
            true_description: z.string().optional(),
            false_description: z.string().optional(),
          }),
          z.record(z.string(), z.string()),
          z.array(z.string()),
        ])
        .optional(),
    }),
  ),
});

const SemanticSearchSchema = z.object({
  companyId: z.string().uuid().optional(),
  query: z.string().min(1),
  corpus: z.array(z.string()).min(1),
});

export interface AiSuiteRouteDeps {
  readonly requireAuth: RequestHandler;
  readonly requireCompanyActor: RequestHandler;
  readonly db: SqlExecutor;
  readonly standardJson: RequestHandler;
  readonly largeAiJson: RequestHandler;
}

function isStrictAiKeyMode(): boolean {
  if (process.env['ONEFPA_STRICT_AI_KEY'] === '1') return true;
  if (process.env['NODE_ENV'] === 'production') return true;
  const inTestRuntime = process.env['NODE_ENV'] === 'test' || process.env['VITEST'] === 'true';
  return !inTestRuntime;
}

function resolveConfiguredGeminiKey(): string | null {
  const key = process.env['GEMINI_API_KEY']?.trim() ?? '';
  if (key.length > 0) return key;
  if (isStrictAiKeyMode()) {
    throw new AppError('LLM_EGRESS_BLOCKED', {
      userMessage: 'AI service key (GEMINI_API_KEY) is not configured.',
    });
  }
  return null;
}

async function enforceOptionalCompanyActor(
  companyId: string | undefined,
  db: SqlExecutor | undefined,
  requireCompanyActor: RequestHandler,
  req: Request,
  res: Response,
): Promise<void> {
  if (!companyId || !db) return;
  req.params['companyId'] = companyId;
  await new Promise<void>((resolve, reject) => {
    requireCompanyActor(req, res, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function tokenizeNormalized(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.\s_-]/g, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

export function scoreSemanticCorpus(
  query: string,
  corpus: readonly string[],
): readonly { text: string; score: number }[] {
  const queryTokens = tokenizeNormalized(query);
  const uniqueQuery = new Set(queryTokens);

  const scored = corpus.map((text, index) => {
    if (uniqueQuery.size === 0) {
      return { text, score: 0, index };
    }
    const docTokens = tokenizeNormalized(text);
    const uniqueDoc = new Set(docTokens);
    if (uniqueDoc.size === 0) {
      return { text, score: 0, index };
    }

    let overlap = 0;
    let tfHits = 0;
    for (const token of uniqueQuery) {
      if (uniqueDoc.has(token)) overlap += 1;
    }
    for (const token of docTokens) {
      if (uniqueQuery.has(token)) tfHits += 1;
    }

    const queryRecall = overlap / uniqueQuery.size;
    const unionSize = new Set([...uniqueQuery, ...uniqueDoc]).size;
    const jaccard = unionSize > 0 ? overlap / unionSize : 0;
    const phraseBonus = text.toLowerCase().includes(query.trim().toLowerCase()) ? 0.25 : 0;
    const density = Math.min(1, tfHits / Math.max(1, docTokens.length));

    const rawScore = Math.min(1, queryRecall * 0.55 + jaccard * 0.25 + density * 0.2 + phraseBonus);
    const rounded = Math.round(rawScore * 10_000) / 10_000;
    return { text, score: rounded, index };
  });

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map(({ text, score }) => ({ text, score }));
}

function parseThreadMessages(rawJson: string | undefined): Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> {
  if (!rawJson) return [];
  const parsed: unknown = JSON.parse(rawJson);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is { role: 'user' | 'model'; parts: Array<{ text: string }> } =>
      typeof item === 'object' &&
      item !== null &&
      'role' in item &&
      (item.role === 'user' || item.role === 'model') &&
      'parts' in item &&
      Array.isArray(item.parts),
  );
}

export function registerAiSuiteRoutes(app: Application, deps?: AiSuiteRouteDeps) {
  const requireAuth = deps?.requireAuth ?? ((_req: Request, _res: Response, next: NextFunction) => next());
  const requireCompanyActor = deps?.requireCompanyActor ?? ((_req: Request, _res: Response, next: NextFunction) => next());
  const db = deps?.db;
  const standardJson = deps?.standardJson ?? ((_req: Request, _res: Response, next: NextFunction) => next());
  const largeAiJson = deps?.largeAiJson ?? ((_req: Request, _res: Response, next: NextFunction) => next());

  app.post('/api/ai/chat', requireAuth, standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = ChatMessageSchema.parse(req.body);
      const companyId = body.companyId;
      if (body.threadId?.startsWith('__sys:')) {
        throw new AppError('VALIDATION_FAILED', {
          userMessage: 'Reserved system thread prefixes cannot be written via chat.',
        });
      }

      await enforceOptionalCompanyActor(companyId, db, requireCompanyActor, req, res);

      let groundedContext = '';
      if (companyId && db) {
        const ws = await getCompanyWorkspace(db, companyId);
        if (ws) {
          groundedContext = `\n[Grounded Company Context]: Company ID ${companyId}, Currency ${ws.baseCurrency}, Periods count: ${ws.periods.length}. Latest P&L summary available.`;
        }
      }

      const apiKey = resolveConfiguredGeminiKey();
      const contents = [
        ...(body.history ?? []),
        { role: 'user' as const, parts: [{ text: body.message }] },
      ];

      const systemInstruction = `You are OneFP&A AI Copilot, an expert financial planning and analysis assistant grounded in enterprise financial models, statements, budgeting, and variance analysis.${groundedContext}`;

      let responseText = 'No response generated.';
      const modelUsed = body.model;
      if (apiKey !== null) {
        const ai = new GoogleGenAI({ apiKey });
        const response = await ai.models.generateContent({
          model: body.model,
          contents,
          config: { systemInstruction },
        });
        responseText = response.text ?? responseText;
      } else {
        responseText = `Deterministic test Copilot reply for: "${body.message}"`;
      }

      const fullText = responseText.startsWith(AI_DISCLOSURE)
        ? responseText
        : `${AI_DISCLOSURE}: ${responseText}`;

      const actorUserId = (req as unknown as { actorUserId?: string }).actorUserId;
      if (companyId && body.threadId && db && actorUserId && UUID_PATTERN.test(actorUserId)) {
        const threadId = body.threadId;
        const existingThreads = await listAiChatThreads(db, companyId);
        const existingThread = existingThreads.find((t) => t.thread_id === threadId);
        const priorMessages = parseThreadMessages(existingThread?.messages_json);
        const newMessages = [
          ...priorMessages,
          { role: 'user' as const, parts: [{ text: body.message }] },
          { role: 'model' as const, parts: [{ text: fullText }] },
        ];

        await upsertAiChatThread(db, {
          id: existingThread?.id ?? randomUUID(),
          threadId,
          companyId,
          userUid: actorUserId,
          messagesJson: JSON.stringify(newMessages),
        });
      }

      res.status(200).json({
        text: fullText,
        disclosure: AI_DISCLOSURE,
        model: modelUsed,
      });
    } catch (error) {
      next(
        error instanceof AppError
          ? error
          : new AppError('INTERNAL_ERROR', {
              userMessage: error instanceof Error ? error.message : 'AI generation failed.',
            }),
      );
    }
  });

  app.post('/api/ai/analyze-document', requireAuth, largeAiJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = DocumentAnalysisSchema.parse(req.body);
      await enforceOptionalCompanyActor(body.companyId, db, requireCompanyActor, req, res);

      const apiKey = resolveConfiguredGeminiKey();
      let analysisText = '';
      if (apiKey !== null) {
        const ai = new GoogleGenAI({ apiKey });
        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: [
            {
              role: 'user',
              parts: [
                { text: body.prompt },
                {
                  inlineData: {
                    data: body.fileDataB64,
                    mimeType: body.mimeType,
                  },
                },
              ],
            },
          ],
        });
        analysisText = response.text ?? 'Document analysis complete.';
      } else {
        analysisText = `Test document analysis for prompt: ${body.prompt}`;
      }

      const fullAnalysis = analysisText.startsWith(AI_DISCLOSURE)
        ? analysisText
        : `${AI_DISCLOSURE}: ${analysisText}`;

      res.status(200).json({
        analysis: fullAnalysis,
        disclosure: AI_DISCLOSURE,
      });
    } catch (error) {
      next(
        error instanceof AppError
          ? error
          : new AppError('INTERNAL_ERROR', {
              userMessage: error instanceof Error ? error.message : 'Document analysis failed.',
            }),
      );
    }
  });

  app.post('/api/ai/decisions', requireAuth, standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = DecisionScoringSchema.parse(req.body);
      await enforceOptionalCompanyActor(body.companyId, db, requireCompanyActor, req, res);

      const apiKey = resolveConfiguredGeminiKey();
      let result: unknown;
      if (apiKey !== null) {
        const decisionsAi = new GoogleGenAI({
          apiKey,
          apiVersion: 'v1beta',
          httpOptions: {
            headers: { 'User-Agent': 'aistudio-build' },
          },
        });

        result = await (
          decisionsAi as unknown as { decisions: { create: (args: unknown) => Promise<unknown> } }
        ).decisions.create({
          model: 'gemini-decision-1',
          input: body.input,
          questions: body.questions,
        });
      } else {
        result = {
          disclosure: AI_DISCLOSURE,
          mode: 'test_stub',
          questionCount: Object.keys(body.questions).length,
        };
      }

      res.status(200).json(result);
    } catch (error) {
      next(
        error instanceof AppError
          ? error
          : new AppError('INTERNAL_ERROR', {
              userMessage: error instanceof Error ? error.message : 'Decision evaluation failed.',
            }),
      );
    }
  });

  app.post('/api/ai/search', requireAuth, standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = SemanticSearchSchema.parse(req.body);
      await enforceOptionalCompanyActor(body.companyId, db, requireCompanyActor, req, res);
      const scoredCorpus = scoreSemanticCorpus(body.query, body.corpus);
      res.status(200).json({
        results: scoredCorpus,
        disclosure: AI_DISCLOSURE,
      });
    } catch (error) {
      next(
        error instanceof AppError
          ? error
          : new AppError('INTERNAL_ERROR', {
              userMessage: error instanceof Error ? error.message : 'Semantic search failed.',
            }),
      );
    }
  });

  app.get('/api/ai/threads/:companyId', requireAuth, standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawCompanyId = req.params['companyId'];
      const companyId = Array.isArray(rawCompanyId) ? rawCompanyId[0] : rawCompanyId;
      if (!companyId || !db) {
        res.status(200).json({ threads: [] });
        return;
      }
      await enforceOptionalCompanyActor(companyId, db, requireCompanyActor, req, res);

      const threads = await listAiChatThreads(db, companyId);
      res.status(200).json({ threads });
    } catch (error) {
      next(
        error instanceof AppError
          ? error
          : new AppError('INTERNAL_ERROR', {
              userMessage: error instanceof Error ? error.message : 'Failed to list threads.',
            }),
      );
    }
  });

  app.post('/api/ai/extract-budget', requireAuth, standardJson, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = BudgetExtractRequestSchema.parse(req.body);
      await enforceOptionalCompanyActor(body.companyId, db, requireCompanyActor, req, res);

      const scale = scaleForCurrency(body.currency);
      const directParsed = parseBudgetCsv(body.documentText);
      const isStructuredCsv =
        !directParsed.issues.some(
          (i) => i.reason.startsWith('MISSING_COLUMN:') || i.reason === 'EMPTY_FILE',
        ) &&
        (directParsed.lines.length > 0 || directParsed.issues.length > 0);

      let extractionMode: 'structured_csv' | 'gemini_extracted' = 'structured_csv';
      let parsedResult = directParsed;

      if (!isStructuredCsv) {
        extractionMode = 'gemini_extracted';
        const apiKey = resolveConfiguredGeminiKey();
        if (apiKey !== null) {
          const ai = new GoogleGenAI({ apiKey });
          const response = await ai.models.generateContent({
            model: 'gemini-3.1-flash-lite',
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: [
                      'Extract budget rows from the source document below and return ONLY valid CSV with the exact header row:',
                      'account_code,period,amount',
                      `Currency: ${body.currency}`,
                      body.periodHint ? `Default period hint if unspecified: ${body.periodHint}` : '',
                      body.prompt ? `Operator instructions: ${body.prompt}` : '',
                      'Rules: Do not invent numbers. Output plain CSV lines only, no markdown fences or commentary.',
                      '---',
                      body.documentText,
                    ]
                      .filter(Boolean)
                      .join('\n'),
                  },
                ],
              },
            ],
          });
          const rawOut = (response.text ?? '').replace(/```[a-z]*\n?/gi, '').replace(/```/g, '').trim();
          parsedResult = parseBudgetCsv(rawOut);
        } else {
          // Non-strict test fallback: attempt deterministic whitespace/delimiter normalization without inventing rows
          const candidateRows: string[] = [];
          for (const rawLine of body.documentText.split(/\r?\n/)) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            const match = /^([A-Za-z0-9._-]+)[\s,|;]+([Pp]?\d{1,2})[\s,|;]+([+-]?\$?\d[\d,]*(?:\.\d+)?)$/.exec(trimmed);
            if (match !== null) {
              candidateRows.push(`${match[1]},${match[2]},${match[3]!.replace(/[$,]/g, '')}`);
            }
          }
          parsedResult =
            candidateRows.length > 0
              ? parseBudgetCsv(`account_code,period,amount\n${candidateRows.join('\n')}`)
              : directParsed;
        }
      }

      const lines = parsedResult.lines.map((line) => ({
        rowNo: line.rowNo,
        accountCode: line.accountCode,
        periodCode: line.periodCode,
        amountStorage: line.amount,
        amountDisplay: serialize(round(money(line.amount), scale, 'HALF_UP'), scale),
      }));
      const totalStorage =
        lines.length > 0
          ? sumBudgetAmounts(lines.map((l) => l.amountStorage))
          : serialize(money('0'), STORAGE_SCALE);
      const totalDisplay = serialize(round(money(totalStorage), scale, 'HALF_UP'), scale);

      res.status(200).json(
        BudgetExtractResponseSchema.parse({
          disclosure: AI_DISCLOSURE,
          extractionMode,
          currency: body.currency,
          scale,
          lines,
          totalStorage,
          totalDisplay,
          issues: parsedResult.issues.map((i) => ({ rowNo: i.rowNo, reason: i.reason })),
        }),
      );
    } catch (error) {
      next(
        error instanceof AppError
          ? error
          : error instanceof z.ZodError
            ? new AppError('VALIDATION_FAILED', {
                userMessage: 'Invalid budget extraction request payload.',
                details: { issues: error.issues.map((i) => i.message) },
              })
            : new AppError('INTERNAL_ERROR', {
                userMessage: error instanceof Error ? error.message : 'Budget extraction failed.',
              }),
      );
    }
  });
}
