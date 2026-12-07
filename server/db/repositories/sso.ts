import { createHash } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { AppError } from '../../../shared/errors.js';
import { verifySyntheticSsoAssertion, type SsoProviderRecord, type SsoAssertionInput } from '../../../core/index.js';

export interface SsoRecordRow {
  readonly id: string;
  readonly company_id: string;
  readonly protocol: 'saml' | 'oidc';
  readonly issuer_url: string;
  readonly allowed_domains: string | readonly string[];
  readonly certificate_fingerprint: string;
  readonly client_id: string;
  readonly secret_hash: string;
  readonly enforced: boolean;
  readonly updated_by: string;
  readonly updated_at: string;
  [key: string]: unknown;
}

function rowToRecord(row: SsoRecordRow): SsoProviderRecord {
  const allowed = typeof row.allowed_domains === 'string'
    ? (JSON.parse(row.allowed_domains) as readonly string[])
    : row.allowed_domains;
  return {
    id: row.id,
    companyId: row.company_id,
    protocol: row.protocol,
    issuerUrl: row.issuer_url,
    allowedDomains: allowed,
    certificateFingerprint: row.certificate_fingerprint,
    clientId: row.client_id,
    enforced: row.enforced,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

export async function getSsoConfig(
  db: SqlExecutor,
  companyId: string,
): Promise<SsoProviderRecord | null> {
  const res = await db.query<SsoRecordRow>(
    `SELECT id, company_id, protocol, issuer_url, allowed_domains, certificate_fingerprint, client_id, secret_hash, enforced, updated_by, updated_at
     FROM sso_provider_config WHERE company_id = $1 LIMIT 1`,
    [companyId],
  );
  const row = res.rows[0];
  return row ? rowToRecord(row) : null;
}

export async function upsertSsoConfig(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  input: {
    readonly protocol: 'saml' | 'oidc';
    readonly issuerUrl: string;
    readonly allowedDomains: readonly string[];
    readonly certificateFingerprint: string;
    readonly clientId: string;
    readonly clientSecret?: string | undefined;
    readonly enforced: boolean;
  },
): Promise<SsoProviderRecord> {
  const trimmedSecret = input.clientSecret?.trim() ?? '';
  let secretHash: string;
  if (trimmedSecret.length > 0) {
    secretHash = `vault:sha256:${createHash('sha256').update(trimmedSecret).digest('hex')}`;
  } else {
    const existingRes = await db.query<{ secret_hash: string }>(
      `SELECT secret_hash FROM sso_provider_config WHERE company_id = $1 LIMIT 1`,
      [companyId],
    );
    const existingHash = existingRes.rows[0]?.secret_hash;
    if (!existingHash) {
      throw new AppError('VALIDATION_FAILED', {
        userMessage: 'Client secret is required for initial Enterprise SSO configuration.',
      });
    }
    secretHash = existingHash;
  }
  const domainsJson = JSON.stringify(input.allowedDomains);

  const res = await db.query<SsoRecordRow>(
    `INSERT INTO sso_provider_config (company_id, protocol, issuer_url, allowed_domains, certificate_fingerprint, client_id, secret_hash, enforced, updated_by, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, now())
     ON CONFLICT (company_id) DO UPDATE SET
       protocol = EXCLUDED.protocol,
       issuer_url = EXCLUDED.issuer_url,
       allowed_domains = EXCLUDED.allowed_domains,
       certificate_fingerprint = EXCLUDED.certificate_fingerprint,
       client_id = EXCLUDED.client_id,
       secret_hash = EXCLUDED.secret_hash,
       enforced = EXCLUDED.enforced,
       updated_by = EXCLUDED.updated_by,
       updated_at = now()
     RETURNING id, company_id, protocol, issuer_url, allowed_domains, certificate_fingerprint, client_id, secret_hash, enforced, updated_by, updated_at`,
    [
      companyId,
      input.protocol,
      input.issuerUrl,
      domainsJson,
      input.certificateFingerprint,
      input.clientId,
      secretHash,
      input.enforced,
      userId,
    ],
  );

  const row = res.rows[0];
  if (!row) {
    throw new Error('Failed to upsert SSO configuration.');
  }
  return rowToRecord(row);
}
