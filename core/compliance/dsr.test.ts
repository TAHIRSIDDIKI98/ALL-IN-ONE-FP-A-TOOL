import { describe, it, expect } from 'vitest';
import { computeDsrDueDateIso, transitionDsrStatus } from './dsr.js';

describe('core/compliance/dsr.ts — DSR SLA & State Machine', () => {
  it('computes due date correctly using pure date math (+30 days)', () => {
    const due = computeDsrDueDateIso('2026-01-01T00:00:00.000Z', 30);
    expect(due).toBe('2026-01-31T00:00:00.000Z');
  });

  it('allows valid DSR status transitions and throws on invalid ones', () => {
    expect(transitionDsrStatus('submitted', 'in_review')).toBe('in_review');
    expect(transitionDsrStatus('in_review', 'completed')).toBe('completed');
    expect(() => transitionDsrStatus('completed', 'in_review')).toThrowError('DSR_INVALID_TRANSITION');
    expect(() => transitionDsrStatus('submitted', 'completed')).not.toThrow();
  });
});
