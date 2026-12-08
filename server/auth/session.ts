import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError } from '../../shared/errors.js';

/**
 * Session authentication boundary (MASTER_PROMPT §3.5, §10.2 SEC1–SEC4).
 *
 * Two verifiers, one contract:
 *  - `firebase`      — the locked production verifier: Firebase ID tokens via firebase-admin.
 *  - `sandbox-hmac`  — a real HMAC-SHA256 token verifier used only when no Firebase credentials
 *                      exist and the process is NOT production. It exists so the whole spine is
 *                      provable in-sandbox with zero external credentials (§3.1, §1.4-4); it is
 *                      never constructed in production and it is not a stub: tokens carry an
 *                      expiry and a signature that is checked in constant time.
 *
 * No client-supplied identity is trusted: `firebaseUid` derives exclusively from a verified
 * token, never from a request body or header (§3.5, §10.2).
 */

export interface VerifiedIdentity {
  readonly firebaseUid: string;
  readonly email: string;
  readonly displayName: string;
  /**
   * Whether the identity provider has verified ownership of `email` (`F-37`). The Firebase
   * verifier refuses tokens without it; the sandbox and desktop issuers assert it because they
   * are the identity authority for their own non-production realm.
   */
  readonly emailVerified?: boolean;
}

export type VerifierKind = 'firebase' | 'sandbox-hmac' | 'desktop-token-only';

export interface TokenVerifier {
  readonly kind: VerifierKind;
  verify(idToken: string): Promise<VerifiedIdentity>;
}

export const SANDBOX_TOKEN_PREFIX = 'sbx1';

/** Reject pathological inputs before any crypto work. */
const MAX_TOKEN_LENGTH = 4096;

interface SandboxTokenPayload {
  readonly uid: string;
  readonly email: string;
  readonly name: string;
  readonly exp: number;
}

function signSandboxPayload(secret: string, prefix: string, payloadB64: string): string {
  return createHmac('sha256', secret).update(`${prefix}.${payloadB64}`).digest('hex');
}

/**
 * Issues a signed sandbox token. `ttlMs` is explicit — there is no implicit eternal session.
 */
export function issueSandboxToken(params: {
  readonly identity: VerifiedIdentity;
  readonly secret: string;
  readonly ttlMs: number;
  readonly nowMs?: number;
}): string {
  if (params.secret.length < 16) {
    throw new AppError('INTERNAL_ERROR', {
      userMessage: 'The sandbox session secret must be at least 16 characters.',
    });
  }
  const now = params.nowMs ?? Date.now();
  const payload: SandboxTokenPayload = {
    uid: params.identity.firebaseUid,
    email: params.identity.email,
    name: params.identity.displayName,
    exp: Math.floor((now + params.ttlMs) / 1000),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = signSandboxPayload(params.secret, SANDBOX_TOKEN_PREFIX, payloadB64);
  return `${SANDBOX_TOKEN_PREFIX}.${payloadB64}.${signature}`;
}

function decodeSandboxPayload(payloadB64: string): SandboxTokenPayload | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof decoded !== 'object' || decoded === null) return null;
  const candidate = decoded as { readonly uid?: unknown; readonly email?: unknown; readonly name?: unknown; readonly exp?: unknown };
  if (typeof candidate.uid !== 'string' || candidate.uid.length === 0) return null;
  if (typeof candidate.email !== 'string' || candidate.email.length === 0) return null;
  if (typeof candidate.name !== 'string') return null;
  if (typeof candidate.exp !== 'number' || !Number.isFinite(candidate.exp)) return null;
  return { uid: candidate.uid, email: candidate.email, name: candidate.name, exp: candidate.exp };
}

