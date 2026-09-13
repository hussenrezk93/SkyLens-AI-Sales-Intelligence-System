import { conflict, notFound } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { buildPageMeta, toSkipTake, type PaginationQuery } from '../../core/http.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson, asJsonObject } from '../../db/json.js';
import { runAi } from '../../ai/run.js';
import { env } from '../../config/env.js';
import {
  ACCEPTABLE_STAGE,
  DEFAULT_THRESHOLDS,
  patternSummarySchema,
  type DecideInput,
  type InsightListQuery,
  type PatternSummary,
  type ProposedRule,
  type SignalListQuery,
  type StageThreshold,
} from './learning.schemas.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { ConfidenceLevel, PatternStage } from '../../generated/prisma/client.js';
import type { LearningSignalType } from '../../generated/prisma/enums.js';

/**
 * The learning engine (BRD 7.13).
 *
 * Feedback becomes a signal. Repeated signals about the same subject become a
 * pattern. A pattern climbs New Signal → Emerging → Strong → Confirmed. Only a
 * Confirmed Insight is put to an Admin, and only what the Admin accepts is ever
 * allowed to change how the product searches or scores (BR-10, BR-11).
 *
 * Two things this engine deliberately does not do, both from BRD 7.13:
 *   - It never rewrites the Company Brain. The tenant's own description of
 *     itself is theirs.
 *   - An accepted rule affects future campaigns only. Historical scores are
 *     never recomputed, because the whole point of keeping the original
 *     prediction is to be able to compare it with what actually happened.
 */

const log = childLogger('learning');

/** Thresholds are configuration (BRD 16), with the built-in ladder as default. */
function loadThresholds(): Record<Exclude<PatternStage, 'NEW_SIGNAL'>, StageThreshold> {
  if (!env.LEARNING_THRESHOLDS_JSON) return DEFAULT_THRESHOLDS;

  try {
    const parsed = JSON.parse(env.LEARNING_THRESHOLDS_JSON) as Partial<
      Record<Exclude<PatternStage, 'NEW_SIGNAL'>, Partial<StageThreshold>>
    >;
    const merged = { ...DEFAULT_THRESHOLDS };

    for (const stage of Object.keys(DEFAULT_THRESHOLDS) as Array<Exclude<PatternStage, 'NEW_SIGNAL'>>) {
      const override = parsed[stage];
      if (!override) continue;
      merged[stage] = {
        minSignals: typeof override.minSignals === 'number' ? override.minSignals : merged[stage].minSignals,
        minConfidence:
          typeof override.minConfidence === 'number' ? override.minConfidence : merged[stage].minConfidence,
      };
    }

    return merged;
  } catch (error) {
    log.error({ err: error }, 'LEARNING_THRESHOLDS_JSON could not be parsed; using the built-in ladder');
    return DEFAULT_THRESHOLDS;
  }
}

const THRESHOLDS = loadThresholds();

/** Where a cluster sits on the ladder, given how much evidence backs it. */
export function stageFor(signalCount: number, averageConfidence: number): PatternStage {
  const confirmed = THRESHOLDS.CONFIRMED_INSIGHT;
  const strong = THRESHOLDS.STRONG_PATTERN;
  const emerging = THRESHOLDS.EMERGING_PATTERN;

  if (signalCount >= confirmed.minSignals && averageConfidence >= confirmed.minConfidence) {
    return 'CONFIRMED_INSIGHT';
  }
  if (signalCount >= strong.minSignals && averageConfidence >= strong.minConfidence) {
    return 'STRONG_PATTERN';
  }
  if (signalCount >= emerging.minSignals && averageConfidence >= emerging.minConfidence) {
    return 'EMERGING_PATTERN';
  }
  return 'NEW_SIGNAL';
}

const confidenceLevelFor = (value: number): ConfidenceLevel =>
  value >= 0.7 ? 'HIGH' : value >= 0.45 ? 'MEDIUM' : 'LOW';

/** `wrong_fit_reason:industry:retail` — stable identity for one cluster. */
export const patternKeyFor = (signalType: string, subject: string): string =>
  `${signalType.toLowerCase()}:${subject.toLowerCase()}`;

