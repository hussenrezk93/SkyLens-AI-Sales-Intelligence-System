import { budgetExceeded } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { getPrisma } from '../../db/prisma.js';
import { estimateCapacity, estimateJob, floorCount } from './estimation.js';
import type { QualityMode } from '../../generated/prisma/enums.js';
import type { UpsertBudgetInput } from './budget.schemas.js';

/**
 * Monthly AI budget, spend tracking and cap enforcement
 * (BRD 7.15; BR-15; AC-15 — usage is recorded, a known cap is never passed,
 * and the calculator prefers real history over the seeded assumption).
 *
 * Two ceilings, because the BRD describes two different things:
 *
 *   monthlyLimit — the planned spend for the month. BRD 7.3 says a job known to
 *                  exceed the remaining monthly budget must not start, so this
 *                  blocks new work.
 *   hardLimit    — an optional absolute ceiling above the monthly plan, for a
 *                  tenant that wants headroom for an unusual month without
 *                  removing the guard entirely. Optional: with none set, the
 *                  monthly limit is the only ceiling.
 *
 * A tenant with no budget row for the month is unlimited. That is deliberate —
 * the product must not silently refuse to work because nobody has configured a
 * number yet — but the response says so plainly (`configured: false`).
 */

const log = childLogger('budget');