export function createSandboxTokenVerifier(params: {
  readonly secret: string;
  readonly nowMs?: () => number;
}): TokenVerifier {
  const clock = params.nowMs ?? (() => Date.now());
  return {
    kind: 'sandbox-hmac',
    async verify(idToken: string): Promise<VerifiedIdentity> {
      if (idToken.length === 0 || idToken.length > MAX_TOKEN_LENGTH) {
        throw new AppError('TOKEN_INVALID');
      }
      const parts = idToken.split('.');
      if (parts.length !== 3 || parts[0] !== SANDBOX_TOKEN_PREFIX) {
        throw new AppError('TOKEN_INVALID', { userMessage: 'The session token is malformed.' });
      }
      const [, payloadB64 = '', signature = ''] = parts;

      const expected = signSandboxPayload(params.secret, SANDBOX_TOKEN_PREFIX, payloadB64);
      const expectedBuf = Buffer.from(expected, 'hex');
      const actualBuf = Buffer.from(signature, 'hex');
      if (
        expectedBuf.length !== actualBuf.length ||
        !timingSafeEqual(expectedBuf, actualBuf)
      ) {
        throw new AppError('TOKEN_INVALID', { userMessage: 'The session token signature is invalid.' });
      }

      const payload = decodeSandboxPayload(payloadB64);
      if (payload === null) {
        throw new AppError('TOKEN_INVALID', { userMessage: 'The session token payload is invalid.' });
      }
      if (payload.exp * 1000 <= clock()) {
        throw new AppError('TOKEN_INVALID', {
          userMessage: 'The session token has expired.',
          details: { reason: 'EXPIRED' },
        });
      }

      return {
        firebaseUid: payload.uid,
        email: payload.email,
        displayName: payload.name.length > 0 ? payload.name : payload.email,
        emailVerified: true,
      };
    },
  };
}

export interface FirebaseSessionConfig {
  readonly projectId: string;
  readonly clientEmail: string;
  readonly privateKey: string;
}

/**
 * `F-37`: a Firebase ID token is only accepted when the provider has verified the email claim.
 * Pure so the rule is unit-testable without Firebase credentials.
 */
export function assertFirebaseEmailVerified(decoded: { readonly email_verified?: boolean }): void {
  if (decoded.email_verified !== true) {
    throw new AppError('TOKEN_INVALID', {
      userMessage: 'Your account email is not verified. Verify it with your identity provider and sign in again.',
      details: { reason: 'EMAIL_NOT_VERIFIED' },
    });
  }
}

/**
 * Production verifier. Cannot execute in this sandbox (no Firebase credentials), so it is
 * recorded as EXISTS_UNVERIFIED in TASKBOARD and exercised by CI once secrets exist (§8.5).
 */
export async function createFirebaseTokenVerifier(config: FirebaseSessionConfig): Promise<TokenVerifier> {
  const { cert, getApps, initializeApp } = await import('firebase-admin/app');
  const { getAuth } = await import('firebase-admin/auth');

  const existing = getApps();
  const app =
    existing.length > 0
      ? existing[0]!
      : initializeApp({
          credential: cert({
            projectId: config.projectId,
            clientEmail: config.clientEmail,
            privateKey: config.privateKey.replace(/\\n/g, '\n'),
          }),
        });
  const auth = getAuth(app);

  return {
    kind: 'firebase',
    async verify(idToken: string): Promise<VerifiedIdentity> {
      try {
        const decoded = await auth.verifyIdToken(idToken, true);
        assertFirebaseEmailVerified(decoded);
        const email = decoded.email ?? '';
        return {
          firebaseUid: decoded.uid,
          email: email.length > 0 ? email : `${decoded.uid}@firebase.invalid`,
          displayName: decoded.name ?? (email.length > 0 ? email : 'Signed-in user'),
          emailVerified: true,
        };
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError('TOKEN_INVALID', {
          userMessage: 'Firebase rejected the session token (expired, revoked, or forged).',
          details: { reason: error instanceof Error ? error.name : 'UNKNOWN' },
        });
      }
    },
  };
}

export interface SessionEnvironment {
  readonly NODE_ENV?: string | undefined;
  readonly FIREBASE_PROJECT_ID?: string | undefined;
  readonly FIREBASE_CLIENT_EMAIL?: string | undefined;
  readonly FIREBASE_PRIVATE_KEY?: string | undefined;
  readonly SANDBOX_AUTH_SECRET?: string | undefined;
}

