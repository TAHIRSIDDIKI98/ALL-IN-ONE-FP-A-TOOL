import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it } from 'vitest';
import { AppError } from '../../shared/errors.js';
import {
  createSandboxTokenVerifier,
  createRotatingTokenVerifier,
  createSessionMiddleware,
  issueSandboxToken,
  requireSession,
  resolveTokenVerifier,
  type SessionRequest,
  type VerifiedIdentity,
  verifyDesktopLoopbackRequest,
  DESKTOP_LOCAL_IDENTITY,
  assertFirebaseEmailVerified,
  checkDesktopLoopbackChannel,
} from './session.js';

import * as fs from 'node:fs';
import * as path from 'node:path';

const desktopOracle = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'fixtures/oracles/desktop/desktop_parity_oracle.json'), 'utf8'),
);

const SECRET = 'sandbox-secret-that-is-long-enough-0001';
const OTHER_SECRET = 'another-sandbox-secret-long-enough-002';
const IDENTITY: VerifiedIdentity = {
  firebaseUid: 'sandbox:owner@onefpa.test',
  email: 'owner@onefpa.test',
  displayName: 'Owner',
};

async function expectTokenInvalid(token: string, verifier = createSandboxTokenVerifier({ secret: SECRET })) {
  let caught: unknown = null;
  try {
    await verifier.verify(token);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe('TOKEN_INVALID');
  expect((caught as AppError).httpStatus).toBe(401);
  return caught as AppError;
}

describe('WI-0013 session verification boundary (SEC1, §3.5)', () => {
  it('issues a signed token that verifies back to the exact identity', async () => {
    const token = issueSandboxToken({ identity: IDENTITY, secret: SECRET, ttlMs: 60_000 });
    expect(token.startsWith('sbx1.')).toBe(true);
    const verified = await createSandboxTokenVerifier({ secret: SECRET }).verify(token);
    expect(verified).toEqual({ ...IDENTITY, emailVerified: true });
  });

  it('rejects a forged signature, a foreign secret, and a tampered payload', async () => {
    const token = issueSandboxToken({ identity: IDENTITY, secret: SECRET, ttlMs: 60_000 });
    const [prefix, payload, signature] = token.split('.');
    expect(prefix).toBe('sbx1');

    const forged = `${prefix}.${payload}.${'0'.repeat((signature ?? '').length)}`;
    await expectTokenInvalid(forged);

    await expectTokenInvalid(token, createSandboxTokenVerifier({ secret: OTHER_SECRET }));

    const decoded = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')) as {
      uid: string;
      email: string;
      name: string;
      exp: number;
    };
    const escalated = Buffer.from(
      JSON.stringify({ ...decoded, uid: 'sandbox:attacker@onefpa.test' }),
      'utf8',
    ).toString('base64url');
    await expectTokenInvalid(`sbx1.${escalated}.${signature}`);
  });

  it('rejects an expired token with reason EXPIRED and accepts it just before expiry', async () => {
    const issuedAt = Date.parse('2026-11-25T10:00:00.000Z');
    const token = issueSandboxToken({
      identity: IDENTITY,
      secret: SECRET,
      ttlMs: 60_000,
      nowMs: issuedAt,
    });

    const before = createSandboxTokenVerifier({
      secret: SECRET,
      nowMs: () => issuedAt + 59_000,
    });
    await expect(before.verify(token)).resolves.toEqual({ ...IDENTITY, emailVerified: true });

    const after = createSandboxTokenVerifier({
      secret: SECRET,
      nowMs: () => issuedAt + 60_000,
    });
    const error = await expectTokenInvalid(token, after);
    expect(error.details['reason']).toBe('EXPIRED');
  });

  it('rejects malformed, empty, oversized, and structurally invalid tokens without leaking detail', async () => {
    const verifier = createSandboxTokenVerifier({ secret: SECRET });
    const errors = [
      await expectTokenInvalid('', verifier),
      await expectTokenInvalid('not-a-token', verifier),
      await expectTokenInvalid('sbx1.only-two-parts', verifier),
      await expectTokenInvalid('wrong.abc.def', verifier),
      await expectTokenInvalid('x'.repeat(5000), verifier),
    ];
    expect(errors).toHaveLength(5);
    expect(errors.every((e) => e.code === 'TOKEN_INVALID' && e.httpStatus === 401)).toBe(true);
    expect(errors.every((e) => !e.message.includes('secret'))).toBe(true);
  });

  it('rejects a correctly signed token whose payload is not a valid identity document', async () => {
    const { createHmac } = await import('node:crypto');
    const sign = (payloadB64: string) =>
      createHmac('sha256', SECRET).update(`sbx1.${payloadB64}`).digest('hex');

    const notJson = Buffer.from('this-is-not-json', 'utf8').toString('base64url');
    const wrongTypes = Buffer.from(
      JSON.stringify({ uid: 'u', email: 'e', name: 'n', exp: 'soon' }),
      'utf8',
    ).toString('base64url');
    const missingEmail = Buffer.from(
      JSON.stringify({ uid: 'u', name: 'n', exp: 9_999_999_999 }),
      'utf8',
    ).toString('base64url');

    const errors = [
      await expectTokenInvalid(`sbx1.${notJson}.${sign(notJson)}`),
      await expectTokenInvalid(`sbx1.${wrongTypes}.${sign(wrongTypes)}`),
      await expectTokenInvalid(`sbx1.${missingEmail}.${sign(missingEmail)}`),
    ];
    expect(errors.map((e) => e.code)).toEqual(['TOKEN_INVALID', 'TOKEN_INVALID', 'TOKEN_INVALID']);
  });

  it('refuses to issue a token with a short secret (no weak signatures)', () => {
    expect(() => issueSandboxToken({ identity: IDENTITY, secret: 'short', ttlMs: 1000 })).toThrow(AppError);
  });

  it('resolves the verifier environment fail-closed: production without Firebase credentials refuses to start', async () => {
    await expect(resolveTokenVerifier({ NODE_ENV: 'production' })).rejects.toThrow('SESSION_VERIFIER_MISSING');

    const sandbox = await resolveTokenVerifier({ NODE_ENV: 'development' });
    expect(sandbox.verifier.kind).toBe('sandbox-hmac');
    expect(sandbox.sandboxSecret).not.toBeNull();
    expect(sandbox.note).toBe('sandbox-hmac-ephemeral-secret');

    const configured = await resolveTokenVerifier({
      NODE_ENV: 'test',
      SANDBOX_AUTH_SECRET: SECRET,
    });
    expect(configured.sandboxSecret).toBe(SECRET);
    expect(configured.note).toBe('sandbox-hmac-configured-secret');
  });

  it('WI-0068B key rotation rehearsal', async () => {
    const key1 = { kid: 'kid-1', secret: 'secret-key-one-long-enough-001', active: true };
    const verifier1 = createRotatingTokenVerifier([key1]);
    const token1 = verifier1.issueToken(IDENTITY, 60_000);
    await expect(verifier1.verify(token1)).resolves.toEqual({ ...IDENTITY, emailVerified: true });

    // Overlap phase: add kid-2 as active, key1 as inactive (overlap window)
    const key1Overlap = { ...key1, active: false };
    const key2 = { kid: 'kid-2', secret: 'secret-key-two-long-enough-002', active: true };
    const verifierOverlap = createRotatingTokenVerifier([key1Overlap, key2]);

    const token2 = verifierOverlap.issueToken(IDENTITY, 60_000);
    await expect(verifierOverlap.verify(token1)).resolves.toEqual({ ...IDENTITY, emailVerified: true });
    await expect(verifierOverlap.verify(token2)).resolves.toEqual({ ...IDENTITY, emailVerified: true });

    // Retirement phase: retire kid-1 entirely
    const verifierRetired = createRotatingTokenVerifier([key2]);
    await expect(verifierRetired.verify(token2)).resolves.toEqual({ ...IDENTITY, emailVerified: true });
    await expectTokenInvalid(token1, verifierRetired);
  });
});

