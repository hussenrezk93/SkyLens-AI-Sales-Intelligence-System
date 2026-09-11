import type { QualificationStatus, VerificationStatus } from '../../../generated/prisma/enums.js';

/**
 * Lead scoring (BRD 7.6).
 *
 * The system computes the score and nobody may edit it by hand (BR-02) — the
 * point is to keep the AI's original prediction so it can be compared with the
 * real sales outcome later, which is what the whole learning loop measures.
 *
 * Every score must be explainable (AC-07): the per-factor breakdown, the
 * strong and weak signals, and a short "Why this Lead" all travel with it.
 *
 * AC-06 is enforced here too, as a gate rather than a weight: a Qualified lead
 * must have a verified core identity and at least one piece of campaign-linked
 * evidence, however high it scores.
 */

/** The BRD 7.6 factor weights. They must sum to 1. */
export const SCORE_WEIGHTS = {
  customerFit: 0.3,
  evidenceOfNeed: 0.25,
  campaignLocationFit: 0.15,
  verificationQuality: 0.15,
  contactability: 0.1,
  informationFreshness: 0.05,
} as const;

export type ScoreFactor = keyof typeof SCORE_WEIGHTS;

/** Human labels, so the UI need not hard-code them. */
export const FACTOR_LABELS: Record<ScoreFactor, { en: string; ar: string }> = {
  customerFit: { en: 'Customer Fit', ar: 'مدى الملاءمة' },
  evidenceOfNeed: { en: 'Evidence of Need', ar: 'دليل الاحتياج' },
  campaignLocationFit: { en: 'Campaign / Location Fit', ar: 'مطابقة الحملة والموقع' },
  verificationQuality: { en: 'Verification Quality', ar: 'جودة التحقق' },
  contactability: { en: 'Contactability', ar: 'إمكانية التواصل' },
  informationFreshness: { en: 'Information Freshness', ar: 'حداثة المعلومات' },
};

/** BR-01 — above 75 is Qualified; the bands come from BRD 7.6. */
export const QUALIFIED_THRESHOLD = 75;
export const REVIEW_THRESHOLD = 50;

export interface FactorScore {
  factor: ScoreFactor;
  /** 0..1, before weighting. */
  value: number;
  weight: number;
  /** value × weight × 100 — this factor's contribution to the final score. */
  contribution: number;
  /** Why the factor landed where it did, for the explanation panel. */
  reason: string;
}

export interface ScoreInput {
  /** How well the business matches the brain's Good Fit rules, 0..1. */
  customerFit: { value: number; matched: string[]; missed: string[]; excluded: string[] };
  /** Strength and number of public need signals, 0..1. */
  evidenceOfNeed: { value: number; signals: string[] };
  /** Match against the campaign's own targeting, 0..1. */
  campaignLocationFit: {
    value: number;
    /** true matched, false did not, null not targeted or not known (BR-05). */
    industryMatch: boolean | null;
    locationMatch: boolean | null;
    sizeMatch: boolean | null;
  };
  /** Evidence count, source diversity and credibility, 0..1. */
  verificationQuality: { value: number; evidenceCount: number; sourceCount: number; verifiedIdentity: boolean };
  /** Availability and quality of contact channels, 0..1. */
  contactability: { value: number; hasChannel: boolean; hasDecisionMaker: boolean };
  /** How recent the important information is, 0..1. */
  informationFreshness: { value: number; newestEvidenceDays: number | null };
}

