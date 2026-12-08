import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { classifyHostPath } from './hostRouting.js';
import { APP_VERSION, SCHEMA_REVISION_ID } from './db/schemaRevision.js';

export interface ViteMiddleware {
  readonly middlewares: express.RequestHandler;
  close(): Promise<void>;
}

export interface WebHostOptions {
  /** The API spine, possibly still initializing (the listener binds before migrations finish). */
  readonly spine: Promise<express.Express> | express.Express;
  /** Dev-only Vite middleware; `null` in production or when the caller has none. */
  readonly vite?: Promise<ViteMiddleware | null> | null;
  readonly isProd: boolean;
  /** Live readiness flag for the host `/healthz` payload (migrations may still be running). */
  readonly spineReady?: () => boolean;
  readonly distDir?: string;
}

/**
 * Assembles the web host: `/api`, `/v1`, `/healthz` and `/readyz` always reach the spine; every
 * other path goes to Vite in development and to the built shell in production.
 */
export function createWebHostApp(options: WebHostOptions): express.Express {
  const hostApp = express();
  const spine = Promise.resolve(options.spine);

  hostApp.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({
      ok: true,
      service: 'onefpa-api',
      version: APP_VERSION,
      schemaRevision: SCHEMA_REVISION_ID,
      ready: options.spineReady?.() ?? true,
    });
  });

  hostApp.use((req: Request, res: Response, next: NextFunction) => {
    if (classifyHostPath(req.path) === 'spine') {
      spine
        .then((spineApp) => {
          spineApp(req, res, next);
        })
        .catch(next);
      return;
    }
    if (!options.isProd) {
      Promise.resolve(options.vite ?? null)
        .then((vite) => {
          if (vite) {
            vite.middlewares(req, res, next);
            return;
          }
          next();
        })
        .catch(next);
      return;
    }
    next();
  });

  if (options.isProd) {
    const distDir = options.distDir ?? join(process.cwd(), 'dist');
    const indexHtml = join(distDir, 'index.html');
    hostApp.use(express.static(distDir));
    hostApp.get('{*splat}', (_req: Request, res: Response, next) => {
      if (!existsSync(indexHtml)) {
        next();
        return;
      }
      res.sendFile(indexHtml);
    });
  }

  return hostApp;
}
