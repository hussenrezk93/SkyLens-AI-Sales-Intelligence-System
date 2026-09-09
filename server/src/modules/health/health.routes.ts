import { Router } from 'express';
import { sendData } from '../../core/http.js';
import { env } from '../../config/env.js';
import { pingDatabase } from '../../db/prisma.js';
import { upstreamUnavailable } from '../../core/errors.js';

/**
 * Liveness and readiness surface.
 *
 * `/health` answers "is the process up?" and must never touch a dependency —
 * a slow database should not make an orchestrator kill a healthy container.
 * `/ready` answers "can it serve traffic?" and does check the database.
 */
export const healthRouter: Router = Router();

const startedAt = Date.now();

const base = () => ({
  application: 'SkyLens AI Sales Intelligence',
  environment: env.NODE_ENV,
  runtime: process.version,
  uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
  timestamp: new Date().toISOString(),
});

healthRouter.get('/health', (_request, response) => {
  sendData(response, { status: 'ok', ...base() });
});

healthRouter.get('/ready', async (_request, response) => {
  let database: { ok: boolean; latencyMs?: number; error?: string };

  try {
    database = await pingDatabase();
  } catch (error) {
    throw upstreamUnavailable('Database is not reachable', {
      messageAr: 'قاعدة البيانات غير متاحة',
      details: { database: error instanceof Error ? error.message : String(error) },
      cause: error,
    });
  }

  sendData(response, { status: 'ready', ...base(), checks: { database } });
});
