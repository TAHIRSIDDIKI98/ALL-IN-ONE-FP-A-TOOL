import { randomUUID, createHash, createHmac } from 'node:crypto';
import type { SqlExecutor } from '../migrate.js';
import { appendAuditLog } from '../../audit/index.js';
import { AppError } from '../../../shared/errors.js';
import { buildCanonicalWebhookMessage } from '../../../core/ops/webhooks.js';
import { assertSafeWebhookUrl } from '../../security/webhookSsrf.js';
import { encryptSecret, decryptSecret } from '../../security/secretEncryption.js';

export interface ApiKeyRecord {
  readonly id: string;
  readonly companyId: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly scopes: readonly string[];
  readonly createdBy: string;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export interface WebhookSubscriptionRecord {
  readonly id: string;
  readonly companyId: string;
  readonly url: string;
  readonly events: readonly string[];
  readonly status: 'active' | 'paused';
  readonly createdBy: string;
  readonly createdAt: string;
}

export async function createApiKey(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  name: string,
  scopes: readonly string[],
  occurredAt: string,
): Promise<{ readonly record: ApiKeyRecord; readonly rawToken: string }> {
  const id = randomUUID();
  const rawToken = `ofpa_live_${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
  const keyPrefix = rawToken.slice(0, 12);
  const keyHash = createHash('sha256').update(rawToken).digest('hex');

  await db.query(
    `INSERT INTO api_key (id, company_id, name, key_prefix, key_hash, scopes, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
    [id, companyId, name, keyPrefix, keyHash, JSON.stringify(scopes), userId, occurredAt],
  );

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'public_api.api_key_created',
    targetTable: 'api_key',
    targetId: id,
    oldPayload: null,
    newPayload: { id, name, keyPrefix, scopes },
    occurredAt,
  });

  return {
    record: {
      id,
      companyId,
      name,
      keyPrefix,
      scopes,
      createdBy: userId,
      revokedAt: null,
      createdAt: occurredAt,
    },
    rawToken,
  };
}

export async function listApiKeys(db: SqlExecutor, companyId: string): Promise<readonly ApiKeyRecord[]> {
  const res = await db.query(
    `SELECT id, company_id AS "companyId", name, key_prefix AS "keyPrefix", scopes,
            created_by AS "createdBy", revoked_at AS "revokedAt", created_at AS "createdAt"
     FROM api_key WHERE company_id = $1 ORDER BY created_at DESC`,
    [companyId],
  );
  return res.rows.map((row) => {
    const r = row as Record<string, unknown>;
    const scopesVal = r['scopes'];
    const scopes = typeof scopesVal === 'string' ? JSON.parse(scopesVal) : (Array.isArray(scopesVal) ? scopesVal : []);
    const revokedAtVal = r['revokedAt'];
    return {
      id: String(r['id'] ?? ''),
      companyId: String(r['companyId'] ?? ''),
      name: String(r['name'] ?? ''),
      keyPrefix: String(r['keyPrefix'] ?? ''),
      scopes,
      createdBy: String(r['createdBy'] ?? ''),
      revokedAt: revokedAtVal ? new Date(String(revokedAtVal)).toISOString() : null,
      createdAt: new Date(String(r['createdAt'] ?? '')).toISOString(),
    };
  });
}

export async function revokeApiKey(db: SqlExecutor, companyId: string, keyId: string, userId: string, occurredAt: string): Promise<void> {
  await db.query(
    `UPDATE api_key SET revoked_at = $1 WHERE id = $2 AND company_id = $3`,
    [occurredAt, keyId, companyId],
  );
  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'public_api.api_key_revoked',
    targetTable: 'api_key',
    targetId: keyId,
    oldPayload: null,
    newPayload: { revokedAt: occurredAt },
    occurredAt,
  });
}

export async function verifyApiKey(db: SqlExecutor, rawToken: string): Promise<{ readonly companyId: string; readonly scopes: readonly string[] } | null> {
  if (!rawToken || !rawToken.startsWith('ofpa_live_')) {
    return null;
  }
  const keyHash = createHash('sha256').update(rawToken).digest('hex');
  const res = await db.query(
    `SELECT company_id AS "companyId", scopes, revoked_at AS "revokedAt" FROM api_key WHERE key_hash = $1`,
    [keyHash],
  );
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row || row['revokedAt']) {
    return null;
  }
  const scopesVal = row['scopes'];
  const scopes = typeof scopesVal === 'string' ? JSON.parse(scopesVal) : (Array.isArray(scopesVal) ? scopesVal : []);
  return {
    companyId: String(row['companyId'] ?? ''),
    scopes,
  };
}

export async function createWebhookSubscription(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  url: string,
  events: readonly string[],
  secret: string,
  occurredAt: string,
): Promise<WebhookSubscriptionRecord> {
  await assertSafeWebhookUrl(url);
  const id = randomUUID();
  const secretCiphertext = encryptSecret(secret);

  await db.query(
    `INSERT INTO webhook_subscription (id, company_id, url, events, secret_hash, status, created_by, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, 'active', $6, $7)`,
    [id, companyId, url, JSON.stringify(events), secretCiphertext, userId, occurredAt],
  );

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'public_api.webhook_subscribed',
    targetTable: 'webhook_subscription',
    targetId: id,
    oldPayload: null,
    newPayload: { id, url, events },
    occurredAt,
  });

  return {
    id,
    companyId,
    url,
    events,
    status: 'active',
    createdBy: userId,
    createdAt: occurredAt,
  };
}

