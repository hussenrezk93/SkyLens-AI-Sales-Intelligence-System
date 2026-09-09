import { z } from 'zod';

/**
 * Company Brain and Service shapes (BRD 7.1).
 *
 * The form sections and their mandatory-ness come straight from the BRD table:
 * Company Basics (required), Services (at least one), Ideal Customer
 * (required), Good Fit / Bad Fit rules (required), Sales Knowledge (partial).
 */

const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max);
const optionalText = (max: number) => z.string().trim().max(max).optional();
const stringList = (max = 50) => z.array(z.string().trim().min(1).max(200)).max(max);

// --- Company profile -------------------------------------------------------

export const companyProfileSchema = z.object({
  name: trimmed(2, 200),
  industry: optionalText(120),
  description: trimmed(10, 4000),
  websites: z.array(z.string().url('Must be a valid URL').max(500)).max(10).default([]),
  businessModel: z.enum(['B2B', 'B2C', 'BOTH']).default('B2B'),
  targetSummary: optionalText(2000),
});
export type CompanyProfileInput = z.infer<typeof companyProfileSchema>;

// --- Ideal customer profile ------------------------------------------------

export const icpSchema = z.object({
  customerType: z.enum(['B2B', 'B2C']).default('B2B'),
  industries: stringList().min(1, 'At least one target industry is required'),
  companySizes: stringList(20).default([]),
  locations: stringList(30).min(1, 'At least one target location is required'),
  buyerRoles: stringList(20).default([]),
  importantTraits: stringList(30).default([]),
});
export type IcpInput = z.infer<typeof icpSchema>;

// --- Fit rules (FR-CB-03) --------------------------------------------------

/**
 * One Good Fit or Bad Fit rule. `dimension` is open rather than an enum so a
 * tenant can express a trait the product did not anticipate.
 */
export const fitRuleSchema = z.object({
  dimension: trimmed(2, 60),
  operator: z.enum(['in', 'not-in', 'equals', 'contains', 'gte', 'lte']).default('in'),
  values: z.array(z.union([z.string().max(200), z.number(), z.boolean()])).min(1).max(50),
  /** Relative importance when scoring Customer Fit (BRD 7.6). */
  weight: z.number().min(0).max(1).default(1),
  reason: optionalText(500),
});
export type FitRuleInput = z.infer<typeof fitRuleSchema>;

// --- Sales knowledge (FR-CB-04, optional) ----------------------------------

export const salesKnowledgeSchema = z.object({
  sellingPoints: stringList(30).default([]),
  commonObjections: z
    .array(z.object({ objection: trimmed(2, 300), guidance: optionalText(1000) }))
    .max(30)
    .default([]),
  pastWinnerPatterns: stringList(30).default([]),
  competitors: stringList(30).default([]),
});
export type SalesKnowledgeInput = z.infer<typeof salesKnowledgeSchema>;

// --- The full brain --------------------------------------------------------

export const upsertBrainSchema = z.object({
  profile: companyProfileSchema,
  icp: icpSchema,
  inScopeRules: z.array(fitRuleSchema).min(1, 'At least one Good Fit rule is required').max(50),
  outScopeRules: z.array(fitRuleSchema).max(50).default([]),
  salesKnowledge: salesKnowledgeSchema.optional(),
});
export type UpsertBrainInput = z.infer<typeof upsertBrainSchema>;

/** PATCH: any subset, but each section is replaced wholesale when present. */
export const patchBrainSchema = upsertBrainSchema
  .partial()
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });
export type PatchBrainInput = z.infer<typeof patchBrainSchema>;

// --- The AI-structured view (FR-CB-05) -------------------------------------

/**
 * What the AI is asked to produce from the form.
 *
 * It is stored *beside* the user's input, never over it: FR-CB-05 forbids the
 * AI from deleting or replacing what the user typed.
 */
export const structuredBrainSchema = z.object({
  positioning: z.string().max(2000),
  valueProposition: z.string().max(2000),
  idealCustomerProfile: z.object({
    industries: z.array(z.string()).default([]),
    locations: z.array(z.string()).default([]),
    companySizes: z.array(z.string()).default([]),
    buyerRoles: z.array(z.string()).default([]),
    traits: z.array(z.string()).default([]),
  }),
  searchContext: z.object({
    primaryTerms: z.array(z.string()).default([]),
    locationTerms: z.array(z.string()).default([]),
    exclusionTerms: z.array(z.string()).default([]),
  }),
  needIndicators: z.array(z.string()).default([]),
  confidence: z.enum(['low', 'medium', 'high']).default('medium'),
  notes: z.string().max(2000).optional(),
});
export type StructuredBrain = z.infer<typeof structuredBrainSchema>;

// --- Services (BRD 7.1) ----------------------------------------------------

export const createServiceSchema = z.object({
  name: trimmed(2, 200),
  description: optionalText(4000),
  priceRange: optionalText(120),
  problemSolved: optionalText(2000),
  keyBenefit: optionalText(2000),
});
export type CreateServiceInput = z.infer<typeof createServiceSchema>;

export const updateServiceSchema = createServiceSchema
  .partial()
  .extend({ isActive: z.boolean().optional() })
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;

export const serviceIdParams = z.object({ serviceId: z.string().uuid('Invalid service id') });

export const serviceListQuery = z.object({
  includeInactive: z
    .enum(['true', 'false'])
    .default('false')
    .transform(value => value === 'true'),
});

// --- Company profile record ------------------------------------------------

export const updateCompanySchema = z
  .object({
    name: trimmed(2, 200).optional(),
    industry: optionalText(120),
    website: z.string().url().max(500).nullable().optional(),
    language: z.enum(['AR', 'EN']).optional(),
  })
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });
export type UpdateCompanyInput = z.infer<typeof updateCompanySchema>;
