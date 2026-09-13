import { conflict, notFound, unprocessable } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { buildPageMeta, toSkipTake, type PaginationQuery } from '../../core/http.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson } from '../../db/json.js';
import { checkBudget } from '../budget/budget.service.js';
import { estimateJob } from '../budget/estimation.js';
import type { QualityMode } from '../../generated/prisma/enums.js';
import type {
  CampaignListQuery,
  CreateCampaignInput,
  SetCampaignSourcesInput,
  UpdateCampaignInput,
} from './campaign.schemas.js';

/**
 * Campaign setup (BRD 7.2; AC-02, AC-03).
 *
 * A campaign is only ever prepared here. Nothing in this module starts
 * generation: BR-12 and FR-CA-05 require that to begin with an explicit
 * Generate Leads press, which arrives in Part 6.
 */

const log = childLogger('campaigns');

const campaignSelect = {
  id: true,
  name: true,
  goal: true,
  targetType: true,
  targetFilters: true,
  qualityMode: true,
  requestedLeads: true,
  status: true,
  estimatedCost: true,
  estimatedSeconds: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  service: { select: { id: true, name: true, isActive: true } },
  createdBy: { select: { id: true, name: true } },
  _count: { select: { campaignLeads: true, generationJobs: true } },
} as const;

/** Decimal columns arrive as Prisma Decimal; the API speaks numbers. */
const present = <T extends { estimatedCost: unknown; estimatedSeconds: number | null }>(campaign: T) => ({
  ...campaign,
  estimatedCost: campaign.estimatedCost === null ? null : Number(campaign.estimatedCost),
});

/** Statuses in which the targeting may still be changed. */
const EDITABLE_STATUSES = new Set(['DRAFT', 'READY']);

async function loadOwned(companyId: string, campaignId: string) {
  const campaign = await getPrisma().campaign.findUnique({
    where: { id: campaignId },
    select: { ...campaignSelect, companyId: true },
  });

  // A campaign from another tenant reads as absent, never as forbidden.
  if (!campaign || campaign.companyId !== companyId) {
    throw notFound('Campaign not found', { messageAr: 'الحملة غير موجودة' });
  }

  return campaign;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listCampaigns(companyId: string, query: CampaignListQuery) {
  const prisma = getPrisma();
  const { skip, take } = toSkipTake(query as PaginationQuery);

  const where = {
    companyId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.serviceId ? { serviceId: query.serviceId } : {}),
    ...(query.qualityMode ? { qualityMode: query.qualityMode } : {}),
    ...(query.includeArchived ? {} : { archivedAt: null }),
    ...(query.search ? { name: { contains: query.search, mode: 'insensitive' as const } } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.campaign.findMany({ where, select: campaignSelect, orderBy: { createdAt: 'desc' }, skip, take }),
    prisma.campaign.count({ where }),
  ]);

  return { items: items.map(present), meta: buildPageMeta(query.page, query.pageSize, total) };
}

