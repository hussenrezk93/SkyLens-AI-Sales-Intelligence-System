import { Router } from 'express';
import { healthRouter } from './modules/health/health.routes.js';
import { docsRouter } from './docs/docs.routes.js';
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
 * The versioned API surface.
 *
 * **Mount order matters, and not obviously.** Feature routers are mounted
 * without a path, and most of them call `router.use(requireAuth)` at the top —
 * which means every request entering this router walks through their middleware
 * until one of them matches a route. A request that reaches an authenticated
 * router before finding its own route is rejected with 401, even if its route
 * exists further down.
 *
 * So the public endpoints go first. Health and the API docs must answer without
 * a token: a readiness probe has no credentials, and the person who most needs
 * the contract is the frontend developer who has not written the sign-in screen
 * yet. `docs.test.ts` asserts they stay reachable, so this ordering cannot be
 * broken silently.
 *
 * One consequence is deliberate: an unauthenticated request to a path that does
 * not exist gets 401 rather than 404, because it is refused before anything
 * decides the path is unknown. That is the safer way round — it tells an
 * anonymous caller nothing about which paths are real.
 */
export const apiRouter: Router = Router();

// --- Public: no token required ---------------------------------------------
apiRouter.use(healthRouter);
apiRouter.use(docsRouter);

// --- Authentication: /auth/login and /auth/refresh are public, the rest are
//     protected per route, so this router is safe to traverse ---------------
apiRouter.use(authRouter);

// --- Protected: each of these requires a token for anything passing through -
apiRouter.use(brainRouter);
apiRouter.use(budgetRouter);
apiRouter.use(campaignRouter);
apiRouter.use(generationRouter);
apiRouter.use(leadRouter);
apiRouter.use(outcomeRouter);
apiRouter.use(learningRouter);
apiRouter.use(dashboardRouter);
