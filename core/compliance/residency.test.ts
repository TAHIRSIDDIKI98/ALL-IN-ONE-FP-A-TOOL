import { describe, expect, it } from 'vitest';
import { evaluateRegionEgress, verifyBackupRegionParity } from './residency.js';

describe('M5 Data Residency & Egress Guard (WI-0084A)', () => {
  it('allows egress when target region matches company data region', () => {
    const res = evaluateRegionEgress({ companyRegion: 'eu', targetRegion: 'eu' });
    expect(res.allowed).toBe(true);
    expect(res.code).toBeNull();
    expect(res.requiresAuditOverride).toBe(false);
  });

  it('blocks egress on region mismatch when no override reason is given', () => {
    const res = evaluateRegionEgress({ companyRegion: 'eu', targetRegion: 'us' });
    expect(res.allowed).toBe(false);
    expect(res.code).toBe('RESIDENCY_EGRESS_BLOCKED');
    expect(res.requiresAuditOverride).toBe(true);
  });

  it('allows egress on region mismatch when an explicit override reason is provided', () => {
    const res = evaluateRegionEgress({
      companyRegion: 'eu',
      targetRegion: 'us',
      explicitOverrideReason: 'Audit compliance exception #4482',
    });
    expect(res.allowed).toBe(true);
    expect(res.code).toBe('RESIDENCY_OVERRIDE_LOGGED');
    expect(res.requiresAuditOverride).toBe(true);
  });

  it('verifies backup region parity correctly', () => {
    expect(verifyBackupRegionParity('us', 'us').valid).toBe(true);
    expect(verifyBackupRegionParity('eu', 'ap').valid).toBe(false);
    expect(verifyBackupRegionParity('eu', 'ap').code).toBe('BACKUP_REGION_MISMATCH');
  });
});
