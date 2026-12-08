import { afterEach, describe, expect, it, vi } from 'vitest';
import http, { type Server } from 'node:http';
import express from 'express';
import { createServerlessHandler, ServerlessInitError } from '../api/index.js';
import { SchemaNotReadyError } from './db/schemaRevision.js';
import type { DatabaseHandle } from './db/client.js';

const fakeDb = {
  driver: 'postgres',
  exec: async () => undefined,
  query: async () => ({ rows: [] }),
  transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(fakeDb),
  close: async () => undefined,
} as unknown as DatabaseHandle;

const fakeVerifier = { kind: 'sandbox-hmac' } as never;

interface Harness {
  readonly server: Server;
  readonly baseUrl: string;
}

async function listen(handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>): Promise<Harness> {
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

const servers: Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function track(harness: Harness): Harness {
  servers.push(harness.server);
  return harness;
}

describe('WI-0104A serverless entry', () => {
  it('refuses to start without DATABASE_URL and never opens an in-memory database', async () => {
    const openDatabase = vi.fn(async () => fakeDb);
    const createApp = vi.fn(() => express());
    const handler = createServerlessHandler({
      env: {},
      openDatabase,
      createApp,
      logError: () => undefined,
    });
    const harness = track(await listen(handler));

    const res = await fetch(`${harness.baseUrl}/api/session/workspace`);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { code: string; reason: string; message: string } };
    expect(body.error.code).toBe('SERVERLESS_INIT_FAILED');
    expect(body.error.reason).toBe('DATABASE_URL_MISSING');
    expect(openDatabase).not.toHaveBeenCalled();
    expect(createApp).not.toHaveBeenCalled();
  });

  it('refuses a database whose schema is behind this build', async () => {
    const createApp = vi.fn(() => express());
    const handler = createServerlessHandler({
      env: { DATABASE_URL: 'postgres://db.example/app' },
      openDatabase: async () => fakeDb,
      assertSchemaReady: async () => {
        throw new SchemaNotReadyError(['0043_wave11_sync.sql']);
      },
      createApp,
      logError: () => undefined,
    });
    const harness = track(await listen(handler));

    const res = await fetch(`${harness.baseUrl}/readyz`);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: { reason: string } };
    expect(body.error.reason).toBe('SCHEMA_NOT_READY');
    expect(createApp).not.toHaveBeenCalled();
  });

  it('reports a database failure by reason without echoing the connection string', async () => {
    const handler = createServerlessHandler({
      env: { DATABASE_URL: 'postgres://db.example:5432/app?password=sup3rsecret' },
      openDatabase: async () => {
        throw new Error('getaddrinfo ENOTFOUND db.example postgres://db.example:5432/app?password=sup3rsecret');
      },
      logError: () => undefined,
    });
    const harness = track(await listen(handler));

    const res = await fetch(`${harness.baseUrl}/healthz`);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).toContain('DATABASE_UNAVAILABLE');
    expect(text).not.toContain('sup3rsecret');
    expect(text).not.toContain('db.example');
  });

  it('reports verifier and app construction failures with their own reasons', async () => {
    const verifierHandler = createServerlessHandler({
      env: { DATABASE_URL: 'postgres://db.example/app', NODE_ENV: 'production' },
      openDatabase: async () => fakeDb,
      assertSchemaReady: async () => undefined,
      resolveTokenVerifier: (async () => {
        throw new Error('SESSION_VERIFIER_MISSING');
      }) as never,
      logError: () => undefined,
    });
    const verifierHarness = track(await listen(verifierHandler));
    const verifierRes = await fetch(`${verifierHarness.baseUrl}/healthz`);
    expect(((await verifierRes.json()) as { error: { reason: string } }).error.reason).toBe(
      'SESSION_VERIFIER_UNAVAILABLE',
    );

    const appHandler = createServerlessHandler({
      env: { DATABASE_URL: 'postgres://db.example/app' },
      openDatabase: async () => fakeDb,
      assertSchemaReady: async () => undefined,
      resolveTokenVerifier: (async () => ({ verifier: fakeVerifier, sandboxSecret: null, note: 'test' })) as never,
      createApp: () => {
        throw new Error('boom');
      },
      logError: () => undefined,
    });
    const appHarness = track(await listen(appHandler));
    const appRes = await fetch(`${appHarness.baseUrl}/healthz`);
    expect(((await appRes.json()) as { error: { reason: string } }).error.reason).toBe('APP_INIT_FAILED');
  });

  it('waits for an asynchronous response and builds the app once across invocations', async () => {
    let routeFinishedAt = 0;
    let handlerResolvedAt = 0;
    const createApp = vi.fn(() => {
      const app = express();
      app.get('/slow', async (_req, res) => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        routeFinishedAt = Date.now();
        res.status(200).json({ ok: true, slow: true });
      });
      app.get('/fast', (_req, res) => {
        res.status(200).json({ ok: true });
      });
      return app;
    });
    const handler = createServerlessHandler({
      env: { DATABASE_URL: 'postgres://db.example/app' },
      openDatabase: async () => fakeDb,
      assertSchemaReady: async () => undefined,
      resolveTokenVerifier: (async () => ({ verifier: fakeVerifier, sandboxSecret: null, note: 'test' })) as never,
      createApp,
      logError: () => undefined,
    });

    const server = http.createServer((req, res) => {
      void handler(req, res).then(() => {
        handlerResolvedAt = Date.now();
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    const slow = await fetch(`${baseUrl}/slow`);
    expect(slow.status).toBe(200);
    expect(await slow.json()).toEqual({ ok: true, slow: true });
    // The invocation promise must not settle before the response body was written.
    expect(handlerResolvedAt).toBeGreaterThanOrEqual(routeFinishedAt);
    expect(routeFinishedAt).toBeGreaterThan(0);

    const fast = await fetch(`${baseUrl}/fast`);
    expect(fast.status).toBe(200);
    expect(createApp).toHaveBeenCalledTimes(1);
  });

  it('answers an unclaimed path with a typed 404 instead of leaving the invocation open', async () => {
    const handler = createServerlessHandler({
      env: { DATABASE_URL: 'postgres://db.example/app' },
      openDatabase: async () => fakeDb,
      assertSchemaReady: async () => undefined,
      resolveTokenVerifier: (async () => ({ verifier: fakeVerifier, sandboxSecret: null, note: 'test' })) as never,
      createApp: () => express(),
      logError: () => undefined,
    });
    const harness = track(await listen(handler));

    const res = await fetch(`${harness.baseUrl}/nothing-here`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
  });

  it('retries initialization on the next invocation after a failure', async () => {
    let attempts = 0;
    const handler = createServerlessHandler({
      env: { DATABASE_URL: 'postgres://db.example/app' },
      openDatabase: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('cold start failed');
        return fakeDb;
      },
      assertSchemaReady: async () => undefined,
      resolveTokenVerifier: (async () => ({ verifier: fakeVerifier, sandboxSecret: null, note: 'test' })) as never,
      createApp: () => {
        const app = express();
        app.get('/healthz', (_req, res) => {
          res.status(200).json({ ok: true });
        });
        return app;
      },
      logError: () => undefined,
    });
    const harness = track(await listen(handler));

    const first = await fetch(`${harness.baseUrl}/healthz`);
    expect(first.status).toBe(503);
    expect(attempts).toBe(1);

    const second = await fetch(`${harness.baseUrl}/healthz`);
    expect(second.status).toBe(200);
    expect(attempts).toBe(2);
    expect(new ServerlessInitError('DATABASE_URL_MISSING', 'x').reason).toBe('DATABASE_URL_MISSING');
  });
});
