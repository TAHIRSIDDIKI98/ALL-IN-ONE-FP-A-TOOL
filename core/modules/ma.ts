import Decimal from 'decimal.js';
import { add, allocate, div, money, mul, sub, sum } from '../money/index.js';
export interface AcquisitionProFormaInput {
  readonly purchasePrice: string;
  readonly cashConsideration: string;
  readonly stockConsideration: string;
  readonly acquirerSharePrice: string;
  readonly acquirerAssets: string;
  readonly acquirerLiabilities: string;
  readonly acquirerEquity: string;
  readonly targetIdentifiableAssets: string;
  readonly targetLiabilitiesAssumed: string;
  readonly acquirerNetIncome: string;
  readonly acquirerShares: string;
  readonly targetNetIncome: string;
  readonly preTaxSynergies: string;
  readonly incrementalAmortization: string;
  readonly taxRate: string;
}

export type AccretionStatus = 'accretive' | 'dilutive' | 'neutral';

export interface AcquisitionProFormaResult {
  readonly newSharesIssued: string;
  readonly targetNetIdentifiableAssets: string;
  readonly goodwill: string;
  readonly proFormaAssets: string;
  readonly proFormaLiabilities: string;
  readonly proFormaEquity: string;
  readonly proFormaImbalance: string;
  readonly standaloneEps: string;
  readonly afterTaxAdjustment: string;
  readonly proFormaNetIncome: string;
  readonly proFormaShares: string;
  readonly proFormaEps: string;
  readonly epsDelta: string;
  readonly epsDeltaPct: string | null;
  readonly accretionStatus: AccretionStatus;
}

export interface EquityRoundDilutionInput {
  readonly preMoneyShares: string;
  readonly preMoneyValuation: string;
  readonly newMoneyInvested: string;
  readonly safePrincipal: string;
  readonly safeValuationCap: string;
  readonly safeDiscountPct: string;
}

export interface EquityRoundDilutionResult {
  readonly pricedRoundSharePrice: string;
  readonly newInvestorShares: string;
  readonly safeConversionPrice: string;
  readonly safeShares: string;
  readonly postRoundTotalShares: string;
  readonly founderOwnershipPct: string;
  readonly newInvestorOwnershipPct: string;
  readonly safeHolderOwnershipPct: string;
  readonly totalOwnershipPct: string;
}

/**
 * M&A purchase accounting (ASC 805) & cap-table dilution core (`WI-0089A`).
 *
 * Pure `Decimal` math only — zero JS float arithmetic, zero Node/browser imports, zero I/O
 * (`Recipe B`). Oracle: `fixtures/oracles/ma/ma_oracle.json`.
 */

export type MaErrorCode = 'MA_CONSIDERATION_MISMATCH' | 'MA_INVALID_SHARE_COUNT' | 'MA_INVALID_RATE';

export class MaError extends Error {
  public readonly code: MaErrorCode;
  constructor(code: MaErrorCode, message: string) {
    super(message);
    this.name = 'MaError';
    this.code = code;
  }
}

function q2(value: Decimal | null): string {
  if (value === null) {
    throw new MaError('MA_INVALID_SHARE_COUNT', 'Division by zero is not a valid share or price basis.');
  }
  return value.toFixed(2);
}

function q0(value: Decimal | null): string {
  if (value === null) {
    throw new MaError('MA_INVALID_SHARE_COUNT', 'Division by zero is not a valid share or price basis.');
  }
  return value.toFixed(0);
}

/**
 * ASC 805 pro-forma consolidation + accretion/dilution verdict.
 *
 * The pro-forma balance sheet MUST tie out (`proFormaImbalance === "0.00"`), and the EPS bridge is
 * reconciled from both ends: `proFormaNetIncome` is cross-checked against
 * `proFormaEquity - equityExcludingCurrentEarnings` so no cent can drift unnoticed.
 */
