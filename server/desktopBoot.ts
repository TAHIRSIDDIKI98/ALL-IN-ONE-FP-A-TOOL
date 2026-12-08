import { createSpineApp } from './app.js';
import { resolveTokenVerifier } from './auth/session.js';
import type { DatabaseHandle } from './db/client.js';

/**
 * Boot contract of the packaged Windows desktop sidecar (`WI-0098B`, audit F-03/F-04).
 *
 * A packaged install is offline and single-operator: the per-launch desktop token is its only
 * credential, so it must start under `NODE_ENV=production` with no Firebase credentials. The host
 * process owns the token, refuses to start without one, and hands it to the app explicitly.
 */

export const DESKTOP_TOKEN_MIN_LENGTH = 32;

export interface DesktopLaunchConfig {
  /** A packaged build binds the loopback interface only, whatever `HOST` says. */
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly desktopToken: string;
}

export function resolveDesktopLaunch(env: Readonly<Record<string, string | undefined>>): DesktopLaunchConfig {
  const desktopToken = env['ONEFPA_DESKTOP_TOKEN']?.trim() ?? '';
  if (desktopToken.length < DESKTOP_TOKEN_MIN_LENGTH) {
    // Without the token every API call would be refused; fail at boot with the reason instead of
    // shipping a sidecar that can never authenticate its own shell.
    throw new Error(
      `DESKTOP_TOKEN_MISSING: ONEFPA_DESKTOP_MODE=1 requires ONEFPA_DESKTOP_TOKEN (>= ${String(DESKTOP_TOKEN_MIN_LENGTH)} characters).`,
    );
  }
  const rawPort = env['PORT']?.trim();
  const port = rawPort !== undefined && rawPort.length > 0 ? Number.parseInt(rawPort, 10) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('DESKTOP_PORT_INVALID: PORT must be an integer between 0 and 65535.');
  }
  return { host: '127.0.0.1', port, desktopToken };
}

export async function createDesktopSpine(
  env: Readonly<Record<string, string | undefined>>,
  db: DatabaseHandle,
): Promise<{ readonly spineApp: ReturnType<typeof createSpineApp>; readonly sessionNote: string }> {
  const { desktopToken } = resolveDesktopLaunch(env);
  const session = await resolveTokenVerifier(
    {
      NODE_ENV: env['NODE_ENV'],
      FIREBASE_PROJECT_ID: env['FIREBASE_PROJECT_ID'],
      FIREBASE_CLIENT_EMAIL: env['FIREBASE_CLIENT_EMAIL'],
      FIREBASE_PRIVATE_KEY: env['FIREBASE_PRIVATE_KEY'],
      SANDBOX_AUTH_SECRET: env['SANDBOX_AUTH_SECRET'],
    },
    { desktopMode: true },
  );
  const spineApp = createSpineApp({
    db,
    verifier: session.verifier,
    sandboxSecret: session.sandboxSecret,
    desktopMode: true,
    desktopToken,
  });
  return { spineApp, sessionNote: session.note };
}
