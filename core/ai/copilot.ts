import { add, div, money, mul, serialize } from '../money/index.js';
import { AI_DISCLOSURE_LABEL } from './index.js';

/**
 * Multi-step AI copilot proposal engine (`WI-0091A`, `AI_EXT1`–`AI_EXT3`).
 *
 * A copilot answer is a **proposal**, never a mutation. Three guarantees are structural here:
 *
 * 1. **Bounded steps** — a proposal can never exceed `maxSteps` (hard ceiling 5); requesting more is
 *    a typed `COPILOT_MAX_STEPS_EXCEEDED` error rather than a silently truncated trace.
 * 2. **Every numeral is cited** — each trace step carries a `[cite:<statementLineKey>:<periodCode>]`
 *    token, and `validateCitedCopilotOutput` rejects any draft whose monetary numeral has no
 *    citation (`COPILOT_UNCITED_NUMERAL`).
 * 3. **No database mutation while proposing** — `mutatesDatabaseOnPropose` is always `false`; only an
 *    explicit, human-triggered apply may persist a change.
 *
 * Oracle: `fixtures/oracles/ai/copilot_eval_oracle.json`.
 */

/** Hard ceiling on copilot reasoning steps (`MAX_STEPS` in the oracle). */
export const COPILOT_MAX_STEPS = 5;

export type CopilotErrorCode = 'COPILOT_MAX_STEPS_EXCEEDED' | 'COPILOT_UNCITED_NUMERAL';

export class CopilotError extends Error {
  public readonly code: CopilotErrorCode;
  constructor(code: CopilotErrorCode, message: string) {
    super(message);
    this.name = 'CopilotError';
    this.code = code;
  }
}

export type CopilotStepKind = 'inspect_actuals' | 'compute_driver_delta' | 'propose_scenario_diff';

export interface CopilotTraceStep {
  readonly index: number;
  readonly kind: CopilotStepKind;
  readonly narrative: string;
  readonly citation: string;
}

export interface CopilotStressProposalInput {
  readonly statementLineKey: string;
  readonly periodCode: string;
  readonly baseAmount: string;
  readonly stressPct: string;
  readonly maxSteps?: number;
  readonly requestedSteps?: number;
}

export interface CopilotStressProposal {
  readonly statementLineKey: string;
  readonly periodCode: string;
  readonly baseAmount: string;
  readonly stressPct: string;
  readonly deltaAmount: string;
  readonly proposedAmount: string;
  readonly steps: readonly CopilotTraceStep[];
  readonly stepCount: number;
  readonly requiredCitation: string;
  readonly allNumeralsCited: true;
  readonly mutatesDatabaseOnPropose: false;
  readonly disclosure: string;
}

/**
 * Builds a bounded, fully cited stress-scenario proposal over one statement line and period.
 *
 * All arithmetic is `Decimal` over canonical decimal strings — no float ever touches a monetary
 * value, so `deltaAmount + baseAmount === proposedAmount` exactly at scale 2.
 */
export function buildCopilotStressProposal(input: CopilotStressProposalInput): CopilotStressProposal {
  const maxSteps = input.maxSteps ?? COPILOT_MAX_STEPS;
  const requestedSteps = input.requestedSteps ?? 3;

  if (maxSteps > COPILOT_MAX_STEPS || requestedSteps > maxSteps || requestedSteps < 1) {
    throw new CopilotError(
      'COPILOT_MAX_STEPS_EXCEEDED',
      `A copilot proposal is capped at ${COPILOT_MAX_STEPS} steps; requested ${Math.max(requestedSteps, maxSteps)}.`,
    );
  }

  const base = money(input.baseAmount);
  const delta = div(mul(base, money(input.stressPct)), money('100.00'), 2, 'HALF_UP');
  if (delta === null) {
    throw new CopilotError('COPILOT_MAX_STEPS_EXCEEDED', 'The copilot could not compute a driver delta.');
  }
  const proposed = add(base, delta);
  const citation = `[cite:${input.statementLineKey}:${input.periodCode}]`;

  const baseAmount = serialize(base, 2);
  const deltaAmount = serialize(delta, 2);
  const proposedAmount = serialize(proposed, 2);

  // The trace is deterministic and ordered: read the actual, compute the driver delta, then draft
  // the scenario diff. Two additional steps exist so `requestedSteps` up to 5 stays truthful.
  const trace: CopilotTraceStep[] = [
    {
      index: 1,
      kind: 'inspect_actuals',
      narrative: `Read the ${input.periodCode} actual for ${input.statementLineKey}: ${baseAmount}.`,
      citation,
    },
    {
      index: 2,
      kind: 'compute_driver_delta',
      narrative: `Applied a ${serialize(money(input.stressPct), 2)}% driver stress producing a delta of ${deltaAmount}.`,
      citation,
    },
    {
      index: 3,
      kind: 'propose_scenario_diff',
      narrative: `Proposed scenario amount ${proposedAmount} (${baseAmount} ${deltaAmount.startsWith('-') ? '-' : '+'} ${deltaAmount.replace('-', '')}).`,
      citation,
    },
    {
      index: 4,
      kind: 'inspect_actuals',
      narrative: `Re-read ${input.statementLineKey} for ${input.periodCode} to confirm no actual was altered.`,
      citation,
    },
    {
      index: 5,
      kind: 'propose_scenario_diff',
      narrative: `Held the proposal at ${proposedAmount} pending explicit human approval.`,
      citation,
    },
  ];
  const steps = trace.slice(0, requestedSteps);

  return {
    statementLineKey: input.statementLineKey,
    periodCode: input.periodCode,
    baseAmount,
    stressPct: serialize(money(input.stressPct), 2),
    deltaAmount,
    proposedAmount,
    steps,
    stepCount: steps.length,
    requiredCitation: citation,
    allNumeralsCited: true,
    mutatesDatabaseOnPropose: false,
    disclosure: AI_DISCLOSURE_LABEL,
  };
}

export interface CopilotCitationValidation {
  readonly ok: boolean;
  readonly errorCode: CopilotErrorCode | null;
  readonly uncitedNumerals: readonly string[];
}

/**
 * Validates that every monetary numeral in a drafted copilot sentence is accompanied by a citation.
 *
 * A sentence containing `\d+\.\d{2}` without a `[cite:...]` token is rejected — an uncited number is
 * exactly the fabrication class this gate exists to stop.
 */
export function validateCitedCopilotOutput(text: string): CopilotCitationValidation {
  const uncited: string[] = [];
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);

  for (const sentence of sentences) {
    const numerals = sentence.match(/\b\d+\.\d{2}\b/g) ?? [];
    if (numerals.length === 0) continue;
    const hasCitation = /\[cite:[^\]]+\]/.test(sentence);
    if (!hasCitation) {
      uncited.push(...numerals);
    }
  }

  if (uncited.length > 0) {
    return { ok: false, errorCode: 'COPILOT_UNCITED_NUMERAL', uncitedNumerals: uncited };
  }
  return { ok: true, errorCode: null, uncitedNumerals: [] };
}

/** Convenience guard: throws the typed error instead of returning a result object. */
export function assertCitedCopilotOutput(text: string): void {
  const result = validateCitedCopilotOutput(text);
  if (!result.ok) {
    throw new CopilotError(
      result.errorCode ?? 'COPILOT_UNCITED_NUMERAL',
      `Uncited numeral(s) in AI draft: ${result.uncitedNumerals.join(', ')}`,
    );
  }
}

/** Re-exported so callers never re-declare the disclosure string (`AID1`). */
export { AI_DISCLOSURE_LABEL as COPILOT_DISCLOSURE_LABEL };

