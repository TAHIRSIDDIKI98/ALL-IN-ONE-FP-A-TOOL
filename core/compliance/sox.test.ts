import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateSoxApproval, type UserRole, type SoxRule } from './sox.js';

interface OracleCase {
  readonly id: string;
  readonly preparerId?: string;
  readonly approverId?: string;
  readonly approverRole?: string;
  readonly actionKind?: string;
  readonly amount: string;
  readonly rules?: readonly SoxRule[];
  readonly expectedAllowed?: boolean;
  readonly expectedCode?: string | null;
  readonly expectedError?: string;
}

interface SoxOracle {
  readonly sodCases: readonly OracleCase[];
  readonly negativeCases: readonly OracleCase[];
}

const oraclePath = join(process.cwd(), 'fixtures/oracles/compliance/sox_oracle.json');
const oracle = JSON.parse(readFileSync(oraclePath, 'utf8')) as SoxOracle;

describe('Pure SOX SoD & Threshold Kernel (WI-0066A, §8.7)', () => {
  it('passes all SOX oracle cases from sox_oracle.json', () => {
    for (const testCase of oracle.sodCases) {
      const result = evaluateSoxApproval({
        preparerId: testCase.preparerId ?? 'alice',
        approverId: testCase.approverId ?? 'bob',
        approverRole: (testCase.approverRole as UserRole) ?? 'approver',
        actionKind: testCase.actionKind ?? 'plan_approval',
        amount: testCase.amount,
        rules: testCase.rules ?? [],
      });
      expect(result.allowed, `Case ${testCase.id} allowed`).toBe(testCase.expectedAllowed);
      expect(result.code, `Case ${testCase.id} code`).toBe(testCase.expectedCode);
    }

    for (const negCase of oracle.negativeCases) {
      expect(() => {
        evaluateSoxApproval({
          preparerId: negCase.preparerId ?? 'alice',
          approverId: negCase.approverId ?? 'bob',
          approverRole: 'owner',
          actionKind: 'plan_approval',
          amount: negCase.amount,
          rules: [],
        });
      }, `Negative case ${negCase.id}`).toThrow();
    }
  });
});
