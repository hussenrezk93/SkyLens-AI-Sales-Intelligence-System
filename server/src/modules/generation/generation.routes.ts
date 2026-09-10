import { Router } from 'express';
import { z } from 'zod';
import { sendData } from '../../core/http.js';
import { validateBody, validateParams } from '../../core/validate.js';
import { tenantId } from '../../core/tenant.js';
import { Permission } from '../../core/permissions.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import * as generationService from './generation.service.js';

/**
 * Generate Leads, job progress and Retry Remaining (BRD 7.8).
 *
 * Progress is polled rather than streamed. A job runs for minutes and the UI
 * shows a coarse X/Y counter, so a poll every few seconds carries the same
 * information as a socket at a fraction of the operational cost; streaming can
 * be added later without changing this contract.
 */
export const generationRouter: Router = Router();

generationRouter.use(requireAuth);

const campaignIdParams = z.object({ campaignId: z.string().uuid('Invalid campaign id') });
const jobIdParams = z.object({ jobId: z.string().uuid('Invalid job id') });

const generateSchema = z.object({
  /** Makes a resubmitted press return the original job instead of paying twice. */
  idempotencyKey: z.string().min(8).max(120).optional(),
});

generationRouter.post(
  '/campaigns/:campaignId/generate',
  requirePermission(Permission.LEADS_GENERATE),
  validateParams(campaignIdParams),
  validateBody(generateSchema),
  async (request, response) => {
    const job = await generationService.startGeneration(
      tenantId(request),
      request.params.campaignId as string,
      { idempotencyKey: request.body.idempotencyKey },
    );
    sendData(response, job, 202);
  },
);

generationRouter.get(
  '/campaigns/:campaignId/jobs',
  requirePermission(Permission.CAMPAIGN_VIEW),
  validateParams(campaignIdParams),
  async (request, response) => {
    sendData(response, await generationService.listJobs(tenantId(request), request.params.campaignId as string));
  },
);

generationRouter.get(
  '/jobs/:jobId',
  requirePermission(Permission.CAMPAIGN_VIEW),
  validateParams(jobIdParams),
  async (request, response) => {
    sendData(response, await generationService.getJob(tenantId(request), request.params.jobId as string));
  },
);

/** FR-GN-06 / AC-16 — continue the same job; finished leads are not redone. */
generationRouter.post(
  '/jobs/:jobId/retry',
  requirePermission(Permission.LEADS_GENERATE),
  validateParams(jobIdParams),
  async (request, response) => {
    sendData(response, await generationService.retryRemaining(tenantId(request), request.params.jobId as string), 202);
  },
);

generationRouter.post(
  '/jobs/:jobId/stop',
  requirePermission(Permission.LEADS_GENERATE),
  validateParams(jobIdParams),
  async (request, response) => {
    sendData(response, await generationService.stopJob(tenantId(request), request.params.jobId as string));
  },
);

/** BRD 17 — which connector was queried, with what, and what came back. */
generationRouter.get(
  '/jobs/:jobId/source-runs',
  requirePermission(Permission.CAMPAIGN_VIEW),
  validateParams(jobIdParams),
  async (request, response) => {
    sendData(response, await generationService.getSourceRuns(tenantId(request), request.params.jobId as string));
  },
);
