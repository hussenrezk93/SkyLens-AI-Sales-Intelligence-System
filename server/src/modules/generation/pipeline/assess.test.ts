import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { assess, type AssessmentContext } from './assess.js';
import type { DiscoveredCandidate } from '../drivers/types.js';

/**
 * Enrichment and verification assessment (BRD 7.5, 7.6).
 *
 * This module decides Customer Fit, which is 30% of every score, and it is the
 * place where BR-05 is either honoured or quietly broken — the difference
 * between "the source did not say" and "the answer is no" is the whole point.
 */

const context = (overrides: Partial<AssessmentContext> = {}): AssessmentContext => ({
  inScopeRules: [{ dimension: 'industry', operator: 'in', values: ['Manufacturing'], weight: 1 }],
  outScopeRules: [],
  target: { industries: ['Manufacturing'], locations: ['Egypt'], companySizes: [] },
  ...overrides,
});

const candidate = (overrides: Partial<DiscoveredCandidate> = {}): DiscoveredCandidate => ({
  companyName: 'Acme Manufacturing',
  website: 'https://acme.example',
  industry: 'Manufacturing',
  location: 'Egypt',
  ...overrides,
});

describe('candidate assessment', () => {
  // --- Customer Fit: known, unknown and excluded --------------------------

  test('a matching business scores full Customer Fit', () => {
    const result = assess(candidate(), context());

    assert.equal(result.scoreInput.customerFit.value, 1);
    assert.deepEqual(result.scoreInput.customerFit.matched, ['industry']);
  });

  test('a non-matching business scores zero on the rule it missed', () => {
    const result = assess(candidate({ industry: 'Retail' }), context());

    assert.equal(result.scoreInput.customerFit.value, 0);
    assert.deepEqual(result.scoreInput.customerFit.missed, ['industry']);
  });

  test('an unknown field is not counted as a mismatch (BR-05)', () => {
    // The source stayed silent. Scoring that as "does not match" would punish
    // the lead for the source's gap and quietly invent a negative fact.
    const result = assess(candidate({ industry: undefined }), context());

    assert.equal(result.scoreInput.customerFit.value, 0.5, 'unknown should sit at the midpoint');
    assert.deepEqual(result.scoreInput.customerFit.matched, []);
    assert.deepEqual(result.scoreInput.customerFit.missed, [], 'an unknown field is not a miss');
  });

  test('an exclusion rule is decisive, whatever else matches', () => {
    const result = assess(
      candidate(),
      context({ outScopeRules: [{ dimension: 'industry', operator: 'in', values: ['Manufacturing'] }] }),
    );

    assert.equal(result.scoreInput.customerFit.value, 0);
    assert.deepEqual(result.scoreInput.customerFit.excluded, ['industry']);
  });

  test('an exclusion reason is carried into the seller-facing explanation', () => {
    const result = assess(
      candidate(),
      context({
        outScopeRules: [
          { dimension: 'industry', operator: 'in', values: ['Manufacturing'], reason: 'Outside our delivery model' },
        ],
      }),
    );

    assert.deepEqual(result.scoreInput.customerFit.excluded, ['industry — Outside our delivery model']);
  });

  test('rule weights decide how much each dimension counts', () => {
    const result = assess(
      candidate({ industry: 'Manufacturing', location: 'Jordan' }),
      context({
        inScopeRules: [
          { dimension: 'industry', operator: 'in', values: ['Manufacturing'], weight: 3 },
          { dimension: 'location', operator: 'in', values: ['Egypt'], weight: 1 },
        ],
      }),
    );

    // 3 of 4 available weight matched.
    assert.equal(result.scoreInput.customerFit.value, 0.75);
  });

  test('every rule operator behaves as written', () => {
    const cases: Array<[string, string[], string, boolean]> = [
      ['in', ['Manufacturing'], 'Manufacturing', true],
      ['in', ['Retail'], 'Manufacturing', false],
      ['not-in', ['Retail'], 'Manufacturing', true],
      ['not-in', ['Manufacturing'], 'Manufacturing', false],
      ['equals', ['manufacturing'], 'Manufacturing', true],
      ['equals', ['manufact'], 'Manufacturing', false],
      ['contains', ['manufact'], 'Manufacturing', true],
    ];

    for (const [operator, values, industry, shouldMatch] of cases) {
      const result = assess(
        candidate({ industry }),
        context({ inScopeRules: [{ dimension: 'industry', operator, values }] }),
      );

      assert.equal(
        result.scoreInput.customerFit.value,
        shouldMatch ? 1 : 0,
        `${operator} ${JSON.stringify(values)} against "${industry}"`,
      );
    }
  });

  test('numeric comparison operators compare numeric fields instead of text', () => {
    const atLeast = assess(
      candidate({ size: '120' }),
      context({ inScopeRules: [{ dimension: 'size', operator: 'gte', values: [100] }] }),
    );
    const atMost = assess(
      candidate({ size: '120' }),
      context({ inScopeRules: [{ dimension: 'size', operator: 'lte', values: [100] }] }),
    );

    assert.equal(atLeast.scoreInput.customerFit.value, 1);
    assert.equal(atMost.scoreInput.customerFit.value, 0);
  });

  test('numeric operators understand size bands, which is what sizes are', () => {
    // Every real size in this product is a band. The first version compared
    // Number('51-200'), got NaN, and counted the rule as missed for every lead.
    const rule = (operator: string, values: unknown[]) => context({ inScopeRules: [{ dimension: 'size', operator, values }] });

    assert.equal(assess(candidate({ size: '51-200' }), rule('gte', [50])).scoreInput.customerFit.matched.length, 1);
    assert.equal(assess(candidate({ size: '1-10' }), rule('gte', [50])).scoreInput.customerFit.missed.length, 1);
    assert.equal(assess(candidate({ size: '500+' }), rule('gte', [200])).scoreInput.customerFit.matched.length, 1);
    assert.equal(assess(candidate({ size: '11-50' }), rule('lte', [50])).scoreInput.customerFit.matched.length, 1);
    assert.equal(assess(candidate({ size: '1,000-5,000' }), rule('gte', [1000])).scoreInput.customerFit.matched.length, 1);
  });

  test('a band straddling the threshold is unknown, not a mismatch (BR-05)', () => {
    // 11-50 against "at least 20" cannot be decided. Scoring it as a miss would
    // penalise the lead for the band being coarse, not for being too small.
    const result = assess(
      candidate({ size: '11-50' }),
      context({ inScopeRules: [{ dimension: 'size', operator: 'gte', values: [20] }] }),
    );

    assert.deepEqual(result.scoreInput.customerFit.matched, []);
    assert.deepEqual(result.scoreInput.customerFit.missed, []);
  });

  test('Arabic-Indic digits are read as numbers', () => {
    const result = assess(
      candidate({ size: '٥١-٢٠٠' }),
      context({ inScopeRules: [{ dimension: 'size', operator: 'gte', values: ['٥٠'] }] }),
    );

    assert.equal(result.scoreInput.customerFit.matched.length, 1);
  });

  test('a size that is not a number or a band says nothing', () => {
    const result = assess(
      candidate({ size: 'medium' }),
      context({ inScopeRules: [{ dimension: 'size', operator: 'gte', values: [50] }] }),
    );

    assert.deepEqual(result.scoreInput.customerFit.missed, []);
  });

  test('an unrecognised dimension falls back to the whole record', () => {
    // A tenant can express a trait the product did not anticipate, and it
    // should still be able to match on the description.
    const result = assess(
      candidate({ description: 'Family owned since 1974' }),
      context({ inScopeRules: [{ dimension: 'ownership', operator: 'contains', values: ['family owned'] }] }),
    );

    assert.equal(result.scoreInput.customerFit.value, 1);
  });

  test('with no knowable rules at all, fit is unproven rather than zero', () => {
    const result = assess(candidate({ industry: undefined }), context({ inScopeRules: [] }));
    assert.equal(result.scoreInput.customerFit.value, 0.5);
  });

  // --- Evidence and verification (FR-VF-02, FR-VF-06) ---------------------

  test('a claim without any source is not counted as evidence (FR-VF-02)', () => {
    const result = assess(
      candidate({
        evidence: [
          { claim: 'Sourced claim', sourceName: 'Directory', confidence: 0.8 },
          { claim: 'Unsourced claim', confidence: 0.9 },
        ],
      }),
      context(),
    );

    assert.equal(result.sourcedEvidence.length, 1, 'only the sourced claim counts');
    assert.equal(result.sourcedEvidence[0]!.claim, 'Sourced claim');
    assert.equal(result.scoreInput.verificationQuality.evidenceCount, 1);
  });

  test('a URL alone is enough to make a claim evidence', () => {
    const result = assess(
      candidate({ evidence: [{ claim: 'Opened a branch', sourceUrl: 'https://news.example/x', confidence: 0.7 }] }),
      context(),
    );

    assert.equal(result.sourcedEvidence.length, 1);
  });

  test('a website verifies identity; its absence does not', () => {
    assert.equal(assess(candidate(), context()).verifiedIdentity, true);
    assert.equal(assess(candidate({ website: undefined }), context()).verifiedIdentity, false);
  });

  test('an unusable website does not count as a verified identity', () => {
    for (const website of ['not a url', 'https://localhost', 'ftp://', '']) {
      assert.equal(
        assess(candidate({ website }), context()).verifiedIdentity,
        false,
        `"${website}" should not verify an identity`,
      );
    }
  });

  test('agreement across independent sources raises verification quality', () => {
    const single = assess({ ...candidate(), sourceCount: 1 }, context());
    const triple = assess({ ...candidate(), sourceCount: 3 }, context());

    assert.ok(
      triple.scoreInput.verificationQuality.value > single.scoreInput.verificationQuality.value,
      'more independent sources should mean higher confidence',
    );
  });

  // --- Need and freshness --------------------------------------------------

  test('need strength is confidence-weighted and saturates', () => {
    const weak = assess(candidate({ evidence: [{ claim: 'a', sourceName: 's', confidence: 0.2 }] }), context());
    const strong = assess(candidate({ evidence: [{ claim: 'a', sourceName: 's', confidence: 1 }] }), context());
    const many = assess(
      candidate({
        evidence: Array.from({ length: 10 }, (_, index) => ({
          claim: `signal ${index}`,
          sourceName: 's',
          confidence: 1,
        })),
      }),
      context(),
    );

    assert.ok(strong.scoreInput.evidenceOfNeed.value > weak.scoreInput.evidenceOfNeed.value);
    assert.equal(many.scoreInput.evidenceOfNeed.value, 1, 'ten signals is not five times two signals');
  });

  test('the strongest signal becomes the need summary shown in the list', () => {
    const result = assess(
      candidate({ evidence: [{ claim: 'Hiring operations staff', sourceName: 'Jobs board', confidence: 0.8 }] }),
      context(),
    );

    assert.equal(result.potentialNeed, 'Hiring operations staff');
  });

  test('no evidence means no need summary rather than an invented one', () => {
    assert.equal(assess(candidate(), context()).potentialNeed, null);
  });

  test('undated evidence is unknown freshness, not stale and not fresh', () => {
    const result = assess(
      candidate({ evidence: [{ claim: 'a', sourceName: 's', confidence: 0.5 }] }),
      context(),
    );

    assert.equal(result.scoreInput.informationFreshness.value, 0.5);
    assert.equal(result.scoreInput.informationFreshness.newestEvidenceDays, null);
  });

  test('recent evidence scores full freshness and old evidence decays to zero', () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

    const fresh = assess(
      candidate({ evidence: [{ claim: 'a', sourceName: 's', confidence: 1, evidenceDate: daysAgo(10) }] }),
      context(),
    );
    const ageing = assess(
      candidate({ evidence: [{ claim: 'a', sourceName: 's', confidence: 1, evidenceDate: daysAgo(300) }] }),
      context(),
    );
    const ancient = assess(
      candidate({ evidence: [{ claim: 'a', sourceName: 's', confidence: 1, evidenceDate: daysAgo(900) }] }),
      context(),
    );

    assert.equal(fresh.scoreInput.informationFreshness.value, 1);
    assert.ok(ageing.scoreInput.informationFreshness.value > 0 && ageing.scoreInput.informationFreshness.value < 1);
    assert.equal(ancient.scoreInput.informationFreshness.value, 0);
  });

  test('the newest piece of evidence sets freshness, not the oldest', () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

    const result = assess(
      candidate({
        evidence: [
          { claim: 'old', sourceName: 's', confidence: 1, evidenceDate: daysAgo(800) },
          { claim: 'new', sourceName: 's', confidence: 1, evidenceDate: daysAgo(5) },
        ],
      }),
      context(),
    );

    assert.equal(result.scoreInput.informationFreshness.value, 1);
  });

  // --- Contactability (BR-04, FR-VF-05) -----------------------------------

  test('a contact channel counts even without a named decision maker', () => {
    const result = assess(
      candidate({ contacts: [{ email: 'info@acme.example' }] }),
      context(),
    );

    assert.equal(result.scoreInput.contactability.hasChannel, true);
    assert.equal(result.scoreInput.contactability.hasDecisionMaker, false);
    assert.ok(result.scoreInput.contactability.value > 0);
  });

  test('a decision maker must be named to count as one', () => {
    // A flag with no name is not something a sales user can act on.
    const unnamed = assess(candidate({ contacts: [{ email: 'x@y.z', isDecisionMaker: true }] }), context());
    const named = assess(
      candidate({ contacts: [{ name: 'Sara', role: 'COO', email: 'x@y.z', isDecisionMaker: true }] }),
      context(),
    );

    assert.equal(unnamed.scoreInput.contactability.hasDecisionMaker, false);
    assert.equal(named.scoreInput.contactability.hasDecisionMaker, true);
    assert.ok(named.scoreInput.contactability.value > unnamed.scoreInput.contactability.value);
  });

  test('no contact at all scores zero but never disqualifies (BR-04)', () => {
    const result = assess(candidate({ contacts: [] }), context());

    assert.equal(result.scoreInput.contactability.value, 0);
    // The lead is still assessable on every other dimension.
    assert.ok(result.scoreInput.customerFit.value > 0);
  });

  test('an empty contact record is not mistaken for a channel', () => {
    const result = assess(candidate({ contacts: [{ name: 'Someone' }] }), context());
    assert.equal(result.scoreInput.contactability.hasChannel, false);
  });

  // --- Campaign fit --------------------------------------------------------

  test('campaign fit weighs industry and location above optional size', () => {
    const both = assess(candidate(), context());
    const industryOnly = assess(candidate({ location: 'Jordan' }), context());
    const neither = assess(candidate({ industry: 'Retail', location: 'Jordan' }), context());

    assert.ok(both.scoreInput.campaignLocationFit.value > industryOnly.scoreInput.campaignLocationFit.value);
    assert.ok(industryOnly.scoreInput.campaignLocationFit.value > neither.scoreInput.campaignLocationFit.value);
  });

  test('an unspecified size neither helps nor hurts', () => {
    const result = assess(candidate(), context());

    assert.equal(result.scoreInput.campaignLocationFit.sizeMatch, null);
    assert.equal(result.scoreInput.campaignLocationFit.value, 1, 'unspecified size should not cost anything');
  });

  test('a size filter that does not match costs the lead something', () => {
    const result = assess(
      candidate({ size: '1-10' }),
      context({ target: { industries: ['Manufacturing'], locations: ['Egypt'], companySizes: ['201-500'] } }),
    );

    assert.equal(result.scoreInput.campaignLocationFit.sizeMatch, false);
    assert.ok(result.scoreInput.campaignLocationFit.value < 1);
  });

  test('empty targeting matches everything rather than nothing', () => {
    const result = assess(
      candidate({ industry: 'Anything', location: 'Anywhere' }),
      context({ target: { industries: [], locations: [], companySizes: [] } }),
    );

    // A campaign that asked for nothing is satisfied by anyone.
    assert.equal(result.scoreInput.campaignLocationFit.value, 1);

    // But no dimension was actually tested, and the verdicts say so rather
    // than claiming a match nobody checked (AC-07).
    assert.equal(result.scoreInput.campaignLocationFit.industryMatch, null);
    assert.equal(result.scoreInput.campaignLocationFit.locationMatch, null);
  });

  test('a field the source left blank is unknown, not a mismatch (BR-05)', () => {
    // The company is in a targeted location; its industry was never reported.
    // The old scoring compared '' against the targets, got false, and docked
    // the full 0.45 — the largest deduction in the factor — for a fact nobody
    // had established.
    const silent = assess(
      candidate({ industry: undefined, location: 'Cairo, Egypt' }),
      context({ target: { industries: ['Retail'], locations: ['Egypt'], companySizes: [] } }),
    );

    assert.equal(silent.scoreInput.campaignLocationFit.industryMatch, null);
    assert.equal(silent.scoreInput.campaignLocationFit.locationMatch, true);
    assert.equal(silent.scoreInput.campaignLocationFit.value, 1, 'silence must not cost anything');

    // A real mismatch still costs, because it is real information.
    const wrong = assess(
      candidate({ industry: 'Mining', location: 'Cairo, Egypt' }),
      context({ target: { industries: ['Retail'], locations: ['Egypt'], companySizes: [] } }),
    );

    assert.equal(wrong.scoreInput.campaignLocationFit.industryMatch, false);
    assert.ok(wrong.scoreInput.campaignLocationFit.value < 1);
  });

  test('naming a company size cannot cost a campaign points on its own', () => {
    const base = { locations: ['Egypt'], industries: ['Retail'] };
    const target = candidate({ industry: 'Retail', location: 'Cairo, Egypt', size: '11-50' });

    const withoutSizes = assess(target, context({ target: { ...base, companySizes: [] } }));
    const withMatchingSize = assess(target, context({ target: { ...base, companySizes: ['11-50'] } }));

    // Previously identical by accident: an unspecified size was handed its 0.1
    // for free, so specifying one could only ever lose points.
    assert.equal(withMatchingSize.scoreInput.campaignLocationFit.value, withoutSizes.scoreInput.campaignLocationFit.value);
    assert.equal(withMatchingSize.scoreInput.campaignLocationFit.sizeMatch, true);
  });

  // --- Robustness ----------------------------------------------------------

  test('a candidate with nothing but a name is assessed without throwing', () => {
    const result = assess({ companyName: 'Unknown Co' }, context());

    assert.ok(result.scoreInput.customerFit.value >= 0);
    assert.equal(result.verifiedIdentity, false);
    assert.equal(result.potentialNeed, null);
    assert.equal(result.sourcedEvidence.length, 0);
  });

  test('every factor stays inside 0..1', () => {
    const result = assess(
      candidate({
        contacts: [{ name: 'A', role: 'CEO', email: 'a@b.c', phone: '+20', profileUrl: 'https://x', isDecisionMaker: true }],
        evidence: Array.from({ length: 20 }, () => ({ claim: 'x', sourceName: 's', confidence: 1, evidenceDate: new Date() })),
        sourceCount: 12,
      } as Partial<DiscoveredCandidate>),
      context(),
    );

    for (const [name, factor] of Object.entries(result.scoreInput)) {
      assert.ok(factor.value >= 0 && factor.value <= 1, `${name} out of range: ${factor.value}`);
    }
  });
});
