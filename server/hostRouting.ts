/**
 * Dev/prod host routing (`WI-0104A`).
 *
 * The host process serves three kinds of path: the API spine, the single-page app, and nothing
 * else. `/v1` is part of the public API contract (`docs/openapi/v1.json`); forwarding only `/api`
 * made every documented `/v1` call return the SPA shell with HTTP 200.
 */
export type HostRoute = 'spine' | 'spa';

export function classifyHostPath(path: string): HostRoute {
  if (path === '/readyz' || path === '/healthz') return 'spine';
  if (path === '/api' || path.startsWith('/api/')) return 'spine';
  if (path === '/v1' || path.startsWith('/v1/')) return 'spine';
  return 'spa';
}