/** Splits a signal subject such as `industry:retail` into its two halves. */
function splitSubject(subject: string): { dimension: string; value: string } {
  const index = subject.indexOf(':');
  if (index === -1) return { dimension: 'other', value: subject };

  return { dimension: subject.slice(0, index), value: subject.slice(index + 1) };
}

/**
 * Recomputes one cluster and moves it up the ladder if the evidence now
 * supports it.
 *
 * Called after feedback emits signals. Cheap: one grouped read plus one upsert
 * per subject, and the AI is only asked for a summary when the cluster actually
 * changes stage — a pattern that gains its fourth signal without moving does
 * not need re-describing, and paying for that on every outcome would be waste.
 */
export async function aggregateCluster(
  companyId: string,
  signalType: LearningSignalType,
  subject: string,
): Promise<{ patternKey: string; stage: PatternStage; signalCount: number } | null> {
  const prisma = getPrisma();
  const patternKey = patternKeyFor(signalType, subject);

  const signals = await prisma.learningSignal.findMany({
    where: { companyId, signalType, subject },
    select: { id: true, confidence: true, value: true, campaignLeadId: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });

  if (signals.length === 0) return null;

  const averageConfidence =
    signals.reduce((sum, signal) => sum + signal.confidence, 0) / signals.length;
  const stage = stageFor(signals.length, averageConfidence);

  const existing = await prisma.learningInsight.findUnique({
    where: { companyId_patternKey: { companyId, patternKey } },
    select: { id: true, stage: true, status: true, summary: true, proposedRule: true },
  });

  // An Admin has already ruled on this. Keep counting the evidence, but do not
  // resurrect a pattern they ignored or re-propose one they accepted (BR-11).
  if (existing && existing.status !== 'NEW') {
    await prisma.learningInsight.update({
      where: { id: existing.id },
      data: { signalCount: signals.length, confidenceLevel: confidenceLevelFor(averageConfidence) },
    });
    await linkSignals(companyId, signals.map(signal => signal.id), existing.id);
    return { patternKey, stage: existing.stage, signalCount: signals.length };
  }

  const stageChanged = !existing || existing.stage !== stage;

  let summary: PatternSummary | null = null;
  if (stageChanged && stage !== 'NEW_SIGNAL') {
    summary = await describeCluster(companyId, signalType, subject, signals, stage, averageConfidence);
  }

  const { dimension, value } = splitSubject(subject);

  const insight = await prisma.learningInsight.upsert({
    where: { companyId_patternKey: { companyId, patternKey } },
    update: {
      stage,
      signalCount: signals.length,
      confidenceLevel: confidenceLevelFor(averageConfidence),
      ...(summary
        ? { summary: summary.summary, proposedRule: summary.proposedRule ? asJson(summary.proposedRule) : Prisma.DbNull }
        : {}),
    },
    create: {
      companyId,
      patternKey,
      stage,
      signalCount: signals.length,
      confidenceLevel: confidenceLevelFor(averageConfidence),
      summary:
        summary?.summary ??
        `${signals.length} signal(s) about ${dimension} "${value}". Not yet enough to recommend a change.`,
      proposedRule: summary?.proposedRule ? asJson(summary.proposedRule) : Prisma.DbNull,
      status: 'NEW',
    },
    select: { id: true, proposedRule: true },
  });

  await linkSignals(companyId, signals.map(signal => signal.id), insight.id);

  // The product owner chose a system that learns without being asked each time
  // (LEARNING_AUTO_ACCEPT). A pattern that reaches Confirmed Insight - the same
  // evidence bar an admin was held to - is accepted here, marked as the
  // system's decision, and stays revertible from the Learning screen.
  if (env.LEARNING_AUTO_ACCEPT && stage === ACCEPTABLE_STAGE && insight.proposedRule && typeof insight.proposedRule === 'object') {
    await prisma.learningInsight.update({
      where: { id: insight.id },
      data: {
        status: 'ACCEPTED',
        acceptedByUserId: null,
        decidedAt: new Date(),
        proposedRule: asJson({
          ...(insight.proposedRule as Record<string, unknown>),
          acceptedBy: 'system',
          acceptedNote: `Accepted automatically after ${signals.length} signals at ${averageConfidence.toFixed(2)} average confidence.`,
        }),
      },
    });
    log.info({ companyId, patternKey, signals: signals.length }, 'Pattern confirmed; accepted automatically');
    return { patternKey, stage, signalCount: signals.length };
  }

  if (stageChanged) {
    log.info(
      { companyId, patternKey, from: existing?.stage ?? 'none', to: stage, signals: signals.length },
      'Learning pattern changed stage',
    );
  }

  return { patternKey, stage, signalCount: signals.length };
}

/** Points the signals at the cluster they belong to, for the evidence view. */
async function linkSignals(companyId: string, signalIds: string[], insightId: string): Promise<void> {
  await getPrisma().learningSignal.updateMany({
    where: { companyId, id: { in: signalIds }, insightId: null },
    data: { insightId },
  });
}

/** Asks the model to describe the cluster and propose what to do about it. */
async function describeCluster(
  companyId: string,
  signalType: LearningSignalType,
  subject: string,
  signals: Array<{ confidence: number; value: unknown }>,
  stage: PatternStage,
  averageConfidence: number,
): Promise<PatternSummary | null> {
  const { dimension, value } = splitSubject(subject);

  const input = {
    signalType,
    dimension,
    value,
    stage,
    signalCount: signals.length,
    averageConfidence,
    observations: signals.slice(0, 30).map(signal => asJsonObject(signal.value)),
    /** Only a Confirmed Insight may ever be accepted (BR-11). */
    readyForReview: stage === ACCEPTABLE_STAGE,
  };

  const result = await runAi<PatternSummary>(
    { companyId },
    {
      operation: 'LEARNING_AGGREGATION',
      tier: 'reasoning',
      schema: patternSummarySchema,
      schemaName: 'learning_pattern_summary',
      input,
      system: SUMMARY_PROMPT,
      messages: [
        { role: 'user', content: `Summarise this cluster of signals.\n\n${JSON.stringify(input, null, 2)}` },
      ],
    },
  );

  return result.data;
}

/**
 * Recomputes every cluster for a tenant.
 *
 * The per-signal path keeps things current; this exists for the case where
 * thresholds changed, or signals were imported, and everything needs revisiting.
 */
export async function recomputeAll(companyId: string): Promise<{ clusters: number }> {
  const prisma = getPrisma();

  const groups = await prisma.learningSignal.groupBy({
    by: ['signalType', 'subject'],
    where: { companyId },
    _count: { _all: true },
  });

  for (const group of groups) {
    await aggregateCluster(companyId, group.signalType, group.subject);
  }

  log.info({ companyId, clusters: groups.length }, 'Recomputed every learning cluster');
  return { clusters: groups.length };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const insightSelect = {
  id: true,
  patternKey: true,
  summary: true,
  stage: true,
  confidenceLevel: true,
  status: true,
  signalCount: true,
  proposedRule: true,
  decidedAt: true,
  createdAt: true,
  updatedAt: true,
  service: { select: { id: true, name: true } },
  acceptedBy: { select: { id: true, name: true } },
} as const;

function presentInsight<
  T extends {
    id: string;
    patternKey: string;
    stage: PatternStage;
    status: string;
    signalCount: number;
    proposedRule: unknown;
  },
>(insight: T) {
  return {
    ...insight,
    /** True when the system accepted this itself (LEARNING_AUTO_ACCEPT), not an admin. */
    acceptedAutomatically:
      insight.status === 'ACCEPTED' &&
      typeof insight.proposedRule === 'object' &&
      insight.proposedRule !== null &&
      (insight.proposedRule as Record<string, unknown>).acceptedBy === 'system',
    /** BR-11 — the UI should only offer Accept where it is actually allowed. */
    canAccept: insight.status === 'NEW' && insight.stage === ACCEPTABLE_STAGE && insight.proposedRule !== null,
    canIgnore: insight.status === 'NEW',
    /** What is still missing before this could be accepted. */
    blockedReason:
      insight.status !== 'NEW'
        ? null
        : insight.stage !== ACCEPTABLE_STAGE
          ? `Needs ${THRESHOLDS.CONFIRMED_INSIGHT.minSignals} signals at ${THRESHOLDS.CONFIRMED_INSIGHT.minConfidence} confidence before it can be accepted; it has ${insight.signalCount}.`
          : insight.proposedRule === null
            ? 'The pattern is confirmed but proposes no change.'
            : null,
  };
}

export async function listInsights(companyId: string, query: InsightListQuery) {
  const prisma = getPrisma();
  const { skip, take } = toSkipTake(query as PaginationQuery);

  const where: Prisma.LearningInsightWhereInput = {
    companyId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.stage ? { stage: query.stage } : {}),
    ...(query.serviceId ? { serviceId: query.serviceId } : {}),
    ...(query.signalType ? { patternKey: { startsWith: `${query.signalType.toLowerCase()}:` } } : {}),
    ...(query.reviewableOnly ? { status: 'NEW', stage: ACCEPTABLE_STAGE } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.learningInsight.findMany({
      where,
      select: insightSelect,
      orderBy: [{ stage: 'desc' }, { signalCount: 'desc' }, { updatedAt: 'desc' }],
      skip,
      take,
    }),
    prisma.learningInsight.count({ where }),
  ]);

  return { items: items.map(presentInsight), meta: buildPageMeta(query.page, query.pageSize, total) };
}

export async function getInsight(companyId: string, insightId: string) {
  const prisma = getPrisma();

  const insight = await prisma.learningInsight.findUnique({
    where: { id: insightId },
    select: { ...insightSelect, companyId: true },
  });

  if (!insight || insight.companyId !== companyId) {
    throw notFound('Insight not found', { messageAr: 'الاستنتاج غير موجود' });
  }

  // The evidence behind the recommendation, so an Admin decides on facts.
  const signals = await prisma.learningSignal.findMany({
    where: { insightId },
    select: {
      id: true,
      signalType: true,
      subject: true,
      value: true,
      confidence: true,
      createdAt: true,
      campaignLead: {
        select: {
          id: true,
          score: true,
          lead: { select: { companyName: true } },
          campaign: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

  const { companyId: _owner, ...rest } = insight;
  return { ...presentInsight(rest), evidence: signals };
}

export async function listSignals(companyId: string, query: SignalListQuery) {
  const prisma = getPrisma();
  const { skip, take } = toSkipTake(query as PaginationQuery);

  const where: Prisma.LearningSignalWhereInput = {
    companyId,
    ...(query.signalType ? { signalType: query.signalType } : {}),
    ...(query.subject ? { subject: { contains: query.subject, mode: 'insensitive' } } : {}),
    ...(query.insightId ? { insightId: query.insightId } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.learningSignal.findMany({
      where,
      select: {
        id: true,
        signalType: true,
        subject: true,
        value: true,
        confidence: true,
        createdAt: true,
        insightId: true,
        campaignLead: { select: { id: true, lead: { select: { companyName: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take,
    }),
    prisma.learningSignal.count({ where }),
  ]);

  return { items, meta: buildPageMeta(query.page, query.pageSize, total) };
}

// ---------------------------------------------------------------------------
// The Admin decision (BR-11, AC-13)
// ---------------------------------------------------------------------------

/**
 * Accepts or ignores a pattern.
 *
 * Accepting is the only way anything the engine learned ever affects the
 * product, and it is gated twice: the pattern must have reached Confirmed
 * Insight, and a human Admin must say yes. Ignoring needs neither — refusing
 * advice requires no evidence.
 */
export async function decide(
  companyId: string,
  insightId: string,
  userId: string,
  input: DecideInput,
) {
  const prisma = getPrisma();
  const insight = await getInsight(companyId, insightId);

  if (insight.status !== 'NEW') {
    throw conflict(`This insight has already been ${insight.status.toLowerCase()}`, {
      messageAr: 'تم اتخاذ قرار بشأن هذا الاستنتاج بالفعل',
      details: { status: insight.status, decidedAt: insight.decidedAt },
    });
  }

  if (input.decision === 'ACCEPT') {
    if (insight.stage !== ACCEPTABLE_STAGE) {
      throw conflict(
        'This pattern has not gathered enough evidence to be accepted yet. Ignore it, or wait for more signals.',
        {
          messageAr: 'هذا النمط لم يجمع أدلة كافية ليتم قبوله بعد',
          details: {
            stage: insight.stage,
            signalCount: insight.signalCount,
            required: THRESHOLDS.CONFIRMED_INSIGHT,
          },
        },
      );
    }

    const rule = input.ruleOverride ?? (insight.proposedRule as ProposedRule | null);
    if (!rule) {
      throw conflict('This pattern proposes no change, so there is nothing to accept', {
        messageAr: 'هذا النمط لا يقترح أي تغيير',
      });
    }

    const updated = await prisma.learningInsight.update({
      where: { id: insightId },
      data: {
        status: 'ACCEPTED',
        acceptedByUserId: userId,
        decidedAt: new Date(),
        proposedRule: asJson({ ...rule, acceptedNote: input.note ?? null }),
      },
      select: insightSelect,
    });

    log.info(
      { companyId, insightId, userId, action: rule.action, dimension: rule.dimension, value: rule.value },
      'Admin accepted a learning rule; it will affect future campaigns only',
    );

    return presentInsight(updated);
  }

  const updated = await prisma.learningInsight.update({
    where: { id: insightId },
    data: {
      status: 'IGNORED',
      acceptedByUserId: userId,
      decidedAt: new Date(),
      ...(input.note ? { summary: `${insight.summary}\n\nIgnored: ${input.note}` } : {}),
    },
    select: insightSelect,
  });

  log.info({ companyId, insightId, userId }, 'Admin ignored a learning pattern');
  return presentInsight(updated);
}

/**
 * Reverses a decision.
 *
 * An accepted rule that turns out to be wrong has to be revocable, or the
 * governance BR-11 describes is a one-way door. Reverting stops the rule
 * affecting future campaigns; it never touches the campaigns it already shaped.
 */
export async function revert(companyId: string, insightId: string, userId: string) {
  const prisma = getPrisma();
  const insight = await getInsight(companyId, insightId);

  if (insight.status === 'NEW') {
    throw conflict('This insight has not been decided yet');
  }

  const updated = await prisma.learningInsight.update({
    where: { id: insightId },
    data: { status: 'NEW', acceptedByUserId: null, decidedAt: null },
    select: insightSelect,
  });

  log.info({ companyId, insightId, userId, from: insight.status }, 'Admin reverted a learning decision');
  return presentInsight(updated);
}

/** Counts for the dashboard (BRD 7.14). */
export async function getLearningSummary(companyId: string) {
  const prisma = getPrisma();

  const [byStage, byStatus, signalCount, recentSignals] = await Promise.all([
    prisma.learningInsight.groupBy({ by: ['stage'], where: { companyId }, _count: { _all: true } }),
    prisma.learningInsight.groupBy({ by: ['status'], where: { companyId }, _count: { _all: true } }),
    prisma.learningSignal.count({ where: { companyId } }),
    prisma.learningSignal.count({
      where: { companyId, createdAt: { gte: new Date(Date.now() - 30 * 86_400_000) } },
    }),
  ]);

  const stageCount = (stage: PatternStage) =>
    byStage.find(row => row.stage === stage)?._count._all ?? 0;
  const statusCount = (status: string) =>
    byStatus.find(row => row.status === status)?._count._all ?? 0;

  return {
    signals: { total: signalCount, last30Days: recentSignals },
    patterns: {
      newSignal: stageCount('NEW_SIGNAL'),
      emerging: stageCount('EMERGING_PATTERN'),
      strong: stageCount('STRONG_PATTERN'),
      confirmed: stageCount('CONFIRMED_INSIGHT'),
    },
    decisions: {
      pendingAdminReview: await prisma.learningInsight.count({
        where: { companyId, status: 'NEW', stage: ACCEPTABLE_STAGE },
      }),
      accepted: statusCount('ACCEPTED'),
      ignored: statusCount('IGNORED'),
    },
    thresholds: THRESHOLDS,
  };
}

const SUMMARY_PROMPT = [
  'You summarise a cluster of sales feedback signals about one subject, and say',
  'whether it justifies changing how the product searches or scores.',
  '',
  'Rules:',
  '- Describe what the signals actually show. Do not extrapolate beyond them.',
  '- Propose a change only when the evidence supports one. A cluster that says',
  '  nothing useful should propose null, and saying so is a valid answer.',
  '- An exclusion is a strong action. Propose it only when the signals agree',
  '  that this subject is consistently not worth pursuing; otherwise propose a',
  '  smaller weight change.',
  '- Contact-quality problems say something about the data, not about fit. Never',
  '  propose excluding a segment because nobody answered the phone.',
  '- State the sample size in the summary, so whoever reads it knows how much is',
  '  behind the recommendation.',
  '- Reply in the language of the observations.',
].join('\n');
