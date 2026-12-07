import { AppError } from '../../../shared/errors.js';
import type {
  CreateMarketplacePayoutRequest,
  CreatePublisherRequest,
  MarketplacePayoutRecord,
  PublisherAccountRecord,
} from '../../../shared/marketplace.js';
import {
  computePublisherPayoutSplit,
  PayoutError,
  type PayoutSplitResult,
} from '../../../core/marketplace/payouts.js';
import { money, serialize } from '../../../core/money/index.js';
import { appendAuditLog } from '../../audit/index.js';
import type { SqlExecutor } from '../migrate.js';

/**
 * Ecosystem publishers, revenue-share payouts and the instant-revocation kill switch (`WI-0092A`).
 *
 * - The split is computed by `core/marketplace/payouts.ts` (largest remainder), so the stored
 *   publisher + platform amounts always reconstruct the gross amount exactly.
 * - A payout is a settlement record only: nothing here writes `gl_line` or `plan_line` (`BIL3`).
 * - Revocation is immediate and one-way: the publisher row flips to `revoked`, every installed copy
 *   of that publisher's listings is marked `revoked`, and `assertPublisherActive` makes further
 *   plugin evaluation a `403 PUBLISHER_REVOKED`.
 */

interface PublisherRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  publisher_key: string;
  display_name: string;
  kyc_status: 'pending' | 'verified' | 'rejected';
  status: 'active' | 'revoked';
  revoked_at: Date | string | null;
  created_at: Date | string;
}

interface PayoutRow extends Record<string, unknown> {
  id: string;
  company_id: string;
  publisher_id: string;
  period_code: string;
  gross_amount: string;
  publisher_amount: string;
  platform_amount: string;
  payout_status: 'eligible' | 'deferred_below_threshold' | 'paid';
  created_at: Date | string;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapPublisher(row: PublisherRow): PublisherAccountRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    publisherKey: row.publisher_key,
    displayName: row.display_name,
    kycStatus: row.kyc_status,
    status: row.status,
    revokedAt: toIso(row.revoked_at),
    createdAt: toIso(row.created_at) as string,
  };
}

function mapPayout(row: PayoutRow): MarketplacePayoutRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    publisherId: row.publisher_id,
    periodCode: row.period_code,
    grossAmount: serialize(money(row.gross_amount), 2),
    publisherAmount: serialize(money(row.publisher_amount), 2),
    platformAmount: serialize(money(row.platform_amount), 2),
    payoutStatus: row.payout_status,
    createdAt: toIso(row.created_at) as string,
  };
}

async function requireOwner(db: SqlExecutor, companyId: string, actorId: string): Promise<void> {
  const res = await db.query<{ role: string }>(
    `SELECT role FROM membership WHERE company_id = $1 AND user_id = $2`,
    [companyId, actorId],
  );
  const role = res.rows[0]?.role;
  if (role !== 'owner') {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: 'Only company owners may manage ecosystem publishers and payouts.',
    });
  }
}

export async function listPublishers(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly PublisherAccountRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<PublisherRow>(
    `SELECT id, company_id, publisher_key, display_name, kyc_status, status, revoked_at, created_at
       FROM publisher_account
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  return res.rows.map(mapPublisher);
}

export async function createPublisher(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly request: CreatePublisherRequest;
    readonly occurredAt: string;
  },
): Promise<PublisherAccountRecord> {
  await requireOwner(tx, params.companyId, params.actorId);

  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM publisher_account WHERE company_id = $1 AND publisher_key = $2`,
    [params.companyId, params.request.publisherKey],
  );
  if (existing.rows[0] !== undefined) {
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'That publisher key is already registered for this workspace.',
      details: { code: 'PUBLISHER_KEY_TAKEN' },
    });
  }

  const res = await tx.query<PublisherRow>(
    `INSERT INTO publisher_account (
       company_id, publisher_key, display_name, kyc_status, status, created_at
     )
     VALUES ($1, $2, $3, $4, 'active', $5::timestamptz)
     RETURNING id, company_id, publisher_key, display_name, kyc_status, status, revoked_at, created_at`,
    [
      params.companyId,
      params.request.publisherKey,
      params.request.displayName,
      params.request.kycStatus,
      params.occurredAt,
    ],
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'The publisher account could not be created.' });
  }
  const record = mapPublisher(row);

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'marketplace.publisher_created',
    targetTable: 'publisher_account',
    targetId: record.id,
    oldPayload: null,
    newPayload: { publisherKey: record.publisherKey, kycStatus: record.kycStatus },
    occurredAt: params.occurredAt,
  });

  return record;
}

export interface RevokePublisherOutcome {
  readonly publisher: PublisherAccountRecord;
  readonly revokedInstalls: number;
}