describe('WI-0013 session middleware (401 paths + identity attachment)', () => {
  function runMiddleware(
    verifier = createSandboxTokenVerifier({ secret: SECRET }),
    header?: string,
  ): Promise<{ readonly req: Request; readonly nextError: unknown }> {
    const middleware = createSessionMiddleware(verifier);
    const req = { header: (name: string) => (name.toLowerCase() === 'authorization' ? header : undefined) };
    const res = {};
    return new Promise((resolve) => {
      const next: NextFunction = (err?: unknown) => {
        resolve({ req: req as unknown as Request, nextError: err ?? null });
      };
      middleware(req as unknown as Request, res as unknown as Response, next);
    });
  }

  it('rejects a missing or malformed Authorization header with SESSION_REQUIRED', async () => {
    const missing = await runMiddleware();
    expect((missing.nextError as AppError).code).toBe('SESSION_REQUIRED');

    const malformed = await runMiddleware(undefined, 'Token abc');
    expect((malformed.nextError as AppError).code).toBe('SESSION_REQUIRED');

    const emptyBearer = await runMiddleware(undefined, 'Bearer    ');
    expect((emptyBearer.nextError as AppError).code).toBe('SESSION_REQUIRED');
  });

  it('attaches the verified identity to the request on success', async () => {
    const token = issueSandboxToken({ identity: IDENTITY, secret: SECRET, ttlMs: 60_000 });
    const result = await runMiddleware(undefined, `Bearer ${token}`);
    expect(result.nextError).toBeNull();
    expect((result.req as SessionRequest).session).toEqual({ ...IDENTITY, emailVerified: true });
    expect(requireSession(result.req)).toEqual({ ...IDENTITY, emailVerified: true });
  });

  it('forwards TOKEN_INVALID for a forged bearer token and attaches no identity', async () => {
    const result = await runMiddleware(undefined, 'Bearer sbx1.abc.def');
    expect((result.nextError as AppError).code).toBe('TOKEN_INVALID');
    expect((result.req as SessionRequest).session).toBeUndefined();
  });

  it('forwards TOKEN_INVALID when the verifier itself rejects with a non-AppError', async () => {
    const throwingVerifier = {
      kind: 'sandbox-hmac' as const,
      verify: () => Promise.reject(new Error('driver exploded with internal detail')),
    };
    const result = await runMiddleware(throwingVerifier, 'Bearer some-token');
    expect((result.nextError as AppError).code).toBe('TOKEN_INVALID');
    expect((result.nextError as AppError).message).not.toContain('driver exploded');
    expect((result.req as SessionRequest).session).toBeUndefined();
  });

  it('throws SESSION_REQUIRED from requireSession when no identity is attached', () => {
    expect(() => requireSession({ header: () => undefined } as unknown as Request)).toThrow(AppError);
  });
});

