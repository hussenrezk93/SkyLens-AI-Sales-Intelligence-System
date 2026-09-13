import { Router } from 'express';
import { z } from 'zod';
import { sendCreated, sendData } from '../../core/http.js';
import { validateBody, validateParams, validateQuery, validatedQuery } from '../../core/validate.js';
import { auth, tenantId } from '../../core/tenant.js';
import { Permission } from '../../core/permissions.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import * as outcomeService from './outcome.service.js';
import * as feedbackService from './feedback.service.js';
import {
  answerSchema,
  leadIdParams,
  outcomeIdParams,
  reasonCode,
  recordOutcomeSchema,
  sessionIdParams,
} from './outcome.schemas.js';

/**
 * Sales outcomes and the Adaptive Feedback Agent (BRD 7.11, 7.12).
 *
 * Recording an outcome and answering the feedback are two separate steps on
 * purpose: BRD 10 requires the outcome to survive a user who records it and
 * then closes the tab.
 */
export const outcomeRouter: Router = Router();

outcomeRouter.use(requireAuth);

const amendSchema = z
  .object({
    reasonCode: reasonCode.optional(),
    freeTextNote: z.string().trim().max(4000).optional(),
  })
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });

const followUpQuery = z.object({
  withinDays: z.coerce.number().int().min(0).max(365).default(7),
});

// --- Outcomes -------------------------------------------------------------

outcomeRouter.post(
  '/leads/:campaignLeadId/outcomes',
  requirePermission(Permission.OUTCOME_RECORD),
  validateParams(leadIdParams),
  validateBody(recordOutcomeSchema),
  async (request, response) => {
    sendCreated(
      response,
      await outcomeService.recordOutcome(
        tenantId(request),
        request.params.campaignLeadId as string,
        auth(request).userId,
        request.body,
      ),
    );
  },
);

outcomeRouter.get(
  '/leads/:campaignLeadId/outcomes',
  requirePermission(Permission.LEAD_VIEW),
  validateParams(leadIdParams),
  async (request, response) => {
    sendData(
      response,
      await outcomeService.listOutcomes(tenantId(request), request.params.campaignLeadId as string),
    );
  },
);

outcomeRouter.get(
  '/outcomes/:outcomeId',
  requirePermission(Permission.LEAD_VIEW),
  validateParams(outcomeIdParams),
  async (request, response) => {
    sendData(response, await outcomeService.getOutcome(tenantId(request), request.params.outcomeId as string));
  },
);

/** The outcome type itself is not editable — record a new one instead. */
outcomeRouter.patch(
  '/outcomes/:outcomeId',
  requirePermission(Permission.OUTCOME_RECORD),
  validateParams(outcomeIdParams),
  validateBody(amendSchema),
  async (request, response) => {
    sendData(
      response,
      await outcomeService.amendOutcome(
        tenantId(request),
        request.params.outcomeId as string,
        auth(request).userId,
        request.body,
      ),
    );
  },
);

/** BRD 7.11 — follow-ups coming due, for the sales user's worklist. */
outcomeRouter.get(
  '/follow-ups',
  requirePermission(Permission.LEAD_VIEW),
  validateQuery(followUpQuery),
  async (request, response) => {
    const { withinDays } = validatedQuery<{ withinDays: number }>(request);
    sendData(response, await outcomeService.listDueFollowUps(tenantId(request), withinDays));
  },
);

// --- Adaptive feedback ----------------------------------------------------

outcomeRouter.get(
  '/outcomes/:outcomeId/feedback',
  requirePermission(Permission.FEEDBACK_ANSWER),
  validateParams(outcomeIdParams),
  async (request, response) => {
    sendData(
      response,
      await feedbackService.getFeedbackForOutcome(tenantId(request), request.params.outcomeId as string),
    );
  },
);

/** Generates the question plan. Idempotent: a started session is returned as is. */
outcomeRouter.post(
  '/feedback/:sessionId/start',
  requirePermission(Permission.FEEDBACK_ANSWER),
  validateParams(sessionIdParams),
  async (request, response) => {
    sendData(response, await feedbackService.startFeedback(tenantId(request), request.params.sessionId as string));
  },
);

outcomeRouter.get(
  '/feedback/:sessionId',
  requirePermission(Permission.FEEDBACK_ANSWER),
  validateParams(sessionIdParams),
  async (request, response) => {
    sendData(response, await feedbackService.getFeedback(tenantId(request), request.params.sessionId as string));
  },
);

/**
 * Answers the current question. The response carries the next one, or the
 * agent's classification once the session completes.
 */
outcomeRouter.post(
  '/feedback/:sessionId/answer',
  requirePermission(Permission.FEEDBACK_ANSWER),
  validateParams(sessionIdParams),
  validateBody(answerSchema),
  async (request, response) => {
    sendData(
      response,
      await feedbackService.submitAnswer(
        tenantId(request),
        request.params.sessionId as string,
        auth(request).userId,
        request.body,
      ),
    );
  },
);

/** BRD 10 — the outcome is kept and the learning signal is deferred. */
outcomeRouter.post(
  '/feedback/:sessionId/skip',
  requirePermission(Permission.FEEDBACK_ANSWER),
  validateParams(sessionIdParams),
  async (request, response) => {
    sendData(
      response,
      await feedbackService.skipFeedback(
        tenantId(request),
        request.params.sessionId as string,
        auth(request).userId,
      ),
    );
  },
);
