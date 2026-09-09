import { childLogger } from '../../core/logger.js';
import { env } from '../../config/env.js';
import { getPrisma } from '../../db/prisma.js';
import type { QualityMode } from '../../generated/prisma/enums.js';

/**
 * Cost and time estimation (BRD 7.3).
 *
 * Two regimes, exactly as the BRD describes them:
 *
 *   Initial Estimate — a configurable default average, clearly reported as
 *                      approximate because it is an assumption, not a measurement.
 *   Learned Estimate — a rolling average of what completed leads actually cost
 *                      this tenant, split per quality mode once there is enough
 *                      history to be worth trusting.
 *
 * The distinction is surfaced in the response (`basis`, `sampleSize`) rather
 * than hidden, so nobody mistakes a seeded guess for a measurement.
 */

const log = childLogger('estimation');

export interface ModeDefaults {
  /** USD per completed lead. */
  costPerLead: number;
  /** Wall-clock seconds per completed lead, at the configured concurrency. */
  secondsPerLead: number;
}

/**
 * Seed assumptions, used until the tenant has real history.
 *
 * The BALANCED figure is anchored to the BRD 7.8 performance target — roughly
 * 100 balanced leads in 3-7 minutes, so about 1.8-4.2 seconds per lead; 3.0 is
 * the middle of that band. HIGH_QUALITY does more verification per lead and
 * MORE_LEADS does less, so they sit either side.
 *
 * These are product assumptions, not vendor facts. Override per deployment with
 * ESTIMATION_DEFAULTS_JSON once real numbers exist.
 */
const BUILT_IN_DEFAULTS: Record<QualityMode, ModeDefaults> = {
  HIGH_QUALITY: { costPerLead: 0.12, secondsPerLead: 5.0 },
  BALANCED: { costPerLead: 0.07, secondsPerLead: 3.0 },
  MORE_LEADS: { costPerLead: 0.04, secondsPerLead: 1.8 },
};

/** How many completed leads make a learned average worth preferring. */
const MIN_SAMPLE_FOR_LEARNED = 10;

/** How far back the rolling average looks. */
const ROLLING_WINDOW = 200;

function loadDefaults(): Record<QualityMode, ModeDefaults> {
  if (!env.ESTIMATION_DEFAULTS_JSON) return BUILT_IN_DEFAULTS;

  try {
    const parsed = JSON.parse(env.ESTIMATION_DEFAULTS_JSON) as Partial<Record<QualityMode, Partial<ModeDefaults>>>;
    const merged = { ...BUILT_IN_DEFAULTS };

    for (const mode of Object.keys(BUILT_IN_DEFAULTS) as QualityMode[]) {
      const override = parsed[mode];
      if (!override) continue;

      merged[mode] = {
        costPerLead: typeof override.costPerLead === 'number' ? override.costPerLead : merged[mode].costPerLead,
        secondsPerLead:
          typeof override.secondsPerLead === 'number' ? override.secondsPerLead : merged[mode].secondsPerLead,
      };
    }

    return merged;
  } catch (error) {
    log.error({ err: error }, 'ESTIMATION_DEFAULTS_JSON could not be parsed; using built-in defaults');
    return BUILT_IN_DEFAULTS;
  }
}

const DEFAULTS = loadDefaults();

export const defaultsFor = (mode: QualityMode): ModeDefaults => DEFAULTS[mode];

export interface RateEstimate {
  costPerLead: number;
  secondsPerLead: number;
  /** `initial` is a configured assumption; `learned` is measured history. */
  basis: 'initial' | 'learned';
  /** Completed leads the learned average was computed from. */
  sampleSize: number;
  /** Always true — BRD 7.3 requires the result to read as approximate. */
  approximate: true;
}

/**
 * The tenant's cost and speed per lead for one quality mode.
 *
 * Falls back to the seeded defaults until `MIN_SAMPLE_FOR_LEARNED` completed
 * leads exist, because an average over three leads is noise, not a forecast.
 */
