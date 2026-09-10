import { notFound } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { buildPageMeta, toSkipTake, type PaginationQuery } from '../../core/http.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson, asJsonArray, asJsonObject } from '../../db/json.js';
import type { LeadListQuery, UpdateLeadInput } from './lead.schemas.js';
import type { Prisma } from '../../generated/prisma/client.js';

/**
 * The lead list and lead detail views (BRD 7.9, 7.10, 7.11).
 *
 * Two rules shape almost every decision here:
 *   BR-05 — anything the sources did not establish reads as "Not Found", never
 *           as a plausible-looking value.
 *   AC-08 — when a business reappears in a later campaign, its earlier contact
 *           and outcome must be visible, because a sales user needs to know
 *           they are calling someone the team already spoke to.
 */

const log = childLogger('leads');

/** What the list view needs, and no more. */
const listSelect = {
  id: true,
  score: true,
  qualificationStatus: true,
  verificationStatus: true,
  currentSalesState: true,
  potentialNeed: true,
  whyThisLead: true,
  isSimulated: true,
  generatedAt: true,
  lastContactedAt: true,
  campaignId: true,
  lead: {
    select: {
      id: true,
      companyName: true,
      website: true,
      industry: true,
      location: true,
      size: true,
      contacts: {
        select: { id: true, name: true, role: true, businessEmail: true, businessPhone: true, isDecisionMaker: true },
      },
    },
  },
  salesOutcomes: {
    select: { outcomeType: true, createdAt: true },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
  },
} as const;

type ListRow = Prisma.CampaignLeadGetPayload<{ select: typeof listSelect }>;

const MS_PER_DAY = 86_400_000;

/** "3 months ago", "yesterday" — the phrasing BRD 7.9 asks for. */
function humaniseAge(date: Date): string {
  const days = Math.floor((Date.now() - date.getTime()) / MS_PER_DAY);

  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;

  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? '1 month ago' : `${months} months ago`;

  const years = Math.floor(months / 12);
  return years === 1 ? '1 year ago' : `${years} years ago`;
}

/**
 * Contact availability, as BRD 7.9 wants it displayed.
 *
 * A decision maker needs a name to count: an anonymous flag is not something a
 * sales user can act on, and reporting one would overstate what is known.
 */
function contactSummary(contacts: ListRow['lead']['contacts']) {
  const usable = contacts.filter(contact => Boolean(contact.businessEmail ?? contact.businessPhone));
  const decisionMaker = contacts.find(contact => contact.isDecisionMaker && Boolean(contact.name));

  return {
    /** BRD 7.9 renders this as Found / Not Found. */
    contactFound: usable.length > 0,
    contactCount: usable.length,
    decisionMaker: decisionMaker
      ? { name: decisionMaker.name, role: decisionMaker.role ?? null }
      : null,
    // BR-05: absence is stated, not filled in.
    decisionMakerLabel: decisionMaker ? `${decisionMaker.name}${decisionMaker.role ? ` — ${decisionMaker.role}` : ''}` : 'Not Found',
  };
}

/**
 * AC-08 — what happened with this business before, across other campaigns.
 *
 * Fetched for the whole page in one query rather than per row, because a
 * per-lead lookup would make the list cost one query per result.
 */
async function previousContactFor(
  companyId: string,
  leadIds: string[],
  excludeCampaignId: string | null,
): Promise<Map<string, { label: string; outcomeType: string; at: Date; campaignName: string }>> {
  if (leadIds.length === 0) return new Map();

  const outcomes = await getPrisma().salesOutcome.findMany({
    where: {
      campaignLead: {
        leadId: { in: leadIds },
        campaign: { companyId, ...(excludeCampaignId ? { id: { not: excludeCampaignId } } : {}) },
      },
    },
    select: {
      outcomeType: true,
      createdAt: true,
      campaignLead: { select: { leadId: true, campaign: { select: { name: true } } } },
    },
    orderBy: { createdAt: 'desc' },
  });

  const byLead = new Map<string, { label: string; outcomeType: string; at: Date; campaignName: string }>();

  for (const outcome of outcomes) {
    const leadId = outcome.campaignLead.leadId;
    // Ordered newest first, so the first one seen is the most recent.
    if (byLead.has(leadId)) continue;

    const readable = outcome.outcomeType.replace(/_/g, ' ').toLowerCase();
    byLead.set(leadId, {
      label: `Previously contacted - ${readable} - ${humaniseAge(outcome.createdAt)}`,
      outcomeType: outcome.outcomeType,
      at: outcome.createdAt,
      campaignName: outcome.campaignLead.campaign.name,
    });
  }

  return byLead;
}

