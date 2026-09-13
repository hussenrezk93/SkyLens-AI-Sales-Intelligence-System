import { Router } from 'express';
import { env } from '../config/env.js';
import { getOpenApiDocument } from './openapi.js';

/**
 * The API contract, and a page to explore it in.
 *
 * Both are public. The spec describes the shape of the API, not its data, and
 * putting it behind a login would defeat the point — the person who most needs
 * it is the frontend developer who has not written the sign-in screen yet.
 */
export const docsRouter: Router = Router();

docsRouter.get('/openapi.json', async (_request, response) => {
  response.type('application/json').send(JSON.stringify(await getOpenApiDocument(), null, 2));
});

/**
 * Interactive documentation.
 *
 * Scalar is loaded from a CDN, so this page needs network access — it is a
 * development and handoff tool, not part of the product. The API itself has no
 * such dependency.
 *
 * Helmet's CSP is relaxed for this one route rather than globally, so the rest
 * of the surface keeps its protection.
 */
docsRouter.get('/docs', async (_request, response) => {
  response.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'",
      "style-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'",
      "font-src 'self' https://cdn.jsdelivr.net data:",
      "img-src 'self' data: https:",
      `connect-src 'self'`,
    ].join('; '),
  );

  response.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>SkyLens AI Sales Intelligence — API</title>
  </head>
  <body>
    <div id="app"></div>
    <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1/dist/browser/standalone.min.js"></script>
    <script>
      Scalar.createApiReference('#app', {
        url: '${env.API_PREFIX}/openapi.json',
        theme: 'default',
        // The docs are served from the API itself, so "Try it" reaches a real
        // server without any proxy or CORS setup.
        servers: [{ url: '${env.API_PREFIX}', description: 'This server' }],
      });
    </script>
  </body>
</html>`);
});
