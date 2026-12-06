import { describe, it, expect } from 'vitest';
import { buildCanonicalWebhookMessage, evaluateFeatureFlag } from './webhooks.js';

describe('Webhooks & Feature Flags Core Logic', () => {
  it('builds canonical webhook message correctly', () => {
    const msg = buildCanonicalWebhookMessage(1700000000, '{"event":"test"}');
    expect(msg).toBe('1700000000.{"event":"test"}');
  });

  it('evaluates feature flags with default fallback', () => {
    const flags = { 'new-dashboard': true, 'beta-ai': false };
    expect(evaluateFeatureFlag(flags, 'new-dashboard', false)).toBe(true);
    expect(evaluateFeatureFlag(flags, 'beta-ai', true)).toBe(false);
    expect(evaluateFeatureFlag(flags, 'missing-flag', true)).toBe(true);
    expect(evaluateFeatureFlag(flags, 'missing-flag', false)).toBe(false);
  });
});
