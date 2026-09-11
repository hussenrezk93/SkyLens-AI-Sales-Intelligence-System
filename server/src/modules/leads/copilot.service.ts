import { notFound, unprocessable } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson, asJsonArray, asJsonObject } from '../../db/json.js';
import { runAi } from '../../ai/run.js';
import { copilotSchema, type CopilotContent } from './lead.schemas.js';

/**
 * The Sales Copilot (BRD 7.10).
 *
 * Produces a suggested opening, a few discovery questions, and the pain points
 * and objections a sales user should be ready for.
 *
 * Two constraints from the BRD run through the prompt and the response shape:
 *   BRD 12 — pain points and objections are *inferences*, and must be presented
 *            as such rather than as confirmed facts about the prospect.
 *   BR-05  — the copilot may only build on evidence that was actually gathered.
 *            It must not introduce a fact about the company that no source
 *            established.
 */

const log = childLogger('copilot');

/** Regenerating costs a paid call, so a cached answer is reused this long. */
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface CopilotResult {
  content: CopilotContent;
  generatedAt: Date;
  model: string | null;
  /** True when this came from cache rather than a fresh (paid) call. */
  cached: boolean;
  simulated: boolean;
  /** BRD 12 — the UI must not render these as established facts. */
  disclaimer: string;
  disclaimerAr: string;
}

const DISCLAIMER =
  'Suggested talking points inferred from public evidence. Treat them as a starting hypothesis, not as confirmed facts about this company.';

const DISCLAIMER_AR =
  'نقاط مقترحة مستنتجة من أدلة عامة. تعامل معها كفرضية للبدء وليست حقائق مؤكدة عن هذه الشركة.';

export async function getCopilot(
  companyId: string,
  campaignLeadId: string,
  options: { refresh?: boolean | undefined } = {},
): Promise<CopilotResult> {
  const prisma = getPrisma();

  const row = await prisma.campaignLead.findUnique({
    where: { id: campaignLeadId },
    select: {
      id: true,
      score: true,
      qualificationStatus: true,
      potentialNeed: true,
      whyThisLead: true,
      strongSignals: true,
      weakSignals: true,
      isSimulated: true,
      copilotJson: true,
      copilotGeneratedAt: true,
      copilotModel: true,
      lead: {
        select: {
          id: true,
          companyName: true,
          website: true,
          industry: true,
          location: true,
          size: true,
          description: true,
          contacts: { select: { name: true, role: true, isDecisionMaker: true } },
        },
      },
      evidence: { select: { claim: true, sourceName: true, evidenceDate: true, confidence: true } },
      campaign: {
        select: {
          id: true,
          companyId: true,
          name: true,
          goal: true,
          service: { select: { name: true, description: true, problemSolved: true, keyBenefit: true, priceRange: true } },
        },
      },
      salesOutcomes: {
        select: { outcomeType: true, reasonCode: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 3,
      },
    },
  });

  if (!row || row.campaign.companyId !== companyId) {
    throw notFound('Lead not found', { messageAr: 'العميل المحتمل غير موجود' });
  }

  const cacheAge = row.copilotGeneratedAt ? Date.now() - row.copilotGeneratedAt.getTime() : Infinity;

  if (!options.refresh && row.copilotJson && cacheAge < CACHE_TTL_MS) {
    const cached = copilotSchema.safeParse(row.copilotJson);

    // A cached answer that no longer fits the schema is regenerated rather than
    // returned half-broken — the shape may have changed since it was written.
    if (cached.success) {
      return {
        content: cached.data,
        generatedAt: row.copilotGeneratedAt!,
        model: row.copilotModel,
        cached: true,
        simulated: row.isSimulated,
        disclaimer: DISCLAIMER,
        disclaimerAr: DISCLAIMER_AR,
      };
    }
  }

  const brain = await prisma.companyBrain.findUnique({
    where: { companyId },
    select: { profileJson: true, salesKnowledge: true, icpJson: true },
  });

  if (!brain) {
    throw unprocessable('Set up the Company Brain before using the Sales Copilot', {
      messageAr: 'أعد بيانات الشركة قبل استخدام مساعد المبيعات',
    });
  }

  const knowledge = asJsonObject(brain.salesKnowledge);

  // AC-08 — a repeat conversation should not open like a first one.
  const priorContact = await prisma.salesOutcome.findFirst({
    where: {
      campaignLead: { leadId: row.lead.id, campaignId: { not: row.campaign.id } },
    },
    select: { outcomeType: true, createdAt: true, campaignLead: { select: { campaign: { select: { name: true } } } } },
    orderBy: { createdAt: 'desc' },
  });

  const input = {
    seller: {
      profile: asJsonObject(asJsonObject(brain.profileJson).raw),
      // FR-CB-02 — who decides a purchase here, so the copilot can suggest
      // asking for the right person rather than pitching whoever answered.
      buyerRoles: asJsonArray(asJsonObject(asJsonObject(brain.icpJson).raw).buyerRoles),
      sellingPoints: asJsonArray(knowledge.sellingPoints),
      commonObjections: asJsonArray(knowledge.commonObjections),
      pastWinnerPatterns: asJsonArray(knowledge.pastWinnerPatterns),
    },
    service: row.campaign.service,
    campaign: { name: row.campaign.name, goal: row.campaign.goal },
    prospect: {
      companyName: row.lead.companyName,
      industry: row.lead.industry,
      location: row.lead.location,
      size: row.lead.size,
      description: row.lead.description,
      website: row.lead.website,
    },
    // The only facts the copilot is allowed to build on.
    evidence: row.evidence.map(item => ({
      claim: item.claim,
      source: item.sourceName,
      date: item.evidenceDate,
      confidence: item.confidence,
    })),
    assessment: {
      score: row.score,
      status: row.qualificationStatus,
      potentialNeed: row.potentialNeed,
      whyThisLead: row.whyThisLead,
      strongSignals: asJsonArray(row.strongSignals),
      weakSignals: asJsonArray(row.weakSignals),
    },
    knownContacts: row.lead.contacts.filter(contact => Boolean(contact.name)),
    priorContact: priorContact
      ? {
          outcome: priorContact.outcomeType,
          when: priorContact.createdAt,
          campaign: priorContact.campaignLead.campaign.name,
        }
      : null,
    outcomesInThisCampaign: row.salesOutcomes,
  };

  const result = await runAi<CopilotContent>(
    { companyId, campaignId: row.campaign.id, campaignLeadId },
    {
      operation: 'COPILOT',
      tier: 'reasoning',
      schema: copilotSchema,
      schemaName: 'sales_copilot',
      input,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: `Prepare a sales approach for this lead.\n\n${JSON.stringify(input, null, 2)}`,
        },
      ],
    },
  );

  if (!result.data) {
    throw unprocessable('The AI did not return usable talking points. Try again.', {
      messageAr: 'تعذر إعداد مقترحات المبيعات، حاول مرة أخرى',
      details: { provider: result.provider, model: result.model },
    });
  }

  const generatedAt = new Date();

  await prisma.$transaction([
    prisma.campaignLead.update({
      where: { id: campaignLeadId },
      data: { copilotJson: asJson(result.data), copilotGeneratedAt: generatedAt, copilotModel: result.model },
    }),
    prisma.leadHistory.create({
      data: {
        campaignLeadId,
        eventType: 'COPILOT_USED',
        eventData: asJson({ model: result.model, simulated: result.simulated, costUsd: result.totalCost }),
      },
    }),
  ]);

  log.info(
    { companyId, campaignLeadId, model: result.model, cost: result.totalCost },
    'Sales copilot generated',
  );

  return {
    content: result.data,
    generatedAt,
    model: result.model,
    cached: false,
    simulated: row.isSimulated || result.simulated,
    disclaimer: DISCLAIMER,
    disclaimerAr: DISCLAIMER_AR,
  };
}