export interface ResolvedVerifier {
  readonly verifier: TokenVerifier;
  readonly sandboxSecret: string | null;
  readonly note: string;
}

/**
 * Environment resolution — fails closed. A production process without Firebase credentials
 * gets NO verifier at all rather than a permissive fallback (§10.2, never trust the client).
 */
/**
 * Verifier for a packaged desktop install that has no Firebase identity (`WI-0098B`).
 *
 * The per-launch desktop token is the only credential such an install has, and it is exchanged by
 * `createDesktopTokenMiddleware` before bearer auth runs. This verifier therefore refuses every
 * bearer token instead of failing the boot: an offline install must start, and it must never accept
 * a bearer identity it cannot verify.
 */
export function createDesktopTokenOnlyVerifier(): TokenVerifier {
  return {
    kind: 'desktop-token-only',
    verify: async () => {
      throw new AppError('TOKEN_INVALID', {
        userMessage: 'This desktop install accepts only the per-launch desktop token.',
      });
    },
  };
}

export async function resolveTokenVerifier(
  env: SessionEnvironment,
  options: { readonly desktopMode?: boolean } = {},
): Promise<ResolvedVerifier> {
  const { FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY } = env;
  if (FIREBASE_PROJECT_ID && FIREBASE_CLIENT_EMAIL && FIREBASE_PRIVATE_KEY) {
    const verifier = await createFirebaseTokenVerifier({
      projectId: FIREBASE_PROJECT_ID,
      clientEmail: FIREBASE_CLIENT_EMAIL,
      privateKey: FIREBASE_PRIVATE_KEY,
    });
    return { verifier, sandboxSecret: null, note: 'firebase-id-token' };
  }

  if (options.desktopMode === true) {
    // A packaged desktop build is offline by design: the desktop token is the credential, so the
    // absence of Firebase credentials is expected even under NODE_ENV=production.
    return { verifier: createDesktopTokenOnlyVerifier(), sandboxSecret: null, note: 'desktop-token-only' };
  }

  if (env.NODE_ENV === 'production') {
    throw new Error(
      'SESSION_VERIFIER_MISSING: production requires FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY.',
    );
  }

  const secret = env.SANDBOX_AUTH_SECRET ?? randomBytes(32).toString('hex');
  const ephemeral = env.SANDBOX_AUTH_SECRET === undefined;
  return {
    verifier: createSandboxTokenVerifier({ secret }),
    sandboxSecret: secret,
    note: ephemeral ? 'sandbox-hmac-ephemeral-secret' : 'sandbox-hmac-configured-secret',
  };
}

export interface SessionRequest extends Request {
  session?: VerifiedIdentity;
}

export function requireSession(req: Request): VerifiedIdentity {
  const identity = (req as SessionRequest).session;
  if (identity === undefined) {
    throw new AppError('SESSION_REQUIRED');
  }
  return identity;
}

/**
 * Express middleware: `Authorization: Bearer <token>` → verified identity → `req.session`.
 * Missing header is SESSION_REQUIRED (401); any verification failure is TOKEN_INVALID (401).
 */
export function createSessionMiddleware(verifier: TokenVerifier): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const header = req.header('authorization');
    if (header === undefined || header.trim().length === 0) {
      next(new AppError('SESSION_REQUIRED'));
      return;
    }
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match === null || match[1] === undefined || match[1].trim().length === 0) {
      next(new AppError('SESSION_REQUIRED', { userMessage: 'The Authorization header is malformed.' }));
      return;
    }
    verifier
      .verify(match[1].trim())
      .then((identity) => {
        (req as SessionRequest).session = identity;
        next();
      })
      .catch((error: unknown) => {
        next(error instanceof AppError ? error : new AppError('TOKEN_INVALID'));
      });
  };
}

export interface KeyRingEntry {
  readonly kid: string;
  readonly secret: string;
  readonly active: boolean;
}

export interface RotatingTokenVerifier extends TokenVerifier {
  issueToken(identity: VerifiedIdentity, ttlMs: number, nowMs?: number): string;
}

