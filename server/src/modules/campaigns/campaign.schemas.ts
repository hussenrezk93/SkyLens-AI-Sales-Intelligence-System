import { z } from 'zod';
import { paginationQuery } from '../../core/http.js';

/**
 * Campaign setup (BRD 7.2, FR-CA-01..06).
 *
 * FR-CA-02 fixes the field list: name, service, target type, industry, location,
 * optional company size, optional goal, quality mode and requested lead count.
 * FR-CA-03 fixes the three quality modes.
 */

const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max);
const stringList = (max = 30) => z.array(z.string().trim().min(1).max(200)).max(max);

export const qualityMode = z.enum(['HIGH_QUALITY', 'BALANCED', 'MORE_LEADS']);

/**
 * The targeting filters. Industry and location are required because a search
 * with neither is not a campaign, it is a crawl of the whole web.
 */
export const targetFiltersSchema = z.object({
  industries: stringList().min(1, 'At least one industry is required'),
  locations: stringList().min(1, 'At least one location is required'),
  /** Optional in the MVP, per FR-CA-02. */
  companySizes: stringList(20).default([]),
  keywords: stringList(30).default([]),
  /** Terms that disqualify a result outright. */
  excludeKeywords: stringList(30).default([]),
});
export type TargetFiltersInput = z.infer<typeof targetFiltersSchema>;

export const createCampaignSchema = z.object({
  name: trimmed(2, 200),
  serviceId: z.string().uuid('Invalid service id'),
  /** BRD 4: the MVP is B2B only; B2C is a later phase. */
  targetType: z.literal('B2B').default('B2B'),
  goal: z.string().trim().max(2000).optional(),
  targetFilters: targetFiltersSchema,
  qualityMode: qualityMode.default('BALANCED'),
  requestedLeads: z.number().int().min(1).max(1000).default(50),
  /** Connectors to search. Defaults to every connector available to the tenant. */
  connectorIds: z.array(z.string().uuid()).max(20).optional(),
});
export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;

/**
 * A campaign may only be edited before it has generated anything — changing the
 * targeting under leads that were found with different filters would make the
 * campaign's own history a lie.
 */
export const updateCampaignSchema = z
  .object({
    name: trimmed(2, 200).optional(),
    serviceId: z.string().uuid().optional(),
    goal: z.string().trim().max(2000).nullable().optional(),
    targetFilters: targetFiltersSchema.optional(),
    qualityMode: qualityMode.optional(),
    requestedLeads: z.number().int().min(1).max(1000).optional(),
    connectorIds: z.array(z.string().uuid()).max(20).optional(),
  })
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });
export type UpdateCampaignInput = z.infer<typeof updateCampaignSchema>;

export const campaignIdParams = z.object({ campaignId: z.string().uuid('Invalid campaign id') });

export const campaignListQuery = paginationQuery.extend({
  status: z
    .enum(['DRAFT', 'READY', 'GENERATING', 'PARTIAL', 'COMPLETED', 'FAILED', 'ARCHIVED'])
    .optional(),
  serviceId: z.string().uuid().optional(),
  qualityMode: qualityMode.optional(),
  search: z.string().trim().max(200).optional(),
  includeArchived: z
    .enum(['true', 'false'])
    .default('false')
    .transform(value => value === 'true'),
});
export type CampaignListQuery = z.infer<typeof campaignListQuery>;

/**
 * FR-CA-04 — the pre-Generate estimate. Overrides let the user try a different
 * size or mode without saving the campaign first.
 */
export const estimateQuery = z.object({
  requestedLeads: z.coerce.number().int().min(1).max(1000).optional(),
  qualityMode: qualityMode.optional(),
});
export type EstimateQuery = z.infer<typeof estimateQuery>;

// --- Source connectors (FR-DD-02, FR-DD-03) --------------------------------

export const connectorProvider = z.enum([
  'WEB_SEARCH',
  'COMPANY_WEBSITE',
  'BUSINESS_DIRECTORY',
  'MAPS_BUSINESS_DATABASE',
  'PUBLIC_BUSINESS_API',
  'SOCIAL_SOURCE',
  'CUSTOM',
]);

export const createConnectorSchema = z.object({
  name: trimmed(2, 150),
  provider: connectorProvider,
  /**
   * Endpoint and rate-limit settings. Credentials belong in configuration and
   * are referenced by name, never stored inline (BRD 11, Security).
   */
  config: z.record(z.string(), z.unknown()).default({}),
});
export type CreateConnectorInput = z.infer<typeof createConnectorSchema>;

export const updateConnectorSchema = z
  .object({
    name: trimmed(2, 150).optional(),
    status: z.enum(['ACTIVE', 'INACTIVE', 'ERROR']).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });
export type UpdateConnectorInput = z.infer<typeof updateConnectorSchema>;

export const connectorIdParams = z.object({ connectorId: z.string().uuid('Invalid connector id') });

export const setCampaignSourcesSchema = z.object({
  connectorIds: z.array(z.string().uuid()).min(1, 'At least one source is required').max(20),
});
export type SetCampaignSourcesInput = z.infer<typeof setCampaignSourcesSchema>;
