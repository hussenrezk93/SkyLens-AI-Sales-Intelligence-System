import { z } from 'zod';
import type { OutcomeType, SalesState } from '../../generated/prisma/enums.js';

/**
 * Sales outcomes and adaptive feedback (BRD 7.11, 7.12).
 */

export const outcomeType = z.enum([
  'WON',
  'LOST',
  'INTERESTED',
  'FOLLOW_UP',
  'NOT_INTERESTED',
  'NO_ANSWER',
  'WRONG_FIT',
  'EXISTING_PROVIDER',
  'COULD_NOT_REACH',
]);

export const reasonCode = z.enum([
  'PRICE',
  'TIMING',
  'NO_NEED',
  'WRONG_FIT',
  'EXISTING_PROVIDER',
  'NO_BUDGET',
  'NO_DECISION_MAKER',
  'WRONG_CONTACT',
  'BAD_CONTACT_DETAILS',
  'NOT_THE_RIGHT_INDUSTRY',
  'COMPANY_TOO_SMALL',
  'COMPANY_TOO_LARGE',
  'WRONG_LOCATION',
  'OTHER',
]);

/**
 * BR-08 — the outcome-to-state map.
 *
 * NO_ANSWER and COULD_NOT_REACH deliberately land on CONTACT_ATTEMPTED, not
 * CLOSED_LOST. Nobody has said no; the phone rang out. Treating silence as a
 * loss would poison every downstream metric and teach the learning engine that
 * a business which never picked up was a bad fit.
 */
export const OUTCOME_TO_SALES_STATE: Record<OutcomeType, SalesState> = {
  WON: 'CLOSED_WON',
  LOST: 'CLOSED_LOST',
  NOT_INTERESTED: 'CLOSED_LOST',
  WRONG_FIT: 'CLOSED_LOST',
  INTERESTED: 'NEGOTIATING',
  FOLLOW_UP: 'FOLLOW_UP_NEEDED',
  /** An existing supplier is a timing problem, not a dead lead (BRD 7.12). */
  EXISTING_PROVIDER: 'FOLLOW_UP_NEEDED',
  NO_ANSWER: 'CONTACT_ATTEMPTED',
  COULD_NOT_REACH: 'CONTACT_ATTEMPTED',
};

/** Outcomes that close the lead, for the dashboard and the learning engine. */
export const TERMINAL_OUTCOMES: OutcomeType[] = ['WON', 'LOST', 'NOT_INTERESTED', 'WRONG_FIT'];

export const recordOutcomeSchema = z
  .object({
    outcomeType,
    /** Optional here; the feedback agent is what digs for the reason. */
    reasonCode: reasonCode.optional(),
    /** Stored exactly as typed and never rewritten (BR-07, BRD 12). */
    freeTextNote: z.string().trim().max(4000).optional(),
    /** ISO date. Required for FOLLOW_UP (AC-10). */
    followUpAt: z.coerce.date().optional(),
  })
  .refine(value => value.outcomeType !== 'FOLLOW_UP' || value.followUpAt !== undefined, {
    message: 'A follow-up date is required when the outcome is FOLLOW_UP',
    path: ['followUpAt'],
  })
  .refine(value => value.followUpAt === undefined || value.followUpAt.getTime() > Date.now() - 86_400_000, {
    message: 'The follow-up date cannot be in the past',
    path: ['followUpAt'],
  });
export type RecordOutcomeInput = z.infer<typeof recordOutcomeSchema>;

export const leadIdParams = z.object({ campaignLeadId: z.string().uuid('Invalid lead id') });
export const outcomeIdParams = z.object({ outcomeId: z.string().uuid('Invalid outcome id') });
export const sessionIdParams = z.object({ sessionId: z.string().uuid('Invalid session id') });

export const questionType = z.enum(['SINGLE_CHOICE', 'MULTI_CHOICE', 'FREE_TEXT', 'BOOLEAN', 'DATE', 'SCALE']);

export const answerSchema = z
  .object({
    /** Which question is being answered, so a stale client cannot skip ahead. */
    sequenceNo: z.number().int().min(1).max(10),
    /** The user's words, kept verbatim (BR-07). */
    answerText: z.string().trim().max(4000).optional(),
    /** The selected option(s) for a choice question. */
    selected: z.array(z.string().max(200)).max(10).optional(),
  })
  .refine(value => Boolean(value.answerText) || (value.selected?.length ?? 0) > 0, {
    message: 'An answer is required',
  });
export type AnswerInput = z.infer<typeof answerSchema>;

/**
 * The question plan the agent produces (BRD 7.12).
 *
 * BR-09 caps it at five; the agent is expected to use two or three.
 */
export const questionPlanSchema = z.object({
  questions: z
    .array(
      z.object({
        text: z.string().min(3).max(400),
        type: questionType,
        options: z.array(z.string().min(1).max(200)).max(10).default([]),
        /** What this question is trying to establish, for the audit trail. */
        purpose: z.string().min(1).max(200),
      }),
    )
    .min(1)
    .max(5),
  rationale: z.string().max(1000).default(''),
});
export type QuestionPlan = z.infer<typeof questionPlanSchema>;

/**
 * The agent's structured read of a completed session.
 *
 * `rawNotePreserved` is not decoration: BRD 12 requires the user's original
 * words to be stored apart from any AI interpretation, so the classification
 * lives here and the note stays where the user put it.
 */
export const classificationSchema = z.object({
  rootCause: reasonCode,
  summary: z.string().min(1).max(1000),
  /** 0..1. Low confidence triggers one clarification rather than a guess. */
  confidence: z.number().min(0).max(1),
  /** BR-10 — observations, never rules. Part 9 decides if they become patterns. */
  signals: z
    .array(
      z.object({
        signalType: z.enum([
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
        ]),
        /** e.g. "industry:retail" or "size:1-10". */
        subject: z.string().min(1).max(300),
        observation: z.string().min(1).max(500),
        confidence: z.number().min(0).max(1),
      }),
    )
    .max(5)
    .default([]),
  /** True when the agent needs one more question to avoid guessing (BRD 10). */
  needsClarification: z.boolean().default(false),
  clarificationQuestion: z.string().max(400).optional(),
});
export type Classification = z.infer<typeof classificationSchema>;
