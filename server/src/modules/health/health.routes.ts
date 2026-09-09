import { Router } from 'express';
import { sendData } from '../../core/http.js';
import { env } from '../../config/env.js';

/**
 * Liveness / readiness surface.
 * Dependency probes (database, AI provider) are added as those parts land.
 */
export const healthRouter: Router = Router();

const startedAt = Date.now();

healthRouter.get('/health', (_request, response) => {
  sendData(response, {
    status: 'ok',
    application: 'SkyLens AI Sales Intelligence',
    environment: env.NODE_ENV,
    runtime: process.version,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    timestamp: new Date().toISOString(),
  });
});
