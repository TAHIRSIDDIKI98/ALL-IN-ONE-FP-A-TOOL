import Decimal from 'decimal.js';
import { money } from '../money/index.js';
export const FORBIDDEN_IDENTIFIERS = new Set([
  'process',
  'fetch',
  'globalThis',
  'eval',
  'Function',
  'require',
  'window',
  'document',
  'constructor',
  '__proto__',
  'prototype',
]);

/** Hard ceiling on evaluation fuel regardless of what a caller requests. */
export const MAX_PLUGIN_FUEL = 500;

export type PluginExprNode =
  | { readonly lit: string }
  | { readonly var: string }
  | { readonly op: 'add' | 'sub' | 'mul' | 'div'; readonly left: PluginExprNode; readonly right: PluginExprNode }
  | { readonly op: 'repeat'; readonly count: number; readonly body: PluginExprNode };

export type PluginNumericInputs = Readonly<Record<string, string>>;

export type PluginErrorCode =
  | 'PLUGIN_SANDBOX_VIOLATION'
  | 'PLUGIN_FUEL_EXCEEDED'
  | 'PLUGIN_UNKNOWN_VARIABLE';

export interface PluginEvaluationOk {
  readonly status: 'ok';
  /** Null when the program performed a division by zero (never `Infinity`/`NaN`). */
  readonly value: string | null;
  readonly fuelUsed: number;
}

export interface PluginEvaluationError {
  readonly status: 'error';
  readonly errorCode: PluginErrorCode;
  readonly fuelUsed: number;
  readonly message: string;
}

export type PluginEvaluationResult = PluginEvaluationOk | PluginEvaluationError;

/**
 * Sandboxed deterministic plugin VM (`WI-0090A`, `EXT2`).
 *
 * A plugin is a tiny arithmetic AST evaluated by this interpreter. There is **no** `eval`, **no**
 * `new Function`, **no** Node `vm`, and no host-global access — only `Decimal` arithmetic over
 * caller-supplied inputs. Evaluation is bounded by a decrementing fuel budget so a hostile or
 * looping program can never hang the server.
 *
 * Oracle: `fixtures/oracles/plugins/plugin_vm_oracle.json`.
 */

interface FuelState {
  remaining: number;
  used: number;
}

class SandboxAbort extends Error {
  public readonly code: PluginErrorCode;
  constructor(code: PluginErrorCode, message: string) {
    super(message);
    this.name = 'SandboxAbort';
    this.code = code;
  }
}

function burnFuel(state: FuelState): void {
  if (state.remaining <= 0) {
    throw new SandboxAbort(
      'PLUGIN_FUEL_EXCEEDED',
      `Plugin exceeded its fuel limit after ${state.used} step(s).`,
    );
  }
  state.remaining -= 1;
  state.used += 1;
}

function invalidIdentifier(name: string): boolean {
  return FORBIDDEN_IDENTIFIERS.has(name);
}

function hasKey<T extends string>(node: object, key: T): node is Record<T, unknown> {
  return Object.prototype.hasOwnProperty.call(node, key);
}

function evaluateNode(
  node: PluginExprNode,
  inputs: PluginNumericInputs,
  state: FuelState,
): Decimal | null {
  burnFuel(state);

  // Leaf forms are bare keys exactly as the oracle encodes them: `{ "lit": "1.00" }` / `{ "var": "x" }`.
  if (hasKey(node, 'lit')) {
    return money(String(node.lit));
  }

  if (hasKey(node, 'var')) {
    const name = String(node.var);
    if (invalidIdentifier(name)) {
      throw new SandboxAbort(
        'PLUGIN_SANDBOX_VIOLATION',
        `Identifier "${name}" is forbidden inside the plugin sandbox.`,
      );
    }
    if (!Object.hasOwn(inputs, name)) {
      throw new SandboxAbort(
        'PLUGIN_UNKNOWN_VARIABLE',
        `Identifier "${name}" was not supplied as a plugin input.`,
      );
    }
    const raw = inputs[name]!;
    return money(raw);
  }

  if (node.op === 'repeat') {
    let last: Decimal | null = null;
    for (let index = 0; index < node.count; index += 1) {
      burnFuel(state);
      last = evaluateNode(node.body, inputs, state);
    }
    return last;
  }

  const left = evaluateNode(node.left, inputs, state);
  const right = evaluateNode(node.right, inputs, state);
  if (left === null || right === null) return null;

  switch (node.op) {
    case 'add':
      return left.plus(right);
    case 'sub':
      return left.minus(right);
    case 'mul':
      return left.times(right);
    case 'div':
      // Division by zero is a safe null, never Infinity/NaN (and never a thrown host error).
      return right.isZero() ? null : left.dividedBy(right);
    default:
      throw new SandboxAbort(
        'PLUGIN_SANDBOX_VIOLATION',
        `Unsupported plugin operator ${JSON.stringify(node)}.`,
      );
  }
}

export interface EvaluatePluginParams {
  readonly program: PluginExprNode;
  readonly inputs?: PluginNumericInputs;
  readonly fuelLimit?: number;
}

/**
 * Evaluates a plugin program under a hard fuel ceiling. `fuelLimit` is clamped to
 * `[1, MAX_PLUGIN_FUEL]`, so a caller can never raise the ceiling beyond 500 steps.
 */
export function evaluatePluginAst(params: EvaluatePluginParams): PluginEvaluationResult {
  const requested = params.fuelLimit ?? MAX_PLUGIN_FUEL;
  const fuelLimit = Math.max(1, Math.min(requested, MAX_PLUGIN_FUEL));
  const state: FuelState = { remaining: fuelLimit, used: 0 };

  const safeScope = Object.create(null) as Record<string, string>;
  if (params.inputs) {
    for (const [k, v] of Object.entries(params.inputs)) {
      if (!FORBIDDEN_IDENTIFIERS.has(k)) {
        safeScope[k] = v;
      }
    }
  }

  try {
    const value = evaluateNode(params.program, safeScope, state);
    return {
      status: 'ok',
      value: value === null ? null : value.toFixed(2),
      fuelUsed: state.used,
    };
  } catch (error) {
    if (error instanceof SandboxAbort) {
      return {
        status: 'error',
        errorCode: error.code,
        fuelUsed: state.used,
        message: error.message,
      };
    }
    throw error;
  }
}
