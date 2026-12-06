import { describe, it, expect } from 'vitest';
import { redactStructuredLogEntry, evaluateFinOpsBudget } from './observability.js';

describe('core/ops/observability.ts — Structured Tracing & FinOps', () => {
  it('redacts structured log entries containing sensitive keys', () => {
    const entry = {
      requestId: 'req-123',
      prompt: 'Summarize financial statements',
      amount: '5000.00',
      user: {
        email: 'owner@example.com',
        token: 'secret-bearer-xyz',
      },
    };

    const { sanitized, redactedKeys } = redactStructuredLogEntry(entry);
    expect(sanitized['prompt']).toBe('[REDACTED]');
    expect(sanitized['amount']).toBe('[REDACTED]');
    expect((sanitized['user'] as Record<string, unknown>)['email']).toBe('[REDACTED]');
    expect((sanitized['user'] as Record<string, unknown>)['token']).toBe('[REDACTED]');
    expect(sanitized['requestId']).toBe('req-123');
    expect(redactedKeys).toContain('prompt');
    expect(redactedKeys).toContain('amount');
    expect(redactedKeys).toContain('user.email');
    expect(redactedKeys).toContain('user.token');
  });

  it('evaluates FinOps budget utilization and thresholds accurately', () => {
    const resOk = evaluateFinOpsBudget({ monthlySpendUsd: '500.00', monthlyBudgetUsd: '1000.00' });
    expect(resOk.status).toBe('ok');
    expect(resOk.alertTriggered).toBe(false);
    expect(resOk.utilizationPct).toBe('50.00');

    const resWarn = evaluateFinOpsBudget({ monthlySpendUsd: '850.00', monthlyBudgetUsd: '1000.00' });
    expect(resWarn.status).toBe('warning');
    expect(resWarn.alertTriggered).toBe(true);
    expect(resWarn.utilizationPct).toBe('85.00');

    const resExceeded = evaluateFinOpsBudget({ monthlySpendUsd: '1200.00', monthlyBudgetUsd: '1000.00' });
    expect(resExceeded.status).toBe('exceeded');
    expect(resExceeded.alertTriggered).toBe(true);
    expect(resExceeded.utilizationPct).toBe('120.00');
  });
});