/** First day of the current month at UTC midnight — the budget period key. */
export function currentMonth(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export interface BudgetView {
  configured: boolean;
  month: string;
  currency: string;
  monthlyLimit: number;
  hardLimit: number | null;
  spent: number;
  remaining: number;
  utilisationPercent: number;
  status: 'ok' | 'warning' | 'exhausted';
}

/** Above this share of the monthly limit, the UI should warn (BRD 7.14). */
const WARNING_THRESHOLD = 0.8;

function toView(
  budget: { month: Date; currency: string; monthlyLimit: unknown; hardLimit: unknown; spentAmount: unknown } | null,
): BudgetView {
  if (!budget) {
    return {
      configured: false,
      month: currentMonth().toISOString().slice(0, 10),
      currency: 'USD',
      monthlyLimit: 0,
      hardLimit: null,
      spent: 0,
      remaining: 0,
      utilisationPercent: 0,
      status: 'ok',
    };
  }

  const monthlyLimit = Number(budget.monthlyLimit);
  const spent = Number(budget.spentAmount);
  const hardLimit = budget.hardLimit === null ? null : Number(budget.hardLimit);
  const remaining = Math.max(0, monthlyLimit - spent);
  const utilisation = monthlyLimit > 0 ? spent / monthlyLimit : 0;

  return {
    configured: true,
    month: budget.month.toISOString().slice(0, 10),
    currency: budget.currency,
    monthlyLimit,
    hardLimit,
    spent: Number(spent.toFixed(6)),
    remaining: Number(remaining.toFixed(6)),
    utilisationPercent: Math.round(utilisation * 1000) / 10,
    status: remaining <= 0 ? 'exhausted' : utilisation >= WARNING_THRESHOLD ? 'warning' : 'ok',
  };
}

export async function getBudget(companyId: string): Promise<BudgetView> {
  const budget = await getPrisma().budget.findUnique({
    where: { companyId_month: { companyId, month: currentMonth() } },
  });

  return toView(budget);
}

/**
 * BRD 5 — sales users see "a limited summary" rather than the full picture.
 * Absolute amounts are withheld; how much room is left is not.
 */
export function toSummary(view: BudgetView) {
  return {
    configured: view.configured,
    month: view.month,
    utilisationPercent: view.utilisationPercent,
    status: view.status,
    hasRemainingBudget: !view.configured || view.remaining > 0,
  };
}

export async function upsertBudget(companyId: string, input: UpsertBudgetInput): Promise<BudgetView> {
  const month = input.month ? new Date(`${input.month}-01T00:00:00.000Z`) : currentMonth();

  const budget = await getPrisma().budget.upsert({
    where: { companyId_month: { companyId, month } },
    update: {
      monthlyLimit: input.monthlyLimit,
      hardLimit: input.hardLimit ?? null,
      currency: input.currency,
    },
    create: {
      companyId,
      month,
      monthlyLimit: input.monthlyLimit,
      hardLimit: input.hardLimit ?? null,
      currency: input.currency,
    },
  });

  log.info({ companyId, monthlyLimit: input.monthlyLimit, hardLimit: input.hardLimit }, 'Budget updated');
  return toView(budget);
}

/** Recent spend broken down the way BRD 7.15 requires it to be recorded. */
export async function getUsageBreakdown(companyId: string) {
  const prisma = getPrisma();
  const since = currentMonth();

  const [byOperation, totals] = await Promise.all([
    prisma.aiUsageLog.groupBy({
      by: ['operationType'],
      where: { companyId, createdAt: { gte: since } },
      _sum: { totalCost: true, inputTokens: true, outputTokens: true, searchCalls: true },
      _count: { _all: true },
    }),
    prisma.aiUsageLog.aggregate({
      where: { companyId, createdAt: { gte: since } },
      _sum: { tokenCost: true, searchCost: true, totalCost: true, inputTokens: true, outputTokens: true, searchCalls: true },
      _count: { _all: true },
    }),
  ]);

  return {
    month: since.toISOString().slice(0, 10),
    totals: {
      calls: totals._count._all,
      inputTokens: totals._sum.inputTokens ?? 0,
      outputTokens: totals._sum.outputTokens ?? 0,
      searchCalls: totals._sum.searchCalls ?? 0,
      tokenCost: Number(totals._sum.tokenCost ?? 0),
      searchCost: Number(totals._sum.searchCost ?? 0),
      totalCost: Number(totals._sum.totalCost ?? 0),
    },
    byOperation: byOperation
      .map(row => ({
        operationType: row.operationType,
        calls: row._count._all,
        inputTokens: row._sum.inputTokens ?? 0,
        outputTokens: row._sum.outputTokens ?? 0,
        searchCalls: row._sum.searchCalls ?? 0,
        totalCost: Number(row._sum.totalCost ?? 0),
      }))
      .sort((a, b) => b.totalCost - a.totalCost),
  };
}

// ---------------------------------------------------------------------------
// Enforcement (BR-15)
// ---------------------------------------------------------------------------

export interface BudgetDecision {
  allowed: boolean;
  reason: 'no-budget-configured' | 'within-budget' | 'monthly-limit' | 'hard-limit';
  estimatedCost: number;
  budget: BudgetView;
  /** Spend after the job, if it were allowed to run. */
  projectedSpend: number;
}

/**
 * Decides whether a job of this estimated cost may start, without throwing.
 *
 * Used to show the consequence *before* the user presses Generate (FR-CA-04),
 * which is why it reports a decision rather than raising.
 */
export async function checkBudget(companyId: string, estimatedCost: number): Promise<BudgetDecision> {
  const budget = await getBudget(companyId);
  const projectedSpend = Number((budget.spent + estimatedCost).toFixed(6));

  if (!budget.configured) {
    return { allowed: true, reason: 'no-budget-configured', estimatedCost, budget, projectedSpend };
  }

  if (budget.hardLimit !== null && projectedSpend > budget.hardLimit) {
    return { allowed: false, reason: 'hard-limit', estimatedCost, budget, projectedSpend };
  }

  if (projectedSpend > budget.monthlyLimit) {
    return { allowed: false, reason: 'monthly-limit', estimatedCost, budget, projectedSpend };
  }

  return { allowed: true, reason: 'within-budget', estimatedCost, budget, projectedSpend };
}

/**
 * BR-15 — refuses a job that would pass a known ceiling.
 *
 * Enforced *before* any spend reaches the provider, which is the whole point:
 * a check that runs afterwards is an audit, not a cap.
 */
export async function assertBudgetAllows(companyId: string, estimatedCost: number): Promise<BudgetDecision> {
  const decision = await checkBudget(companyId, estimatedCost);

  if (!decision.allowed) {
    const ceiling = decision.reason === 'hard-limit' ? decision.budget.hardLimit : decision.budget.monthlyLimit;

    log.warn(
      { companyId, estimatedCost, spent: decision.budget.spent, ceiling, reason: decision.reason },
      'Blocked a job that would exceed the AI budget',
    );

    throw budgetExceeded(
      `This run is estimated at ${estimatedCost.toFixed(2)} ${decision.budget.currency}, which would take the month to ` +
        `${decision.projectedSpend.toFixed(2)} against a ${decision.reason === 'hard-limit' ? 'hard cap' : 'monthly limit'} ` +
        `of ${ceiling?.toFixed(2)}.`,
      {
        messageAr: 'الميزانية الشهرية المتبقية لا تكفي لتشغيل هذه الحملة',
        details: {
          reason: decision.reason,
          estimatedCost: decision.estimatedCost,
          spent: decision.budget.spent,
          remaining: decision.budget.remaining,
          monthlyLimit: decision.budget.monthlyLimit,
          hardLimit: decision.budget.hardLimit,
          currency: decision.budget.currency,
        },
      },
    );
  }

  return decision;
}

// ---------------------------------------------------------------------------
// Calculator (BRD 7.3)
// ---------------------------------------------------------------------------

/**
 * How many leads a monthly budget buys.
 *
 * With no budget supplied, the tenant's configured monthly limit is used — the
 * question "what can I get for what I already committed?" is the common one.
 */
export async function calculate(companyId: string, mode: QualityMode, monthlyBudget?: number) {
  const budget = await getBudget(companyId);
  const amount = monthlyBudget ?? budget.monthlyLimit;

  const [capacity, hundredLeads] = await Promise.all([
    estimateCapacity(companyId, mode, amount),
    estimateJob(companyId, mode, 100),
  ]);

  return {
    ...capacity,
    currency: budget.currency,
    /** What the tenant can still afford this month at the same rate. */
    remainingThisMonth: budget.configured
      ? floorCount(budget.remaining / Math.max(capacity.rate.costPerLead, Number.EPSILON))
      : null,
    /** A concrete reference point, since BRD 7.8 talks in units of 100 leads. */
    per100Leads: {
      estimatedCost: hundredLeads.estimatedCost,
      estimatedSeconds: hundredLeads.estimatedSeconds,
    },
  };
}
