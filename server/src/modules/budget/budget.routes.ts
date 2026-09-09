import { Router } from 'express';
import { sendData } from '../../core/http.js';
import { validateBody, validateQuery, validatedQuery } from '../../core/validate.js';
import { tenantId } from '../../core/tenant.js';
import { Permission, hasPermission } from '../../core/permissions.js';
import { auth } from '../../core/tenant.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import * as budgetService from './budget.service.js';
import { calculatorQuery, upsertBudgetSchema, type CalculatorQuery } from './budget.schemas.js';

/**
 * AI budget, spend and the Budget-to-Leads calculator (BRD 7.3, 7.15).
 *
 * BRD 5 grants Admin the full picture and Sales "a limited summary", so
 * `GET /budget` returns different shapes for the two roles rather than being
 * closed to Sales entirely — they still need to know whether there is room to
 * run a campaign.
 */
export const budgetRouter: Router = Router();

budgetRouter.use(requireAuth);

budgetRouter.get(
  '/budget',
  requirePermission(Permission.BUDGET_VIEW_SUMMARY),
  async (request, response) => {
    const view = await budgetService.getBudget(tenantId(request));
    const full = hasPermission(auth(request).role, Permission.BUDGET_VIEW_FULL);

    sendData(response, full ? view : budgetService.toSummary(view));
  },
);

budgetRouter.put(
  '/budget',
  requirePermission(Permission.BUDGET_MANAGE),
  validateBody(upsertBudgetSchema),
  async (request, response) => {
    sendData(response, await budgetService.upsertBudget(tenantId(request), request.body));
  },
);

/** Tokens, search calls and cost per operation for the current month. */
budgetRouter.get(
  '/budget/usage',
  requirePermission(Permission.BUDGET_VIEW_FULL),
  async (request, response) => {
    sendData(response, await budgetService.getUsageBreakdown(tenantId(request)));
  },
);

/**
 * BRD 7.3 — how many leads a monthly budget buys, per quality mode.
 * Available to Sales: it reports capacity, not spend.
 */
budgetRouter.get(
  '/budget/calculator',
  requirePermission(Permission.BUDGET_VIEW_SUMMARY),
  validateQuery(calculatorQuery),
  async (request, response) => {
    const { qualityMode, monthlyBudget } = validatedQuery<CalculatorQuery>(request);
    sendData(response, await budgetService.calculate(tenantId(request), qualityMode, monthlyBudget));
  },
);
