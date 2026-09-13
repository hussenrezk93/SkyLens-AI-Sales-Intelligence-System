import type { Router } from 'express';

/**
 * Enumerates the routes a router actually has mounted.
 *
 * Exists so the OpenAPI document can be checked against reality rather than
 * trusted. A hand-maintained spec drifts the moment someone adds an endpoint
 * and forgets the docs; comparing against the live router turns that from a
 * documentation problem into a failing test.
 *
 * It reads the API router directly rather than the application, so paths come
 * back relative to the mount point — which is what OpenAPI wants anyway, with
 * the prefix expressed once in `servers`.
 */

export interface MountedRoute {
  method: string;
  /** Relative to the router's mount point, e.g. `/leads/:campaignLeadId`. */
  path: string;
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);

export function listRoutes(router: Router): MountedRoute[] {
  const routes: MountedRoute[] = [];

  const walk = (stack: unknown[]): void => {
    for (const entry of stack) {
      const layer = entry as {
        route?: { path: string | string[]; methods: Record<string, boolean> };
        handle?: { stack?: unknown[] };
      };

      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];

        for (const path of paths) {
          for (const [method, enabled] of Object.entries(layer.route.methods)) {
            if (enabled && HTTP_METHODS.has(method)) {
              routes.push({ method: method.toUpperCase(), path });
            }
          }
        }
        continue;
      }

      // Feature routers are mounted without a path, so nesting adds no prefix.
      if (layer.handle?.stack) walk(layer.handle.stack);
    }
  };

  walk((router as unknown as { stack?: unknown[] }).stack ?? []);

  // The same handler can appear once per mount; report each pair once.
  const seen = new Set<string>();
  return routes
    .filter(route => {
      const key = `${route.method} ${route.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

/** `/leads/:campaignLeadId` → `/leads/{campaignLeadId}`, which is what OpenAPI uses. */
export const toOpenApiPath = (path: string): string =>
  path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