export function createRotatingTokenVerifier(keys: ReadonlyArray<KeyRingEntry>): RotatingTokenVerifier {
  const keyMap = new Map<string, KeyRingEntry>(keys.map((k) => [k.kid, k]));
  const activeKey = keys.find((k) => k.active);
  if (!activeKey) {
    throw new Error('ROTATING_VERIFIER_NO_ACTIVE_KEY');
  }

  return {
    kind: 'sandbox-hmac',
    issueToken(identity: VerifiedIdentity, ttlMs: number, nowMs?: number): string {
      const now = nowMs ?? Date.now();
      const payload = {
        uid: identity.firebaseUid,
        email: identity.email,
        name: identity.displayName,
        exp: Math.floor((now + ttlMs) / 1000),
        kid: activeKey.kid,
      };
      const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
      const signature = signSandboxPayload(activeKey.secret, SANDBOX_TOKEN_PREFIX, payloadB64);
      return `${SANDBOX_TOKEN_PREFIX}.${payloadB64}.${signature}`;
    },
    async verify(idToken: string): Promise<VerifiedIdentity> {
      if (idToken.length === 0 || idToken.length > MAX_TOKEN_LENGTH) {
        throw new AppError('TOKEN_INVALID');
      }
      const parts = idToken.split('.');
      if (parts.length !== 3 || parts[0] !== SANDBOX_TOKEN_PREFIX) {
        throw new AppError('TOKEN_INVALID', { userMessage: 'The session token is malformed.' });
      }
      const [, payloadB64 = '', signature = ''] = parts;

      let kid: string | undefined;
      try {
        const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as { readonly kid?: unknown };
        if (typeof decoded.kid === 'string') {
          kid = decoded.kid;
        }
      } catch {
        throw new AppError('TOKEN_INVALID');
      }

      const keyEntry = kid ? keyMap.get(kid) : undefined;
      if (!keyEntry) {
        throw new AppError('TOKEN_INVALID', { userMessage: 'Token key ID (kid) not found or retired.' });
      }

      const expected = signSandboxPayload(keyEntry.secret, SANDBOX_TOKEN_PREFIX, payloadB64);
      const expectedBuf = Buffer.from(expected, 'hex');
      const actualBuf = Buffer.from(signature, 'hex');
      if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
        throw new AppError('TOKEN_INVALID', { userMessage: 'The session token signature is invalid.' });
      }

      const payload = decodeSandboxPayload(payloadB64);
      if (payload === null) {
        throw new AppError('TOKEN_INVALID', { userMessage: 'The session token payload is invalid.' });
      }
      if (payload.exp * 1000 <= Date.now()) {
        throw new AppError('TOKEN_INVALID', {
          userMessage: 'The session token has expired.',
          details: { reason: 'EXPIRED' },
        });
      }

      return {
        firebaseUid: payload.uid,
        email: payload.email,
        displayName: payload.name.length > 0 ? payload.name : payload.email,
        emailVerified: true,
      };
    },
  };
}

/**
 * Desktop loopback authentication (`WI-0095A`, `DESK1`, `SEC1`–`SEC2`, `RES1`).
 *
 * A packaged Windows desktop build runs the API on the operator's own machine. That shape is only
 * safe if two independent conditions hold on every request:
 *
 * 1. the request genuinely arrived over the loopback interface (host header *and* peer address), and
 * 2. it carries the per-launch desktop token, compared in constant time.
 *
 * Anything else is refused before a route handler runs — a remote caller cannot reach the desktop
 * API even if it guesses the port, and a same-machine process cannot act without the token.
 */
export type DesktopLoopbackResult =
  | { readonly ok: true; readonly identity: VerifiedIdentity }
  | { readonly ok: false; readonly status: 401 | 403; readonly code: 'DESKTOP_LOOPBACK_ONLY' | 'AUTH_UNAUTHENTICATED' };

export const DESKTOP_LOCAL_IDENTITY: VerifiedIdentity = {
  firebaseUid: 'desktop-local-owner',
  email: 'local@desktop.onefpa.internal',
  displayName: 'Desktop Local Owner',
  emailVerified: true,
};

const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
const LOOPBACK_ADDR_RE = /^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/i;