describe('WI-0095A desktop loopback auth (DESK1, SEC1–SEC2)', () => {
  const oracle = desktopOracle as {
    loopbackAuthNegativeCases: readonly {
      id: string;
      host: string;
      tokenProvided: boolean;
      tokenValid?: boolean;
      expectedStatus: number;
      expectedCode: string;
    }[];
  };
  const TOKEN = 'a'.repeat(64);

  it('ties every oracle loopback case to its exact status and code', () => {
    for (const oracleCase of oracle.loopbackAuthNegativeCases) {
      const provided = oracleCase.tokenProvided
        ? oracleCase.tokenValid === false
          ? 'b'.repeat(64)
          : TOKEN
        : null;
      const result = verifyDesktopLoopbackRequest({
        desktopMode: true,
        expectedToken: TOKEN,
        providedToken: provided,
        hostHeader: oracleCase.host,
        remoteAddress: oracleCase.host === '192.168.1.50' ? '192.168.1.50' : '127.0.0.1',
      });
      expect(result, oracleCase.id).not.toBeNull();
      const actual = result as Exclude<typeof result, null>;
      if (actual.ok) {
        expect(oracleCase.expectedStatus, oracleCase.id).toBe(200);
        expect(oracleCase.expectedCode, oracleCase.id).toBe('OK');
        expect(actual.identity).toEqual(DESKTOP_LOCAL_IDENTITY);
      } else {
        expect(actual.status, oracleCase.id).toBe(oracleCase.expectedStatus);
        expect(actual.code, oracleCase.id).toBe(oracleCase.expectedCode);
      }
    }
  });

  it('is inert outside desktop mode and rejects a same-length forged token', () => {
    expect(
      verifyDesktopLoopbackRequest({
        desktopMode: false,
        expectedToken: TOKEN,
        providedToken: TOKEN,
        hostHeader: '127.0.0.1',
        remoteAddress: '127.0.0.1',
      }),
    ).toBeNull();

    const forged = verifyDesktopLoopbackRequest({
      desktopMode: true,
      expectedToken: TOKEN,
      providedToken: 'a'.repeat(63) + 'b',
      hostHeader: 'localhost:41234',
      remoteAddress: '::1',
    });
    expect(forged).not.toBeNull();
    expect((forged as { ok: false; status: number }).status).toBe(401);

    // An absent or blank peer address fails closed: the Host header alone is client-controlled.
    for (const remoteAddress of [null, '', '   ']) {
      const noAddr = verifyDesktopLoopbackRequest({
        desktopMode: true,
        expectedToken: TOKEN,
        providedToken: TOKEN,
        hostHeader: '[::1]:3000',
        remoteAddress,
      });
      expect(noAddr).toEqual({ ok: false, status: 403, code: 'DESKTOP_LOOPBACK_ONLY' });
      expect(
        checkDesktopLoopbackChannel({ desktopMode: true, hostHeader: '[::1]:3000', remoteAddress }),
      ).toEqual({ ok: false, status: 403, code: 'DESKTOP_LOOPBACK_ONLY' });
    }

    // A loopback peer address still passes the channel check.
    expect(
      checkDesktopLoopbackChannel({ desktopMode: true, hostHeader: 'localhost:3000', remoteAddress: '::1' }),
    ).toBeNull();
  });

  it('resolves a desktop-token-only verifier for a packaged install and keeps web production fail-closed', async () => {
    const desktop = await resolveTokenVerifier({ NODE_ENV: 'production' }, { desktopMode: true });
    expect(desktop.verifier.kind).toBe('desktop-token-only');
    expect(desktop.sandboxSecret).toBeNull();
    expect(desktop.note).toBe('desktop-token-only');
    await expect(desktop.verifier.verify('sbx1.payload.signature')).rejects.toMatchObject({
      code: 'TOKEN_INVALID',
    });

    await expect(resolveTokenVerifier({ NODE_ENV: 'production' })).rejects.toThrow('SESSION_VERIFIER_MISSING');
    await expect(resolveTokenVerifier({ NODE_ENV: 'production' }, { desktopMode: false })).rejects.toThrow(
      'SESSION_VERIFIER_MISSING',
    );

    const sandbox = await resolveTokenVerifier({ NODE_ENV: 'development', SANDBOX_AUTH_SECRET: 'x'.repeat(32) });
    expect(sandbox.verifier.kind).toBe('sandbox-hmac');
  });
});

