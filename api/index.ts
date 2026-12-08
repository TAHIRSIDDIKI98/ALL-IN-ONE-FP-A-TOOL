import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Express, Request, Response } from 'express';
import { createSpineApp } from '../server/app.js';
import { resolveTokenVerifier } from '../server/auth/session.js';
import { openPostgresDatabase, type DatabaseHandle } from '../server/db/client.js';
import { assertSchemaReady, SchemaNotReadyError } from '../server/db/schemaRevision.js';

/**
 * Serverless entry (`WI-0104A`).
 *
 * The previous entry opened an in-memory database whenever `DATABASE_URL` was unset, never checked
 * the schema and returned before the Express app had finished the response. A deployment without a
 * database therefore served an empty, non-persistent workspace, and a cold start that failed late
 * could be masked. This entry fails closed: a database is mandatory, the schema must match the
 * build, the handler waits for the response, and initialisation errors are reported by reason
 * code without echoing connection details.
 */

export class ServerlessInitError extends Error {
  readonly reason:
    | 'DATABASE_URL_MISSING'
    | 'DATABASE_UNAVAILABLE'
    | 'SCHEMA_NOT_READY'
    | 'SESSION_VERIFIER_UNAVAILABLE'
    | 'APP_INIT_FAILED';

  constructor(reason: ServerlessInitError['reason'], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ServerlessInitError';
    this.reason = reason;
  }
}

export interface ServerlessDependencies {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly openDatabase: (databaseUrl: string) => Promise<DatabaseHandle>;
  readonly assertSchemaReady: (db: DatabaseHandle) => Promise<void>;
  readonly resolveTokenVerifier: typeof resolveTokenVerifier;
  readonly createApp: (input: {
    db: DatabaseHandle;
    verifier: Awaited<ReturnType<typeof resolveTokenVerifier>>['verifier'];
    sandboxSecret: string | null;
  }) => Express;
  readonly logError?: (message: string, error: unknown) => void;
}

const defaultDependencies: ServerlessDependencies = {
  env: process.env,
  openDatabase: openPostgresDatabase,
  assertSchemaReady,
  resolveTokenVerifier,
  createApp: ({ db, verifier, sandboxSecret }) =>
    createSpineApp({ db, verifier, sandboxSecret, desktopMode: false }),
  logError: (message, error) => {
    process.stderr.write(`${message}: ${error instanceof Error ? error.message : String(error)}\n`);
  },
};

export function createServerlessHandler(overrides: Partial<ServerlessDependencies> = {}) {
  const deps: ServerlessDependencies = { ...defaultDependencies, ...overrides };
  let cachedAppPromise: Promise<Express> | null = null;

  async function buildApp(): Promise<Express> {
    const databaseUrl = deps.env['DATABASE_URL']?.trim() ?? '';
    if (databaseUrl.length === 0) {
      throw new ServerlessInitError(
        'DATABASE_URL_MISSING',
        'DATABASE_URL is required; the serverless entry never falls back to an in-memory database.',
      );
    }

    let db: DatabaseHandle;
    try {
      db = await deps.openDatabase(databaseUrl);
    } catch (error) {
      throw new ServerlessInitError('DATABASE_UNAVAILABLE', 'The database could not be opened.', {
        cause: error,
      });
    }

    try {
      await deps.assertSchemaReady(db);
    } catch (error) {
      if (error instanceof SchemaNotReadyError) {
        throw new ServerlessInitError('SCHEMA_NOT_READY', error.message, { cause: error });
      }
      throw new ServerlessInitError('SCHEMA_NOT_READY', 'The database schema could not be verified.', {
        cause: error,
      });
    }

    let session: Awaited<ReturnType<typeof resolveTokenVerifier>>;
    try {
      session = await deps.resolveTokenVerifier({
        NODE_ENV: deps.env['NODE_ENV'],
        FIREBASE_PROJECT_ID: deps.env['FIREBASE_PROJECT_ID'],
        FIREBASE_CLIENT_EMAIL: deps.env['FIREBASE_CLIENT_EMAIL'],
        FIREBASE_PRIVATE_KEY: deps.env['FIREBASE_PRIVATE_KEY'],
        SANDBOX_AUTH_SECRET: deps.env['SANDBOX_AUTH_SECRET'],
      });
    } catch (error) {
      throw new ServerlessInitError(
        'SESSION_VERIFIER_UNAVAILABLE',
        'The session verifier could not be configured.',
        { cause: error },
      );
    }

    try {
      return deps.createApp({ db, verifier: session.verifier, sandboxSecret: session.sandboxSecret });
    } catch (error) {
      throw new ServerlessInitError('APP_INIT_FAILED', 'The application could not be created.', {
        cause: error,
      });
    }
  }

  function getCachedApp(): Promise<Express> {
    if (cachedAppPromise === null) {
      cachedAppPromise = buildApp().catch((err: unknown) => {
        cachedAppPromise = null;
        throw err;
      });
    }
    return cachedAppPromise;
  }

  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const app = await getCachedApp();
      // Express returns as soon as the synchronous middleware chain ends; the serverless runtime
      // must not consider the invocation finished until the response is fully written.
      await new Promise<void>((resolve, reject) => {
        const settle = (): void => {
          res.removeListener('finish', settle);
          res.removeListener('close', settle);
          resolve();
        };
        res.once('finish', settle);
        res.once('close', settle);
        app(req as unknown as Request, res as unknown as Response, (err?: unknown) => {
          if (err) {
            reject(err);
            return;
          }
          if (!res.writableEnded) {
            // Nothing in the stack claimed the path: answer with the typed envelope instead of
            // leaving the invocation open until the platform times it out.
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'No route matches this path.' } }));
          }
          settle();
        });
      });
    } catch (err: unknown) {
      const reason = err instanceof ServerlessInitError ? err.reason : 'APP_INIT_FAILED';
      deps.logError?.('Serverless initialization failed', err);
      if (!res.headersSent) {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            error: {
              code: 'SERVERLESS_INIT_FAILED',
              reason,
              message: 'The serverless instance could not be initialized.',
            },
          }),
        );
      }
    }
  };
}

const defaultHandler = createServerlessHandler();

export default defaultHandler;
