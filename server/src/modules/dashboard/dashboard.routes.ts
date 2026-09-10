import { Router } from 'express';
import { sendData } from '../../core/http.js';
import { validateQuery, validatedQuery } from '../../core/validate.js';
import { auth, tenantId } from '../../core/tenant.js';
import { Permission, hasPermission } from '../../core/permissions.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import * as dashboardService from './dashboard.service.js';
import { dashboardQuery, type DashboardQuery } from './dashboard.schemas.js';

/**
 * Dashboard and KPIs (BRD 7.14, AC-14).
 *
 * Two endpoints, deliberately. The metric definitions come from the BRD and do
 * not depend on presentation; anything shaped by a design — time buckets,
 * drill-downs, per-card grouping — is left until that design exists rather than
 * being guessed at.
 */
export const dashboardRouter: Router = Router();

dashboardRouter.use(requireAuth);

/** Every BRD 7.14 domain. Filter with `?from=&to=&campaignId=`. */
dashboardRouter.get(
  '/dashboard',
  requirePermission(Permission.DASHBOARD_VIEW),
  validateQuery(dashboardQuery),
  async (request, response) => {
    const query = validatedQuery<DashboardQuery>(request);

    // BRD 5 — Admin sees spend, Sales does not.
    const includeSpend = hasPermission(auth(request).role, Permission.BUDGET_VIEW_FULL);

    sendData(response, await dashboardService.getDashboard(tenantId(request), query, { includeSpend }));
  },
);

/**
 * AC-14 — the headline KPI on its own, with the counts behind it.
 *
 * Separate because this one number decides whether the pilot passes (BRD 3),
 * and a figure that important should be inspectable rather than buried.
 */
dashboardRouter.get(
  '/dashboard/accuracy',
  requirePermission(Permission.DASHBOARD_VIEW),
  validateQuery(dashboardQuery),
  async (request, response) => {
    const query = validatedQuery<DashboardQuery>(request);
    sendData(response, await dashboardService.getAccuracy(tenantId(request), query));
  },
);
