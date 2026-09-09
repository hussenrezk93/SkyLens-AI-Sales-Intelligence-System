import { Router } from 'express';
import { healthRouter } from './modules/health/health.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { brainRouter } from './modules/brain/brain.routes.js';

/**
 * Versioned API surface. Every feature module mounts its own router here so the
 * route table stays readable as the product grows.
 */
export const apiRouter: Router = Router();

apiRouter.use(healthRouter);
apiRouter.use(authRouter);
apiRouter.use(brainRouter);