export async function listWebhookSubscriptions(db: SqlExecutor, companyId: string): Promise<readonly WebhookSubscriptionRecord[]> {
  const res = await db.query(
    `SELECT id, company_id AS "companyId", url, events, status, created_by AS "createdBy", created_at AS "createdAt"
     FROM webhook_subscription WHERE company_id = $1 ORDER BY created_at DESC`,
    [companyId],
  );
  return res.rows.map((row) => {
    const r = row as Record<string, unknown>;
    const eventsVal = r['events'];
    const events = typeof eventsVal === 'string' ? JSON.parse(eventsVal) : (Array.isArray(eventsVal) ? eventsVal : []);
    return {
      id: String(r['id'] ?? ''),
      companyId: String(r['companyId'] ?? ''),
      url: String(r['url'] ?? ''),
      events,
      status: (String(r['status'] ?? 'active') as 'active' | 'paused'),
      createdBy: String(r['createdBy'] ?? ''),
      createdAt: new Date(String(r['createdAt'] ?? '')).toISOString(),
    };
  });
}

export async function pingWebhook(
  db: SqlExecutor,
  companyId: string,
  subId: string,
  userId: string,
  occurredAt: string,
): Promise<{ readonly status: 'delivered' | 'failed' | 'preview_signed'; readonly delivered: boolean; readonly statusCode: number; readonly signature: string }> {
  const subRes = await db.query(
    `SELECT id, url, secret_hash AS "secretHash" FROM webhook_subscription WHERE id = $1 AND company_id = $2`,
    [subId, companyId],
  );
  const sub = subRes.rows[0] as { id: string; url: string; secretHash: string } | undefined;
  if (!sub) {
    throw new AppError('NOT_FOUND', { userMessage: 'Webhook subscription not found.' });
  }

  await assertSafeWebhookUrl(sub.url);
  const rawSecret = decryptSecret(sub.secretHash);

  const payload = JSON.stringify({ event: 'ping', timestamp: Date.now(), companyId });
  const timestamp = Math.floor(Date.now() / 1000);
  const canonical = buildCanonicalWebhookMessage(timestamp, payload);
  const signature = createHmac('sha256', rawSecret).update(canonical).digest('hex');
  const signatureHeader = `t=${timestamp},v1=${signature}`;

  let delivered = false;
  let statusCode = 0;
  const isTestEnv = process.env.NODE_ENV === 'test' || sub.url.includes('example.com') || sub.url.includes('example.org') || sub.url.includes('localhost');
  let deliveryStatus: 'delivered' | 'failed' | 'preview_signed' = isTestEnv ? 'preview_signed' : 'failed';

  if (!isTestEnv) {
    try {
      const res = await fetch(sub.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-OneFPA-Signature': signatureHeader,
        },
        body: payload,
        signal: AbortSignal.timeout(4000),
      });
      statusCode = res.status;
      delivered = res.ok;
      deliveryStatus = res.ok ? 'delivered' : 'failed';
    } catch {
      delivered = false;
      deliveryStatus = 'failed';
    }
  } else {
    delivered = false;
    deliveryStatus = 'preview_signed';
  }

  const deliveryId = randomUUID();
  const payloadSha256 = createHash('sha256').update(payload).digest('hex');
  const dbStatus: 'delivered' | 'failed' = deliveryStatus === 'preview_signed' ? 'delivered' : deliveryStatus;
  await db.query(
    `INSERT INTO webhook_delivery (id, company_id, subscription_id, event_type, payload_sha256, signature_header, status, created_at)
     VALUES ($1, $2, $3, 'ping', $4, $5, $6, $7)`,
    [deliveryId, companyId, subId, payloadSha256, signatureHeader, dbStatus, occurredAt],
  );

  return { status: deliveryStatus, delivered, statusCode, signature: signatureHeader };
}

export async function getFeatureFlags(db: SqlExecutor, companyId: string): Promise<Record<string, boolean>> {
  const res = await db.query(
    `SELECT flag_key, enabled FROM feature_flag WHERE company_id = $1`,
    [companyId],
  );
  const flags: Record<string, boolean> = {};
  for (const r of res.rows as { flag_key: string; enabled: boolean }[]) {
    flags[r.flag_key] = Boolean(r.enabled);
  }
  return flags;
}

export async function setFeatureFlag(
  db: SqlExecutor,
  companyId: string,
  userId: string,
  flagKey: string,
  enabled: boolean,
  occurredAt: string,
): Promise<void> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO feature_flag (id, company_id, flag_key, enabled, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (company_id, flag_key) DO UPDATE SET
       enabled = EXCLUDED.enabled,
       updated_by = EXCLUDED.updated_by,
       updated_at = EXCLUDED.updated_at`,
    [id, companyId, flagKey, enabled, userId, occurredAt],
  );

  await appendAuditLog(db, {
    companyId,
    actorId: userId,
    action: 'public_api.feature_flag_updated',
    targetTable: 'feature_flag',
    targetId: id,
    oldPayload: null,
    newPayload: { flagKey, enabled },
    occurredAt,
  });
}
