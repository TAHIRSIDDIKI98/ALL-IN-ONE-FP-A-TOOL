import { describe, expect, it } from 'vitest';
import {
  COPILOT_DISCLOSURE_LABEL,
  COPILOT_MAX_STEPS,
  CopilotError,
  buildCopilotStressProposal,
  validateCitedCopilotOutput,
} from './copilot.js';
import copilotOracle from '../../fixtures/oracles/ai/copilot_eval_oracle.json' with { type: 'json' };

/**
 * Golden-oracle tie-out for the multi-step copilot proposal engine (`WI-0091A`).
 * Every expected string is asserted exactly; nothing is recomputed loosely.
 */

interface OracleCase {
  readonly id: string;
  readonly statementLineKey?: string;
  readonly periodCode?: string;
  readonly baseAmount?: string;
  readonly stressPct?: string;
  readonly requestedSteps?: number;
  readonly draftText?: string;
  readonly expected?: Readonly<Record<string, unknown>>;
  readonly expectedErrorCode?: string;
}

const cases = copilotOracle.cases as readonly OracleCase[];

function caseById(id: string): OracleCase {
  const found = cases.find((c) => c.id === id);
  expect(found, id).toBeTruthy();
  return found as OracleCase;
}

describe('WI-0091A AI copilot multi-step proposal core', () => {
  it('ties the revenue stress case exactly to copilot_eval_oracle.json', () => {
    const oracleCase = caseById('revenue_stress_minus_10pct');
    const proposal = buildCopilotStressProposal({
      statementLineKey: oracleCase.statementLineKey as string,
      periodCode: oracleCase.periodCode as string,
      baseAmount: oracleCase.baseAmount as string,
      stressPct: oracleCase.stressPct as string,
    });

    const expected = oracleCase.expected as {
      proposedAmount: string;
      deltaAmount: string;
      stepCount: number;
      requiredCitation: string;
      allNumeralsCited: boolean;
      mutatesDatabaseOnPropose: boolean;
    };

    expect(proposal.proposedAmount).toBe(expected.proposedAmount);
    expect(proposal.deltaAmount).toBe(expected.deltaAmount);
    expect(proposal.stepCount).toBe(expected.stepCount);
    expect(proposal.requiredCitation).toBe(expected.requiredCitation);
    expect(proposal.allNumeralsCited).toBe(expected.allNumeralsCited);
    expect(proposal.mutatesDatabaseOnPropose).toBe(expected.mutatesDatabaseOnPropose);
    expect(proposal.baseAmount).toBe('100000.00');

    // Every step carries the citation and the monetary identity holds exactly.
    for (const step of proposal.steps) {
      expect(step.citation).toBe(expected.requiredCitation);
    }
    expect(Number(proposal.baseAmount) + Number(proposal.deltaAmount)).toBe(Number(proposal.proposedAmount));
    expect(proposal.disclosure).toBe(COPILOT_DISCLOSURE_LABEL);
    expect(proposal.disclosure).toBe('AI-drafted — verify before use');
  });

  it('rejects a request above the 5-step ceiling with COPILOT_MAX_STEPS_EXCEEDED', () => {
    const oracleCase = caseById('max_steps_exceeded');
    expect(copilotOracle.maxSteps).toBe(COPILOT_MAX_STEPS);
    expect(() =>
      buildCopilotStressProposal({
        statementLineKey: 'pl.revenue.product',
        periodCode: 'P01',
        baseAmount: '100000.00',
        stressPct: '-10.00',
        requestedSteps: oracleCase.requestedSteps as number,
      }),
    ).toThrow(CopilotError);

    try {
      buildCopilotStressProposal({
        statementLineKey: 'pl.revenue.product',
        periodCode: 'P01',
        baseAmount: '100000.00',
        stressPct: '-10.00',
        requestedSteps: oracleCase.requestedSteps as number,
      });
      expect.unreachable('expected a typed copilot error');
    } catch (error) {
      expect(error).toBeInstanceOf(CopilotError);
      expect((error as CopilotError).code).toBe(oracleCase.expectedErrorCode);
    }

    // A caller cannot raise the ceiling either.
    expect(() =>
      buildCopilotStressProposal({
        statementLineKey: 'pl.revenue.product',
        periodCode: 'P01',
        baseAmount: '100000.00',
        stressPct: '-10.00',
        maxSteps: 6,
      }),
    ).toThrow(CopilotError);
  });

  it('rejects an uncited monetary numeral with COPILOT_UNCITED_NUMERAL, and accepts a cited one', () => {
    const oracleCase = caseById('uncited_numeral_rejected');
    const rejected = validateCitedCopilotOutput(oracleCase.draftText as string);
    expect(rejected.ok).toBe(false);
    expect(rejected.errorCode).toBe(oracleCase.expectedErrorCode);
    expect(rejected.uncitedNumerals).toEqual(['42000.00']);

    const accepted = validateCitedCopilotOutput(
      'Projected revenue increased by 42000.00 in P01 [cite:pl.revenue.product:P01].',
    );
    expect(accepted.ok).toBe(true);
    expect(accepted.errorCode).toBeNull();

    // A sentence with no monetary numeral at all needs no citation.
    expect(validateCitedCopilotOutput('Revenue variance was reviewed.').ok).toBe(true);
  });
});
