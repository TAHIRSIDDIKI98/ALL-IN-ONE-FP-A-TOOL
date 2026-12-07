import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type Request, type Response } from 'express';
import { createSpineApp } from './app.js';
import { resolveTokenVerifier } from './auth/session.js';
import { openDatabase, openPersistentPgliteDatabase } from './db/client.js';
import { applyMigrations } from './db/migrate.js';

/**
 * Desktop vs. web boot (`WI-0095A`, `DESK1`, `SEC1`, `RES1`).
 *
 * - `ONEFPA_DESKTOP_MODE=1` is a packaged install: the API binds **only** to `127.0.0.1` (never
 *   `0.0.0.0`), the store is a persistent directory on the operator's disk, and `SIGTERM`/`SIGINT`
 *   close the HTTP server and flush the store so no committed transaction is lost.
 * - Otherwise the existing web boot is unchanged.
 */
async function startServer(): Promise<void> {
  const desktopMode = process.env['ONEFPA_DESKTOP_MODE'] === '1';
  const port = Number.parseInt(process.env['PORT'] ?? (desktopMode ? '0' : '3000'), 10);
  const host = desktopMode ? '127.0.0.1' : (process.env['HOST'] ?? '127.0.0.1');
  const isProd = process.env['NODE_ENV'] === 'production';

  const dataDir = process.env['ONEFPA_DATA_DIR'];
  const db =
    process.env['DATABASE_URL'] === undefined && dataDir !== undefined && dataDir.trim().length > 0
      ? await openPersistentPgliteDatabase(dataDir)
      : await openDatabase({ DATABASE_URL: process.env['DATABASE_URL'] });

  if (db.driver === 'pglite') {
    const applied = await applyMigrations(db);
    process.stdout.write(
      `${JSON.stringify({ event: 'sandbox_migrations', applied })}\n`,
    );
  }

  const session = await resolveTokenVerifier({
    NODE_ENV: process.env['NODE_ENV'],
    FIREBASE_PROJECT_ID: process.env['FIREBASE_PROJECT_ID'],
    FIREBASE_CLIENT_EMAIL: process.env['FIREBASE_CLIENT_EMAIL'],
    FIREBASE_PRIVATE_KEY: process.env['FIREBASE_PRIVATE_KEY'],
    SANDBOX_AUTH_SECRET: process.env['SANDBOX_AUTH_SECRET'],
  });

  const app = createSpineApp({
    db,
    verifier: session.verifier,
    sandboxSecret: session.sandboxSecret,
    desktopMode,
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = join(process.cwd(), 'dist');
    const indexHtml = join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('{*splat}', (_req: Request, res: Response, next) => {
      if (!existsSync(indexHtml)) {
        next();
        return;
      }
      res.sendFile(indexHtml);
    });
  }

  const httpServer = app.listen(port, host, () => {
    const address = httpServer.address();
    const actualPort = typeof address === 'object' && address !== null ? address.port : port;
    if (desktopMode) {
      process.stdout.write(`ONEFPA_READY_URL=http://127.0.0.1:${actualPort}\n`);
    }
    process.stdout.write(
      `${JSON.stringify({
        event: 'server_started',
        host,
        port: actualPort,
        milestone: 'M1',
        mode: isProd ? 'production' : 'development',
        database: db.driver,
        desktopMode,
        session: session.note,
      })}\n`,
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`${JSON.stringify({ event: 'shutdown_started', signal })}\n`);
    httpServer.close(() => {
      db.close()
        .then(() => {
          process.stdout.write(`${JSON.stringify({ event: 'shutdown_complete', signal })}\n`);
          process.exit(0);
        })
        .catch((error: unknown) => {
          process.stderr.write(
            `Shutdown flush failed: ${error instanceof Error ? error.message : String(error)}\n`,
          );
          process.exit(1);
        });
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Desktop shell handshake (`WI-0097A`): the C# host writes ONEFPA_SHUTDOWN on stdin rather than
  // sending a signal, so the same flush path runs on Windows where SIGTERM delivery is unreliable.
  if (desktopMode) {
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      if (chunk.split(/\r?\n/).some((line) => line.trim() === 'ONEFPA_SHUTDOWN')) {
        shutdown('ONEFPA_SHUTDOWN');
      }
    });
    process.stdin.resume();
  }
}

startServer().catch((err: unknown) => {
  process.stderr.write(`Server startup failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
