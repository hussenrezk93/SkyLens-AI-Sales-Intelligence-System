import { Router } from 'express';
import { sendCreated, sendData, sendPage } from '../../core/http.js';
import { validateBody, validateParams, validateQuery, validatedQuery } from '../../core/validate.js';
import { auth, tenantId } from '../../core/tenant.js';
import { Permission } from '../../core/permissions.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import * as campaignService from './campaign.service.js';
import * as connectorService from './connector.service.js';
import {
  campaignIdParams,
  campaignListQuery,
  connectorIdParams,
  createCampaignSchema,
  createConnectorSchema,
  estimateQuery,
  setCampaignSourcesSchema,
  updateCampaignSchema,
  updateConnectorSchema,
  type CampaignListQuery,
  type EstimateQuery,
} from './campaign.schemas.js';

/**
 * Campaign setup and source connectors (BRD 7.2, 7.4).
 *
 * Nothing here starts generation. BR-12 and FR-CA-05 require that to begin with
 * an explicit Generate Leads press, which lands in Part 6.
 */
export const campaignRouter: Router = Router();

campaignRouter.use(requireAuth);

// --- Source connectors ----------------------------------------------------

campaignRouter.get(
  '/connectors',
  requirePermission(Permission.CAMPAIGN_VIEW),
  async (request, response) => {
    sendData(response, await connectorService.listConnectors(tenantId(request)));
  },
);

campaignRouter.post(
  '/connectors',
  requirePermission(Permission.CONNECTOR_MANAGE),
  validateBody(createConnectorSchema),
  async (request, response) => {
    sendCreated(response, await connectorService.createConnector(tenantId(request), request.body));
  },
);

campaignRouter.patch(
  '/connectors/:connectorId',
  requirePermission(Permission.CONNECTOR_MANAGE),
  validateParams(connectorIdParams),
  validateBody(updateConnectorSchema),
  async (request, response) => {
    sendData(
      response,
      await connectorService.updateConnector(
        tenantId(request),
        request.params.connectorId as string,
        request.body,
      ),
    );
  },
);

// --- Campaigns ------------------------------------------------------------

campaignRouter.get(
  '/campaigns',
  requirePermission(Permission.CAMPAIGN_VIEW),
  validateQuery(campaignListQuery),
  async (request, response) => {
    const query = validatedQuery<CampaignListQuery>(request);
    const { items, meta } = await campaignService.listCampaigns(tenantId(request), query);
    sendPage(response, items, meta);
  },
);

campaignRouter.post(
  '/campaigns',
  requirePermission(Permission.CAMPAIGN_CREATE),
  validateBody(createCampaignSchema),
  async (request, response) => {
    sendCreated(
      response,
      await campaignService.createCampaign(tenantId(request), auth(request).userId, request.body),
    );
  },
);

campaignRouter.get(
  '/campaigns/:campaignId',
  requirePermission(Permission.CAMPAIGN_VIEW),
  validateParams(campaignIdParams),
  async (request, response) => {
    sendData(response, await campaignService.getCampaign(tenantId(request), request.params.campaignId as string));
  },
);

campaignRouter.patch(
  '/campaigns/:campaignId',
  requirePermission(Permission.CAMPAIGN_EDIT),
  validateParams(campaignIdParams),
  validateBody(updateCampaignSchema),
  async (request, response) => {
    sendData(
      response,
      await campaignService.updateCampaign(tenantId(request), request.params.campaignId as string, request.body),
    );
  },
);

/** Archives rather than deletes — BR-03 needs the history to stay readable. */
campaignRouter.delete(
  '/campaigns/:campaignId',
  requirePermission(Permission.CAMPAIGN_EDIT),
  validateParams(campaignIdParams),
  async (request, response) => {
    sendData(
      response,
      await campaignService.archiveCampaign(tenantId(request), request.params.campaignId as string),
    );
  },
);

/**
 * FR-CA-04 / AC-03 — the estimate shown before Generate: lead count, quality
 * mode, estimated time, estimated AI cost, and whether the budget allows it.
 * `?requestedLeads=` and `?qualityMode=` try a different shape without saving.
 */
campaignRouter.get(
  '/campaigns/:campaignId/estimate',
  requirePermission(Permission.CAMPAIGN_VIEW),
  validateParams(campaignIdParams),
  validateQuery(estimateQuery),
  async (request, response) => {
    const overrides = validatedQuery<EstimateQuery>(request);
    sendData(
      response,
      await campaignService.estimateCampaign(
        tenantId(request),
        request.params.campaignId as string,
        overrides,
      ),
    );
  },
);

campaignRouter.put(
  '/campaigns/:campaignId/sources',
  requirePermission(Permission.CAMPAIGN_EDIT),
  validateParams(campaignIdParams),
  validateBody(setCampaignSourcesSchema),
  async (request, response) => {
    sendData(
      response,
      await campaignService.setSources(tenantId(request), request.params.campaignId as string, request.body),
    );
  },
);