/** Owner kill switch: revoke the publisher and every installed copy of its listings, immediately. */
export async function revokePublisher(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly publisherId: string;
    readonly occurredAt: string;
  },
): Promise<RevokePublisherOutcome> {
  await requireOwner(tx, params.companyId, params.actorId);

  const res = await tx.query<PublisherRow>(
    `UPDATE publisher_account
        SET status = 'revoked', revoked_at = $3::timestamptz
      WHERE company_id = $1 AND id = $2 AND status = 'active'
      RETURNING id, company_id, publisher_key, display_name, kyc_status, status, revoked_at, created_at`,
    [params.companyId, params.publisherId, params.occurredAt],
  );
  const row = res.rows[0];
  if (row === undefined) {
    const exists = await tx.query<{ id: string; status: string }>(
      `SELECT id, status FROM publisher_account WHERE company_id = $1 AND id = $2`,
      [params.companyId, params.publisherId],
    );
    if (exists.rows[0] === undefined) {
      throw new AppError('NOT_FOUND', { userMessage: 'That publisher account does not exist.' });
    }
    throw new AppError('VALIDATION_FAILED', {
      userMessage: 'That publisher is already revoked.',
      details: { code: 'PUBLISHER_ALREADY_REVOKED' },
    });
  }
  const publisher = mapPublisher(row);

  const installs = await tx.query<{ id: string }>(
    `UPDATE marketplace_install i
        SET status = 'revoked'
       FROM marketplace_listing l
      WHERE i.company_id = $1
        AND i.listing_id = l.id
        AND l.company_id = i.company_id
        AND l.publisher_key = $2
        AND i.status = 'installed'
      RETURNING i.id`,
    [params.companyId, publisher.publisherKey],
  );

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'marketplace.publisher_revoked',
    targetTable: 'publisher_account',
    targetId: publisher.id,
    oldPayload: { status: 'active' },
    newPayload: {
      status: 'revoked',
      publisherKey: publisher.publisherKey,
      revokedInstalls: installs.rows.length,
    },
    occurredAt: params.occurredAt,
  });

  return { publisher, revokedInstalls: installs.rows.length };
}

/**
 * Guard used by the plugin runtime: a revoked publisher can never execute again (`EXT4`).
 */
export async function assertPublisherActive(
  db: SqlExecutor,
  companyId: string,
  listingId: string,
): Promise<void> {
  const res = await db.query<{ status: string; publisher_key: string }>(
    `SELECT l.publisher_key,
            COALESCE(p.status, 'active') AS status
       FROM marketplace_listing l
       LEFT JOIN publisher_account p
         ON p.company_id = l.company_id AND p.publisher_key = l.publisher_key
      WHERE l.company_id = $1 AND l.id = $2`,
    [companyId, listingId],
  );
  const row = res.rows[0];
  if (row !== undefined && row.status === 'revoked') {
    throw new AppError('TENANT_FORBIDDEN', {
      userMessage: `Publisher ${row.publisher_key} has been revoked; this listing can no longer execute.`,
      details: { code: 'PUBLISHER_REVOKED' },
    });
  }
}

export async function listMarketplacePayouts(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly MarketplacePayoutRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<PayoutRow>(
    `SELECT id, company_id, publisher_id, period_code, gross_amount, publisher_amount,
            platform_amount, payout_status, created_at
       FROM marketplace_usage_payout
      WHERE company_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );
  return res.rows.map(mapPayout);
}

export async function createMarketplacePayout(
  tx: SqlExecutor,
  params: {
    readonly companyId: string;
    readonly actorId: string;
    readonly request: CreateMarketplacePayoutRequest;
    readonly occurredAt: string;
  },
): Promise<{ readonly record: MarketplacePayoutRecord; readonly split: PayoutSplitResult }> {
  await requireOwner(tx, params.companyId, params.actorId);

  const publisherRes = await tx.query<PublisherRow>(
    `SELECT id, company_id, publisher_key, display_name, kyc_status, status, revoked_at, created_at
       FROM publisher_account WHERE company_id = $1 AND id = $2`,
    [params.companyId, params.request.publisherId],
  );
  const publisher = publisherRes.rows[0];
  if (publisher === undefined) {
    throw new AppError('NOT_FOUND', { userMessage: 'That publisher account does not exist.' });
  }

  let split: PayoutSplitResult;
  try {
    split = computePublisherPayoutSplit({
      grossAmount: params.request.grossAmount,
      publisherShareBps: params.request.publisherShareBps,
      platformShareBps: params.request.platformShareBps,
      publisherStatus: publisher.status,
    });
  } catch (error) {
    if (error instanceof PayoutError) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: error.message,
        details: { code: error.code },
      });
    }
    throw error;
  }

  const res = await tx.query<PayoutRow>(
    `INSERT INTO marketplace_usage_payout (
       company_id, publisher_id, period_code, gross_amount, publisher_amount,
       platform_amount, payout_status, created_at
     )
     VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6::numeric, $7, $8::timestamptz)
     RETURNING id, company_id, publisher_id, period_code, gross_amount, publisher_amount,
               platform_amount, payout_status, created_at`,
    [
      params.companyId,
      params.request.publisherId,
      params.request.periodCode,
      split.grossAmount,
      split.publisherAmount,
      split.platformAmount,
      split.payoutStatus,
      params.occurredAt,
    ],
  );
  const row = res.rows[0];
  if (row === undefined) {
    throw new AppError('INTERNAL_ERROR', { userMessage: 'The payout record could not be saved.' });
  }
  const record = mapPayout(row);

  await appendAuditLog(tx, {
    companyId: params.companyId,
    actorId: params.actorId,
    action: 'marketplace.payout_recorded',
    targetTable: 'marketplace_usage_payout',
    targetId: record.id,
    oldPayload: null,
    newPayload: {
      publisherId: record.publisherId,
      periodCode: record.periodCode,
      grossAmount: record.grossAmount,
      publisherAmount: record.publisherAmount,
      platformAmount: record.platformAmount,
      payoutStatus: record.payoutStatus,
      // Settlement only: no journal line is ever produced by a payout (`BIL3`).
      writesGlLine: false,
    },
    occurredAt: params.occurredAt,
  });

  return { record, split };
}