export interface ScoreResult {
  score: number;
  qualificationStatus: QualificationStatus;
  verificationStatus: VerificationStatus;
  factors: FactorScore[];
  strongSignals: string[];
  weakSignals: string[];
  whyThisLead: string;
  /** Set when the score alone would have qualified the lead but a rule blocked it. */
  qualificationBlockedReason: string | null;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Above this, a factor is worth calling out as a strength. */
const STRONG = 0.7;
/** Below this, a factor is worth calling out as a weakness. */
const WEAK = 0.4;

function describe(factor: ScoreFactor, input: ScoreInput): string {
  switch (factor) {
    case 'customerFit': {
      const { matched, missed, excluded } = input.customerFit;
      if (excluded.length > 0) return `Matches an exclusion rule: ${excluded.join(', ')}`;
      if (matched.length === 0) return 'No Good Fit rule matched';
      return `Matches ${matched.join(', ')}${missed.length > 0 ? `; no match on ${missed.join(', ')}` : ''}`;
    }
    case 'evidenceOfNeed': {
      const count = input.evidenceOfNeed.signals.length;
      return count === 0 ? 'No public signal of need was found' : `${count} public need signal(s) found`;
    }
    case 'campaignLocationFit': {
      const { industryMatch, locationMatch, sizeMatch } = input.campaignLocationFit;

      // AC-07: the explanation names only what was actually tested. Saying
      // "industry does not match" about a company whose industry nobody
      // reported would put a claim in front of a seller that is not true.
      const parts = Object.entries({ industry: industryMatch, location: locationMatch, size: sizeMatch })
        .filter(([, verdict]) => verdict !== null)
        .map(([name, verdict]) => `${name} ${verdict ? 'matches' : 'does not match'}`);

      return parts.length === 0 ? 'Nothing in the targeting could be checked against this record' : parts.join(', ');
    }
    case 'verificationQuality': {
      const { evidenceCount, sourceCount, verifiedIdentity } = input.verificationQuality;
      return `${evidenceCount} piece(s) of evidence across ${sourceCount} source(s); identity ${
        verifiedIdentity ? 'verified' : 'not verified'
      }`;
    }
    case 'contactability': {
      const { hasChannel, hasDecisionMaker } = input.contactability;
      if (!hasChannel) return 'No usable business contact channel was found';
      return hasDecisionMaker ? 'Contact channel and a decision maker found' : 'Contact channel found, no decision maker';
    }
    case 'informationFreshness': {
      const days = input.informationFreshness.newestEvidenceDays;
      if (days === null) return 'No dated evidence, so freshness is unknown';
      return `Newest evidence is about ${days} day(s) old`;
    }
  }
}

/**
 * Computes the score, its explanation, and the resulting statuses.
 *
 * `hasCampaignEvidence` and `verifiedIdentity` are separate arguments rather
 * than being folded into the factors because FR-VF-06 makes them a *gate*, not
 * a weight: without a verified core identity and at least one piece of evidence
 * tied to this campaign, a lead stays in Review however high it scores.
 */
export function computeScore(input: ScoreInput): ScoreResult {
  const factors: FactorScore[] = (Object.keys(SCORE_WEIGHTS) as ScoreFactor[]).map(factor => {
    const value = clamp01(input[factor].value);
    const weight = SCORE_WEIGHTS[factor];

    return {
      factor,
      value: Number(value.toFixed(3)),
      weight,
      contribution: Number((value * weight * 100).toFixed(2)),
      reason: describe(factor, input),
    };
  });

  const score = Math.round(factors.reduce((sum, factor) => sum + factor.contribution, 0));

  const strongSignals = factors
    .filter(factor => factor.value >= STRONG)
    .map(factor => `${FACTOR_LABELS[factor.factor].en}: ${factor.reason}`);

  const weakSignals = factors
    .filter(factor => factor.value <= WEAK)
    .map(factor => `${FACTOR_LABELS[factor.factor].en}: ${factor.reason}`);

  // FR-VF-04 — how well the important claims are actually backed by sources.
  const { evidenceCount, sourceCount, verifiedIdentity } = input.verificationQuality;
  const verificationStatus: VerificationStatus =
    verifiedIdentity && evidenceCount >= 2 && sourceCount >= 2
      ? 'VERIFIED'
      : verifiedIdentity && evidenceCount >= 1
        ? 'PARTIALLY_VERIFIED'
        : 'NEEDS_REVIEW';

  // FR-VF-06 — the gate. A high score with nothing verifiable behind it is
  // exactly the kind of confident-but-unfounded result BR-06 forbids showing.
  let qualificationBlockedReason: string | null = null;
  let qualificationStatus: QualificationStatus;

  if (score > QUALIFIED_THRESHOLD) {
    if (!verifiedIdentity) {
      qualificationStatus = 'REVIEW';
      qualificationBlockedReason = 'Core identity or location could not be verified against a source (FR-VF-06)';
    } else if (evidenceCount < 1) {
      qualificationStatus = 'REVIEW';
      qualificationBlockedReason = 'No evidence linked to this campaign (FR-VF-06)';
    } else {
      qualificationStatus = 'QUALIFIED';
    }
  } else if (score >= REVIEW_THRESHOLD) {
    qualificationStatus = 'REVIEW';
  } else {
    qualificationStatus = 'LOW_PRIORITY';
  }

  const top = [...factors].sort((a, b) => b.contribution - a.contribution).slice(0, 2);
  const bottom = [...factors].sort((a, b) => a.value - b.value)[0];

  const whyThisLead = [
    `Scored ${score}/100.`,
    `Strongest: ${top.map(factor => FACTOR_LABELS[factor.factor].en).join(' and ')}.`,
    bottom && bottom.value <= WEAK ? `Weakest: ${FACTOR_LABELS[bottom.factor].en} — ${bottom.reason}.` : null,
    qualificationBlockedReason ? `Held in Review: ${qualificationBlockedReason}.` : null,
  ]
    .filter(Boolean)
    .join(' ');

  return {
    score,
    qualificationStatus,
    verificationStatus,
    factors,
    strongSignals,
    weakSignals,
    whyThisLead,
    qualificationBlockedReason,
  };
}
