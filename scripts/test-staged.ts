import { QwenSearchDriver } from '../server/src/modules/generation/drivers/qwen-search.js';
import { assess, type AssessmentContext, type FitRule } from '../server/src/modules/generation/pipeline/assess.js';
import { computeScore } from '../server/src/modules/generation/pipeline/scoring.js';
import { mergeByCanonicalKey } from '../server/src/modules/generation/pipeline/canonical.js';
import type { DiscoveryQuery } from '../server/src/modules/generation/drivers/types.js';

/**
 * Staged discovery + scoring test harness.
 *
 * Runs the real driver and the real assess()/computeScore() pipeline against a
 * defined target audience, with no database — so it exercises "does this find
 * the right businesses and score them correctly" without needing Postgres.
 *
 * Usage: node --import tsx scripts/test-staged.ts <requestedLeads>
 */

// --- The target audience for this test -------------------------------------
// Seller: SkyLens (D:\Work\SkyLens) - a full-service creative agency in Egypt
// selling website creation, video/photo/reels production, brand identity and
// social/paid-ads marketing (see src/content/services.json in that project).
// Target verticals mirror src/content/industries.json: real estate, medical,
// cafes/restaurants, hotels, corporate/B2B, events, education, online stores.
//
// Geographic staging (per the brief): Alexandria + Borg El Arab + North Coast
// first, then the whole of Egypt, then Saudi Arabia - each a separate stage
// run with a wider `TARGET.locations`.

const SERVICE_NAME = 'Website creation, video/photo/reels production, brand identity and social media & paid ads marketing';
const SERVICE_PROBLEM = 'Weak or outdated website, no professional video/photo content, and little to no social media or paid ads presence';
const GOAL =
  'Businesses that need a stronger digital presence: a professional website, cinematic media production, and social media or paid ads marketing - hotels, real estate developers, medical clinics, restaurants and cafes, event venues, and corporate B2B companies';

const IN_SCOPE_RULES: FitRule[] = [
  {
    dimension: 'industry',
    operator: 'in',
    values: ['real estate', 'medical', 'clinic', 'hospital', 'restaurant', 'cafe', 'hotel', 'resort', 'corporate', 'events', 'education', 'e-commerce', 'online store'],
    weight: 2,
  },
  {
    dimension: 'location',
    operator: 'in',
    values: ['alexandria', 'borg el arab', 'north coast', 'egypt', 'cairo', 'giza', 'saudi arabia', 'riyadh', 'jeddah'],
    weight: 1,
  },
];

const OUT_SCOPE_RULES: FitRule[] = [
  { dimension: 'industry', operator: 'in', values: ['government', 'military', 'ngo', 'non-profit'], reason: 'Not a commercial buyer of creative/marketing services' },
];

// Stage 1 (SMALL): Alexandria, Borg El Arab and the North Coast only.
const TARGET = {
  industries: ['real estate', 'hotels', 'medical', 'restaurants', 'corporate'],
  locations: ['Alexandria', 'Borg El Arab', 'North Coast'],
  companySizes: [] as string[],
};

