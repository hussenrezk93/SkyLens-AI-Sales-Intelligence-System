import { z } from 'zod';
import { paginationQuery } from '../../core/http.js';
import type { PatternStage } from '../../generated/prisma/enums.js';

/**
 * The learning engine (BRD 7.13).
 *
 * Signals accumulate into patterns; patterns climb a ladder; only the top of
 * that ladder is put to an Admin, and only what the Admin accepts is allowed to
 * change anything (BR-10, BR-11).
 */

export const signalType = z.enum([
  'WRONG_FIT_REASON',
  'WIN_DRIVER',
  'LOSS_DRIVER',
  'CONTACT_QUALITY',
  'TIMING',
  'PRICE_SENSITIVITY',
  'EXISTING_PROVIDER',
  'ICP_ADJUSTMENT',
  'SOURCE_QUALITY',
  'EVIDENCE_QUALITY',
  'OTHER',
]);

export const patternStage = z.enum(['NEW_SIGNAL', 'EMERGING_PATTERN', 'STRONG_PATTERN', 'CONFIRMED_INSIGHT']);
export const insightStatus = z.enum(['NEW', 'ACCEPTED', 'IGNORED']);

/**
 * What an accepted rule is allowed to do.
 *
 * Deliberately narrow. BRD 7.13 permits a learning rule to affect search,
 * exclusion and scoring — it does not permit rewriting the Company Brain, and
 * it never touches a score that has already been computed.
 */
export const ruleAction = z.enum([
  /** Drop these results during discovery entirely. */
  'EXCLUDE',
  /** Keep them, but score them lower. */
  'DEPRIORITISE',
  /** Score them higher. */
  'PRIORITISE',
  /** Add a term to the search strategy (FR-DD-01). */
  'ADD_SEARCH_TERM',
]);

/**
 * The concrete effect a pattern proposes.
 *
 * `dimension` and `value` mirror the shape of a signal subject, e.g.
 * `industry` + `retail` from the subject `industry:retail`.
 */
export const proposedRuleSchema = z.object({
  action: ruleAction,
  dimension: z.string().min(1).max(60),
  value: z.string().min(1).max(200),
  /** For DEPRIORITISE / PRIORITISE: how much Customer Fit moves, -1..1. */
  weightDelta: z.number().min(-1).max(1).default(0),
  note: z.string().max(500).default(''),
});
export type ProposedRule = z.infer<typeof proposedRuleSchema>;

/** What the AI returns when it summarises a cluster of signals. */
export const patternSummarySchema = z.object({
  summary: z.string().min(1).max(1000),
  /** Null when the signals do not justify changing anything. */
  proposedRule: proposedRuleSchema.nullable(),
  /** Why this is worth an Admin's attention, or why it is not. */
  reasoning: z.string().max(1000).default(''),
});
export type PatternSummary = z.infer<typeof patternSummarySchema>;

// --- Query and mutation shapes --------------------------------------------

export const insightListQuery = paginationQuery.extend({
  status: insightStatus.optional(),
  stage: patternStage.optional(),
  signalType: signalType.optional(),
  serviceId: z.string().uuid().optional(),
  /** Only patterns that have reached the Admin-review threshold. */
  reviewableOnly: z
    .enum(['true', 'false'])
    .default('false')
    .transform(value => value === 'true'),
});
export type InsightListQuery = z.infer<typeof insightListQuery>;

export const signalListQuery = paginationQuery.extend({
  signalType: signalType.optional(),
  subject: z.string().max(300).optional(),
  insightId: z.string().uuid().optional(),
});
export type SignalListQuery = z.infer<typeof signalListQuery>;

export const insightIdParams = z.object({ insightId: z.string().uuid('Invalid insight id') });

export const decideSchema = z.object({
  decision: z.enum(['ACCEPT', 'IGNORE']),
  /** Recorded on the insight so a later reader knows why (BRD 11). */
  note: z.string().trim().max(1000).optional(),
  /**
   * Lets an Admin accept the pattern while adjusting what it does — the
   * evidence can be sound while the proposed weight is too aggressive.
   */
  ruleOverride: proposedRuleSchema.optional(),
});
export type DecideInput = z.infer<typeof decideSchema>;

/**
 * Stage thresholds (BRD 7.13, and BRD 16 leaves the numbers to design).
 *
 * The shape of the ladder is what matters: one piece of feedback is never a
 * rule (BR-10), and nothing reaches an Admin until repetition and confidence
 * both hold up. The numbers are configuration, not doctrine — raise them once
 * there is enough real history to calibrate against.
 */
export interface StageThreshold {
  minSignals: number;
  minConfidence: number;
}

export const DEFAULT_THRESHOLDS: Record<Exclude<PatternStage, 'NEW_SIGNAL'>, StageThreshold> = {
  EMERGING_PATTERN: { minSignals: 3, minConfidence: 0.4 },
  STRONG_PATTERN: { minSignals: 5, minConfidence: 0.6 },
  CONFIRMED_INSIGHT: { minSignals: 8, minConfidence: 0.7 },
};

/**
 * Only a confirmed insight may be accepted.
 *
 * BRD 7.13 puts "ready for Admin review" at Confirmed Insight, and BR-10 exists
 * precisely to stop a handful of calls from changing how the product searches.
 * An Admin can always ignore earlier — refusing advice needs no evidence.
 */
export const ACCEPTABLE_STAGE: PatternStage = 'CONFIRMED_INSIGHT';