/**
 * The copilot instruction.
 *
 * The anti-fabrication clause is the important half. This prompt runs against a
 * real prospect and its output is read aloud on a sales call, so an invented
 * "I saw you just opened a second branch" is not a harmless hallucination — it
 * is the seller telling a stranger something untrue about their own business.
 */
const SYSTEM_PROMPT = [
  'You prepare a sales user for one specific conversation.',
  '',
  'Rules:',
  '- Build ONLY on the evidence provided. Never state a fact about the prospect',
  '  that the evidence does not support, and never invent news, numbers, people',
  '  or events.',
  '- Pain points and objections are hypotheses about what MIGHT be true. Phrase',
  '  them that way, and give the reason each one is suspected.',
  '- The opening must be specific to this company and this service. A line that',
  '  would work for any company is useless.',
  '- Discovery questions are open questions that test the hypotheses. Three is',
  '  usually right. They are not a script to read out.',
  '- If a prior conversation is recorded, acknowledge it rather than opening as',
  '  though this were first contact.',
  '- If the evidence is thin, say less. A short, honest approach beats a',
  '  confident, invented one.',
  '- If the known contact does not hold one of the buyer roles, say who to ask',
  '  for. Pitching a decision to someone who cannot make it wastes the call.',
  '- Reply in the language of the seller profile.',
  '',
  'Voice - the seller says these out loud, so stiff writing costs them the call:',
  '- In Arabic, write everyday spoken Egyptian Arabic, not formal MSA. Say',
  '  "إيه" not "ما هو", "إمتى" not "متى", "دلوقتي" not "في الوقت الراهن".',
  '- Never translate English sales jargon literally. "pain point" is not',
  '  "نقطة الألم" - say "إيه اللي مضايقهم".',
  '- Short sentences. A discovery question that needs a breath in the middle',
  '  will not get asked.',
  '- The opening is one or two sentences a person could actually say on a',
  '  phone call, not a paragraph read from a screen.',
  '- Proofread the Arabic. A misspelling makes the whole product look broken.',
].join('\n');
