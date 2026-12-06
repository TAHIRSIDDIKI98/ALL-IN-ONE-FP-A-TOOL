import { describe, it, expect } from 'vitest';
import { evaluateRegionEgress, verifyBackupRegionParity } from './residency.js';

describe('Residency & Egress Guard Core', () => {
  it('allows same region egress without override', () => {
    const res = evaluateRegionEgress({ companyRegion: 'us', targetRegion: 'us' });
    expect(res.allowed).toBe(true);
    expect(res.code).toBeNull();
    expect(res.requiresAuditOverride).toBe(false);
  });

  it('blocks cross-region egress without override reason', () => {
    const res = evaluateRegionEgress({ companyRegion: 'eu', targetRegion: 'us' });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('RESIDENCY_EGRESS_BLOCKED');
    expect(res.requiresAuditOverride).toBe(true);
  });

  it('allows cross-region egress with valid override reason', () => {
    const res = evaluateRegionEgress({
      companyRegion: 'eu',
      targetRegion: 'us',
      explicitOverrideReason: 'Authorized cross-border backup dispatch ticket #9901',
    });
    expect(res.allowed).toBe(true);
    expect(res.code).toBe('RESIDENCY_OVERRIDE_LOGGED');
    expect(res.requiresAuditOverride).toBe(true);
  });

  it('verifies backup region parity', () => {
    expect(verifyBackupRegionParity('us', 'us').valid).toBe(true);
    expect(verifyBackupResult('eu', 'us').valid).toBe(false);
  });
});

function verifyBackupResult(c: 'us' | 'eu' | 'ap', b: 'us' | 'eu' | 'ap') {
  return verifyBackupRegionParity(c, b);
}