function presentRow(row: ListRow, previous: ReturnType<typeof previousContactFor> extends Promise<Map<string, infer V>> ? V | undefined : never) {
  const contact = contactSummary(row.lead.contacts);

  return {
    id: row.id,
    campaignId: row.campaignId,
    leadId: row.lead.id,
    company: row.lead.companyName,
    website: row.lead.website,
    industry: row.lead.industry,
    location: row.lead.location,
    size: row.lead.size,
    score: row.score,
    aiStatus: row.qualificationStatus,
    verification: row.verificationStatus,
    salesState: row.currentSalesState,
    potentialNeed: row.potentialNeed,
    whyThisLead: row.whyThisLead,
    ...contact,
    lastOutcome: row.salesOutcomes[0]?.outcomeType ?? null,
    /** AC-08 — null when this business has not been contacted before. */
    previousContact: previous ?? null,
    /** BR-05 — fabricated data must stay visibly fabricated. */
    simulated: row.isSimulated,
    generatedAt: row.generatedAt,
    lastContactedAt: row.lastContactedAt,
  };
}

/** Translates the BRD 7.9 filters into a Prisma `where`. */
function buildWhere(companyId: string, campaignId: string | null, query: LeadListQuery) {
  const where: Prisma.CampaignLeadWhereInput = {
    campaign: { companyId, ...(campaignId ? { id: campaignId } : {}) },
  };

  if (query.minScore !== undefined || query.maxScore !== undefined) {
    where.score = {
      ...(query.minScore !== undefined ? { gte: query.minScore } : {}),
      ...(query.maxScore !== undefined ? { lte: query.maxScore } : {}),
    };
  }

  if (query.qualificationStatus) where.qualificationStatus = { in: query.qualificationStatus as never };
  if (query.verificationStatus) where.verificationStatus = { in: query.verificationStatus as never };
  if (query.salesState) where.currentSalesState = { in: query.salesState as never };
  if (query.excludeSimulated) where.isSimulated = false;

  const leadFilter: Prisma.LeadWhereInput = {};
  if (query.industry) leadFilter.industry = { in: query.industry, mode: 'insensitive' };
  if (query.location) leadFilter.location = { in: query.location, mode: 'insensitive' };
  if (query.search) leadFilter.companyName = { contains: query.search, mode: 'insensitive' };

  // A "usable contact" is one with an email or a phone; a bare name is not a
  // channel, and filtering on it would return leads nobody can reach.
  const usableContact: Prisma.LeadContactWhereInput = {
    OR: [{ businessEmail: { not: null } }, { businessPhone: { not: null } }],
  };

  if (query.hasContact === true) leadFilter.contacts = { some: usableContact };
  if (query.hasContact === false) leadFilter.contacts = { none: usableContact };

  const decisionMaker: Prisma.LeadContactWhereInput = { isDecisionMaker: true, name: { not: null } };
  if (query.hasDecisionMaker === true) {
    leadFilter.contacts = leadFilter.contacts
      ? { ...leadFilter.contacts, some: { ...usableContact, ...decisionMaker } }
      : { some: decisionMaker };
  }
  if (query.hasDecisionMaker === false) leadFilter.contacts = { none: decisionMaker };

  if (query.salesOutcome) {
    where.salesOutcomes = { some: { outcomeType: { in: query.salesOutcome as never } } };
  }

  // "Previously contacted" means an outcome was recorded against this business
  // in any campaign of this tenant — including the one being viewed, since a
  // lead already spoken to in this campaign is equally not a fresh call.
  if (query.previouslyContacted !== undefined) {
    const hasHistory: Prisma.CampaignLeadWhereInput = { salesOutcomes: { some: {} } };
    leadFilter.campaignLeads = query.previouslyContacted ? { some: hasHistory } : { none: hasHistory };
  }

  // Assigned once, after every lead-level condition is known: building it up
  // across several assignments confuses the relation filter's union type.
  if (Object.keys(leadFilter).length > 0) where.lead = leadFilter;

  return where;
}

function buildOrderBy(query: LeadListQuery): Prisma.CampaignLeadOrderByWithRelationInput[] {
  const direction = query.sortOrder;

  switch (query.sortBy) {
    case 'companyName':
      return [{ lead: { companyName: direction } }, { id: 'asc' }];
    case 'generatedAt':
      return [{ generatedAt: direction }, { id: 'asc' }];
    case 'score':
    default:
      // Nulls last on a descending sort: an unscored lead is not the best one.
      return [{ score: { sort: direction, nulls: 'last' } }, { id: 'asc' }];
  }
}