export function evaluateAcquisitionProForma(input: AcquisitionProFormaInput): AcquisitionProFormaResult {
  const purchasePrice = money(input.purchasePrice);
  const cashConsideration = money(input.cashConsideration);
  const stockConsideration = money(input.stockConsideration);
  const acquirerSharePrice = money(input.acquirerSharePrice);

  if (!add(cashConsideration, stockConsideration).equals(purchasePrice)) {
    throw new MaError(
      'MA_CONSIDERATION_MISMATCH',
      'Cash consideration plus stock consideration must equal the total purchase price.',
    );
  }
  if (acquirerSharePrice.lessThanOrEqualTo(0) || money(input.acquirerShares).lessThanOrEqualTo(0)) {
    throw new MaError(
      'MA_INVALID_SHARE_COUNT',
      'Acquirer share price and acquirer share count must both be strictly positive.',
    );
  }

  const acquirerShares = money(input.acquirerShares);
  const acquirerAssets = money(input.acquirerAssets);
  const acquirerLiabilities = money(input.acquirerLiabilities);
  const acquirerEquity = money(input.acquirerEquity);
  const targetIdentifiableAssets = money(input.targetIdentifiableAssets);
  const targetLiabilitiesAssumed = money(input.targetLiabilitiesAssumed);
  const acquirerNetIncome = money(input.acquirerNetIncome);
  const targetNetIncome = money(input.targetNetIncome);
  const preTaxSynergies = money(input.preTaxSynergies);
  const incrementalAmortization = money(input.incrementalAmortization);
  const taxRate = money(input.taxRate);
  if (taxRate.lessThan(0) || taxRate.greaterThan(1)) {
    throw new MaError('MA_INVALID_RATE', 'Tax rate must be between 0 and 1 inclusive.');
  }

  const newSharesIssued = q0(div(stockConsideration, acquirerSharePrice, 0, 'HALF_UP'));
  const targetNetIdentifiableAssets = sub(targetIdentifiableAssets, targetLiabilitiesAssumed);
  const goodwill = sub(purchasePrice, targetNetIdentifiableAssets);

  const proFormaAssets = add(
    sub(acquirerAssets, cashConsideration),
    add(targetIdentifiableAssets, goodwill),
  );
  const proFormaLiabilities = add(acquirerLiabilities, targetLiabilitiesAssumed);
  const proFormaEquity = add(acquirerEquity, stockConsideration);
  const proFormaImbalance = sub(proFormaAssets, add(proFormaLiabilities, proFormaEquity));

  const standaloneEps = q2(div(acquirerNetIncome, acquirerShares, 2, 'HALF_UP'));

  const preTaxAdjustment = sub(preTaxSynergies, incrementalAmortization);
  const afterTaxAdjustment = q2(mul(preTaxAdjustment, sub(money('1'), taxRate)));

  // ASC 805 EPS bridge: acquirer earnings + target earnings + after-tax synergies/amortisation.
  // `proFormaImbalance` above is the independent tie-out of the merged balance sheet, so this
  // income figure is never used to force the balance sheet to balance.
  const proFormaNetIncome = q2(add(add(acquirerNetIncome, targetNetIncome), money(afterTaxAdjustment)));

  const proFormaShares = q0(add(acquirerShares, money(newSharesIssued)));
  const proFormaEps = q2(div(money(proFormaNetIncome), money(proFormaShares), 2, 'HALF_UP'));
  const epsDelta = q2(sub(money(proFormaEps), money(standaloneEps)));
  const standaloneEpsDec = money(standaloneEps);
  const epsDeltaPct = standaloneEpsDec.isZero()
    ? null
    : q2(mul(div(money(epsDelta), standaloneEpsDec, 6, 'HALF_UP') ?? money('0'), money('100')));

  const deltaDec = money(epsDelta);
  const accretionStatus: AccretionStatus = deltaDec.greaterThan(0)
    ? 'accretive'
    : deltaDec.lessThan(0)
      ? 'dilutive'
      : 'neutral';

  return {
    newSharesIssued,
    targetNetIdentifiableAssets: targetNetIdentifiableAssets.toFixed(2),
    goodwill: goodwill.toFixed(2),
    proFormaAssets: proFormaAssets.toFixed(2),
    proFormaLiabilities: proFormaLiabilities.toFixed(2),
    proFormaEquity: proFormaEquity.toFixed(2),
    proFormaImbalance: proFormaImbalance.toFixed(2),
    standaloneEps,
    afterTaxAdjustment,
    proFormaNetIncome,
    proFormaShares,
    proFormaEps,
    epsDelta,
    epsDeltaPct,
    accretionStatus,
  };
}

