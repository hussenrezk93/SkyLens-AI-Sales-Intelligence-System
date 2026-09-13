import { conflict, notFound } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson } from '../../db/json.js';
import { OUTCOME_TO_SALES_STATE, type RecordOutcomeInput } from './outcome.schemas.js';

/**
 * Recording what happened after a sales conversation (BRD 7.11).
 *
 * The outcome is saved first and completely, on its own. The adaptive feedback
 * that follows is a separate, optional step — BRD 10 is explicit that when a
 * user records an outcome and then walks away, the outcome must survive and the
 * learning signal is simply deferred.
 */

const log = childLogger('outcomes');

const outcomeSelect = {
  id: true,
  outcomeType: true,
  reasonCode: true,
  freeTextNote: true,
  followUpAt: true,
  createdAt: true,
  user: { select: { id: true, name: true } },
  feedbackSession: {
    select: {
      id: true,
      status: true,
      questionCount: true,
      maxQuestions: true,
      aiSummary: true,
      startedAt: true,
      completedAt: true,
    },
  },
} as const;

async function loadOwnedLead(companyId: string, campaignLeadId: string) {
  const lead = await getPrisma().campaignLead.findUnique({
    where: { id: campaignLeadId },
    select: {
      id: true,
      score: true,
      qualificationStatus: true,
      currentSalesState: true,
      campaign: { select: { id: true, companyId: true } },
    },
  });

  if (!lead || lead.campaign.companyId !== companyId) {
    throw notFound('Lead not found', { messageAr: 'العميل المحتمل غير موجود' });
  }

  return lead;
}

/**
 * Records an outcome and moves the lead's sales state.
 *
 * Creates the feedback session in PENDING so the UI can offer the questions
 * immediately, but nothing is asked until the user opens it.
 */
export async function recordOutcome(
  companyId: string,
  campaignLeadId: string,
  userId: string,
  input: RecordOutcomeInput,
) {
  const prisma = getPrisma();
  const lead = await loadOwnedLead(companyId, campaignLeadId);

  const salesState = OUTCOME_TO_SALES_STATE[input.outcomeType];

  const outcome = await prisma.$transaction(async tx => {
    const created = await tx.salesOutcome.create({
      data: {
        campaignLeadId,
        userId,
        outcomeType: input.outcomeType,
        reasonCode: input.reasonCode ?? null,
        // BR-07 / BRD 12 — stored exactly as written. Any AI reading of it goes
        // into the feedback session, never over this field.
        freeTextNote: input.freeTextNote ?? null,
        followUpAt: input.followUpAt ?? null,
      },
      select: { id: true },
    });

    await tx.campaignLead.update({
      where: { id: campaignLeadId },
      data: { currentSalesState: salesState, lastContactedAt: new Date() },
    });

    await tx.leadHistory.createMany({
      data: [
        {
          campaignLeadId,
          userId,
          eventType: 'OUTCOME_RECORDED',
          eventData: asJson({
            outcomeType: input.outcomeType,
            reasonCode: input.reasonCode ?? null,
            hasNote: Boolean(input.freeTextNote),
          }),
        },
        {
          campaignLeadId,
          userId,
          eventType: 'SALES_STATE_CHANGED',
          eventData: asJson({ from: lead.currentSalesState, to: salesState, via: 'outcome' }),
        },
        ...(input.followUpAt
          ? [
              {
                campaignLeadId,
                userId,
                eventType: 'FOLLOW_UP_SCHEDULED' as const,
                eventData: asJson({ followUpAt: input.followUpAt }),
              },
            ]
          : []),
      ],
    });

    await tx.feedbackSession.create({
      data: { outcomeId: created.id, userId, status: 'PENDING' },
    });

    return created;
  });

  log.info(
    { companyId, campaignLeadId, userId, outcomeType: input.outcomeType, salesState },
    'Outcome recorded',
  );

  return getOutcome(companyId, outcome.id);
}