export async function listLeads(companyId: string, campaignId: string | null, query: LeadListQuery) {
  const prisma = getPrisma();
  const { skip, take } = toSkipTake(query as PaginationQuery);
  const where = buildWhere(companyId, campaignId, query);

  const [rows, total] = await Promise.all([
    prisma.campaignLead.findMany({ where, select: listSelect, orderBy: buildOrderBy(query), skip, take }),
    prisma.campaignLead.count({ where }),
  ]);

  const previous = await previousContactFor(companyId, rows.map(row => row.lead.id), campaignId);

  return {
    items: rows.map(row => presentRow(row, previous.get(row.lead.id))),
    meta: buildPageMeta(query.page, query.pageSize, total),
  };
}

/**
 * BRD 7.9 — the printable list.
 *
 * Returns every match rather than a page, capped, because a printout that stops
 * at row 25 is not a printout. The cap is reported so the UI can say the list
 * was truncated instead of silently printing a partial one.
 */
const PRINT_CAP = 500;

export async function printableLeads(companyId: string, campaignId: string, query: LeadListQuery) {
  const prisma = getPrisma();

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, companyId: true, name: true, qualityMode: true, service: { select: { name: true } } },
  });

  if (!campaign || campaign.companyId !== companyId) {
    throw notFound('Campaign not found', { messageAr: 'الحملة غير موجودة' });
  }

  const where = buildWhere(companyId, campaignId, query);
  const total = await prisma.campaignLead.count({ where });

  const rows = await prisma.campaignLead.findMany({
    where,
    select: listSelect,
    orderBy: buildOrderBy(query),
    take: PRINT_CAP,
  });

  const previous = await previousContactFor(companyId, rows.map(row => row.lead.id), campaignId);

  return {
    campaign: { id: campaign.id, name: campaign.name, service: campaign.service.name, qualityMode: campaign.qualityMode },
    generatedAt: new Date().toISOString(),
    total,
    printed: rows.length,
    truncated: total > rows.length,
    /** Repeated on the printout so a page found on a desk is not misread. */
    containsSimulated: rows.some(row => row.isSimulated),
    leads: rows.map(row => presentRow(row, previous.get(row.lead.id))),
  };
}

// ---------------------------------------------------------------------------
// Lead detail (BRD 7.10, AC-09)
// ---------------------------------------------------------------------------

