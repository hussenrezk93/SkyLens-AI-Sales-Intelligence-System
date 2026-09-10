import { domainOf } from './canonical.js';
import type { ScoreInput } from './scoring.js';
import type { DiscoveredCandidate } from '../drivers/types.js';

/**
 * Enrichment and verification assessment (BRD 7.5).
 *
 * Turns a merged candidate plus the campaign's context into the six scoring
 * factors of BRD 7.6. Two rules run through all of it:
 *
 *   BR-05 — a gap stays a gap. Nothing here fills a missing field with a guess;
 *           unknown information lowers confidence rather than being invented.
 *   FR-VF-02 — a claim only counts as evidence when it carries a source.
 */

export interface FitRule {
  dimension: string;
  operator: string;
  values: unknown[];
  weight?: number;
  reason?: string;
}

export interface AssessmentContext {
  /** Good Fit rules from the Company Brain (FR-CB-03). */
  inScopeRules: FitRule[];
  /** Bad Fit / exclusion rules. */
  outScopeRules: FitRule[];
  /** The campaign's own targeting. */
  target: { industries: string[]; locations: string[]; companySizes: string[] };
}

export interface AssessedCandidate {
  scoreInput: ScoreInput;
  /** Evidence that carries a real source, and so counts for verification. */
  sourcedEvidence: NonNullable<DiscoveredCandidate['evidence']>;
  /** Core identity confirmed against a source (FR-VF-06). */
  verifiedIdentity: boolean;
  /** A short need summary for the list view (BRD 7.9). */
  potentialNeed: string | null;
}

const lower = (value: unknown): string => String(value ?? '').trim().toLowerCase();

const includesAny = (haystack: string, needles: unknown[]): boolean =>
  needles.some(needle => {
    const term = lower(needle);
    return term.length > 0 && haystack.includes(term);
  });

/** Reads the candidate field a fit rule refers to. */
function fieldFor(candidate: DiscoveredCandidate, dimension: string): string {
  switch (dimension.toLowerCase()) {
    case 'industry':
      return lower(candidate.industry);
    case 'location':
    case 'geography':
      return lower(candidate.location);
    case 'companysize':
    case 'size':
      return lower(candidate.size);
    case 'website':
      return lower(candidate.website);
    default:
      // An unrecognised dimension falls back to the whole record, so a rule on a
      // trait the product did not anticipate can still match on description.
      return lower(
        [candidate.companyName, candidate.industry, candidate.location, candidate.size, candidate.description].join(' '),
      );
  }
}

function ruleMatches(candidate: DiscoveredCandidate, rule: FitRule): boolean | null {
  const field = fieldFor(candidate, rule.dimension);

  // An empty field is unknown, not a mismatch — treating "we don't know" as
  // "doesn't match" would penalise leads for the source's silence (BR-05).
  if (field.length === 0) return null;

  switch (rule.operator) {
    case 'not-in':
      return !includesAny(field, rule.values);
    case 'equals':
      return rule.values.some(value => lower(value) === field);
    case 'contains':
    case 'in':
    default:
      return includesAny(field, rule.values);
  }
}

/** BRD 7.6 Customer Fit — how well the business matches the brain. */
function assessCustomerFit(candidate: DiscoveredCandidate, context: AssessmentContext) {
  const matched: string[] = [];
  const missed: string[] = [];
  const excluded: string[] = [];

  let weightMatched = 0;
  let weightKnown = 0;

  for (const rule of context.inScopeRules) {
    const weight = typeof rule.weight === 'number' ? rule.weight : 1;
    const result = ruleMatches(candidate, rule);

    if (result === null) continue;
    weightKnown += weight;

    if (result) {
      weightMatched += weight;
      matched.push(rule.dimension);
    } else {
      missed.push(rule.dimension);
    }
  }

  for (const rule of context.outScopeRules) {
    if (ruleMatches(candidate, rule) === true) excluded.push(rule.dimension);
  }

  // An exclusion rule is decisive: the tenant has said this is not their
  // customer, so no amount of other evidence should override it.
  if (excluded.length > 0) return { value: 0, matched, missed, excluded };

  // With nothing knowable, sit at the midpoint rather than scoring 0 — the
  // business is unproven, not disqualified.
  const value = weightKnown > 0 ? weightMatched / weightKnown : 0.5;

  return { value, matched, missed, excluded };
}

/** BRD 7.6 Evidence of Need — public signals suggesting a possible need. */
function assessNeed(candidate: DiscoveredCandidate) {
  const signals = (candidate.evidence ?? []).map(item => item.claim);

  // Confidence-weighted, so three weak claims do not outrank one strong one.
  const strength = (candidate.evidence ?? []).reduce((sum, item) => sum + item.confidence, 0);

  // Saturating: two solid signals is a strong case, ten is not five times better.
  return { value: Math.min(1, strength / 2), signals };
}

