import { Router } from 'express';
import { sendData, sendPage } from '../../core/http.js';
import { validateBody, validateParams, validateQuery, validatedQuery } from '../../core/validate.js';
import { auth, tenantId } from '../../core/tenant.js';
import { Permission } from '../../core/permissions.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import * as learningService from './learning.service.js';
import {
  decideSchema,
  insightIdParams,
  insightListQuery,
  signalListQuery,
  type InsightListQuery,
  type SignalListQuery,
} from './learning.schemas.js';

/**
 * The learning engine (BRD 7.13).
 *
 * Everyone may read what the system has learned; only an Admin may act on it
 * (BRD 5, BR-11).
 */
export const learningRouter: Router = Router();

learningRouter.use(requireAuth);

learningRouter.get(
  '/learning/summary',
  requirePermission(Permission.LEARNING_VIEW),
  async (request, response) => {
    sendData(response, await learningService.getLearningSummary(tenantId(request)));
  },
);

learningRouter.get(
  '/learning/insights',
  requirePermission(Permission.LEARNING_VIEW),
  validateQuery(insightListQuery),
  async (request, response) => {
    const query = validatedQuery<InsightListQuery>(request);
    const { items, meta } = await learningService.listInsights(tenantId(request), query);
    sendPage(response, items, meta);
  },
);

/** The recommendation plus the signals behind it, so a decision rests on facts. */
learningRouter.get(
  '/learning/insights/:insightId',
  requirePermission(Permission.LEARNING_VIEW),
  validateParams(insightIdParams),
  async (request, response) => {
    sendData(
      response,
      await learningService.getInsight(tenantId(request), request.params.insightId as string),
    );
  },
);

learningRouter.get(
  '/learning/signals',
  requirePermission(Permission.LEARNING_VIEW),
  validateQuery(signalListQuery),
  async (request, response) => {
    const query = validatedQuery<SignalListQuery>(request);
    const { items, meta } = await learningService.listSignals(tenantId(request), query);
    sendPage(response, items, meta);
  },
);

/**
 * BR-11 / AC-13 — the Admin decision. Accepting is the only thing that lets the
 * engine change how the product searches or scores.
 */
learningRouter.post(
  '/learning/insights/:insightId/decision',
  requirePermission(Permission.LEARNING_DECIDE),
  validateParams(insightIdParams),
  validateBody(decideSchema),
  async (request, response) => {
    sendData(
      response,
      await learningService.decide(
        tenantId(request),
        request.params.insightId as string,
        auth(request).userId,
        request.body,
      ),
    );
  },
);

/** Reverses a decision. An accepted rule has to be revocable. */
learningRouter.post(
  '/learning/insights/:insightId/revert',
  requirePermission(Permission.LEARNING_DECIDE),
  validateParams(insightIdParams),
  async (request, response) => {
    sendData(
      response,
      await learningService.revert(
        tenantId(request),
        request.params.insightId as string,
        auth(request).userId,
      ),
    );
  },
);

/** Re-runs aggregation, for when thresholds changed. */
learningRouter.post(
  '/learning/recompute',
  requirePermission(Permission.LEARNING_DECIDE),
  async (request, response) => {
    sendData(response, await learningService.recomputeAll(tenantId(request)));
  },
);