async function main() {
  const requested = Number(process.argv[2] ?? '5');
  const stageName = process.argv[3] ?? `stage-${requested}`;
  // Optional overrides for a genuinely bigger stage (see Issue 5 in
  // TEST-FINDINGS.md — "requested" alone does not scale search activity).
  const locationsOverride = process.argv[4]?.trim();
  const maxSearchCalls = process.argv[5] ? Number(process.argv[5]) : undefined;
  const maxResultsPerQuery = process.argv[6] ? Number(process.argv[6]) : undefined;
  const maxResultsPerRun = process.argv[7] ? Number(process.argv[7]) : undefined;

  const locations = locationsOverride ? locationsOverride.split(',').map(s => s.trim()) : TARGET.locations;
  const context: AssessmentContext = {
    inScopeRules: IN_SCOPE_RULES,
    outScopeRules: OUT_SCOPE_RULES,
    target: { ...TARGET, locations },
  };

  console.log(`\n=== STAGE: ${stageName} — requesting ${requested} leads in [${locations.join(', ')}] ===\n`);
  if (maxSearchCalls || maxResultsPerQuery || maxResultsPerRun) {
    console.log(
      `Config override: maxSearchCalls=${maxSearchCalls ?? 'default'} maxResultsPerQuery=${maxResultsPerQuery ?? 'default'} maxResultsPerRun=${maxResultsPerRun ?? 'default'}\n`,
    );
  }

  const driver = new QwenSearchDriver();
  const query: DiscoveryQuery = {
    industries: TARGET.industries,
    locations,
    companySizes: TARGET.companySizes,
    keywords: [],
    excludeKeywords: [],
    serviceName: SERVICE_NAME,
    serviceProblem: SERVICE_PROBLEM,
    brainTerms: [],
    goal: GOAL,
    limit: requested,
  };

  const startedAt = Date.now();
  let result;
  try {
    result = await driver.discover(query, {
      ...(maxSearchCalls ? { maxSearchCalls } : {}),
      ...(maxResultsPerQuery ? { maxResultsPerQuery } : {}),
      ...(maxResultsPerRun ? { maxResultsPerRun } : {}),
    });
  } catch (error) {
    console.error('DISCOVERY FAILED ENTIRELY:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
    return;
  }
  const discoveryMs = Date.now() - startedAt;

  const merged = mergeByCanonicalKey(result.candidates);

  console.log(`--- Discovery ---`);
  console.log(`Requested: ${requested}`);
  console.log(`Verified candidates returned: ${result.candidates.length}`);
  console.log(`After canonical merge (duplicate check): ${merged.length}`);
  console.log(`Search calls: ${result.searchCalls}`);
  console.log(`Tokens: in=${result.usage?.inputTokens ?? 0} out=${result.usage?.outputTokens ?? 0}`);
  console.log(`Time: ${(discoveryMs / 1000).toFixed(1)}s`);

  const payload = result.requestPayload as Record<string, unknown>;
  const proposed = Number(payload.proposed ?? 0);
  const rejections = (payload.rejections ?? {}) as Record<string, number>;
  const rejected = (payload.rejected ?? []) as Array<{ company: string; website: string; reason: string }>;

  console.log(`Proposed by model: ${proposed}`);
  console.log(`Rejected by verification: ${JSON.stringify(rejections)}`);
  console.log(`Stopped early: ${payload.stoppedEarly ?? 'no'}`);

  if (rejected.length > 0) {
    console.log(`\nRejected candidates (detail):`);
    for (const item of rejected) {
      console.log(`  - ${item.company} (${item.website}) -> ${item.reason}`);
    }
  }

  console.log(`\n--- Scoring (against the defined target audience) ---\n`);

  const scored = merged.map(candidate => {
    const assessment = assess(candidate, context);
    const score = computeScore(assessment.scoreInput, 'EN');
    return { candidate, assessment, score };
  });

  for (const { candidate, score } of scored) {
    console.log(
      `${candidate.companyName.padEnd(30)} score=${String(score.score).padStart(3)} ${score.qualificationStatus.padEnd(12)} ${score.verificationStatus}`,
    );
    if (score.qualificationBlockedReason) console.log(`  BLOCKED: ${score.qualificationBlockedReason}`);
    console.log(`  ${score.whyThisLead}`);
  }

  const qualified = scored.filter(s => s.score.qualificationStatus === 'QUALIFIED').length;
  const review = scored.filter(s => s.score.qualificationStatus === 'REVIEW').length;
  const lowPriority = scored.filter(s => s.score.qualificationStatus === 'LOW_PRIORITY').length;
  const avgScore = scored.length > 0 ? scored.reduce((sum, s) => sum + s.score.score, 0) / scored.length : 0;

  console.log(`\n--- Summary: ${stageName} ---`);
  console.log(`Requested:          ${requested}`);
  console.log(`Verified & scored:  ${scored.length}`);
  console.log(`  QUALIFIED:        ${qualified}`);
  console.log(`  REVIEW:           ${review}`);
  console.log(`  LOW_PRIORITY:     ${lowPriority}`);
  console.log(`Average score:      ${avgScore.toFixed(1)}`);
  console.log(`Yield rate:         ${((scored.length / requested) * 100).toFixed(0)}% of requested`);
  console.log(`Cost estimate:      $${(result.searchCalls * 0.01).toFixed(3)} search + tokens`);
  console.log(`Wall time:          ${(discoveryMs / 1000).toFixed(1)}s`);

  // Flag anything that looks like a flow problem, not just a low score.
  const problems: string[] = [];
  if (payload.stoppedEarly && payload.stoppedEarly !== 'the model had no new companies to propose') {
    problems.push(`Discovery stopped early: ${payload.stoppedEarly}`);
  }
  if (scored.length === 0) problems.push('Zero candidates survived verification+scoring — total loss.');
  const deadWebsiteCount = rejected.filter(item => /did not load/i.test(item.reason)).length;
  if (proposed > 0 && deadWebsiteCount / proposed > 0.3) {
    problems.push(
      `${deadWebsiteCount}/${proposed} (${Math.round((deadWebsiteCount / proposed) * 100)}%) proposed companies had a website that did not load — likely the model guessing/hallucinating domains rather than finding real ones for this targeting.`,
    );
  }
  const yieldRate = requested > 0 ? scored.length / requested : 0;
  if (yieldRate < 0.3) {
    problems.push(`Low yield: only ${Math.round(yieldRate * 100)}% of requested leads survived — expect PARTIAL jobs at this scale/targeting.`);
  }
  const noEvidence = scored.filter(s => s.assessment.sourcedEvidence.length === 0).length;
  if (noEvidence > 0) problems.push(`${noEvidence} scored candidate(s) had no sourced evidence at all.`);
  const unverifiedIdentity = scored.filter(s => !s.assessment.verifiedIdentity).length;
  if (unverifiedIdentity > 0) problems.push(`${unverifiedIdentity} candidate(s) had unverified identity (would sit in Review regardless of score).`);

  console.log(`\n--- Problems flagged ---`);
  if (problems.length === 0) console.log('None detected at this stage.');
  else problems.forEach(p => console.log(`⚠ ${p}`));

  console.log('');
}

main();
