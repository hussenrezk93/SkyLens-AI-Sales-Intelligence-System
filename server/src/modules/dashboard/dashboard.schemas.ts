import { z } from 'zod';
import type { OutcomeType } from '../../generated/prisma/enums.js';

/**
 * Dashboard and KPIs (BRD 7.14, 7.15 and the pilot plan in BRD 15).
 */

export const dashboardQuery = z.object({
  /** ISO dates. Omit both for all time. */
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  campaignId: z.string().uuid().optional(),
  /**
   * BR-05 — simulated leads are fabricated, so they must not silently inflate
   * a KPI. Excluded by default; the flag is here to inspect them deliberately.
   */
  includeSimulated: z
    .enum(['true', 'false'])
    .default('false')
    .transform(value => value === 'true'),
});
export type DashboardQuery = z.infer<typeof dashboardQuery>;

export const campaignIdParams = z.object({ campaignId: z.string().uuid('Invalid campaign id') });

/**
 * Which outcomes count as a *fit review* (BRD 7.14, BRD 15).
 *
 * The headline KPI's definition ends with a sentence that decides this file:
 * "unreviewed leads do not enter the denominator". So the question each outcome
 * has to answer is not "did it close?" but "did a human actually judge whether
 * this was the right company to approach?"
 *
 * NO_ANSWER and COULD_NOT_REACH are deliberately absent. Nobody spoke to them,
 * so nobody assessed fit — counting them either way would be inventing a
 * judgement that was never made, and BR-08 already refuses to read silence as a
 * verdict.
 */
export const FIT_REVIEWED_OUTCOMES: OutcomeType[] = [
  'WON',
  'INTERESTED',
  'FOLLOW_UP',
  'LOST',
  'NOT_INTERESTED',
  'EXISTING_PROVIDER',
  'WRONG_FIT',
];

/**
 * Of those, the ones where the lead was a legitimate company to approach.
 *
 * Losing on price or timing does not make the targeting wrong — the lead was
 * the right kind of business, and the deal failed for another reason. Only
 * WRONG_FIT says the product picked the wrong company.
 */
export const SUITABLE_FIT_OUTCOMES: OutcomeType[] = [
  'WON',
  'INTERESTED',
  'FOLLOW_UP',
  'LOST',
  'NOT_INTERESTED',
  'EXISTING_PROVIDER',
];

/** BRD 3 and 15 — the pilot must reach at least this before automation grows. */
export const ACCURACY_TARGET = 0.75;

/** BRD 7.8 — roughly 100 balanced leads in three to seven minutes. */
export const GENERATION_TIME_TARGET = {
  leads: 100,
  minSeconds: 180,
  maxSeconds: 420,
} as const;
