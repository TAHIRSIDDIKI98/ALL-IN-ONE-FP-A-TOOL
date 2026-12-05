import { describe, it, expect } from 'vitest';
import { evaluateDimensionAccess, filterRowsByDimensionScope } from './dimPolicy.js';
import type { DimensionAccessPolicy } from './dimPolicy.js';

describe('dimPolicy', () => {
  const samplePolicies: DimensionAccessPolicy[] = [
    {
      id: 'p1',
      companyId: 'c1',
      userId: 'u1',
      dimensionKind: 'department',
      dimensionCode: 'Engineering',
      effect: 'allow',
      createdBy: 'admin',
      createdAt: new Date().toISOString(),
    },
    {
      id: 'p2',
      companyId: 'c1',
      userId: 'u1',
      dimensionKind: 'department',
      dimensionCode: 'SecretOps',
      effect: 'deny',
      createdBy: 'admin',
      createdAt: new Date().toISOString(),
    },
  ];

  it('evaluates allow and deny policies correctly', () => {
    const resEng = evaluateDimensionAccess(samplePolicies, { dimensionKind: 'department', dimensionCode: 'Engineering' });
    expect(resEng.allowed).toBe(true);

    const resSecret = evaluateDimensionAccess(samplePolicies, { dimensionKind: 'department', dimensionCode: 'SecretOps' });
    expect(resSecret.allowed).toBe(false);

    const resHR = evaluateDimensionAccess(samplePolicies, { dimensionKind: 'department', dimensionCode: 'HR' });
    expect(resHR.allowed).toBe(false); // since allow rule exists but HR not included

    const resEntity = evaluateDimensionAccess(samplePolicies, { dimensionKind: 'entity', dimensionCode: 'US' });
    expect(resEntity.allowed).toBe(true); // zero entity rules -> unrestricted
  });

  it('filters rows by dimension scope', () => {
    const rows = [
      { dept: 'Engineering', val: 100 },
      { dept: 'HR', val: 200 },
      { dept: 'SecretOps', val: 300 },
    ];

    const result = filterRowsByDimensionScope(rows, samplePolicies, 'department', (r) => r.dept);
    expect(result.restricted).toBe(true);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.dept).toBe('Engineering');
  });
});
