import { z } from 'zod';

/**
 * M&A purchase accounting & cap-table dilution contracts (`WI-0089A`, `E1`, `E3`, `E11`, `FX4`).
 *
 * Every monetary input crosses this boundary as a canonical decimal **string** (`E11`) — never a
 * JSON number — so `/core/modules/ma.ts` can stay pure `Decimal` math with zero JS floats.
 */

/** Canonical decimal string: optional sign, integer digits, optional fraction. */
export const DecimalStringSchema = z
  .string()
  .regex(/^[+-]?\d+(?:\.\d+)?$/, 'must be a canonical decimal string (never a JSON number)');

/** Integer share/unit count as a canonical digit string (`E11`). */
export const ShareCountStringSchema = z
  .string()
  .regex(/^\d+$/, 'share counts must be unsigned integer strings');

export const AcquisitionProFormaInputSchema = z.object({
  purchasePrice: DecimalStringSchema,
  cashConsideration: DecimalStringSchema,
  stockConsideration: DecimalStringSchema,
  acquirerSharePrice: DecimalStringSchema,
  acquirerAssets: DecimalStringSchema,
  acquirerLiabilities: DecimalStringSchema,
  acquirerEquity: DecimalStringSchema,
  targetIdentifiableAssets: DecimalStringSchema,
  targetLiabilitiesAssumed: DecimalStringSchema,
  acquirerNetIncome: DecimalStringSchema,
  acquirerShares: ShareCountStringSchema,
  targetNetIncome: DecimalStringSchema,
  preTaxSynergies: DecimalStringSchema,
  incrementalAmortization: DecimalStringSchema,
  /** Effective tax rate as a decimal fraction, e.g. `"0.20"` for 20%. */
  taxRate: DecimalStringSchema,
});
export type AcquisitionProFormaInput = z.infer<typeof AcquisitionProFormaInputSchema>;

export const AccretionStatusSchema = z.enum(['accretive', 'dilutive', 'neutral']);
export type AccretionStatus = z.infer<typeof AccretionStatusSchema>;

export const AcquisitionProFormaResultSchema = z.object({
  newSharesIssued: ShareCountStringSchema,
  targetNetIdentifiableAssets: DecimalStringSchema,
  goodwill: DecimalStringSchema,
  proFormaAssets: DecimalStringSchema,
  proFormaLiabilities: DecimalStringSchema,
  proFormaEquity: DecimalStringSchema,
  /** Must always be `"0.00"` — the ASC 805 pro-forma balance sheet has to tie out. */
  proFormaImbalance: DecimalStringSchema,
  standaloneEps: DecimalStringSchema,
  afterTaxAdjustment: DecimalStringSchema,
  proFormaNetIncome: DecimalStringSchema,
  proFormaShares: ShareCountStringSchema,
  proFormaEps: DecimalStringSchema,
  epsDelta: DecimalStringSchema,
  epsDeltaPct: DecimalStringSchema.nullable(),
  accretionStatus: AccretionStatusSchema,
});
export type AcquisitionProFormaResult = z.infer<typeof AcquisitionProFormaResultSchema>;

export const EquityRoundDilutionInputSchema = z.object({
  preMoneyShares: ShareCountStringSchema,
  preMoneyValuation: DecimalStringSchema,
  newMoneyInvested: DecimalStringSchema,
  safePrincipal: DecimalStringSchema,
  safeValuationCap: DecimalStringSchema,
  /** SAFE discount as a percentage, e.g. `"20.00"` for 20%. */
  safeDiscountPct: DecimalStringSchema,
});
export type EquityRoundDilutionInput = z.infer<typeof EquityRoundDilutionInputSchema>;

export const EquityRoundDilutionResultSchema = z.object({
  pricedRoundSharePrice: DecimalStringSchema,
  newInvestorShares: ShareCountStringSchema,
  safeConversionPrice: DecimalStringSchema,
  safeShares: ShareCountStringSchema,
  postRoundTotalShares: ShareCountStringSchema,
  founderOwnershipPct: DecimalStringSchema,
  newInvestorOwnershipPct: DecimalStringSchema,
  safeHolderOwnershipPct: DecimalStringSchema,
  /** Must always be `"100.00"` — largest-remainder allocation closes the cap table exactly. */
  totalOwnershipPct: DecimalStringSchema,
});
export type EquityRoundDilutionResult = z.infer<typeof EquityRoundDilutionResultSchema>;

/** `ma_transaction` (`#75`, `0033`) API contracts. */
export const MaTransactionRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  dealName: z.string().min(1),
  purchasePrice: DecimalStringSchema,
  cashConsideration: DecimalStringSchema,
  stockConsideration: DecimalStringSchema,
  goodwill: DecimalStringSchema,
  proFormaEps: DecimalStringSchema,
  accretionStatus: AccretionStatusSchema,
  createdAt: z.string(),
});
export type MaTransactionRecord = z.infer<typeof MaTransactionRecordSchema>;

export const CreateMaTransactionRequestSchema = z.object({
  dealName: z.string().trim().min(1).max(180),
  input: AcquisitionProFormaInputSchema,
});
export type CreateMaTransactionRequest = z.infer<typeof CreateMaTransactionRequestSchema>;

/** `equity_round_instrument` (`#76`, `0033`) API contracts. */
export const EquityRoundRecordSchema = z.object({
  id: z.string().uuid(),
  companyId: z.string().uuid(),
  roundName: z.string().min(1),
  preMoneyValuation: DecimalStringSchema,
  newMoneyInvested: DecimalStringSchema,
  postRoundTotalShares: DecimalStringSchema,
  founderOwnershipPct: DecimalStringSchema,
  createdAt: z.string(),
});
export type EquityRoundRecord = z.infer<typeof EquityRoundRecordSchema>;

export const CreateEquityRoundRequestSchema = z.object({
  roundName: z.string().trim().min(1).max(180),
  input: EquityRoundDilutionInputSchema,
});
export type CreateEquityRoundRequest = z.infer<typeof CreateEquityRoundRequestSchema>;

/** Response envelopes for the M&A routes (`WI-0089B`). */
export const MaTransactionCreateResponseSchema = z.object({
  record: MaTransactionRecordSchema,
  result: AcquisitionProFormaResultSchema,
});
export type MaTransactionCreateResponse = z.infer<typeof MaTransactionCreateResponseSchema>;

export const EquityRoundCreateResponseSchema = z.object({
  record: EquityRoundRecordSchema,
  result: EquityRoundDilutionResultSchema,
});
export type EquityRoundCreateResponse = z.infer<typeof EquityRoundCreateResponseSchema>;
