import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type Request, type Response } from 'express';
import { createSpineApp } from './app.js';
import { createWebHostApp } from './hostApp.js';
import { createDesktopSpine, resolveDesktopLaunch } from './desktopBoot.js';
import { resolveTokenVerifier } from './auth/session.js';
import { openDatabase, openPersistentPgliteDatabase, type DatabaseHandle } from './db/client.js';
import { applyMigrations } from './db/migrate.js';
import { APP_VERSION, SCHEMA_REVISION_ID } from './db/schemaRevision.js';

function readCliArg(flag: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === flag) {
      const next = args[i + 1];
      return next && !next.startsWith('--') ? next : undefined;
    }
    if (arg.startsWith(`${flag}=`)) {
      const val = arg.slice(flag.length + 1);
      return val.length > 0 ? val : undefined;
    }
  }
  return undefined;
}

/**
 * Desktop vs. web boot (`WI-0095A`, `DESK1`, `SEC1`, `RES1`).
 *
 * - `ONEFPA_DESKTOP_MODE=1` is a packaged install: the API binds **only** to `127.0.0.1` (never
 *   `0.0.0.0`), the store is a persistent directory on the operator's disk, and `SIGTERM`/`SIGINT`
 *   close the HTTP server and flush the store so no committed transaction is lost.
 * - Web mode binds `0.0.0.0:3000` (honoring `--port`/`--host`, and ignoring container `PORT=8080`
 *   in development) immediately so preview health probes succeed while PGLite migrations and Vite
 *   middleware warm concurrently.
 */