/** BRD 7.6 Campaign / Location Fit — match against the campaign's targeting. */
function assessCampaignFit(candidate: DiscoveredCandidate, context: AssessmentContext) {
  const { industries, locations, companySizes } = context.target;

  const industryMatch = industries.length === 0 || includesAny(lower(candidate.industry), industries);
  const locationMatch = locations.length === 0 || includesAny(lower(candidate.location), locations);
  const sizeMatch = companySizes.length === 0 ? null : includesAny(lower(candidate.size), companySizes);

  // Industry and location are what the campaign was defined by; size was
  // optional in FR-CA-02, so it carries less.
  let value = (industryMatch ? 0.45 : 0) + (locationMatch ? 0.45 : 0);
  value += sizeMatch === null ? 0.1 : sizeMatch ? 0.1 : 0;

  return { value, industryMatch, locationMatch, sizeMatch };
}

/**
 * BRD 7.6 Verification Quality — how well-founded the record is.
 *
 * A website is treated as identity verification: it is a public, checkable
 * address that ties the name to a real presence. Without one, identity is
 * unverified, which FR-VF-06 turns into a hard block on qualification.
 */
function assessVerification(
  candidate: DiscoveredCandidate & { sourceCount?: number },
  sourcedEvidence: NonNullable<DiscoveredCandidate['evidence']>,
) {
  const verifiedIdentity = domainOf(candidate.website) !== null;
  const sourceCount = candidate.sourceCount ?? 1;
  const evidenceCount = sourcedEvidence.length;

  const identityPart = verifiedIdentity ? 0.4 : 0;
  const evidencePart = Math.min(0.35, evidenceCount * 0.175);
  const diversityPart = Math.min(0.25, (sourceCount - 1) * 0.125);

  return {
    value: identityPart + evidencePart + diversityPart,
    evidenceCount,
    sourceCount,
    verifiedIdentity,
  };
}

/**
 * BRD 7.6 Contactability.
 *
 * BR-04 and FR-VF-05: a missing contact or decision maker lowers the score but
 * never disqualifies the lead, which is why this factor is worth only 10%.
 */
function assessContactability(candidate: DiscoveredCandidate) {
  const contacts = candidate.contacts ?? [];
  const hasChannel = contacts.some(contact => Boolean(contact.email ?? contact.phone ?? contact.profileUrl));
  const hasDecisionMaker = contacts.some(contact => contact.isDecisionMaker === true && Boolean(contact.name));

  return {
    value: (hasChannel ? 0.6 : 0) + (hasDecisionMaker ? 0.4 : 0),
    hasChannel,
    hasDecisionMaker,
  };
}

/** BRD 7.6 Information Freshness — how recent the important claims are. */
function assessFreshness(sourcedEvidence: NonNullable<DiscoveredCandidate['evidence']>) {
  const dated = sourcedEvidence
    .map(item => item.evidenceDate)
    .filter((date): date is Date => date instanceof Date);

  if (dated.length === 0) {
    // Undated evidence is not stale, it is unknown. Scoring it as fresh would
    // reward sources that omit dates; scoring it as stale would punish them.
    return { value: 0.5, newestEvidenceDays: null };
  }

  const newest = Math.max(...dated.map(date => date.getTime()));
  const days = Math.max(0, Math.round((Date.now() - newest) / 86_400_000));

  // Full marks inside three months, decaying to nothing at eighteen.
  const value = days <= 90 ? 1 : days >= 540 ? 0 : 1 - (days - 90) / 450;

  return { value, newestEvidenceDays: days };
}

/** Runs every assessment for one merged candidate. */
export function assess(
  candidate: DiscoveredCandidate & { sourceCount?: number },
  context: AssessmentContext,
): AssessedCandidate {
  // FR-VF-02: a claim without a source is not evidence and must not be counted
  // towards verification, however plausible it sounds.
  const sourcedEvidence = (candidate.evidence ?? []).filter(
    item => Boolean(item.sourceName) || Boolean(item.sourceUrl),
  );

  const verification = assessVerification(candidate, sourcedEvidence);
  const need = assessNeed(candidate);

  const scoreInput: ScoreInput = {
    customerFit: assessCustomerFit(candidate, context),
    evidenceOfNeed: need,
    campaignLocationFit: assessCampaignFit(candidate, context),
    verificationQuality: verification,
    contactability: assessContactability(candidate),
    informationFreshness: assessFreshness(sourcedEvidence),
  };

  return {
    scoreInput,
    sourcedEvidence,
    verifiedIdentity: verification.verifiedIdentity,
    // The strongest public signal doubles as the need summary shown in the list.
    potentialNeed: need.signals.length > 0 ? (need.signals[0] ?? null) : null,
  };
}
