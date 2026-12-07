import type { IncomingMessage, ServerResponse } from 'node:http';
import { createSpineApp } from '../server/app.js';
import { resolveTokenVerifier } from '../server/auth/session.js';
import { openDatabase } from '../server/db/client.js';

let cachedAppPromise: Promise<import('express').Express> | null = null;

async function getCachedApp(): Promise<import('express').Express> {
  if (cachedAppPromise !== null) {
    return cachedAppPromise;
  }

  cachedAppPromise = (async () => {
    const db = await openDatabase({ DATABASE_URL: process.env['DATABASE_URL'] });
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
      desktopMode: false,
    });

    return app;
  })().catch((err: unknown) => {
    cachedAppPromise = null;
    throw err;
  });

  return cachedAppPromise;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const app = await getCachedApp();
    app(req, res);
  } catch (err: unknown) {
    if (!res.headersSent) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          error: {
            code: 'SERVERLESS_INIT_FAILED',
            message: err instanceof Error ? err.message : 'Serverless initialization failed',
          },
        }),
      );
    }
  }
}