async function startServer(): Promise<void> {
  const desktopMode = process.env['ONEFPA_DESKTOP_MODE'] === '1';
  const isProd = process.env['NODE_ENV'] === 'production';
  const cliPort = readCliArg('--port');
  const cliHost = readCliArg('--host');
  const envPort = process.env['PORT'];
  const effectivePortRaw = desktopMode
    ? (envPort ?? '0')
    : (cliPort ?? (!isProd && envPort === '8080' ? '3000' : (envPort ?? '3000')));
  const port = Number.parseInt(effectivePortRaw, 10);
  const host = desktopMode ? '127.0.0.1' : (cliHost ?? process.env['HOST'] ?? '0.0.0.0');

  const initSpine = async (): Promise<{
    db: DatabaseHandle;
    spineApp: ReturnType<typeof createSpineApp>;
    sessionNote: string;
  }> => {
    const dataDir = process.env['ONEFPA_DATA_DIR'];
    const db =
      process.env['DATABASE_URL'] === undefined && dataDir !== undefined && dataDir.trim().length > 0
        ? await openPersistentPgliteDatabase(dataDir)
        : await openDatabase({ DATABASE_URL: process.env['DATABASE_URL'] });

    if (db.driver === 'pglite') {
      const applied = await applyMigrations(db);
      process.stdout.write(
        `${JSON.stringify({ event: 'sandbox_migrations', count: applied.length })}\n`,
      );
    }

    const session = await resolveTokenVerifier({
      NODE_ENV: process.env['NODE_ENV'],
      FIREBASE_PROJECT_ID: process.env['FIREBASE_PROJECT_ID'],
      FIREBASE_CLIENT_EMAIL: process.env['FIREBASE_CLIENT_EMAIL'],
      FIREBASE_PRIVATE_KEY: process.env['FIREBASE_PRIVATE_KEY'],
      SANDBOX_AUTH_SECRET: process.env['SANDBOX_AUTH_SECRET'],
    });

    const spineApp = createSpineApp({
      db,
      verifier: session.verifier,
      sandboxSecret: session.sandboxSecret,
      desktopMode,
    });

    return { db, spineApp, sessionNote: session.note };
  };

  if (desktopMode) {
    // Validates the per-launch token and pins host/port before any store is opened.
    const launch = resolveDesktopLaunch(process.env);
    const dataDir = process.env['ONEFPA_DATA_DIR'];
    const db =
      process.env['DATABASE_URL'] === undefined && dataDir !== undefined && dataDir.trim().length > 0
        ? await openPersistentPgliteDatabase(dataDir)
        : await openDatabase({ DATABASE_URL: process.env['DATABASE_URL'] });
    if (db.driver === 'pglite') {
      const applied = await applyMigrations(db);
      process.stdout.write(
        `${JSON.stringify({ event: 'sandbox_migrations', count: applied.length })}\n`,
      );
    }
    const { spineApp, sessionNote } = await createDesktopSpine(process.env, db);
    const distDir = join(process.cwd(), 'dist');
    const indexHtml = join(distDir, 'index.html');
    spineApp.use(express.static(distDir));
    spineApp.get('{*splat}', (_req: Request, res: Response, next) => {
      if (!existsSync(indexHtml)) {
        next();
        return;
      }
      res.sendFile(indexHtml);
    });

    const httpServer = spineApp.listen(launch.port, launch.host, () => {
      const address = httpServer.address();
      const actualPort = typeof address === 'object' && address !== null ? address.port : launch.port;
      process.stdout.write(`ONEFPA_READY_URL=http://127.0.0.1:${actualPort}\n`);
      process.stdout.write(
        `${JSON.stringify({
          event: 'server_started',
          host: launch.host,
          port: actualPort,
          version: APP_VERSION,
          schemaRevision: SCHEMA_REVISION_ID,
          mode: isProd ? 'production' : 'development',
          database: db.driver,
          desktopMode: true,
          session: sessionNote,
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
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      if (chunk.split(/\r?\n/).some((line) => line.trim() === 'ONEFPA_SHUTDOWN')) {
        shutdown('ONEFPA_SHUTDOWN');
      }
    });
    process.stdin.resume();
    return;
  }

  // Web mode: bind the HTTP listener immediately so container/preview readiness probes connect
  // right away while PGLite migrations and Vite dev middleware initialize concurrently.
  let spineReady = false;
  let activeDb: DatabaseHandle | null = null;
  let activeVite: { middlewares: express.RequestHandler; close: () => Promise<void> } | null = null;

  const spinePromise = initSpine().then((res) => {
    activeDb = res.db;
    spineReady = true;
    process.stdout.write(
      `${JSON.stringify({
        event: 'server_ready',
        host,
        port,
        version: APP_VERSION,
        schemaRevision: SCHEMA_REVISION_ID,
        mode: isProd ? 'production' : 'development',
        database: res.db.driver,
        desktopMode: false,
        session: res.sessionNote,
      })}\n`,
    );
    return res.spineApp;
  });

  const vitePromise = !isProd
    ? import('vite')
        .then(({ createServer: createViteServer }) =>
          createViteServer({
            server: { middlewareMode: true, hmr: false },
            appType: 'spa',
          }),
        )
        .then((vite) => {
          activeVite = vite;
          return vite;
        })
    : Promise.resolve(null);

  // Fatal startup errors terminate the process cleanly rather than hanging health checks.
  spinePromise.catch((err: unknown) => {
    process.stderr.write(`Spine initialization failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
  vitePromise.catch((err: unknown) => {
    process.stderr.write(`Vite middleware initialization failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });

  const hostApp = createWebHostApp({
    spine: spinePromise,
    vite: vitePromise,
    isProd,
    spineReady: () => spineReady,
  });

  const httpServer = hostApp.listen(port, host, () => {
    const address = httpServer.address();
    const actualPort = typeof address === 'object' && address !== null ? address.port : port;
    process.stdout.write(
      `${JSON.stringify({
        event: 'server_started',
        host,
        port: actualPort,
        version: APP_VERSION,
        schemaRevision: SCHEMA_REVISION_ID,
        mode: isProd ? 'production' : 'development',
        desktopMode: false,
      })}\n`,
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`${JSON.stringify({ event: 'shutdown_started', signal })}\n`);
    httpServer.close(() => {
      const cleanup = async (): Promise<void> => {
        if (activeVite) await activeVite.close();
        if (activeDb) await activeDb.close();
      };
      cleanup()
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
}

startServer().catch((err: unknown) => {
  process.stderr.write(`Server startup failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
