import { z } from 'zod';

/**
 * Sandboxed deterministic plugin VM contracts (`WI-0090A`, `EXT2`).
 *
 * Plugins describe *pure arithmetic over supplied inputs* as a small discriminated AST. There is no
 * JavaScript evaluation anywhere: no `eval`, no `new Function`, no Node `vm`, no host globals.
 * Money crosses the AST as canonical decimal strings (`E11`).
 */

import {
  FORBIDDEN_IDENTIFIERS,
  MAX_PLUGIN_FUEL,
  type PluginErrorCode,
  type PluginEvaluationError,
  type PluginEvaluationOk,
  type PluginEvaluationResult,
  type PluginExprNode,
  type PluginNumericInputs,
} from '../core/plugins/sandbox.js';

export {
  FORBIDDEN_IDENTIFIERS,
  MAX_PLUGIN_FUEL,
  type PluginErrorCode,
  type PluginEvaluationError,
  type PluginEvaluationOk,
  type PluginEvaluationResult,
  type PluginExprNode,
  type PluginNumericInputs,
};

export const DecimalLiteralSchema = z
  .string()
  .regex(/^[+-]?\d+(?:\.\d+)?$/, 'literals must be canonical decimal strings');

export const PluginExprNodeSchema: z.ZodType<PluginExprNode> = z.lazy(() =>
  z.union([
    z.object({ lit: DecimalLiteralSchema }),
    z.object({ var: z.string().min(1).max(64) }),
    z.object({
      op: z.enum(['add', 'sub', 'mul', 'div']),
      left: PluginExprNodeSchema,
      right: PluginExprNodeSchema,
    }),
    z.object({
      op: z.literal('repeat'),
      count: z.number().int().min(1).max(MAX_PLUGIN_FUEL),
      body: PluginExprNodeSchema,
    }),
  ]),
);

export const PluginNumericInputsSchema = z.record(
  z.string().min(1).max(64),
  z.string().regex(/^[+-]?\d+(?:\.\d+)?$/, 'plugin inputs must be canonical decimal strings'),
);

/** `plugin_execution_run` (`#77`, `0034`) API contracts. */
export const PluginRunRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  listingId: z.string().uuid(),
  fuelLimit: z.number().int().positive(),
  fuelUsed: z.number().int().nonnegative(),
  status: z.enum(['ok', 'error']),
  outputJson: z.record(z.string(), z.unknown()),
  errorCode: z.string().nullable(),
  createdAt: z.string(),
});
export type PluginRunRecord = z.infer<typeof PluginRunRecordSchema>;

export const EvaluatePluginRequestSchema = z.object({
  program: PluginExprNodeSchema,
  inputs: PluginNumericInputsSchema,
  fuelLimit: z.number().int().min(1).max(MAX_PLUGIN_FUEL).default(MAX_PLUGIN_FUEL),
});
export type EvaluatePluginRequest = z.infer<typeof EvaluatePluginRequestSchema>;
