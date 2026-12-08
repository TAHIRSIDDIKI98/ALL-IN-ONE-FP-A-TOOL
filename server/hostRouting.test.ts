import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { createSpineApp } from './app.js';
import { createSandboxTokenVerifier } from './auth/session.js';
import { openSandboxDatabase, type DatabaseHandle } from './db/client.js';
import { applyMigrations } from './db/migrate.js';
import { classifyHostPath } from './hostRouting.js';
import { createWebHostApp } from './hostApp.js';

const SECRET = 'host-routing-sandbox-secret-long-enough-0123456789';

describe('WI-0104A host routing (/api, /v1 and the SPA shell)', () => {
  it('classifies API, public API, probe and SPA paths without prefix bleed', () => {
    expect(classifyHostPath('/api')).toBe('spine');
    expect(classifyHostPath('/api/session/workspace')).toBe('spine');
    expect(classifyHostPath('/v1')).toBe('spine');
    expect(classifyHostPath('/v1/trial-balance')).toBe('spine');
    expect(classifyHostPath('/v1/bi/exports/gl')).toBe('spine');
    expect(classifyHostPath('/readyz')).toBe('spine');
    expect(classifyHostPath('/healthz')).toBe('spine');
    expect(classifyHostPath('/')).toBe('spa');
    expect(classifyHostPath('/sign-in')).toBe('spa');
    expect(classifyHostPath('/apiary')).toBe('spa');
    expect(classifyHostPath('/v10')).toBe('spa');
    expect(classifyHostPath('/v1beta/x')).toBe('spa');
  });

  describe('with a real spine behind the host', () => {
    let db: DatabaseHandle;
    let server: Server;
    let baseUrl: string;

    beforeAll(async () => {
      db = await openSandboxDatabase();
      await applyMigrations(db);
      const spine = createSpineApp({
        db,
        verifier: createSandboxTokenVerifier({ secret: SECRET }),
        sandboxSecret: null,
      });
      const host = createWebHostApp({
        spine,
        vite: Promise.resolve({
          middlewares: (_req, res) => {
            res.status(200).type('html').send('<!doctype html><title>SPA</title>');
          },
          close: async () => undefined,
        }),
        isProd: false,
        spineReady: () => true,
      });
      server = host.listen(0);
      await new Promise<void>((resolve) => server.once('listening', resolve));
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      baseUrl = `http://127.0.0.1:${port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    });

    it('answers /v1 with JSON from the spine, never with the SPA shell', async () => {
      const res = await fetch(`${baseUrl}/v1/trial-balance`);
      expect(res.status).toBe(401);
      expect(res.headers.get('content-type')).toContain('application/json');
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('TOKEN_INVALID');
    });

    it('answers an unknown /v1 path with the typed 404 envelope', async () => {
      const res = await fetch(`${baseUrl}/v1/does-not-exist`);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    });

    it('keeps /api on the spine and hands every other path to the SPA', async () => {
      const api = await fetch(`${baseUrl}/api/session/workspace`);
      expect(api.status).toBe(401);
      expect(api.headers.get('content-type')).toContain('application/json');

      const spa = await fetch(`${baseUrl}/sign-in`);
      expect(spa.status).toBe(200);
      expect(spa.headers.get('content-type')).toContain('text/html');
      expect(await spa.text()).toContain('SPA');

      const lookalike = await fetch(`${baseUrl}/apiary`);
      expect(lookalike.headers.get('content-type')).toContain('text/html');
    });

    it('reports the build schema revision on both probes', async () => {
      const health = await fetch(`${baseUrl}/healthz`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({
        ok: true,
        service: 'onefpa-api',
        version: '0.1.0',
        schemaRevision: '0043',
        ready: true,
      });

      const ready = await fetch(`${baseUrl}/readyz`);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({ ok: true, database: 'pglite', schemaRevision: '0043' });
    });
  });

  it('holds /v1 requests until a slow spine is ready instead of serving the shell', async () => {
    const db = await openSandboxDatabase();
    await applyMigrations(db);
    const spine = createSpineApp({
      db,
      verifier: createSandboxTokenVerifier({ secret: SECRET }),
      sandboxSecret: null,
    });
    const slowSpine = new Promise<typeof spine>((resolve) => {
      setTimeout(() => resolve(spine), 60);
    });
    const host = createWebHostApp({
      spine: slowSpine,
      vite: Promise.resolve({
        middlewares: (_req, res) => {
          res.status(200).type('html').send('<!doctype html><title>SPA</title>');
        },
        close: async () => undefined,
      }),
      isProd: false,
    });
    const server = host.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/v1/flags`);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(res.status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    }
  });
});
