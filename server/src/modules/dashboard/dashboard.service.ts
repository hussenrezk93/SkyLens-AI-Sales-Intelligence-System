import { notFound } from '../../core/errors.js';
import { getPrisma } from '../../db/prisma.js';
import { getBudget } from '../budget/budget.service.js';
import { getLearningSummary } from '../learning/learning.service.js';
import {
  ACCURACY_TARGET,
  FIT_REVIEWED_OUTCOMES,
  GENERATION_TIME_TARGET,
  SUITABLE_FIT_OUTCOMES,
  type DashboardQuery,
} from './dashboard.schemas.js';
import type { Prisma } from '../../generated/prisma/client.js';

/**
 * Dashboard KPIs (BRD 7.14, and the pilot plan in BRD 15).
 *
 * Deliberately just the numbers. The metric definitions come from the BRD and
 * do not depend on how anything is drawn, so they are computed here; anything
 * shaped by a design — time buckets for charts, drill-downs, per-card grouping
 * — waits for that design rather than being guessed at now.
 */

/** A rate, with the counts it came from, so a reader can check the arithmetic. */
interface Rate {
  value: number | null;
  numerator: number;
  denominator: number;
}

const rate = (numerator: number, denominator: number): Rate => ({
  // Null, not zero: "no data yet" and "zero percent" are different answers, and
  // showing 0% for an empty pilot would read as failure rather than absence.
  value: denominator > 0 ? Number((numerator / denominator).toFixed(4)) : null,
  numerator,
  denominator,
});

function leadWhere(companyId: string, query: DashboardQuery): Prisma.CampaignLeadWhereInput {
  return {
    campaign: { companyId, ...(query.campaignId ? { id: query.campaignId } : {}) },
    ...(query.includeSimulated ? {} : { isSimulated: false }),
    ...(query.from || query.to
      ? {
          generatedAt: {
            ...(query.from ? { gte: query.from } : {}),
            ...(query.to ? { lte: query.to } : {}),
          },
        }
      : {}),
  };
}

/**
 * The headline KPI (BRD 7.14, AC-14).
 *
 *   AI-qualified leads sales confirmed were a suitable fit
 *   ÷ AI-qualified leads that were actually reviewed for fit
 *
 * The denominator is the whole point. The BRD's definition ends with
 * "unreviewed leads do not enter the denominator", so a lead that was generated
 * and never called is not counted as a failure — and a lead nobody could reach
 * is not counted at all, because no one judged whether it was the right company
 * (BR-08).
 */
export async function getAccuracy(companyId: string, query: DashboardQuery) {
  const prisma = getPrisma();
  const base = leadWhere(companyId, query);

  const qualified: Prisma.CampaignLeadWhereInput = { ...base, qualificationStatus: 'QUALIFIED' };

  const [totalQualified, reviewed, suitable, wrongFit] = await Promise.all([
    prisma.campaignLead.count({ where: qualified }),
    prisma.campaignLead.count({
      where: { ...qualified, salesOutcomes: { some: { outcomeType: { in: FIT_REVIEWED_OUTCOMES } } } },
    }),
    prisma.campaignLead.count({
      where: { ...qualified, salesOutcomes: { some: { outcomeType: { in: SUITABLE_FIT_OUTCOMES } } } },
    }),
    prisma.campaignLead.count({
      where: { ...qualified, salesOutcomes: { some: { outcomeType: 'WRONG_FIT' } } },
    }),
  ]);

  const accuracy = rate(suitable, reviewed);

  return {
    salesValidatedLeadAccuracy: accuracy,
    target: ACCURACY_TARGET,
    meetsTarget: accuracy.value === null ? null : accuracy.value >= ACCURACY_TARGET,
    /** BRD 15 — the diagnostic counterpart, on the same denominator. */
    wrongFitRate: rate(wrongFit, reviewed),
    breakdown: {
      aiQualified: totalQualified,
      reviewedForFit: reviewed,
      /** Excluded from the denominator by definition, and reported so. */
      notYetReviewed: totalQualified - reviewed,
      confirmedSuitable: suitable,
      confirmedWrongFit: wrongFit,
    },
    definition:
      'Suitable AI-qualified leads divided by AI-qualified leads reviewed for fit. Leads nobody has reviewed are excluded from the denominator; a lead nobody could reach was never reviewed.',
  };
}

