import { randomUUID } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { AppError } from '../../../shared/errors.js';
import { appendAuditLog } from '../../audit/index.js';

export interface MarketplaceListingRecord {
  readonly id: string;
  readonly companyId: string;
  readonly slug: string;
  readonly name: string;
  readonly publisherKey: string;
  readonly version: string;
  readonly requestedScopes: readonly string[];
  readonly manifestSha256: string;
  readonly signatureHex: string;
  readonly status: 'active' | 'suspended';
  readonly createdAt: string;
}

export interface MarketplaceInstallRecord {
  readonly id: string;
  readonly companyId: string;
  readonly listingId: string;
  readonly grantedScopes: readonly string[];
  readonly installedBy: string;
  readonly status: 'installed' | 'uninstalled' | 'revoked';
  readonly createdAt: string;
}

export async function listMarketplaceListings(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly MarketplaceListingRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<{
    id: string;
    company_id: string;
    slug: string;
    name: string;
    publisher_key: string;
    version: string;
    requested_scopes: unknown;
    manifest_sha256: string;
    signature_hex: string;
    status: string;
    created_at: string | Date;
  }>(
    `SELECT id, company_id, slug, name, publisher_key, version, requested_scopes, manifest_sha256, signature_hex, status, created_at
     FROM marketplace_listing WHERE company_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );

  return res.rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    slug: r.slug,
    name: r.name,
    publisherKey: r.publisher_key,
    version: r.version,
    requestedScopes: Array.isArray(r.requested_scopes) ? (r.requested_scopes as string[]) : [],
    manifestSha256: r.manifest_sha256,
    signatureHex: r.signature_hex,
    status: r.status as 'active' | 'suspended',
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  }));
}

export async function createMarketplaceListing(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
  input: {
    readonly slug: string;
    readonly name: string;
    readonly publisherKey: string;
    readonly version: string;
    readonly requestedScopes: readonly string[];
    readonly manifestSha256: string;
    readonly signatureHex: string;
  },
  occurredAt: string,
): Promise<MarketplaceListingRecord> {
  const id = randomUUID();
  const res = await db.query<{
    id: string;
    company_id: string;
    slug: string;
    name: string;
    publisher_key: string;
    version: string;
    requested_scopes: unknown;
    manifest_sha256: string;
    signature_hex: string;
    status: string;
    created_at: string | Date;
  }>(
    `INSERT INTO marketplace_listing (id, company_id, slug, name, publisher_key, version, requested_scopes, manifest_sha256, signature_hex, status, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, 'active', $10)
     RETURNING id, company_id, slug, name, publisher_key, version, requested_scopes, manifest_sha256, signature_hex, status, created_at`,
    [
      id,
      companyId,
      input.slug,
      input.name,
      input.publisherKey,
      input.version,
      JSON.stringify(input.requestedScopes),
      input.manifestSha256,
      input.signatureHex,
      occurredAt,
    ],
  );

  const r = res.rows[0]!;
  const record: MarketplaceListingRecord = {
    id: r.id,
    companyId: r.company_id,
    slug: r.slug,
    name: r.name,
    publisherKey: r.publisher_key,
    version: r.version,
    requestedScopes: Array.isArray(r.requested_scopes) ? (r.requested_scopes as string[]) : [],
    manifestSha256: r.manifest_sha256,
    signatureHex: r.signature_hex,
    status: r.status as 'active' | 'suspended',
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'marketplace.listing_created',
    targetTable: 'marketplace_listing',
    targetId: record.id,
    oldPayload: null,
    newPayload: record,
    occurredAt,
  });

  return record;
}

export async function listMarketplaceInstalls(
  db: SqlExecutor,
  companyId: string,
  options?: { readonly limit?: number; readonly offset?: number },
): Promise<readonly MarketplaceInstallRecord[]> {
  const limit = Math.min(500, Math.max(1, Math.trunc(options?.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(options?.offset ?? 0));
  const res = await db.query<{
    id: string;
    company_id: string;
    listing_id: string;
    granted_scopes: unknown;
    installed_by: string;
    status: string;
    created_at: string | Date;
  }>(
    `SELECT id, company_id, listing_id, granted_scopes, installed_by, status, created_at
     FROM marketplace_install WHERE company_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
    [companyId, limit, offset],
  );

  return res.rows.map((r) => ({
    id: r.id,
    companyId: r.company_id,
    listingId: r.listing_id,
    grantedScopes: Array.isArray(r.granted_scopes) ? (r.granted_scopes as string[]) : [],
    installedBy: r.installed_by,
    status: r.status as 'installed' | 'uninstalled' | 'revoked',
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  }));
}

export async function installMarketplaceListing(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
  listingId: string,
  grantedScopes: readonly string[],
  occurredAt: string,
): Promise<MarketplaceInstallRecord> {
  const id = randomUUID();
  const res = await db.query<{
    id: string;
    company_id: string;
    listing_id: string;
    granted_scopes: unknown;
    installed_by: string;
    status: string;
    created_at: string | Date;
  }>(
    `INSERT INTO marketplace_install (id, company_id, listing_id, granted_scopes, installed_by, status, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, 'installed', $6)
     RETURNING id, company_id, listing_id, granted_scopes, installed_by, status, created_at`,
    [id, companyId, listingId, JSON.stringify(grantedScopes), actorId, occurredAt],
  );

  const r = res.rows[0]!;
  const record: MarketplaceInstallRecord = {
    id: r.id,
    companyId: r.company_id,
    listingId: r.listing_id,
    grantedScopes: Array.isArray(r.granted_scopes) ? (r.granted_scopes as string[]) : [],
    installedBy: r.installed_by,
    status: r.status as 'installed' | 'uninstalled' | 'revoked',
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'marketplace.listing_installed',
    targetTable: 'marketplace_install',
    targetId: record.id,
    oldPayload: null,
    newPayload: record,
    occurredAt,
  });

  return record;
}

export async function uninstallMarketplaceInstall(
  db: SqlExecutor,
  companyId: string,
  actorId: string,
  installId: string,
  occurredAt: string,
): Promise<MarketplaceInstallRecord> {
  const res = await db.query<{
    id: string;
    company_id: string;
    listing_id: string;
    granted_scopes: unknown;
    installed_by: string;
    status: string;
    created_at: string | Date;
  }>(
    `UPDATE marketplace_install SET status = 'uninstalled'
     WHERE id = $1 AND company_id = $2
     RETURNING id, company_id, listing_id, granted_scopes, installed_by, status, created_at`,
    [installId, companyId],
  );

  const r = res.rows[0];
  if (!r) {
    throw new AppError('NOT_FOUND', {
      userMessage: 'The requested marketplace install does not exist in this company.',
    });
  }

  const record: MarketplaceInstallRecord = {
    id: r.id,
    companyId: r.company_id,
    listingId: r.listing_id,
    grantedScopes: Array.isArray(r.granted_scopes) ? (r.granted_scopes as string[]) : [],
    installedBy: r.installed_by,
    status: r.status as 'installed' | 'uninstalled' | 'revoked',
    createdAt: typeof r.created_at === 'string' ? r.created_at : new Date(r.created_at).toISOString(),
  };

  await appendAuditLog(db, {
    companyId,
    actorId,
    action: 'marketplace.listing_uninstalled',
    targetTable: 'marketplace_install',
    targetId: record.id,
    oldPayload: null,
    newPayload: record,
    occurredAt,
  });

  return record;
}
