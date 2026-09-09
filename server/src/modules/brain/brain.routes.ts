import { Router } from 'express';
import { sendCreated, sendData } from '../../core/http.js';
import { validateBody, validateParams, validateQuery, validatedQuery } from '../../core/validate.js';
import { tenantId } from '../../core/tenant.js';
import { Permission } from '../../core/permissions.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import * as brainService from './brain.service.js';
import {
  createServiceSchema,
  patchBrainSchema,
  serviceIdParams,
  serviceListQuery,
  updateCompanySchema,
  updateServiceSchema,
  upsertBrainSchema,
} from './brain.schemas.js';

/**
 * Company profile, Company Brain and Service catalogue (BRD 7.1).
 *
 * Sales users read everything here — the Brain is the context they generate
 * campaigns from — but only Admins may change it (BRD 5).
 */
export const brainRouter: Router = Router();

brainRouter.use(requireAuth);

// --- Company profile ------------------------------------------------------

brainRouter.get('/company', requirePermission(Permission.COMPANY_VIEW), async (request, response) => {
  sendData(response, await brainService.getCompany(tenantId(request)));
});

brainRouter.patch(
  '/company',
  requirePermission(Permission.COMPANY_EDIT),
  validateBody(updateCompanySchema),
  async (request, response) => {
    sendData(response, await brainService.updateCompany(tenantId(request), request.body));
  },
);

/** Whether this tenant can start a campaign yet (AC-01). */
brainRouter.get('/company/readiness', requirePermission(Permission.COMPANY_VIEW), async (request, response) => {
  sendData(response, await brainService.getReadiness(tenantId(request)));
});

// --- Company Brain --------------------------------------------------------

brainRouter.get('/company/brain', requirePermission(Permission.BRAIN_VIEW), async (request, response) => {
  sendData(response, await brainService.getBrain(tenantId(request)));
});

brainRouter.put(
  '/company/brain',
  requirePermission(Permission.BRAIN_EDIT),
  validateBody(upsertBrainSchema),
  async (request, response) => {
    sendData(response, await brainService.upsertBrain(tenantId(request), request.body));
  },
);

brainRouter.patch(
  '/company/brain',
  requirePermission(Permission.BRAIN_EDIT),
  validateBody(patchBrainSchema),
  async (request, response) => {
    sendData(response, await brainService.patchBrain(tenantId(request), request.body));
  },
);

/**
 * FR-CB-05 — derive a structured profile, ICP and search context from the form.
 * Writes only to the `structured` slot; the user's own input is never replaced.
 */
brainRouter.post(
  '/company/brain/structure',
  requirePermission(Permission.BRAIN_EDIT),
  async (request, response) => {
    sendData(response, await brainService.structureBrain(tenantId(request)));
  },
);

// --- Services -------------------------------------------------------------

brainRouter.get(
  '/services',
  requirePermission(Permission.SERVICE_VIEW),
  validateQuery(serviceListQuery),
  async (request, response) => {
    const { includeInactive } = validatedQuery<{ includeInactive: boolean }>(request);
    sendData(response, await brainService.listServices(tenantId(request), includeInactive));
  },
);

brainRouter.get(
  '/services/:serviceId',
  requirePermission(Permission.SERVICE_VIEW),
  validateParams(serviceIdParams),
  async (request, response) => {
    sendData(response, await brainService.getService(tenantId(request), request.params.serviceId as string));
  },
);

brainRouter.post(
  '/services',
  requirePermission(Permission.SERVICE_MANAGE),
  validateBody(createServiceSchema),
  async (request, response) => {
    sendCreated(response, await brainService.createService(tenantId(request), request.body));
  },
);

brainRouter.patch(
  '/services/:serviceId',
  requirePermission(Permission.SERVICE_MANAGE),
  validateParams(serviceIdParams),
  validateBody(updateServiceSchema),
  async (request, response) => {
    sendData(
      response,
      await brainService.updateService(tenantId(request), request.params.serviceId as string, request.body),
    );
  },
);

/** Retires a service. Campaigns keep referencing it so history stays readable. */
brainRouter.delete(
  '/services/:serviceId',
  requirePermission(Permission.SERVICE_MANAGE),
  validateParams(serviceIdParams),
  async (request, response) => {
    sendData(
      response,
      await brainService.deactivateService(tenantId(request), request.params.serviceId as string),
    );
  },
);