export interface DesktopLoopbackParams {
  readonly desktopMode: boolean;
  readonly expectedToken: string | null;
  readonly providedToken: string | null;
  readonly hostHeader: string | null;
  readonly remoteAddress: string | null;
}

export function verifyDesktopLoopbackRequest(params: DesktopLoopbackParams): DesktopLoopbackResult | null {
  if (!params.desktopMode) return null;

  const host = (params.hostHeader ?? '').trim();
  if (!LOOPBACK_HOST_RE.test(host)) {
    return { ok: false, status: 403, code: 'DESKTOP_LOOPBACK_ONLY' };
  }
  // An unknown peer address is refused: behind an intermediary that hides the socket address the
  // Host header alone is client-controlled, so the channel could not be proven (`F-04`).
  const addr = (params.remoteAddress ?? '').trim();
  if (addr.length === 0 || !LOOPBACK_ADDR_RE.test(addr)) {
    return { ok: false, status: 403, code: 'DESKTOP_LOOPBACK_ONLY' };
  }

  const expected = params.expectedToken ?? '';
  const provided = params.providedToken ?? '';
  if (expected.length === 0 || provided.length === 0) {
    return { ok: false, status: 401, code: 'AUTH_UNAUTHENTICATED' };
  }
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, status: 401, code: 'AUTH_UNAUTHENTICATED' };
  }

  return { ok: true, identity: DESKTOP_LOCAL_IDENTITY };
}

/**
 * Desktop token → session exchange (`WI-0097A`).
 *
 * The WebView2 host injects `X-OneFPA-Desktop-Token` on every loopback request. The desktop build
 * has no Firebase identity (it is an offline, single-operator install), so the shell must be able to
 * trade that shared secret for `req.session` exactly once per launch. That is what this middleware
 * does: the token IS the credential, and it resolves to `DESKTOP_LOCAL_IDENTITY`.
 *
 * Outside desktop mode this middleware is inert (`next()`), so the web build's Firebase path is
 * untouched.
 */
export function createDesktopTokenMiddleware(params: {
  readonly desktopMode: boolean;
  readonly expectedToken: string | null;
}): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!params.desktopMode || (req as SessionRequest).session !== undefined) {
      next();
      return;
    }
    const header = req.header('x-onefpa-desktop-token');
    if (header === undefined || header.trim().length === 0) {
      next();
      return;
    }
    const result = verifyDesktopLoopbackRequest({
      desktopMode: params.desktopMode,
      hostHeader: req.headers.host ?? null,
      remoteAddress: req.socket?.remoteAddress ?? null,
      expectedToken: params.expectedToken,
      providedToken: header.trim(),
    });
    if (result === null || !result.ok) {
      res.status(result?.status ?? 401).json({ error: { code: result?.code ?? 'AUTH_UNAUTHENTICATED' } });
      return;
    }
    (req as SessionRequest).session = result.identity;
    next();
  };
}

/**
 * Transport-only channel check for the desktop build (`WI-0095A`).
 *
 * Returns `null` unless desktop mode is active. Unlike `verifyDesktopLoopbackRequest` this does not
 * consume the token: the desktop shell proves the loopback channel on every request, and the token
 * itself is then exchanged for a session exactly once per launch.
 */
export function checkDesktopLoopbackChannel(params: {
  readonly desktopMode: boolean;
  readonly hostHeader: string | null;
  readonly remoteAddress: string | null;
}): { readonly ok: false; readonly status: 403; readonly code: 'DESKTOP_LOOPBACK_ONLY' } | null {
  if (!params.desktopMode) return null;
  const host = (params.hostHeader ?? '').trim();
  if (!LOOPBACK_HOST_RE.test(host)) {
    return { ok: false, status: 403, code: 'DESKTOP_LOOPBACK_ONLY' };
  }
  const addr = (params.remoteAddress ?? '').trim();
  if (addr.length === 0 || !LOOPBACK_ADDR_RE.test(addr)) {
    return { ok: false, status: 403, code: 'DESKTOP_LOOPBACK_ONLY' };
  }
  return null;
}