export async function getOutcome(companyId: string, outcomeId: string) {
  const outcome = await getPrisma().salesOutcome.findUnique({
    where: { id: outcomeId },
    select: {
      ...outcomeSelect,
      campaignLead: {
        select: {
          id: true,
          score: true,
          qualificationStatus: true,
          currentSalesState: true,
          campaign: { select: { companyId: true } },
          lead: { select: { companyName: true } },
        },
      },
    },
  });

  if (!outcome || outcome.campaignLead.campaign.companyId !== companyId) {
    throw notFound('Outcome not found', { messageAr: 'النتيجة غير موجودة' });
  }

  const { campaignLead, ...rest } = outcome;

  return {
    ...rest,
    campaignLeadId: campaignLead.id,
    company: campaignLead.lead.companyName,
    /** The prediction this outcome will eventually be measured against. */
    originalScore: campaignLead.score,
    originalStatus: campaignLead.qualificationStatus,
    salesState: campaignLead.currentSalesState,
  };
}

export async function listOutcomes(companyId: string, campaignLeadId: string) {
  await loadOwnedLead(companyId, campaignLeadId);

  return getPrisma().salesOutcome.findMany({
    where: { campaignLeadId },
    select: outcomeSelect,
    orderBy: { createdAt: 'desc' },
  });
}

/**
 * Updates the reason or note on an outcome that was recorded in a hurry.
 *
 * The outcome type itself is not editable: changing "Won" to "Lost" after the
 * fact would rewrite history the learning engine has already read. Record a new
 * outcome instead.
 */
export async function amendOutcome(
  companyId: string,
  outcomeId: string,
  userId: string,
  input: { reasonCode?: string; freeTextNote?: string },
) {
  const prisma = getPrisma();
  const existing = await getOutcome(companyId, outcomeId);

  if (existing.feedbackSession?.status === 'COMPLETED') {
    throw conflict('This outcome has already been through feedback and cannot be amended', {
      messageAr: 'تم استكمال التقييم لهذه النتيجة ولا يمكن تعديلها',
    });
  }

  await prisma.salesOutcome.update({
    where: { id: outcomeId },
    data: {
      ...(input.reasonCode ? { reasonCode: input.reasonCode as never } : {}),
      ...(input.freeTextNote !== undefined ? { freeTextNote: input.freeTextNote } : {}),
    },
  });

  await prisma.leadHistory.create({
    data: {
      campaignLeadId: existing.campaignLeadId,
      userId,
      eventType: 'NOTE_ADDED',
      eventData: asJson({ amendedOutcome: outcomeId, reasonCode: input.reasonCode ?? null }),
    },
  });

  return getOutcome(companyId, outcomeId);
}

/** Follow-ups that are due, for the sales user's own worklist (BRD 7.11). */
export async function listDueFollowUps(companyId: string, withinDays: number) {
  const until = new Date(Date.now() + withinDays * 86_400_000);

  const outcomes = await getPrisma().salesOutcome.findMany({
    where: {
      outcomeType: 'FOLLOW_UP',
      followUpAt: { not: null, lte: until },
      campaignLead: { campaign: { companyId } },
    },
    select: {
      id: true,
      followUpAt: true,
      freeTextNote: true,
      createdAt: true,
      user: { select: { id: true, name: true } },
      campaignLead: {
        select: {
          id: true,
          score: true,
          currentSalesState: true,
          lead: { select: { companyName: true } },
          campaign: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: { followUpAt: 'asc' },
    take: 200,
  });

  return outcomes.map(outcome => ({
    outcomeId: outcome.id,
    campaignLeadId: outcome.campaignLead.id,
    company: outcome.campaignLead.lead.companyName,
    campaign: outcome.campaignLead.campaign,
    score: outcome.campaignLead.score,
    salesState: outcome.campaignLead.currentSalesState,
    followUpAt: outcome.followUpAt,
    overdue: outcome.followUpAt !== null && outcome.followUpAt.getTime() < Date.now(),
    note: outcome.freeTextNote,
    recordedBy: outcome.user,
  }));
}