export async function rateFor(companyId: string, mode: QualityMode): Promise<RateEstimate> {
  const prisma = getPrisma();
  const fallback = DEFAULTS[mode];

  const completed = await prisma.campaignLead.findMany({
    where: { campaign: { companyId, qualityMode: mode }, completedAt: { not: null } },
    select: { id: true, generatedAt: true, completedAt: true },
    orderBy: { completedAt: 'desc' },
    take: ROLLING_WINDOW,
  });

  if (completed.length < MIN_SAMPLE_FOR_LEARNED) {
    return {
      costPerLead: fallback.costPerLead,
      secondsPerLead: fallback.secondsPerLead,
      basis: 'initial',
      sampleSize: completed.length,
      approximate: true,
    };
  }

  const spend = await prisma.aiUsageLog.aggregate({
    where: { campaignLeadId: { in: completed.map(lead => lead.id) } },
    _sum: { totalCost: true },
  });

  const totalCost = Number(spend._sum.totalCost ?? 0);

  // Per-lead wall-clock, measured from generation start to completion.
  const durations = completed
    .filter(lead => lead.completedAt !== null)
    .map(lead => (lead.completedAt!.getTime() - lead.generatedAt.getTime()) / 1000)
    .filter(seconds => seconds > 0);

  const averageSeconds =
    durations.length > 0
      ? durations.reduce((sum, seconds) => sum + seconds, 0) / durations.length
      : fallback.secondsPerLead;

  return {
    // A zero total means every recorded call was free (the mock provider, or an
    // unpriced model). Reporting 0 would promise free generation, so the seeded
    // assumption is kept instead.
    costPerLead: totalCost > 0 ? totalCost / completed.length : fallback.costPerLead,
    secondsPerLead: averageSeconds,
    basis: totalCost > 0 ? 'learned' : 'initial',
    sampleSize: completed.length,
    approximate: true,
  };
}

export interface JobEstimate {
  requestedLeads: number;
  qualityMode: QualityMode;
  estimatedCost: number;
  /** A plus-or-minus band, because a point estimate reads as a promise. */
  estimatedCostRange: { low: number; high: number };
  estimatedSeconds: number;
  estimatedSecondsRange: { low: number; high: number };
  rate: RateEstimate;
}

/** Width of the reported band, either side of the point estimate. */
const UNCERTAINTY = { initial: 0.4, learned: 0.2 } as const;

/** FR-CA-04 — what a campaign will cost and how long it will take. */
export async function estimateJob(
  companyId: string,
  mode: QualityMode,
  requestedLeads: number,
): Promise<JobEstimate> {
  const rate = await rateFor(companyId, mode);
  const spread = UNCERTAINTY[rate.basis];

  const cost = rate.costPerLead * requestedLeads;
  const seconds = rate.secondsPerLead * requestedLeads;

  const round = (value: number, places: number) => Number(value.toFixed(places));

  return {
    requestedLeads,
    qualityMode: mode,
    estimatedCost: round(cost, 4),
    estimatedCostRange: { low: round(cost * (1 - spread), 4), high: round(cost * (1 + spread), 4) },
    estimatedSeconds: Math.round(seconds),
    estimatedSecondsRange: {
      low: Math.round(seconds * (1 - spread)),
      high: Math.round(seconds * (1 + spread)),
    },
    rate,
  };
}

/**
 * Floors a count that came out of a division.
 *
 * Binary floating point cannot represent most decimal costs exactly, so a
 * budget that divides evenly still lands just below the integer — 70 / 0.07 is
 * 999.9999999999999, and a plain `Math.floor` would tell the user their budget
 * buys 999 leads. The tolerance is far smaller than any real rounding error and
 * far larger than the representation gap.
 */
export const floorCount = (value: number): number => Math.floor(value + 1e-9);

export interface CapacityEstimate {
  monthlyBudget: number;
  qualityMode: QualityMode;
  leadsPerMonth: number;
  leadsPerWeek: number;
  leadsPerDay: number;
  range: { low: number; high: number };
  rate: RateEstimate;
}

/**
 * BRD 7.3 — the Budget-to-Leads calculator: how many leads a monthly budget buys.
 *
 * Days per month is fixed at 30 and weeks at 4.345 rather than using the real
 * calendar month, so the answer does not change simply because the user opened
 * the calculator in February.
 */
export async function estimateCapacity(
  companyId: string,
  mode: QualityMode,
  monthlyBudget: number,
): Promise<CapacityEstimate> {
  const rate = await rateFor(companyId, mode);
  const spread = UNCERTAINTY[rate.basis];

  const perMonth = rate.costPerLead > 0 ? monthlyBudget / rate.costPerLead : 0;

  return {
    monthlyBudget,
    qualityMode: mode,
    leadsPerMonth: floorCount(perMonth),
    leadsPerWeek: floorCount(perMonth / 4.345),
    leadsPerDay: floorCount(perMonth / 30),
    // A cheaper-than-expected lead buys more, so the low cost bound is the high
    // lead bound — the range is inverted on purpose.
    range: { low: floorCount(perMonth * (1 - spread)), high: floorCount(perMonth * (1 + spread)) },
    rate,
  };
}
