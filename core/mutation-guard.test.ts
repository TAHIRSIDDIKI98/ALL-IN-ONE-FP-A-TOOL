import { describe, it, expect } from 'vitest';
import { money, allocate } from './money/index.js';
import { computeVariance } from './variance/index.js';
import { evaluateFinOpsBudget, redactStructuredLogEntry } from './ops/observability.js';
import { evaluateEntitlement } from './ops/billing.js';
import { evaluateSoxApproval } from './compliance/sox.js';
import { evaluateAlertRule, validateChannelTarget, validateCronExpression } from './ops/distributions.js';
import { evaluateDimensionAccess } from './auth/dimPolicy.js';

describe('Core Boundary & Mutation-Killer Test Suite (WI-0073, TST2)', () => {
  it('kills rounding, sign-flip, and largest-remainder penny-drift mutations in /core/money', () => {
    expect(money('0.10').add('0.20').toFixed(2)).toBe('0.30');
    expect(money('100000.00').eq(money('100000.01'))).toBe(false);
    expect(money('-0.01').isNegative()).toBe(true);
    expect(money('0.00').isNegative()).toBe(false);

    const split2 = allocate(
      money('100.00'),
      [
        { key: 'a', weight: money('1') },
        { key: 'b', weight: money('1') },
        { key: 'c', weight: money('1') },
      ],
      2,
    );
    expect(split2.map((m) => m.amount.toFixed(2))).toEqual(['33.34', '33.33', '33.33']);
    const sum2 = split2.reduce((acc, cur) => acc.add(cur.amount), money('0.00'));
    expect(sum2.toFixed(2)).toBe('100.00');

    const split3 = allocate(
      money('10.000'),
      [
        { key: 'a', weight: money('1') },
        { key: 'b', weight: money('1') },
        { key: 'c', weight: money('1') },
      ],
      3,
    );
    const sum3 = split3.reduce((acc, cur) => acc.add(cur.amount), money('0.000'));
    expect(sum3.toFixed(3)).toBe('10.000');
  });

  it('kills sign flips, expense favorability inversions, and 0/0 vs x/0 mutations in /core/variance', () => {
    const revFav = computeVariance({
      accountType: 'revenue',
      actual: money('150.00'),
      plan: money('100.00'),
      basis: { scenarioId: 's1', planVersionId: 'v1', periodCode: 'P01' },
    });
    expect(revFav.varianceAmount?.toFixed(2)).toBe('50.00');
    expect(revFav.favorability).toBe('favorable');

    const expUnfav = computeVariance({
      accountType: 'expense',
      actual: money('150.00'),
      plan: money('100.00'),
      basis: { scenarioId: 's1', planVersionId: 'v1', periodCode: 'P01' },
    });
    expect(expUnfav.varianceAmount?.toFixed(2)).toBe('50.00');
    expect(expUnfav.favorability).toBe('unfavorable');

    const zeroZero = computeVariance({
      accountType: 'revenue',
      actual: money('0.00'),
      plan: money('0.00'),
      basis: { scenarioId: 's1', planVersionId: 'v1', periodCode: 'P01' },
    });
    expect(zeroZero.variancePctKind).toBe('zero');

    const divZero = computeVariance({
      accountType: 'revenue',
      actual: money('25.00'),
      plan: money('0.00'),
      basis: { scenarioId: 's1', planVersionId: 'v1', periodCode: 'P01' },
    });
    expect(divZero.variancePctKind).toBe('nm');
  });

  it('kills threshold operator (>= vs >) and paused-rule skip mutations in /core/ops/distributions', () => {
    const baseRule = {
      operator: 'gt' as const,
      thresholdValue: '50000.00',
      status: 'active' as const,
    };
    expect(evaluateAlertRule(baseRule, '50000.00')).toBe(false);
    expect(evaluateAlertRule(baseRule, '50000.01')).toBe(true);
    expect(evaluateAlertRule({ ...baseRule, operator: 'gte' }, '50000.00')).toBe(true);
    expect(evaluateAlertRule({ ...baseRule, status: 'paused' }, '999999.00')).toBe(false);
    expect(() => validateCronExpression('invalid')).toThrow();
    expect(() => validateChannelTarget('webhook', 'http://insecure.example.com')).toThrow();
  });

  it('kills FinOps budget boundary & PII log redaction mutations in /core/ops/observability', () => {
    const okRes = evaluateFinOpsBudget({ monthlySpendUsd: '79999.99', monthlyBudgetUsd: '100000.00', warnRatio: '0.80' });
    expect(okRes.status).toBe('ok');

    const warnRes = evaluateFinOpsBudget({ monthlySpendUsd: '80000.00', monthlyBudgetUsd: '100000.00', warnRatio: '0.80' });
    expect(warnRes.status).toBe('warning');
    expect(warnRes.utilizationPct).toBe('80.00');

    const overRes = evaluateFinOpsBudget({ monthlySpendUsd: '100000.01', monthlyBudgetUsd: '100000.00', warnRatio: '0.80' });
    expect(overRes.status).toBe('exceeded');

    const redacted = redactStructuredLogEntry({
      requestId: 'req-1',
      secretToken: 'top-secret',
      userEmail: 'cfo@company.com',
      debitAmount: '5000.00',
    });
    expect(redacted.sanitized['secretToken']).toBe('[REDACTED]');
    expect(redacted.sanitized['userEmail']).toBe('[REDACTED]');
    expect(redacted.sanitized['debitAmount']).toBe('[REDACTED]');
    expect(redacted.redactedKeys).toEqual(['secretToken', 'userEmail', 'debitAmount']);
  });

  it('kills billing tier & canceled-status boundary mutations in /core/ops/billing', () => {
    expect(evaluateEntitlement({ tier: 'starter', status: 'active', feature: 'board_pack' }).allowed).toBe(true);
    expect(evaluateEntitlement({ tier: 'starter', status: 'active', feature: 'consolidation' }).allowed).toBe(false);
    expect(evaluateEntitlement({ tier: 'growth', status: 'active', feature: 'consolidation' }).allowed).toBe(true);
    expect(evaluateEntitlement({ tier: 'enterprise', status: 'canceled', feature: 'sso' }).allowed).toBe(false);
  });

  it('kills SOX SoD and inclusive threshold boundary (100000.00 vs 100000.01) mutations in /core/compliance/sox', () => {
    const rules = [
      { actionKind: 'journal_post', minAmount: '0.00', maxAmount: '100000.00', requiredRole: 'approver' as const },
      { actionKind: 'journal_post', minAmount: '100000.01', maxAmount: null, requiredRole: 'owner' as const },
    ];

    const selfApprove = evaluateSoxApproval({
      preparerId: 'user-1',
      approverId: 'user-1',
      approverRole: 'owner',
      actionKind: 'journal_post',
      amount: '15000.00',
      rules,
    });
    expect(selfApprove.allowed).toBe(false);
    expect(selfApprove.code).toBe('SOX_SOD_VIOLATION');

    const exactCeiling = evaluateSoxApproval({
      preparerId: 'user-1',
      approverId: 'user-2',
      approverRole: 'approver',
      actionKind: 'journal_post',
      amount: '100000.00',
      rules,
    });
    expect(exactCeiling.allowed).toBe(true);

    const pennyOver = evaluateSoxApproval({
      preparerId: 'user-1',
      approverId: 'user-2',
      approverRole: 'approver',
      actionKind: 'journal_post',
      amount: '100000.01',
      rules,
    });
    expect(pennyOver.allowed).toBe(false);
    expect(pennyOver.code).toBe('SOX_THRESHOLD_ROLE_INSUFFICIENT');
  });

  it('kills deny-overrides-allow and unrestricted-default mutations in /core/auth/dimPolicy', () => {
    const basePolicy = {
      id: '00000000-0000-4000-8000-000000000001',
      companyId: '00000000-0000-4000-8000-000000000002',
      userId: '00000000-0000-4000-8000-000000000003',
      createdBy: '00000000-0000-4000-8000-000000000004',
      createdAt: '2026-12-05T00:00:00.000Z',
    };

    expect(evaluateDimensionAccess([], { dimensionKind: 'department', dimensionCode: 'ENG' }).allowed).toBe(true);
    expect(
      evaluateDimensionAccess(
        [
          { ...basePolicy, dimensionKind: 'department', dimensionCode: 'ENG', effect: 'allow' },
          { ...basePolicy, dimensionKind: 'department', dimensionCode: 'ENG', effect: 'deny' },
        ],
        { dimensionKind: 'department', dimensionCode: 'ENG' },
      ).allowed,
    ).toBe(false);
    expect(
      evaluateDimensionAccess(
        [{ ...basePolicy, dimensionKind: 'department', dimensionCode: 'ENG', effect: 'allow' }],
        { dimensionKind: 'department', dimensionCode: 'HR' },
      ).allowed,
    ).toBe(false);
  });
});