/** BRD 7.14 — Generation: volume, quality of output and how long it took. */
async function getGeneration(companyId: string, query: DashboardQuery) {
  const prisma = getPrisma();
  const where = leadWhere(companyId, query);

  const [total, byStatus, byVerification, scoreStats, jobs] = await Promise.all([
    prisma.campaignLead.count({ where }),
    prisma.campaignLead.groupBy({ by: ['qualificationStatus'], where, _count: { _all: true } }),
    prisma.campaignLead.groupBy({ by: ['verificationStatus'], where, _count: { _all: true } }),
    prisma.campaignLead.aggregate({ where, _avg: { score: true }, _max: { score: true }, _min: { score: true } }),
    prisma.generationJob.findMany({
      where: {
        companyId,
        ...(query.campaignId ? { campaignId: query.campaignId } : {}),
        status: { in: ['COMPLETED', 'PARTIAL'] },
        startedAt: { not: null },
        completedAt: { not: null },
        ...(query.from || query.to
          ? { createdAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } }
          : {}),
      },
      select: { startedAt: true, completedAt: true, firstLeadReadyAt: true, completedLeads: true },
      take: 200,
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  const statusCount = (status: string) =>
    byStatus.find(row => row.qualificationStatus === status)?._count._all ?? 0;
  const verificationCount = (status: string) =>
    byVerification.find(row => row.verificationStatus === status)?._count._all ?? 0;

  // BRD 15 — Generation Time and First Lead Time, measured rather than promised.
  const durations = jobs
    .filter(job => job.completedLeads > 0)
    .map(job => ({
      seconds: (job.completedAt!.getTime() - job.startedAt!.getTime()) / 1000,
      leads: job.completedLeads,
      firstLeadSeconds: job.firstLeadReadyAt
        ? (job.firstLeadReadyAt.getTime() - job.startedAt!.getTime()) / 1000
        : null,
    }));

  const average = (values: number[]) =>
    values.length > 0 ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1)) : null;

  // Normalised per 100 leads so runs of different sizes are comparable, which
  // is the only way the BRD 7.8 target means anything.
  const per100 = average(durations.map(job => (job.seconds / job.leads) * 100));

  return {
    leadsGenerated: total,
    qualified: statusCount('QUALIFIED'),
    review: statusCount('REVIEW'),
    lowPriority: statusCount('LOW_PRIORITY'),
    verified: verificationCount('VERIFIED'),
    partiallyVerified: verificationCount('PARTIALLY_VERIFIED'),
    needsReview: verificationCount('NEEDS_REVIEW'),
    averageScore: scoreStats._avg.score === null ? null : Number(scoreStats._avg.score.toFixed(1)),
    highestScore: scoreStats._max.score,
    lowestScore: scoreStats._min.score,
    generationTime: {
      jobsMeasured: durations.length,
      averageSecondsPer100Leads: per100,
      averageFirstLeadSeconds: average(
        durations
          .map(job => job.firstLeadSeconds)
          .filter((value): value is number => value !== null),
      ),
      target: GENERATION_TIME_TARGET,
      meetsTarget:
        per100 === null
          ? null
          : per100 >= GENERATION_TIME_TARGET.minSeconds && per100 <= GENERATION_TIME_TARGET.maxSeconds,
    },
  };
}

/** BRD 7.14 — Sales: what happened after contact. */
async function getSales(companyId: string, query: DashboardQuery) {
  const prisma = getPrisma();
  const leads = leadWhere(companyId, query);

  const [contacted, byOutcome, dueFollowUps] = await Promise.all([
    prisma.campaignLead.count({ where: { ...leads, salesOutcomes: { some: {} } } }),
    prisma.salesOutcome.groupBy({
      by: ['outcomeType'],
      where: { campaignLead: leads },
      _count: { _all: true },
    }),
    prisma.salesOutcome.count({
      where: { campaignLead: leads, outcomeType: 'FOLLOW_UP', followUpAt: { not: null, lte: new Date() } },
    }),
  ]);

  const count = (outcome: string) => byOutcome.find(row => row.outcomeType === outcome)?._count._all ?? 0;

  const won = count('WON');
  const interested = count('INTERESTED');
  const followUp = count('FOLLOW_UP');

  return {
    contacted,
    outcomes: {
      won,
      lost: count('LOST'),
      interested,
      followUp,
      notInterested: count('NOT_INTERESTED'),
      wrongFit: count('WRONG_FIT'),
      existingProvider: count('EXISTING_PROVIDER'),
      /** BR-08 — reported separately; these are not losses. */
      noAnswer: count('NO_ANSWER'),
      couldNotReach: count('COULD_NOT_REACH'),
    },
    overdueFollowUps: dueFollowUps,
    // BRD 15 — business performance, on contacted leads rather than on all
    // generated ones: a lead nobody called says nothing about conversion.
    rates: {
      won: rate(won, contacted),
      interested: rate(interested, contacted),
      followUp: rate(followUp, contacted),
    },
  };
}

/** BRD 7.14 — Quality: how sound the generated data was. */
async function getQuality(companyId: string, query: DashboardQuery) {
  const prisma = getPrisma();
  const where = leadWhere(companyId, query);

  const usableContact: Prisma.LeadContactWhereInput = {
    OR: [{ businessEmail: { not: null } }, { businessPhone: { not: null } }],
  };

  const [total, verified, withContact, withDecisionMaker, accuracy] = await Promise.all([
    prisma.campaignLead.count({ where }),
    prisma.campaignLead.count({ where: { ...where, verificationStatus: 'VERIFIED' } }),
    prisma.campaignLead.count({ where: { ...where, lead: { contacts: { some: usableContact } } } }),
    prisma.campaignLead.count({
      where: { ...where, lead: { contacts: { some: { isDecisionMaker: true, name: { not: null } } } } },
    }),
    getAccuracy(companyId, query),
  ]);

  return {
    salesValidatedLeadAccuracy: accuracy.salesValidatedLeadAccuracy,
    target: accuracy.target,
    meetsTarget: accuracy.meetsTarget,
    wrongFitRate: accuracy.wrongFitRate,
    verificationRate: rate(verified, total),
    // BRD 15 calls these diagnostics, not gates: a lead with no contact is not
    // disqualified (BR-04), it just tells us something about the sources.
    contactabilityRate: rate(withContact, total),
    decisionMakerFoundRate: rate(withDecisionMaker, total),
  };
}

/** BRD 7.14 / 7.15 — AI usage and what it bought. */
async function getAiUsage(companyId: string, query: DashboardQuery) {
  const prisma = getPrisma();
  const leads = leadWhere(companyId, query);

  const [budget, usage, completedLeads] = await Promise.all([
    getBudget(companyId),
    prisma.aiUsageLog.aggregate({
      where: {
        companyId,
        ...(query.campaignId ? { campaignId: query.campaignId } : {}),
        ...(query.from || query.to
          ? { createdAt: { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) } }
          : {}),
      },
      _sum: { totalCost: true, tokenCost: true, searchCost: true, inputTokens: true, outputTokens: true, searchCalls: true },
      _count: { _all: true },
    }),
    prisma.campaignLead.count({ where: { ...leads, completedAt: { not: null } } }),
  ]);

  const totalCost = Number(usage._sum.totalCost ?? 0);

  return {
    monthlySpend: budget.spent,
    monthlyLimit: budget.monthlyLimit,
    remainingBudget: budget.remaining,
    currency: budget.currency,
    budgetConfigured: budget.configured,
    budgetStatus: budget.status,
    periodCost: Number(totalCost.toFixed(6)),
    /** BRD 15 — feeds the Budget-to-Leads calculator. */
    averageCostPerCompletedLead:
      completedLeads > 0 ? Number((totalCost / completedLeads).toFixed(6)) : null,
    completedLeads,
    calls: usage._count._all,
    // BRD 7.15 requires the components to stay separable.
    tokenCost: Number(usage._sum.tokenCost ?? 0),
    searchCost: Number(usage._sum.searchCost ?? 0),
    inputTokens: usage._sum.inputTokens ?? 0,
    outputTokens: usage._sum.outputTokens ?? 0,
    searchCalls: usage._sum.searchCalls ?? 0,
  };
}

