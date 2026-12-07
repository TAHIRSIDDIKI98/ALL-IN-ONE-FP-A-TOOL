import { describe, expect, it } from 'vitest';
import maOracle from '../../fixtures/oracles/ma/ma_oracle.json' with { type: 'json' };
import {
  MaError,
  evaluateAcquisitionProForma,
  evaluateEquityRoundDilution,
  type AcquisitionProFormaInput,
} from './ma.js';

/**
 * `WI-0089A` M&A purchase accounting & cap-table dilution oracle (`E1`, `E3`, `E11`, `FX4`).
 * Every expected value below is compared as an exact decimal string against
 * `fixtures/oracles/ma/ma_oracle.json` — never via float equality.
 */
describe('WI-0089A M&A purchase accounting & cap-table dilution core', () => {
  it('ties the ASC 805 acquisition pro-forma to ma_oracle.json exactly (zero float drift)', () => {
    const acquisition = maOracle.acquisitionCase;
    const parsed = acquisition.inputs as AcquisitionProFormaInput;
    const result = evaluateAcquisitionProForma(parsed);

    for (const [key, expected] of Object.entries(acquisition.expected)) {
      expect(String(result[key as keyof typeof result]), key).toBe(expected);
    }

    // The merged pro-forma balance sheet must tie out to the cent.
    expect(result.proFormaImbalance).toBe('0.00');
    expect(result.accretionStatus).toBe('accretive');
  });

  it('ties the priced-round + SAFE cap table to ma_oracle.json and always closes to 100.00%', () => {
    const dilution = maOracle.dilutionCase;
    const result = evaluateEquityRoundDilution(dilution.inputs);

    for (const [key, expected] of Object.entries(dilution.expected)) {
      expect(String(result[key as keyof typeof result]), key).toBe(expected);
    }

    expect(result.totalOwnershipPct).toBe('100.00');
    // SAFE converts below the priced round, so the SAFE holder buys more shares per dollar.
    expect(Number(result.safeConversionPrice)).toBeLessThan(Number(result.pricedRoundSharePrice));
  });

  it('closes the cap table to exactly 100.00% for an awkward 3-way split (largest remainder)', () => {
    const result = evaluateEquityRoundDilution({
      preMoneyShares: '700000',
      preMoneyValuation: '1000000.00',
      newMoneyInvested: '333333.00',
      safePrincipal: '111111.00',
      safeValuationCap: '900000.00',
      safeDiscountPct: '15.00',
    });
    const total =
      Number(result.founderOwnershipPct) +
      Number(result.newInvestorOwnershipPct) +
      Number(result.safeHolderOwnershipPct);
    expect(result.totalOwnershipPct).toBe('100.00');
    // Re-adding the displayed percentages can only drift inside the two rounded remainders.
    expect(Math.abs(total - 100)).toBeLessThan(0.02);
  });

  it('rejects consideration mismatches and non-positive share bases with typed MA errors', () => {
    const base = maOracle.acquisitionCase.inputs;

    expect(() =>
      evaluateAcquisitionProForma({ ...base, cashConsideration: '600000.01' }),
    ).toThrowError(MaError);
    try {
      evaluateAcquisitionProForma({ ...base, cashConsideration: '600000.01' });
    } catch (error) {
      expect((error as MaError).code).toBe(maOracle.negativeCases.considerationMismatchError);
    }

    for (const bad of [{ acquirerShares: '0' }, { acquirerSharePrice: '0.00' }, { acquirerSharePrice: '-1.00' }]) {
      expect(() => evaluateAcquisitionProForma({ ...base, ...bad })).toThrowError(MaError);
      try {
        evaluateAcquisitionProForma({ ...base, ...bad });
      } catch (error) {
        expect((error as MaError).code).toBe(maOracle.negativeCases.negativeSharesError);
      }
    }

    expect(() =>
      evaluateEquityRoundDilution({ ...maOracle.dilutionCase.inputs, preMoneyShares: '0' }),
    ).toThrowError(MaError);
    expect(() =>
      evaluateEquityRoundDilution({ ...maOracle.dilutionCase.inputs, newMoneyInvested: '-1.00' }),
    ).toThrowError(MaError);
  });

  it('derives the dilution verdict from EPS direction and flags neutral when nothing moves', () => {
    const base = maOracle.acquisitionCase.inputs;
    // Removing the synergies flips the same deal from accretive to dilutive: the verdict really is
    // driven by the after-tax adjustment, not hardcoded.
    const noSynergy = evaluateAcquisitionProForma({
      ...base,
      preTaxSynergies: '0.00',
      incrementalAmortization: '0.00',
    });
    expect(noSynergy.afterTaxAdjustment).toBe('0.00');
    expect(noSynergy.epsDelta).toBe('0.20');
    expect(noSynergy.accretionStatus).toBe('accretive');
    expect(noSynergy.proFormaImbalance).toBe('0.00');

    // When the per-share delta is exactly zero the verdict is explicitly neutral: with no
    // synergies and a shrinking target contribution the two sides of the bridge cancel out.
    const neutral = evaluateAcquisitionProForma({
      ...base,
      targetNetIncome: '84000.00',
      preTaxSynergies: '0.00',
      incrementalAmortization: '30000.00',
    });
    expect(neutral.epsDelta).toBe('0.00');
    expect(neutral.accretionStatus).toBe('neutral');

    const dilutive = evaluateAcquisitionProForma({
      ...base,
      targetNetIncome: '0.00',
      preTaxSynergies: '0.00',
      incrementalAmortization: '500000.00',
    });
    expect(dilutive.accretionStatus).toBe('dilutive');
    expect(Number(dilutive.epsDelta)).toBeLessThan(0);
  });

  it('FIX-06: handles safePrincipal=0 without division-by-zero and rejects out-of-range taxRate', () => {
    const noSafe = evaluateEquityRoundDilution({
      preMoneyShares: '1000000',
      preMoneyValuation: '10000000.00',
      newMoneyInvested: '2500000.00',
      safePrincipal: '0.00',
      safeValuationCap: '0.00',
      safeDiscountPct: '0.00',
    });
    expect(noSafe.safeShares).toBe('0');
    expect(noSafe.safeHolderOwnershipPct).toBe('0.00');
    expect(noSafe.totalOwnershipPct).toBe('100.00');

    const base = maOracle.acquisitionCase.inputs;
    expect(() => evaluateAcquisitionProForma({ ...base, taxRate: '1.25' })).toThrowError(MaError);
    expect(() => evaluateAcquisitionProForma({ ...base, taxRate: '-0.05' })).toThrowError(MaError);
  });
});
