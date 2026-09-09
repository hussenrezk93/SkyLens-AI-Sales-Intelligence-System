import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { env, isProduction } from './config/env.js';
import { apiRouter } from './routes.js';
import { apiNotFound, errorHandler } from './middleware/error-handler.js';
import { httpLogger, requestId } from './middleware/request-context.js';
import { sendData } from './core/http.js';

/**
 * Builds the Express application.
 *
 * Exported as a factory (rather than a module-level singleton) so tests can
 * spin up isolated instances without sharing state.
 */
export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  if (env.TRUST_PROXY) app.set('trust proxy', true);

  app.use(requestId);
  app.use(httpLogger);

  // The API is JSON-only; CSP is relaxed because the SPA is served separately
  // in development and hardened at the edge in production.
  app.use(helmet({ contentSecurityPolicy: isProduction ? undefined : false }));
  app.use(
    cors({
      origin: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : true,
      credentials: true,
      exposedHeaders: ['x-request-id'],
    }),
  );

  app.use(express.json({ limit: env.JSON_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: true, limit: env.JSON_BODY_LIMIT }));

  app.use(env.API_PREFIX, apiRouter);

  // Unversioned alias kept so the existing scaffold UI and uptime checks work.
  app.get('/api/status', (_request, response) =>
    sendData(response, { status: 'ok', application: 'SkyLens AI Sales Intelligence', apiPrefix: env.API_PREFIX }),
  );

  app.use('/api', apiNotFound);

  mountSpa(app);

  app.use(apiNotFound);
  app.use(errorHandler);

  return app;
}

/** Serves the built frontend when `npm run build` has produced `dist/`. */
function mountSpa(app: Express): void {
  const distDir = fileURLToPath(new URL('../../dist/', import.meta.url));
  if (!existsSync(path.join(distDir, 'index.html'))) return;

  app.use(express.static(distDir));
  app.get('/{*path}', (request, response, next) => {
    if (path.extname(request.path)) return next();
    response.sendFile(path.join(distDir, 'index.html'));
  });
}
