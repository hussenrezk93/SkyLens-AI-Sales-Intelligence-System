import { Router } from 'express';
import { healthRouter } from './modules/health/health.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { brainRouter } from './modules/brain/brain.routes.js';
import { budgetRouter } from './modules/budget/budget.routes.js';
import { campaignRouter } from './modules/campaigns/campaign.routes.js';
import { generationRouter } from './modules/generation/generation.routes.js';
import { leadRouter } from './modules/leads/lead.routes.js';
import { outcomeRouter } from './modules/outcomes/outcome.routes.js';
import { learningRouter } from './modules/learning/learning.routes.js';
import { dashboardRouter } from './modules/dashboard/dashboard.routes.js';

/**
 * Versioned API surface. Every feature module mounts its own router here so the
 * route table stays readable as the product grows.
 */
export const apiRouter: Router = Router();

apiRouter.use(healthRouter);
apiRouter.use(authRouter);
apiRouter.use(brainRouter);
apiRouter.use(budgetRouter);
apiRouter.use(campaignRouter);
apiRouter.use(generationRouter);
apiRouter.use(leadRouter);
apiRouter.use(outcomeRouter);
apiRouter.use(learningRouter);
apiRouter.use(dashboardRouter);
