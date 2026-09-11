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

/** Arabic-Indic digits, which an Arabic-language brain or source may well use. */
const westernDigits = (text: string): string => text.replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660));

/**
 * Reads a size-like field as a numeric range.
 *
 * Sizes in this product are bands — "11-50", "51-200", "500+" — not single
 * numbers, so `Number(field)` is NaN for nearly every real lead. Returns null
 * for anything that is not a number or a band, rather than guessing.
 */
function numericRange(text: string): { low: number; high: number } | null {
  const clean = westernDigits(text).replace(/,/g, '').trim();

  const band = /^(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)/.exec(clean);
  if (band) return { low: Number(band[1]), high: Number(band[2]) };

  const open = /^(\d+(?:\.\d+)?)\s*\+/.exec(clean);
  if (open) return { low: Number(open[1]), high: Number.POSITIVE_INFINITY };

  const single = /^(\d+(?:\.\d+)?)$/.exec(clean);
  if (single) return { low: Number(single[1]), high: Number(single[1]) };

  return null;
}

/**
 * gte / lte against a band.
 *
 * The version this replaces compared `Number(field)` and returned false when
 * that was NaN, so a Good Fit rule such as "size gte 50" counted as missed for
 * every lead whose size was a band — which is every lead — and quietly pulled
 * Customer Fit down across the board. A band is decided only when it sits
 * wholly on one side of the threshold: 51-200 is at least 50, 1-10 is not, and
 * 11-50 against a threshold of 20 cannot be told either way, so it is unknown
 * rather than a mismatch (BR-05).
 */
function compareNumeric(field: string, operator: 'gte' | 'lte', values: unknown[]): boolean | null {
  const range = numericRange(field);
  const thresholds = values.map(value => Number(westernDigits(String(value)))).filter(Number.isFinite);

  if (!range || thresholds.length === 0) return null;

  const verdicts = thresholds.map(threshold => {
    if (operator === 'gte') {
      if (range.low >= threshold) return true;
      if (range.high < threshold) return false;
      return null;
    }
    if (range.high <= threshold) return true;
    if (range.low > threshold) return false;
    return null;
  });

  if (verdicts.includes(true)) return true;
  if (verdicts.every(verdict => verdict === false)) return false;
  return null;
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
    case 'gte':
    case 'lte':
      return compareNumeric(field, rule.operator, rule.values);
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
    if (ruleMatches(candidate, rule) === true) {
      excluded.push(rule.reason?.trim() ? `${rule.dimension} — ${rule.reason.trim()}` : rule.dimension);
    }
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

/**
 * BRD 7.6 Campaign / Location Fit — match against the campaign's targeting.
 *
 * Scored as the weighted share of matched dimensions among those that can
 * actually be tested, which two rules decide:
 *
 *   A dimension the campaign did not target says nothing about this candidate.
 *   A dimension the source left blank is unknown, not a mismatch — the same
 *   rule `ruleMatches` already applies to the Company Brain, and for the same
 *   reason: scoring silence as a negative fact punishes a lead for what the
 *   connector failed to return, which is BR-05 read backwards.
 *
 * The version this replaces got both wrong. It compared an empty field against
 * the targets, `includesAny('', [...])` returned false, and a candidate whose
 * industry the source never reported lost the full 0.45 — the largest single
 * deduction in the factor — for a fact nobody had established. It also handed
 * out size's 0.1 for free whenever no size was targeted, so specifying sizes
 * could only ever cost a campaign points.
 *
 * A genuine mismatch still costs, and should: if the campaign asked for 11-50
 * and the company has 400 staff, it fits the targeting less well. What no
 * longer costs anything is silence.
 */
function assessCampaignFit(candidate: DiscoveredCandidate, context: AssessmentContext) {
  const { industries, locations, companySizes } = context.target;

  // Industry and location are what the campaign was defined by; size was
  // optional in FR-CA-02, so it carries less.
  const dimensions = [
    { key: 'industry', weight: 0.45, targets: industries, field: lower(candidate.industry) },
    { key: 'location', weight: 0.45, targets: locations, field: lower(candidate.location) },
    { key: 'size', weight: 0.1, targets: companySizes, field: lower(candidate.size) },
  ] as const;

  const verdicts: { industry: boolean | null; location: boolean | null; size: boolean | null } = {
    industry: null,
    location: null,
    size: null,
  };
  let testable = 0;
  let matched = 0;

  for (const dimension of dimensions) {
    if (dimension.targets.length === 0) continue;
    if (dimension.field.length === 0) continue;

    const hit = includesAny(dimension.field, dimension.targets);
    verdicts[dimension.key] = hit;
    testable += dimension.weight;
    if (hit) matched += dimension.weight;
  }

  // Two different kinds of "nothing to compare", which must not score alike.
  //
  // A campaign that targeted nothing is satisfied by anyone, so every candidate
  // matches it completely. A campaign that targeted something the source never
  // reported is unproven — not satisfied, not failed — so it sits at the
  // midpoint, the same answer assessCustomerFit gives when no rule applies.
  const targetedAnything = dimensions.some(dimension => dimension.targets.length > 0);
  const value = !targetedAnything ? 1 : testable === 0 ? 0.5 : matched / testable;

  return {
    value,
    industryMatch: verdicts.industry,
    locationMatch: verdicts.location,
    sizeMatch: verdicts.size,
  };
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