export async function getLead(companyId: string, campaignLeadId: string) {
  const prisma = getPrisma();

  const row = await prisma.campaignLead.findUnique({
    where: { id: campaignLeadId },
    select: {
      ...listSelect,
      scoreComponents: true,
      strongSignals: true,
      weakSignals: true,
      appliedRuleIds: true,
      copilotJson: true,
      copilotGeneratedAt: true,
      copilotModel: true,
      completedAt: true,
      campaign: {
        select: {
          id: true,
          companyId: true,
          name: true,
          goal: true,
          qualityMode: true,
          service: { select: { id: true, name: true, problemSolved: true } },
        },
      },
      evidence: {
        select: { id: true, claim: true, sourceUrl: true, sourceName: true, evidenceDate: true, confidence: true },
        orderBy: { confidence: 'desc' },
      },
      history: {
        select: { id: true, eventType: true, eventData: true, createdAt: true, user: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      },
      salesOutcomes: {
        select: {
          id: true,
          outcomeType: true,
          reasonCode: true,
          freeTextNote: true,
          followUpAt: true,
          createdAt: true,
          user: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
  });

  if (!row || row.campaign.companyId !== companyId) {
    throw notFound('Lead not found', { messageAr: 'العميل المحتمل غير موجود' });
  }

  const previous = await previousContactFor(companyId, [row.lead.id], row.campaign.id);

  // AC-08 — every other campaign this business has appeared in.
  const appearances = await prisma.campaignLead.findMany({
    where: { leadId: row.lead.id, campaignId: { not: row.campaign.id }, campaign: { companyId } },
    select: {
      id: true,
      score: true,
      qualificationStatus: true,
      currentSalesState: true,
      generatedAt: true,
      campaign: { select: { id: true, name: true, service: { select: { name: true } } } },
      salesOutcomes: { select: { outcomeType: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
    },
    orderBy: { generatedAt: 'desc' },
  });

  const contact = contactSummary(row.lead.contacts);
  const components = asJsonObject(row.scoreComponents);

  return {
    // --- Overview (BRD 7.10) ----------------------------------------------
    id: row.id,
    campaign: {
      id: row.campaign.id,
      name: row.campaign.name,
      goal: row.campaign.goal,
      qualityMode: row.campaign.qualityMode,
      service: row.campaign.service,
    },
    company: {
      id: row.lead.id,
      name: row.lead.companyName,
      website: row.lead.website,
      industry: row.lead.industry,
      location: row.lead.location,
      size: row.lead.size,
    },
    score: row.score,
    aiStatus: row.qualificationStatus,
    verification: row.verificationStatus,
    salesState: row.currentSalesState,
    potentialNeed: row.potentialNeed,
    simulated: row.isSimulated,

    // --- Why this Lead (AC-07) --------------------------------------------
    explanation: {
      whyThisLead: row.whyThisLead,
      factors: asJsonArray(components.factors),
      qualificationBlockedReason: components.blocked ?? null,
      strongSignals: asJsonArray(row.strongSignals),
      weakSignals: asJsonArray(row.weakSignals),
      appliedLearningRuleIds: asJsonArray(row.appliedRuleIds),
    },

    // --- Sources & Evidence (FR-VF-02) ------------------------------------
    evidence: row.evidence,

    // --- Contact information (BR-04, BR-05) -------------------------------
    contacts: row.lead.contacts,
    ...contact,

    // --- Sales Copilot (BRD 7.10) — null until generated ------------------
    copilot: row.copilotJson
      ? { ...asJsonObject(row.copilotJson), generatedAt: row.copilotGeneratedAt, model: row.copilotModel }
      : null,

    // --- History (BRD 7.11, AC-08) ----------------------------------------
    previousContact: previous.get(row.lead.id) ?? null,
    otherCampaigns: appearances.map(appearance => ({
      campaignLeadId: appearance.id,
      campaign: appearance.campaign,
      score: appearance.score,
      aiStatus: appearance.qualificationStatus,
      salesState: appearance.currentSalesState,
      generatedAt: appearance.generatedAt,
      lastOutcome: appearance.salesOutcomes[0]?.outcomeType ?? null,
    })),
    outcomes: row.salesOutcomes,
    timeline: row.history,

    generatedAt: row.generatedAt,
    completedAt: row.completedAt,
  };
}

/** Loads a lead the caller's tenant owns, or reports it as absent. */
export async function loadOwnedLead(companyId: string, campaignLeadId: string) {
  const row = await getPrisma().campaignLead.findUnique({
    where: { id: campaignLeadId },
    select: {
      id: true,
      currentSalesState: true,
      campaign: { select: { id: true, companyId: true } },
    },
  });

  if (!row || row.campaign.companyId !== companyId) {
    throw notFound('Lead not found', { messageAr: 'العميل المحتمل غير موجود' });
  }

  return row;
}

/**
 * BRD 7.11 — moves a lead along the sales pipeline.
 *
 * Only the sales state and a note; the score is not editable by anyone (BR-02),
 * so it is absent from the input schema rather than filtered out here.
 */
export async function updateLead(
  companyId: string,
  campaignLeadId: string,
  userId: string,
  input: UpdateLeadInput,
) {
  const prisma = getPrisma();
  const existing = await loadOwnedLead(companyId, campaignLeadId);

  const data: Prisma.CampaignLeadUpdateInput = {};
  const events: Prisma.LeadHistoryCreateManyInput[] = [];

  if (input.currentSalesState && input.currentSalesState !== existing.currentSalesState) {
    data.currentSalesState = input.currentSalesState;

    // BRD 7.11 — every meaningful change is appended to the timeline.
    events.push({
      campaignLeadId,
      userId,
      eventType: 'SALES_STATE_CHANGED',
      eventData: asJson({ from: existing.currentSalesState, to: input.currentSalesState }),
    });

    if (input.currentSalesState === 'CONTACT_ATTEMPTED') {
      data.lastContactedAt = new Date();
      events.push({ campaignLeadId, userId, eventType: 'CONTACT_ATTEMPTED', eventData: asJson({}) });
    }
  }

  if (input.note) {
    events.push({ campaignLeadId, userId, eventType: 'NOTE_ADDED', eventData: asJson({ note: input.note }) });
  }

  if (Object.keys(data).length > 0) {
    await prisma.campaignLead.update({ where: { id: campaignLeadId }, data });
  }
  if (events.length > 0) {
    await prisma.leadHistory.createMany({ data: events });
  }

  log.info({ companyId, campaignLeadId, userId, events: events.length }, 'Lead updated');
  return getLead(companyId, campaignLeadId);
}

/** Records that a user opened the lead, for the audit timeline (BRD 11). */
export async function recordView(campaignLeadId: string, userId: string): Promise<void> {
  const prisma = getPrisma();

  // One view event per user per hour: a timeline that logs every refresh buries
  // the events that matter.
  const recent = await prisma.leadHistory.findFirst({
    where: {
      campaignLeadId,
      userId,
      eventType: 'VIEWED',
      createdAt: { gte: new Date(Date.now() - 3_600_000) },
    },
    select: { id: true },
  });

  if (recent) return;

  await prisma.leadHistory.create({
    data: { campaignLeadId, userId, eventType: 'VIEWED', eventData: asJson({}) },
  });
}
