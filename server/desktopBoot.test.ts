import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopSpine, resolveDesktopLaunch } from './desktopBoot.js';
import { openSandboxDatabase } from './db/client.js';
import { applyMigrations } from './db/migrate.js';

const TOKEN = 'desktop-boot-token-with-more-than-32-chars';

describe('WI-0098B desktop boot contract (F-03/F-04)', () => {
  it('validates the per-launch token and pins the loopback interface', () => {
    expect(resolveDesktopLaunch({ ONEFPA_DESKTOP_TOKEN: TOKEN, PORT: '49152', HOST: '0.0.0.0' })).toEqual({
      host: '127.0.0.1',
      port: 49152,
      desktopToken: TOKEN,
    });
    expect(resolveDesktopLaunch({ ONEFPA_DESKTOP_TOKEN: TOKEN }).port).toBe(0);

    expect(() => resolveDesktopLaunch({})).toThrow('DESKTOP_TOKEN_MISSING');
    expect(() => resolveDesktopLaunch({ ONEFPA_DESKTOP_TOKEN: 'short' })).toThrow('DESKTOP_TOKEN_MISSING');
    expect(() => resolveDesktopLaunch({ ONEFPA_DESKTOP_TOKEN: ' '.repeat(40) })).toThrow('DESKTOP_TOKEN_MISSING');
    expect(() => resolveDesktopLaunch({ ONEFPA_DESKTOP_TOKEN: TOKEN, PORT: '70000' })).toThrow(
      'DESKTOP_PORT_INVALID',
    );
    expect(() => resolveDesktopLaunch({ ONEFPA_DESKTOP_TOKEN: TOKEN, PORT: 'abc' })).toThrow('DESKTOP_PORT_INVALID');
  });

  it('boots an offline spine with a desktop-token-only session and refuses bearer tokens', async () => {
    // Own directory: this test needs the migrated schema, not whatever store the suite preloaded.
    const dataDir = mkdtempSync(join(tmpdir(), 'onefpa-desktop-spine-'));
    const db = await openSandboxDatabase(dataDir);
    try {
      await applyMigrations(db);
      const { spineApp, sessionNote } = await createDesktopSpine(
        { NODE_ENV: 'production', ONEFPA_DESKTOP_TOKEN: TOKEN },
        db,
      );
      expect(sessionNote).toBe('desktop-token-only');
      const server = spineApp.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      const baseUrl = `http://127.0.0.1:${port}`;
      try {
        // No Firebase credentials, production mode, and no sandbox endpoint.
        const sandbox = await fetch(`${baseUrl}/api/session/sandbox-token`);
        expect(sandbox.status).toBe(404);

        const noToken = await fetch(`${baseUrl}/api/session/workspace`);
        expect(noToken.status).toBe(401);
        const bearer = await fetch(`${baseUrl}/api/session/workspace`, {
          headers: { authorization: 'Bearer sbx1.payload.signature' },
        });
        expect(bearer.status).toBe(401);

        const withToken = await fetch(`${baseUrl}/api/session/workspace`, {
          headers: { 'x-onefpa-desktop-token': TOKEN },
        });
        expect(withToken.status).toBe(200);
        const body = (await withToken.json()) as { identity: { email: string } };
        expect(body.identity.email).toBe('local@desktop.onefpa.internal');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    } finally {
      await db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('refuses to start the desktop host process without a per-launch token', async () => {
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        ONEFPA_DESKTOP_MODE: '1',
        ONEFPA_DESKTOP_TOKEN: '',
        ONEFPA_DATA_DIR: mkdtempSync(join(tmpdir(), 'onefpa-desktop-refused-')),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const code = await new Promise<number | null>((resolve) => {
      child.on('close', (exitCode) => resolve(exitCode));
    });
    expect(code).not.toBe(0);
    expect(`${stderr}`).toContain('DESKTOP_TOKEN_MISSING');
  }, 30_000);

  // Opt-in: boots the real sidecar against a migrated database (the sandbox suite preloads that
  // tarball). Kept off by default because a second PGlite process in the same run is memory-heavy.
  it.skipIf(process.env['ONEFPA_SIDECAR_BOOT_TEST'] !== '1')(
    'boots the full desktop sidecar and authenticates the per-launch token end to end',
    async () => {
      const { spawn } = await import('node:child_process');
      const dataDir = mkdtempSync(join(tmpdir(), 'onefpa-desktop-sidecar-'));
      const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/index.ts'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: 'production',
          ONEFPA_DESKTOP_MODE: '1',
          ONEFPA_DESKTOP_TOKEN: TOKEN,
          ONEFPA_DATA_DIR: dataDir,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      try {
        const readyUrl = await new Promise<string>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('sidecar did not report readiness')), 120_000);
          let stdout = '';
          child.stdout.on('data', (chunk: Buffer) => {
            stdout += chunk.toString();
            const match = /ONEFPA_READY_URL=(http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
            if (match?.[1] !== undefined) {
              clearTimeout(timer);
              resolve(match[1]);
            }
          });
          child.on('close', (exitCode) => {
            clearTimeout(timer);
            reject(new Error(`sidecar exited early with code ${String(exitCode)}`));
          });
        });

        const health = await fetch(`${readyUrl}/healthz`);
        expect(health.status).toBe(200);
        expect(await health.json()).toMatchObject({ ok: true, service: 'onefpa-api', schemaRevision: '0043' });

        const ready = await fetch(`${readyUrl}/readyz`);
        expect(ready.status).toBe(200);
        expect(await ready.json()).toMatchObject({ ok: true, schemaRevision: '0043' });

        const denied = await fetch(`${readyUrl}/api/session/workspace`);
        expect(denied.status).toBe(401);
        const wrong = await fetch(`${readyUrl}/api/session/workspace`, {
          headers: { 'x-onefpa-desktop-token': `${TOKEN}-wrong` },
        });
        expect(wrong.status).toBe(401);

        const session = await fetch(`${readyUrl}/api/session/workspace`, {
          headers: { 'x-onefpa-desktop-token': TOKEN },
        });
        expect(session.status).toBe(200);
        expect(((await session.json()) as { identity: { email: string } }).identity.email).toBe(
          'local@desktop.onefpa.internal',
        );
      } finally {
        child.kill('SIGTERM');
        await new Promise((resolve) => setTimeout(resolve, 500));
        rmSync(dataDir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});
