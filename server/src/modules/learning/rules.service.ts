import { childLogger } from '../../core/logger.js';
import { getPrisma } from '../../db/prisma.js';
import { asJsonObject } from '../../db/json.js';
import type { ProposedRule } from './learning.schemas.js';

/**
 * Applying accepted learning rules (BRD 7.13, FR-DD-01).
 *
 * This is where the loop actually closes. Everything upstream — feedback,
 * signals, patterns, the Admin decision — exists so that this function can hand
 * the next generation run a slightly better idea of what to look for.
 *
 * Three constraints hold throughout:
 *   BR-11 — only ACCEPTED insights are read here. Nothing else influences
 *           anything, however confident the engine is about it.
 *   BRD 7.13 — rules affect *future* campaigns. They are resolved when a job
 *              starts, never applied retroactively, so a score already recorded
 *              stays exactly as the AI first predicted it.
 *   BRD 7.13 — learning is per tenant, and may be narrowed to one service.
 */

const log = childLogger('learning-rules');

export interface ActiveRule extends ProposedRule {
  insightId: string;
  patternKey: string;
  signalCount: number;
}

/**
 * The accepted rules that apply to one campaign.
 *
 * A rule with no `serviceId` applies to the whole tenant; one scoped to a
 * service applies only to campaigns selling it.
 */
export async function resolveActiveRules(companyId: string, serviceId: string | null): Promise<ActiveRule[]> {
  const insights = await getPrisma().learningInsight.findMany({
    where: {
      companyId,
      status: 'ACCEPTED',
      ...(serviceId ? { OR: [{ serviceId: null }, { serviceId }] } : { serviceId: null }),
    },
    select: { id: true, patternKey: true, signalCount: true, proposedRule: true },
  });

  const rules: ActiveRule[] = [];

  for (const insight of insights) {
    const rule = asJsonObject(insight.proposedRule);

    // An accepted insight whose rule no longer parses is skipped rather than
    // guessed at; a malformed rule must not quietly reshape a search.
    if (typeof rule.action !== 'string' || typeof rule.dimension !== 'string' || typeof rule.value !== 'string') {
      log.warn({ insightId: insight.id }, 'Accepted insight has no usable rule; ignoring it');
      continue;
    }

    rules.push({
      insightId: insight.id,
      patternKey: insight.patternKey,
      signalCount: insight.signalCount,
      action: rule.action as ActiveRule['action'],
      dimension: rule.dimension,
      value: rule.value,
      weightDelta: typeof rule.weightDelta === 'number' ? rule.weightDelta : 0,
      note: typeof rule.note === 'string' ? rule.note : '',
    });
  }

  return rules;
}

/**
 * FR-DD-01 — folds accepted rules into the search strategy.
 *
 * Exclusions become exclusion keywords so discovery stops surfacing them at
 * all, and ADD_SEARCH_TERM rules widen the query.
 */
export function applyRulesToQuery(
  query: { keywords: string[]; excludeKeywords: string[] },
  rules: ActiveRule[],
): { keywords: string[]; excludeKeywords: string[]; appliedRuleIds: string[] } {
  const keywords = [...query.keywords];
  const excludeKeywords = [...query.excludeKeywords];
  const applied: string[] = [];

  for (const rule of rules) {
    if (rule.action === 'EXCLUDE' && !excludeKeywords.includes(rule.value)) {
      excludeKeywords.push(rule.value);
      applied.push(rule.insightId);
    }

    if (rule.action === 'ADD_SEARCH_TERM' && !keywords.includes(rule.value)) {
      keywords.push(rule.value);
      applied.push(rule.insightId);
    }
  }

  return { keywords, excludeKeywords, appliedRuleIds: applied };
}

export interface ScoreAdjustment {
  /** Added to Customer Fit, clamped to 0..1 by the caller. */
  delta: number;
  /** True when a rule says to drop this candidate entirely. */
  excluded: boolean;
  appliedRuleIds: string[];
  reasons: string[];
}

/**
 * Applies accepted rules to one candidate during scoring.
 *
 * The result is reported, not hidden: BRD 11 requires a qualified lead's
 * reasons to be visible, and "the score was lowered because of a rule you
 * accepted in March" is exactly the kind of explanation that has to survive.
 */
export function applyRulesToCandidate(
  candidate: { industry?: string | undefined; location?: string | undefined; size?: string | undefined },
  rules: ActiveRule[],
): ScoreAdjustment {
  const adjustment: ScoreAdjustment = { delta: 0, excluded: false, appliedRuleIds: [], reasons: [] };

  const fieldFor = (dimension: string): string | undefined => {
    switch (dimension.toLowerCase()) {
      case 'industry':
        return candidate.industry;
      case 'location':
      case 'geography':
        return candidate.location;
      case 'size':
      case 'companysize':
        return candidate.size;
      default:
        return undefined;
    }
  };

  for (const rule of rules) {
    const field = fieldFor(rule.dimension);

    // An unknown field is not a match. A rule about retail must not fire on a
    // candidate whose industry nobody established (BR-05).
    if (!field) continue;
    if (!field.toLowerCase().includes(rule.value.toLowerCase())) continue;

    adjustment.appliedRuleIds.push(rule.insightId);

    switch (rule.action) {
      case 'EXCLUDE':
        adjustment.excluded = true;
        adjustment.reasons.push(`Excluded by an accepted learning rule: ${rule.dimension} "${rule.value}"`);
        break;
      case 'DEPRIORITISE':
        adjustment.delta += rule.weightDelta === 0 ? -0.2 : -Math.abs(rule.weightDelta);
        adjustment.reasons.push(`Scored down by an accepted rule: ${rule.dimension} "${rule.value}"`);
        break;
      case 'PRIORITISE':
        adjustment.delta += rule.weightDelta === 0 ? 0.2 : Math.abs(rule.weightDelta);
        adjustment.reasons.push(`Scored up by an accepted rule: ${rule.dimension} "${rule.value}"`);
        break;
      case 'ADD_SEARCH_TERM':
        // Affects discovery only; nothing to do at scoring time.
        adjustment.appliedRuleIds.pop();
        break;
    }
  }

  return adjustment;
}
