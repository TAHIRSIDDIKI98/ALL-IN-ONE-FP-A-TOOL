import { money } from '../money/index.js';

export type FinOpsStatus = 'ok' | 'warning' | 'exceeded';

export interface FinOpsEvalResult {
  readonly status: FinOpsStatus;
  readonly utilizationPct: string;
  readonly alertTriggered: boolean;
}

const REDACT_KEY_REGEX = /secret|token|password|authorization|prompt|gl_line|amount|balance|email|ssn/i;

export interface RedactResult {
  readonly sanitized: Record<string, unknown>;
  readonly redactedKeys: readonly string[];
}

export function redactStructuredLogEntry(entry: Record<string, unknown>): RedactResult {
  const redactedKeys: string[] = [];
  const sanitized: Record<string, unknown> = {};

  function walk(obj: unknown, path = ''): unknown {
    if (obj === null || typeof obj !== 'object') {
      return obj;
    }
    if (Array.isArray(obj)) {
      return obj.map((item, index) => walk(item, `${path}[${index}]`));
    }
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      const currentPath = path ? `${path}.${key}` : key;
      if (REDACT_KEY_REGEX.test(key)) {
        redactedKeys.push(currentPath);
        result[key] = '[REDACTED]';
      } else {
        result[key] = walk(val, currentPath);
      }
    }
    return result;
  }

  const processed = walk(entry) as Record<string, unknown>;
  Object.assign(sanitized, processed);

  return { sanitized, redactedKeys };
}

export interface EvaluateFinOpsInput {
  readonly monthlySpendUsd: string;
  readonly monthlyBudgetUsd: string;
  readonly warnRatio?: string; // default '0.80' (80%)
}

export function evaluateFinOpsBudget(input: EvaluateFinOpsInput): FinOpsEvalResult {
  const spend = money(input.monthlySpendUsd);
  const budget = money(input.monthlyBudgetUsd);
  const warn = money(input.warnRatio ?? '0.80');

  if (budget.isZero() || budget.isNegative()) {
    return { status: 'exceeded', utilizationPct: '100.00', alertTriggered: true };
  }

  const utilization = spend.div(budget);
  const utilizationPct = utilization.mul(100).toFixed(2);

  let status: FinOpsStatus = 'ok';
  let alertTriggered = false;

  if (spend.gt(budget)) {
    status = 'exceeded';
    alertTriggered = true;
  } else if (utilization.gte(warn)) {
    status = 'warning';
    alertTriggered = true;
  }

  return { status, utilizationPct, alertTriggered };
}
