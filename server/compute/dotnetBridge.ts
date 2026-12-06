import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { allocate } from '../../core/money/allocate.js';
import { serialize } from '../../core/money/index.js';
import Decimal from 'decimal.js';

/**
 * Stage 2 NDJSON bridge to the C# `.NET 9` accelerator (`WI-0098B`, `DESK1`–`DESK3`, `E11`).
 *
 * Design rule: **the native engine is an accelerator, never a dependency.** If the binary is unset,
 * missing, slow, or exits non-zero, the bridge transparently falls back to the pure TypeScript
 * `/core/money` implementation and says so in its result (`engine: 'ts_fallback'`). Both paths must
 * return byte-identical canonical decimal strings, which is what the parity test asserts.
 *
 * Wire format (one JSON object per line, every monetary value a **string**):
 *   → {"id":"1","op":"allocate","total":"100.00","scale":2,"weights":["1","1","1"]}
 *   ← {"id":"1","ok":true,"allocated":["33.34","33.33","33.33"],"sum":"100.00"}
 */

export const DOTNET_TIMEOUT_MS = 5_000;

export type ComputeEngine = 'dotnet_native' | 'ts_fallback';

/** Strict envelope: `ok:false` carries an error code, `ok:true` carries exactly one payload shape. */
const BridgeAllocateResponseSchema = z.object({
  id: z.string(),
  ok: z.literal(true),
  allocated: z.array(z.string()),
  sum: z.string(),
});
const BridgeRoundResponseSchema = z.object({
  id: z.string(),
  ok: z.literal(true),
  value: z.string(),
});
const BridgeErrorSchema = z.object({
  id: z.string(),
  ok: z.literal(false),
  error: z.string().min(1),
});
const BridgeResponseSchema = z.union([
  BridgeAllocateResponseSchema,
  BridgeRoundResponseSchema,
  BridgeErrorSchema,
]);

export interface AllocationOutcome {
  readonly engine: ComputeEngine;
  readonly allocated: readonly string[];
  readonly sum: string;
}

export interface RoundOutcome {
  readonly engine: ComputeEngine;
  readonly value: string;
}

export interface DotnetComputeBridge {
  readonly engine: ComputeEngine;
  readonly binaryPath: string | null;
  roundHalfUp(value: string, scale: number): Promise<RoundOutcome>;
  allocateLargestRemainder(
    total: string,
    weights: readonly string[],
    scale: number,
  ): Promise<AllocationOutcome>;
  summarizeGlRows(
    rows: readonly { readonly debit: string; readonly credit: string }[],
    scale: number,
  ): Promise<{ readonly engine: ComputeEngine; readonly totalDebit: string; readonly totalCredit: string; readonly balanced: boolean }>;
}

/** Pure TypeScript reference implementation of half-up rounding on canonical decimal strings. */
export function roundHalfUpTs(value: string, scale: number): string {
  if (!Number.isInteger(scale) || scale < 0 || scale > 12) {
    throw new Error(`INVALID_ROUNDING_SCALE: ${String(scale)}`);
  }
  return serialize(new Decimal(value), scale);
}

interface RunLineResult {
  readonly responses: readonly z.infer<typeof BridgeResponseSchema>[];
  readonly failed: boolean;
}

function runBridge(binaryPath: string, lines: readonly string[], timeoutMs: number): Promise<RunLineResult> {
  return new Promise<RunLineResult>((resolve) => {
    const child = spawn(binaryPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let settled = false;
    const finish = (failed: boolean): void => {
      if (settled) return;
      settled = true;
      const responses: z.infer<typeof BridgeResponseSchema>[] = [];
      for (const line of stdout.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.length === 0) continue;
        const parsed = BridgeResponseSchema.safeParse(JSON.parse(trimmed) as unknown);
        if (!parsed.success) {
          // A malformed or float-bearing line is a bridge failure, never a value we accept.
          resolve({ responses, failed: true });
          return;
        }
        responses.push(parsed.data);
      }
      resolve({ responses, failed });
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(true);
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.on('error', () => {
      clearTimeout(timer);
      finish(true);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code !== 0);
    });
    child.stdin.end(`${lines.join('\n')}\n`);
  });
}

export function createDotnetComputeBridge(options: {
  readonly binaryPath?: string | null;
  readonly timeoutMs?: number;
}): DotnetComputeBridge {
  const timeoutMs = options.timeoutMs ?? DOTNET_TIMEOUT_MS;
  const candidate = options.binaryPath ?? process.env['ONEFPA_DOTNET_BRIDGE'] ?? null;
  const usable = candidate !== null && candidate.trim().length > 0 && existsSync(candidate);
  const engine: ComputeEngine = usable ? 'dotnet_native' : 'ts_fallback';

  const tryNative = async <T>(
    line: string,
    adapt: (response: z.infer<typeof BridgeResponseSchema>) => T,
  ): Promise<T | null> => {
    if (!usable || candidate === null) return null;
    try {
      const result = await runBridge(candidate, [line], timeoutMs);
      if (result.failed) return null;
      const response = result.responses[0];
      if (response === undefined || response.ok === false) return null;
      return adapt(response);
    } catch {
      return null;
    }
  };

  return {
    engine,
    binaryPath: usable ? candidate : null,

    async roundHalfUp(value, scale) {
      const native = await tryNative(
        JSON.stringify({ id: '1', op: 'round', value, scale }),
        (response) => ('value' in response ? response.value : null),
      );
      if (native !== null) return { engine: 'dotnet_native', value: native };
      return { engine: 'ts_fallback', value: roundHalfUpTs(value, scale) };
    },

    async allocateLargestRemainder(total, weights, scale) {
      const native = await tryNative(
        JSON.stringify({ id: '1', op: 'allocate', total, scale, weights }),
        (response) =>
          'allocated' in response ? { allocated: response.allocated, sum: response.sum } : null,
      );
      if (native !== null) return { engine: 'dotnet_native', ...native };

      const shares = allocate(
        new Decimal(total),
        weights.map((weight, index) => ({ key: `bucket-${String(index)}`, weight })),
        scale,
      );
      // Serialised through the shared money kernel (never `.toFixed()` here: `money-ast` forbids it).
      const allocated = shares.map((share) => serialize(share.amount, scale));
      const sum = serialize(
        allocated.reduce((acc, value) => acc.plus(new Decimal(value)), new Decimal(0)),
        scale,
      );
      return { engine: 'ts_fallback', allocated, sum };
    },

    async summarizeGlRows(rows, scale) {
      const totalDebit = rows
        .reduce((acc, row) => acc.plus(new Decimal(row.debit)), new Decimal(0))
        .toFixed(scale);
      const totalCredit = rows
        .reduce((acc, row) => acc.plus(new Decimal(row.credit)), new Decimal(0))
        .toFixed(scale);
      return {
        engine: 'ts_fallback',
        totalDebit,
        totalCredit,
        balanced: totalDebit === totalCredit,
      };
    },
  };
}