export async function getCampaign(companyId: string, campaignId: string) {
  const campaign = await loadOwned(companyId, campaignId);
  const { companyId: _owner, ...rest } = campaign;

  const sources = await getPrisma().campaignSource.findMany({
    where: { campaignId },
    select: { enabled: true, connector: { select: { id: true, name: true, provider: true, status: true } } },
  });

  return { ...present(rest), sources };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

/**
 * Resolves the connectors a campaign may search.
 *
 * With none named, every connector available to the tenant is enabled —
 * FR-DD-02 wants breadth by default, and a campaign with no sources could never
 * find anything.
 */
async function resolveConnectors(companyId: string, connectorIds?: string[]): Promise<string[]> {
  const prisma = getPrisma();

  // `companyId: null` marks a platform-wide connector any tenant may enable.
  const available = await prisma.sourceConnector.findMany({
    where: { OR: [{ companyId }, { companyId: null }], status: 'ACTIVE' },
    select: { id: true },
  });

  const availableIds = new Set(available.map(connector => connector.id));

  if (!connectorIds) {
    if (availableIds.size === 0) {
      throw unprocessable('No active source connectors are available to search', {
        messageAr: 'لا توجد مصادر بحث مفعلة',
      });
    }
    return [...availableIds];
  }

  const unknown = connectorIds.filter(id => !availableIds.has(id));
  if (unknown.length > 0) {
    throw notFound('One or more source connectors are not available to this company', {
      messageAr: 'أحد مصادر البحث غير متاح',
      details: { unknownConnectorIds: unknown },
    });
  }

  return connectorIds;
}

export async function createCampaign(companyId: string, userId: string, input: CreateCampaignInput) {
  const prisma = getPrisma();

  const service = await prisma.service.findUnique({
    where: { id: input.serviceId },
    select: { id: true, companyId: true, isActive: true },
  });

  if (!service || service.companyId !== companyId) {
    throw notFound('Service not found', { messageAr: 'الخدمة غير موجودة' });
  }

  // FR-CB-02: a campaign targets exactly one service, and a retired service can
  // no longer be the basis for new search and scoring.
  if (!service.isActive) {
    throw unprocessable('This service has been retired and cannot start a new campaign', {
      messageAr: 'هذه الخدمة موقوفة ولا يمكن بدء حملة بها',
    });
  }

  const brain = await prisma.companyBrain.findUnique({
    where: { companyId },
    select: { inScopeRules: true },
  });

  // FR-DD-01 builds the search strategy from the brain, so a campaign without
  // one would have nothing to search against (AC-01).
  if (!brain || !Array.isArray(brain.inScopeRules) || brain.inScopeRules.length === 0) {
    throw unprocessable('Set up the Company Brain with at least one Good Fit rule before creating a campaign', {
      messageAr: 'أعد بيانات الشركة وقواعد الملاءمة قبل إنشاء حملة',
    });
  }

  const connectorIds = await resolveConnectors(companyId, input.connectorIds);
  const estimate = await estimateJob(companyId, input.qualityMode, input.requestedLeads);

  const campaign = await prisma.campaign.create({
    data: {
      companyId,
      serviceId: input.serviceId,
      createdByUserId: userId,
      name: input.name,
      goal: input.goal ?? null,
      targetType: input.targetType,
      targetFilters: asJson(input.targetFilters),
      qualityMode: input.qualityMode,
      requestedLeads: input.requestedLeads,
      // READY, not DRAFT: everything needed to press Generate is present.
      status: 'READY',
      estimatedCost: estimate.estimatedCost,
      estimatedSeconds: estimate.estimatedSeconds,
      sources: { create: connectorIds.map(connectorId => ({ connectorId, enabled: true })) },
    },
    select: campaignSelect,
  });

  log.info({ companyId, campaignId: campaign.id, qualityMode: input.qualityMode }, 'Campaign created');
  return present(campaign);
}

export async function updateCampaign(companyId: string, campaignId: string, input: UpdateCampaignInput) {
  const prisma = getPrisma();
  const existing = await loadOwned(companyId, campaignId);

  // Changing targeting under leads that were found with different filters would
  // make the campaign's own history misleading (FR-CA-06, BR-03).
  if (!EDITABLE_STATUSES.has(existing.status) || existing._count.campaignLeads > 0) {
    throw conflict('This campaign has already generated leads and can no longer be edited', {
      messageAr: 'لا يمكن تعديل حملة بدأت بالفعل في توليد العملاء',
      details: { status: existing.status, generatedLeads: existing._count.campaignLeads },
    });
  }

  if (input.serviceId) {
    const service = await prisma.service.findUnique({
      where: { id: input.serviceId },
      select: { companyId: true, isActive: true },
    });

    if (!service || service.companyId !== companyId) {
      throw notFound('Service not found', { messageAr: 'الخدمة غير موجودة' });
    }
    if (!service.isActive) {
      throw unprocessable('This service has been retired', { messageAr: 'هذه الخدمة موقوفة' });
    }
  }

  const qualityMode = input.qualityMode ?? (existing.qualityMode as QualityMode);
  const requestedLeads = input.requestedLeads ?? existing.requestedLeads;
  const estimate = await estimateJob(companyId, qualityMode, requestedLeads);

  const data: Record<string, unknown> = {
    estimatedCost: estimate.estimatedCost,
    estimatedSeconds: estimate.estimatedSeconds,
  };
  if (input.name !== undefined) data.name = input.name;
  if (input.serviceId !== undefined) data.serviceId = input.serviceId;
  if (input.goal !== undefined) data.goal = input.goal;
  if (input.targetFilters !== undefined) data.targetFilters = asJson(input.targetFilters);
  if (input.qualityMode !== undefined) data.qualityMode = input.qualityMode;
  if (input.requestedLeads !== undefined) data.requestedLeads = input.requestedLeads;

  if (input.connectorIds) {
    const connectorIds = await resolveConnectors(companyId, input.connectorIds);
    await prisma.$transaction([
      prisma.campaignSource.deleteMany({ where: { campaignId } }),
      prisma.campaignSource.createMany({
        data: connectorIds.map(connectorId => ({ campaignId, connectorId, enabled: true })),
      }),
    ]);
  }

  const campaign = await prisma.campaign.update({ where: { id: campaignId }, data, select: campaignSelect });
  return present(campaign);
}

/**
 * Archives a campaign.
 *
 * Never deleted: BR-03 and FR-CA-06 rely on a lead's previous campaign context
 * remaining visible when the same company reappears later.
 */
export async function archiveCampaign(companyId: string, campaignId: string) {
  const existing = await loadOwned(companyId, campaignId);

  if (existing.status === 'GENERATING') {
    throw conflict('Stop the running generation before archiving this campaign', {
      messageAr: 'أوقف عملية التوليد الجارية قبل أرشفة الحملة',
    });
  }

  const campaign = await getPrisma().campaign.update({
    where: { id: campaignId },
    data: { status: 'ARCHIVED', archivedAt: new Date() },
    select: campaignSelect,
  });

  return present(campaign);
}

export async function setSources(companyId: string, campaignId: string, input: SetCampaignSourcesInput) {
  const prisma = getPrisma();
  await loadOwned(companyId, campaignId);
  const connectorIds = await resolveConnectors(companyId, input.connectorIds);

  await prisma.$transaction([
    prisma.campaignSource.deleteMany({ where: { campaignId } }),
    prisma.campaignSource.createMany({
      data: connectorIds.map(connectorId => ({ campaignId, connectorId, enabled: true })),
    }),
  ]);

  return prisma.campaignSource.findMany({
    where: { campaignId },
    select: { enabled: true, connector: { select: { id: true, name: true, provider: true, status: true } } },
  });
}

// ---------------------------------------------------------------------------
// Pre-Generate estimate (FR-CA-04, AC-03)
// ---------------------------------------------------------------------------

/**
 * What this run would cost, how long it would take, and whether the budget
 * allows it — everything the UI must show before the Generate button.
 *
 * Reports a budget decision rather than throwing: the user is asking a
 * question, not starting work, and being told "this would not fit" is the
 * useful answer.
 */
export async function estimateCampaign(
  companyId: string,
  campaignId: string,
  overrides: { requestedLeads?: number; qualityMode?: QualityMode },
) {
  const campaign = await loadOwned(companyId, campaignId);

  const qualityMode = overrides.qualityMode ?? (campaign.qualityMode as QualityMode);
  const requestedLeads = overrides.requestedLeads ?? campaign.requestedLeads;

  const estimate = await estimateJob(companyId, qualityMode, requestedLeads);
  const budget = await checkBudget(companyId, estimate.estimatedCost);

  return {
    campaignId,
    ...estimate,
    budget: {
      allowed: budget.allowed,
      reason: budget.reason,
      configured: budget.budget.configured,
      currency: budget.budget.currency,
      spent: budget.budget.spent,
      remaining: budget.budget.remaining,
      projectedSpend: budget.projectedSpend,
      monthlyLimit: budget.budget.monthlyLimit,
      hardLimit: budget.budget.hardLimit,
    },
  };
}
