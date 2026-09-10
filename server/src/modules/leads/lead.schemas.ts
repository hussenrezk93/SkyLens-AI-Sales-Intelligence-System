import { z } from 'zod';
import { paginationQuery } from '../../core/http.js';

/**
 * Lead list, details and sales workflow (BRD 7.9, 7.10, 7.11).
 *
 * The filter set is the one BRD 7.9 names: score and status, industry,
 * location, contact, decision maker, previous contact, and sales outcome.
 */

export const qualificationStatus = z.enum(['QUALIFIED', 'REVIEW', 'LOW_PRIORITY']);
export const verificationStatus = z.enum(['VERIFIED', 'PARTIALLY_VERIFIED', 'NEEDS_REVIEW']);

export const salesState = z.enum([
  'NEW',
  'READY_TO_CONTACT',
  'CONTACT_ATTEMPTED',
  'FOLLOW_UP_NEEDED',
  'NEGOTIATING',
  'CLOSED_WON',
  'CLOSED_LOST',
]);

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

/** `?flag=true|false`; absent means "do not filter on this". */
const triState = z
  .enum(['true', 'false'])
  .optional()
  .transform(value => (value === undefined ? undefined : value === 'true'));

/** Repeatable query params arrive as a string or an array of strings. */
const csvList = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform(value => {
    if (value === undefined) return undefined;
    const items = (Array.isArray(value) ? value : value.split(','))
      .map(item => item.trim())
      .filter(Boolean);
    return items.length > 0 ? items : undefined;
  });

export const leadListQuery = paginationQuery.extend({
  // --- Score and status ---------------------------------------------------
  minScore: z.coerce.number().int().min(0).max(100).optional(),
  maxScore: z.coerce.number().int().min(0).max(100).optional(),
  qualificationStatus: csvList,
  verificationStatus: csvList,

  // --- Business attributes ------------------------------------------------
  industry: csvList,
  location: csvList,

  // --- Contactability -----------------------------------------------------
  hasContact: triState,
  hasDecisionMaker: triState,

  // --- Sales workflow -----------------------------------------------------
  salesState: csvList,
  salesOutcome: csvList,
  /** BRD 7.9 — whether this business was contacted in an earlier campaign. */
  previouslyContacted: triState,

  // --- Presentation -------------------------------------------------------
  search: z.string().trim().max(200).optional(),
  /** Excludes fabricated leads from the simulation driver (BR-05). */
  excludeSimulated: triState,
  /** BRD 7.9 — the default sort is score, highest first. */
  sortBy: z.enum(['score', 'generatedAt', 'companyName']).default('score'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});
export type LeadListQuery = z.infer<typeof leadListQuery>;

export const campaignIdParams = z.object({ campaignId: z.string().uuid('Invalid campaign id') });
export const leadIdParams = z.object({ campaignLeadId: z.string().uuid('Invalid lead id') });

/**
 * BR-02 — the score is deliberately absent. No role may edit it by hand, so the
 * field does not exist on the update surface rather than being rejected later.
 */
export const updateLeadSchema = z
  .object({
    currentSalesState: salesState.optional(),
    /** A short note recorded on the timeline, not a sales outcome (that is Part 8). */
    note: z.string().trim().max(2000).optional(),
  })
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });
export type UpdateLeadInput = z.infer<typeof updateLeadSchema>;

export const copilotQuery = z.object({
  /** Forces a fresh generation instead of returning the cached answer. */
  refresh: triState,
});
export type CopilotQuery = z.infer<typeof copilotQuery>;

/**
 * What the Sales Copilot returns (BRD 7.10).
 *
 * BRD 12 requires inferences to be presented as inferences, never as confirmed
 * facts about the prospect — hence `rationale` on every pain point and
 * `guidance` rather than an assertion on every objection.
 */
export const copilotSchema = z.object({
  /** A personalised opening, grounded in this company, campaign and evidence. */
  suggestedOpening: z.string().min(1).max(1500),
  /** Usually three contextual questions — not a fixed script (BRD 7.10). */
  discoveryQuestions: z.array(z.string().min(1).max(400)).min(1).max(5),
  possiblePainPoints: z
    .array(
      z.object({
        point: z.string().min(1).max(300),
        /** Why this is suspected — an inference, not a claim about them. */
        rationale: z.string().min(1).max(500),
      }),
    )
    .max(5)
    .default([]),
  likelyObjections: z
    .array(
      z.object({
        objection: z.string().min(1).max(300),
        guidance: z.string().min(1).max(700),
      }),
    )
    .max(5)
    .default([]),
});
export type CopilotContent = z.infer<typeof copilotSchema>;