/** BRD 7.14 — Learning: how much the engine has, and what awaits a decision. */
async function getLearning(companyId: string) {
  const summary = await getLearningSummary(companyId);

  return {
    newSignals: summary.signals.last30Days,
    totalSignals: summary.signals.total,
    emergingPatterns: summary.patterns.emerging,
    strongPatterns: summary.patterns.strong,
    confirmedInsights: summary.patterns.confirmed,
    pendingAdminReview: summary.decisions.pendingAdminReview,
    acceptedRules: summary.decisions.accepted,
    ignoredPatterns: summary.decisions.ignored,
  };
}

/**
 * The whole dashboard (BRD 7.14).
 *
 * `aiUsage` is returned only to callers allowed the full budget picture; BRD 5
 * gives Sales a limited summary, and spend figures are the part that differs.
 */
export async function getDashboard(
  companyId: string,
  query: DashboardQuery,
  options: { includeSpend: boolean },
) {
  if (query.campaignId) {
    const campaign = await getPrisma().campaign.findUnique({
      where: { id: query.campaignId },
      select: { companyId: true },
    });

    if (!campaign || campaign.companyId !== companyId) {
      throw notFound('Campaign not found', { messageAr: 'الحملة غير موجودة' });
    }
  }

  const [generation, sales, quality, learning, aiUsage] = await Promise.all([
    getGeneration(companyId, query),
    getSales(companyId, query),
    getQuality(companyId, query),
    getLearning(companyId),
    options.includeSpend ? getAiUsage(companyId, query) : Promise.resolve(null),
  ]);

  return {
    range: {
      from: query.from ?? null,
      to: query.to ?? null,
      campaignId: query.campaignId ?? null,
      /** Stated because it changes every number below it (BR-05). */
      includesSimulated: query.includeSimulated,
    },
    generation,
    sales,
    quality,
    learning,
    aiUsage,
  };
}
