import { Router } from 'express';
import { sendData, sendPage } from '../../core/http.js';
import { validateBody, validateParams, validateQuery, validatedQuery } from '../../core/validate.js';
import { auth, tenantId } from '../../core/tenant.js';
import { Permission } from '../../core/permissions.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import * as leadService from './lead.service.js';
import * as copilotService from './copilot.service.js';
import {
  campaignIdParams,
  copilotQuery,
  leadIdParams,
  leadListQuery,
  updateLeadSchema,
  type CopilotQuery,
  type LeadListQuery,
} from './lead.schemas.js';

/**
 * The sales workspace: lead list, lead detail and the Sales Copilot
 * (BRD 7.9, 7.10, 7.11).
 */
export const leadRouter: Router = Router();

leadRouter.use(requireAuth);

/** Leads across every campaign in the tenant. */
leadRouter.get(
  '/leads',
  requirePermission(Permission.LEAD_VIEW),
  validateQuery(leadListQuery),
  async (request, response) => {
    const query = validatedQuery<LeadListQuery>(request);
    const { items, meta } = await leadService.listLeads(tenantId(request), null, query);
    sendPage(response, items, meta);
  },
);

/** Leads in one campaign, sorted by score descending by default (BRD 7.9). */
leadRouter.get(
  '/campaigns/:campaignId/leads',
  requirePermission(Permission.LEAD_VIEW),
  validateParams(campaignIdParams),
  validateQuery(leadListQuery),
  async (request, response) => {
    const query = validatedQuery<LeadListQuery>(request);
    const { items, meta } = await leadService.listLeads(
      tenantId(request),
      request.params.campaignId as string,
      query,
    );
    sendPage(response, items, meta);
  },
);

/**
 * BRD 7.9 — the printable list. Returns every match rather than a page, capped,
 * and says so when the cap was reached.
 */
leadRouter.get(
  '/campaigns/:campaignId/leads/print',
  requirePermission(Permission.LEAD_PRINT),
  validateParams(campaignIdParams),
  validateQuery(leadListQuery),
  async (request, response) => {
    const query = validatedQuery<LeadListQuery>(request);
    sendData(
      response,
      await leadService.printableLeads(tenantId(request), request.params.campaignId as string, query),
    );
  },
);

/** AC-09 — overview, why, evidence, contacts, copilot and history. */
leadRouter.get(
  '/leads/:campaignLeadId',
  requirePermission(Permission.LEAD_VIEW),
  validateParams(leadIdParams),
  async (request, response) => {
    const campaignLeadId = request.params.campaignLeadId as string;
    const lead = await leadService.getLead(tenantId(request), campaignLeadId);

    // Recorded after the read succeeds, so a rejected access leaves no trace on
    // someone else's timeline. Failure to log must not fail the request.
    void leadService.recordView(campaignLeadId, auth(request).userId).catch(() => {});

    sendData(response, lead);
  },
);

/**
 * BRD 7.11 — move a lead along the pipeline, or add a note.
 * The score is not part of the input: BR-02 forbids editing it.
 */
leadRouter.patch(
  '/leads/:campaignLeadId',
  requirePermission(Permission.LEAD_VIEW),
  validateParams(leadIdParams),
  validateBody(updateLeadSchema),
  async (request, response) => {
    sendData(
      response,
      await leadService.updateLead(
        tenantId(request),
        request.params.campaignLeadId as string,
        auth(request).userId,
        request.body,
      ),
    );
  },
);

/**
 * BRD 7.10 — the Sales Copilot.
 *
 * POST rather than GET because a miss generates content and costs money; a
 * cached answer is returned when there is one, and `?refresh=true` forces a new
 * one.
 */
leadRouter.post(
  '/leads/:campaignLeadId/copilot',
  requirePermission(Permission.LEAD_VIEW),
  validateParams(leadIdParams),
  validateQuery(copilotQuery),
  async (request, response) => {
    const { refresh } = validatedQuery<CopilotQuery>(request);
    sendData(
      response,
      await copilotService.getCopilot(tenantId(request), request.params.campaignLeadId as string, { refresh }),
    );
  },
);