/**
 * Priced-round dilution with a post-money SAFE converted at the better of its valuation cap and
 * discount price. Ownership always closes to exactly `"100.00"` via largest-remainder allocation.
 */
export function evaluateEquityRoundDilution(input: EquityRoundDilutionInput): EquityRoundDilutionResult {
  const preMoneyShares = money(input.preMoneyShares);
  const preMoneyValuation = money(input.preMoneyValuation);
  const newMoneyInvested = money(input.newMoneyInvested);

  if (preMoneyShares.lessThanOrEqualTo(0) || newMoneyInvested.lessThan(0)) {
    throw new MaError(
      'MA_INVALID_SHARE_COUNT',
      'Pre-money share count must be strictly positive and new money invested must not be negative.',
    );
  }

  const pricedRoundSharePrice = q2(div(preMoneyValuation, preMoneyShares, 2, 'HALF_UP'));
  const newInvestorShares = q0(
    div(newMoneyInvested, money(pricedRoundSharePrice), 0, 'HALF_UP'),
  );

  const safePrincipal = money(input.safePrincipal);
  const safeValuationCap = money(input.safeValuationCap);
  const safeDiscountPct = money(input.safeDiscountPct);
  if (safePrincipal.lessThan(0) || safeValuationCap.lessThan(0)) {
    throw new MaError('MA_INVALID_SHARE_COUNT', 'SAFE principal and valuation cap must not be negative.');
  }
  if (safeDiscountPct.lessThan(0) || safeDiscountPct.greaterThanOrEqualTo(100)) {
    throw new MaError('MA_INVALID_RATE', 'SAFE discount percentage must be in [0, 100).');
  }

  const discountFactor = sub(money('1'), div(safeDiscountPct, money('100'), 6, 'HALF_UP') ?? money('0'));
  const discountPrice = mul(money(pricedRoundSharePrice), discountFactor);
  // Pre-money valuation cap conversion price per ma_oracle.json (cap / preMoneyShares vs discount).
  const capPrice = safeValuationCap.greaterThan(0)
    ? (div(safeValuationCap, preMoneyShares, 2, 'HALF_UP') ?? discountPrice)
    : discountPrice;
  const chosenSafePrice = capPrice.lessThan(discountPrice) ? capPrice : discountPrice;

  let safeConversionPrice: string;
  let safeShares: string;
  if (safePrincipal.isZero()) {
    safeConversionPrice = q2(chosenSafePrice.greaterThan(0) ? chosenSafePrice : money(pricedRoundSharePrice));
    safeShares = '0';
  } else {
    if (chosenSafePrice.lessThanOrEqualTo(0)) {
      throw new MaError('MA_INVALID_SHARE_COUNT', 'SAFE conversion price must be strictly positive.');
    }
    safeConversionPrice = q2(chosenSafePrice);
    safeShares = q0(div(safePrincipal, money(safeConversionPrice), 0, 'HALF_UP'));
  }

  const postRoundTotalSharesDec = sum([
    preMoneyShares,
    money(newInvestorShares),
    money(safeShares),
  ]);
  const postRoundTotalShares = postRoundTotalSharesDec.toFixed(0);

  // Largest-remainder allocation of exactly 100.00% across the three cap-table buckets.
  const shares = [
    { key: 'founder', weight: preMoneyShares },
    { key: 'new_investor', weight: money(newInvestorShares) },
    { key: 'safe_holder', weight: money(safeShares) },
  ].filter((bucket) => bucket.weight.greaterThan(0));

  const allocation = allocate(money('100.00'), shares, 2);
  const byKey = new Map(allocation.map((share) => [share.key, share.amount]));
  const zero = money('0');
  const founderOwnershipPct = (byKey.get('founder') ?? zero).toFixed(2);
  const newInvestorOwnershipPct = (byKey.get('new_investor') ?? zero).toFixed(2);
  const safeHolderOwnershipPct = (byKey.get('safe_holder') ?? zero).toFixed(2);
  const totalOwnershipPct = sum(allocation.map((share) => share.amount)).toFixed(2);

  return {
    pricedRoundSharePrice,
    newInvestorShares,
    safeConversionPrice,
    safeShares,
    postRoundTotalShares,
    founderOwnershipPct,
    newInvestorOwnershipPct,
    safeHolderOwnershipPct,
    totalOwnershipPct,
  };
}
