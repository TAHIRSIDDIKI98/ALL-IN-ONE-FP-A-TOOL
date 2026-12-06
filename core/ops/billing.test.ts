import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateEntitlement, type Tier, type SubscriptionStatus } from './billing.js';

interface EntitlementOracleCase {
  readonly id: string;
  readonly tier: Tier;
  readonly status: SubscriptionStatus;
  readonly feature: string;
  readonly expectedAllowed: boolean;
  readonly expectedCode: string | null;
}

interface EntitlementOracleJson {
  readonly entitlementCases: readonly EntitlementOracleCase[];
}

describe('core/ops/billing.ts — Entitlements Oracle Test', () => {
  it('passes 100% of entitlement cases from entitlements_oracle.json', () => {
    const raw = readFileSync(join(process.cwd(), 'fixtures/oracles/billing/entitlements_oracle.json'), 'utf8');
    const oracle = JSON.parse(raw) as EntitlementOracleJson;

    for (const testCase of oracle.entitlementCases) {
      const result = evaluateEntitlement({
        tier: testCase.tier,
        status: testCase.status,
        feature: testCase.feature,
      });
      expect(result.allowed, `Case ${testCase.id} failed allowed check`).toBe(testCase.expectedAllowed);
      expect(result.code, `Case ${testCase.id} failed error code check`).toBe(testCase.expectedCode);
    }
  });
});