describe('F-37 Firebase email verification rule', () => {
  it('accepts only tokens whose email claim is verified', () => {
    expect(() => assertFirebaseEmailVerified({ email_verified: true })).not.toThrow();
    expect(() => assertFirebaseEmailVerified({ email_verified: false })).toThrow(AppError);
    expect(() => assertFirebaseEmailVerified({})).toThrow(AppError);
    try {
      assertFirebaseEmailVerified({ email_verified: false });
      expect.unreachable('unverified email must be rejected');
    } catch (error) {
      const appError = error as AppError;
      expect(appError.code).toBe('TOKEN_INVALID');
      expect(appError.details).toEqual({ reason: 'EMAIL_NOT_VERIFIED' });
    }
  });

  it('marks sandbox and desktop identities as email-verified', async () => {
    const verifier = createSandboxTokenVerifier({ secret: 'email-verified-secret-0123456789' });
    const token = issueSandboxToken({
      identity: { firebaseUid: 'sandbox:a@b.test', email: 'a@b.test', displayName: 'A B' },
      secret: 'email-verified-secret-0123456789',
      ttlMs: 60_000,
    });
    expect((await verifier.verify(token)).emailVerified).toBe(true);
    expect(DESKTOP_LOCAL_IDENTITY.emailVerified).toBe(true);
  });
});
