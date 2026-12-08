import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSpineApp } from './app.js';
import { createSandboxTokenVerifier, issueSandboxToken, type VerifiedIdentity } from './auth/session.js';
import { verifyCompanyAuditLog } from './audit/index.js';
import { openSandboxDatabase, type DatabaseHandle } from './db/client.js';
import { applyMigrations } from './db/migrate.js';

/**
 * Member identity binding (`F-07`, `F-37`; `WI-0099A`).
 *
 * An owner invites a member by email. The invited row must not carry a synthetic identity that a
 * real sign-in can never match: it stays `pending:` until the first sign-in whose verified email
 * matches the invitation, and that claim is audited.
 */

const SECRET = 'identity-sandbox-secret-long-enough-0123456789';

let db: DatabaseHandle;
let server: Server;
let baseUrl = '';

const OWNER: VerifiedIdentity = {
  firebaseUid: 'firebase:owner-uid-0001',
  email: 'identity-owner@onefpa.test',
  displayName: 'Identity Owner',
};

function bearer(identity: VerifiedIdentity): Record<string, string> {
  return {
    authorization: `Bearer ${issueSandboxToken({ identity, secret: SECRET, ttlMs: 600_000 })}`,
    'content-type': 'application/json',
  };
}

async function listen(app: ReturnType<typeof createSpineApp>): Promise<{ server: Server; baseUrl: string }> {
  const started = app.listen(0, '127.0.0.1');
  await once(started, 'listening');
  const address = started.address() as AddressInfo;
  return { server: started, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function seedCompany(name: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/setup/company`, {
    method: 'POST',
    headers: bearer(OWNER),
    body: JSON.stringify({
      companyName: name,
      baseCurrency: 'USD',
      calendarKind: '12month',
      fiscalYear: 2026,
      entityCode: 'ID-HQ',
      entityName: `${name} HQ`,
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { companyId: string }).companyId;
}

async function inviteMember(companyId: string, email: string, role: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/companies/${companyId}/members`, {
    method: 'POST',
    headers: bearer(OWNER),
    body: JSON.stringify({ email, displayName: 'Invited Member', role }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { userId: string }).userId;
}

beforeAll(async () => {
  db = await openSandboxDatabase();
  await applyMigrations(db);
  const started = await listen(
    createSpineApp({ db, verifier: createSandboxTokenVerifier({ secret: SECRET }), sandboxSecret: SECRET }),
  );
  server = started.server;
  baseUrl = started.baseUrl;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('WI-0099A invited-member identity binding (F-07, F-37)', () => {
  it('creates invited members without a synthetic uid and binds them on the first verified sign-in', async () => {
    const companyId = await seedCompany('Identity Claim Co');
    const invitedEmail = 'Invited.Editor@onefpa.test';
    const memberId = await inviteMember(companyId, invitedEmail, 'editor');

    // 1. The invited row carries a placeholder uid, never a synthetic `sandbox:<email>` identity.
    const pending = await db.query<{ firebase_uid: string }>(`SELECT firebase_uid FROM app_user WHERE id = $1`, [
      memberId,
    ]);
    expect(pending.rows[0]?.firebase_uid.startsWith('pending:')).toBe(true);

    // 2. A real identity (uid unrelated to the email) resolves the membership through the claim.
    const member: VerifiedIdentity = {
      firebaseUid: 'firebase:member-uid-9001',
      email: invitedEmail,
      displayName: 'Invited Editor',
    };
    const workflow = await fetch(`${baseUrl}/api/companies/${companyId}/workflow`, { headers: bearer(member) });
    expect(workflow.status).toBe(200);

    const bound = await db.query<{ firebase_uid: string }>(`SELECT firebase_uid FROM app_user WHERE id = $1`, [
      memberId,
    ]);
    expect(bound.rows[0]?.firebase_uid).toBe('firebase:member-uid-9001');

    // 3. The claim is audited per company, with a uid hash only (no email in the audit payload).
    const audit = await db.query<{ action: string; new_payload: Record<string, unknown> }>(
      `SELECT action, new_payload FROM audit_log WHERE company_id = $1 AND action = 'member.identity_claimed'`,
      [companyId],
    );
    expect(audit.rows.length).toBe(1);
    expect(Object.keys(audit.rows[0]?.new_payload ?? {})).toEqual(['firebaseUidSha256']);
    expect((await verifyCompanyAuditLog(db, companyId)).valid).toBe(true);

    // 4. A second identity with the same email but a different uid cannot take the row over.
    const impostor: VerifiedIdentity = {
      firebaseUid: 'firebase:impostor-uid-9002',
      email: invitedEmail,
      displayName: 'Impostor',
    };
    const impostorRes = await fetch(`${baseUrl}/api/companies/${companyId}/workflow`, { headers: bearer(impostor) });
    expect(impostorRes.status).toBe(403);
    const stillBound = await db.query<{ firebase_uid: string }>(`SELECT firebase_uid FROM app_user WHERE id = $1`, [
      memberId,
    ]);
    expect(stillBound.rows[0]?.firebase_uid).toBe('firebase:member-uid-9001');
  });

  it('never claims an invitation for an email that no pending row matches', async () => {
    const companyId = await seedCompany('Identity Stranger Co');
    await inviteMember(companyId, 'invited.viewer@onefpa.test', 'viewer');

    const stranger: VerifiedIdentity = {
      firebaseUid: 'firebase:stranger-uid-9003',
      email: 'stranger@onefpa.test',
      displayName: 'Stranger',
    };
    const res = await fetch(`${baseUrl}/api/companies/${companyId}/workflow`, { headers: bearer(stranger) });
    expect(res.status).toBe(403);

    const workspace = await fetch(`${baseUrl}/api/session/workspace`, { headers: bearer(stranger) });
    expect(workspace.status).toBe(200);
    expect(((await workspace.json()) as { userId: string | null }).userId).toBeNull();
  });

  it('claims a legacy synthetic-uid invitation exactly once and exposes the workspace after the claim', async () => {
    const companyId = await seedCompany('Identity Legacy Co');
    const legacyEmail = 'legacy.member@onefpa.test';
    const memberId = await inviteMember(companyId, legacyEmail, 'viewer');
    // Model a row written by the pre-fix code path.
    await db.query(`UPDATE app_user SET firebase_uid = $2 WHERE id = $1`, [memberId, `sandbox:${legacyEmail}`]);

    const member: VerifiedIdentity = {
      firebaseUid: 'firebase:legacy-uid-9004',
      email: legacyEmail,
      displayName: 'Legacy Member',
    };
    const before = await fetch(`${baseUrl}/api/session/workspace`, { headers: bearer(member) });
    expect(before.status).toBe(200);
    const beforeBody = (await before.json()) as { userId: string | null; companies: readonly { id: string }[] };
    expect(beforeBody.userId).toBe(memberId);
    expect(beforeBody.companies.map((c) => c.id)).toContain(companyId);

    const workflow = await fetch(`${baseUrl}/api/companies/${companyId}/workflow`, { headers: bearer(member) });
    expect(workflow.status).toBe(200);
  });
});
