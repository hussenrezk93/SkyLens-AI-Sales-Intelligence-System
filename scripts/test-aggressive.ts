import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { env } from '../server/src/config/env.js';
import { QwenSearchDriver } from '../server/src/modules/generation/drivers/qwen-search.js';
import { assess, type AssessmentContext, type FitRule } from '../server/src/modules/generation/pipeline/assess.js';
import { computeScore } from '../server/src/modules/generation/pipeline/scoring.js';
import { mergeByCanonicalKey } from '../server/src/modules/generation/pipeline/canonical.js';
import type { DiscoveredCandidate, DiscoveryQuery } from '../server/src/modules/generation/drivers/types.js';

/**
 * Aggressive national discovery test for SkyLens: one lead target (default 500)
 * spread over every Egyptian city the drivers recognise and three industry
 * groups, starting from Alexandria, with what earlier runs found fed forward so
 * later runs look for companies not already seen.
 *
 * A run that errors or comes back with nothing is tried once more at the end,
 * with everything found so far in memory - the first 500-lead test lost 10 of
 * 39 runs to repeated empty answers and one timeout.
 *
 * Usage: node --env-file=.env --import tsx scripts/test-aggressive.ts [target=500] [maxCallsPerRun=6] [concurrency=3] [model]
 * Writes scripts/aggressive-results-<model>.json and scripts/aggressive-leads-<model>.csv.
 */

const TARGET = Number(process.argv[2] ?? '500');
const MAX_CALLS = Number(process.argv[3] ?? '6');
const CONCURRENCY = Number(process.argv[4] ?? '3');
const MODEL = process.argv[5]?.trim() || env.QWEN_SEARCH_MODEL;
(env as Record<string, unknown>).QWEN_SEARCH_MODEL = MODEL;

const SEARCH_CALL_COST = 0.01;
/** USD per million tokens, where a list price is known. Others report tokens only. */
const TOKEN_PRICES: Record<string, { input: number; output: number }> = {
  'qwen3.8-max': { input: 2, output: 6 },
};

const SLUG = MODEL.replace(/[^a-z0-9.-]+/gi, '_');
const RESULTS_FILE = fileURLToPath(new URL(`./aggressive-results-${SLUG}.json`, import.meta.url));
const LEADS_FILE = fileURLToPath(new URL(`./aggressive-leads-${SLUG}.csv`, import.meta.url));

const SERVICE_NAME = 'Website creation, video/photo/reels production, brand identity and social media & paid ads marketing';
const SERVICE_PROBLEM = 'Weak or outdated website, no professional video/photo content, and little to no social media or paid ads presence';
const NEED = 'that need a professional website, cinematic video/photo production, and social media or paid ads marketing';

const REGIONS = ['Alexandria', 'Borg El Arab', 'North Coast', 'Cairo', 'Giza', 'Mansoura', 'Tanta', 'Port Said', 'Suez', 'Ismailia', 'Hurghada', 'Luxor', 'Aswan'];

const GROUPS = [
  { name: 'property & hospitality', industries: ['real estate', 'hotels', 'resorts', 'event venues'], goal: 'Real estate developers, hotels, resorts and event venues' },
  { name: 'medical & education', industries: ['medical', 'clinics', 'hospitals', 'education', 'schools'], goal: 'Private hospitals, medical clinics, schools and training academies' },
  { name: 'F&B, retail & corporate', industries: ['restaurants', 'cafes', 'e-commerce', 'corporate', 'manufacturing'], goal: 'Restaurant and cafe brands, online stores, factories and corporate B2B companies' },
];

const IN_SCOPE_RULES: FitRule[] = [
  {
    dimension: 'industry',
    operator: 'in',
    values: ['real estate', 'property', 'developer', 'medical', 'clinic', 'hospital', 'restaurant', 'cafe', 'food', 'hotel', 'resort', 'hospitality', 'corporate', 'events', 'venue', 'education', 'school', 'academy', 'university', 'e-commerce', 'online store', 'retail', 'manufactur', 'factory'],
    weight: 2,
  },
  { dimension: 'location', operator: 'in', values: [...REGIONS.map(region => region.toLowerCase()), 'egypt'], weight: 1 },
];

const OUT_SCOPE_RULES: FitRule[] = [
  { dimension: 'industry', operator: 'in', values: ['government', 'military', 'ngo', 'non-profit'], reason: 'Not a commercial buyer of creative/marketing services' },
];

type Tagged = DiscoveredCandidate & { region: string; group: string };
type Rejection = { company: string; website: string; reason: string };
type Task = { region: string; group: (typeof GROUPS)[number] };

interface RunRecord {
  pass: 1 | 2;
  region: string;
  group: string;
  proposed: number;
  verified: number;
  requestsMade: number;
  searchCalls: number;
  inputTokens: number;
  outputTokens: number;
  seconds: number;
  stoppedEarly: string | null;
  error: string | null;
  rejected: Rejection[];
}

/** Rejections that mean the proposal itself was wrong, not the page - never worth proposing again. */
const MODEL_ERRORS = /does not exist|does not belong|different business|parked|for-sale|social media/i;

function classify(reason: string): string {
  if (/domain does not exist/i.test(reason)) return 'hallucinated domain';
  if (/HTTP (403|429|5\d\d)|timeout|aborted|ECONN|fetch failed|too many redirects|did not finish loading/i.test(reason)) return 'real site, blocked or unreachable';
  if (/does not belong|different business|parked|for-sale|social media|no website|not a URL/i.test(reason)) return 'wrong company for that website';
  if (/target location/i.test(reason)) return 'wrong location';
  return 'other';
}

const pct = (part: number, whole: number): string => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : 'n/a');
const csvCell = (value: unknown): string => `"${String(value ?? '').replace(/"/g, '""')}"`;

async function main() {
  const startedAt = Date.now();
  const driver = new QwenSearchDriver();
  const firstPass: Task[] = REGIONS.flatMap(region => GROUPS.map(group => ({ region, group })));

  const runs: RunRecord[] = [];
  const found: Tagged[] = [];
  const proposedNames = new Set<string>();
  const rejectedNames = new Set<string>();
  let unique = 0;

  const save = () => writeFileSync(RESULTS_FILE, JSON.stringify({ model: MODEL, target: TARGET, unique, runs, found }, null, 2));

  console.log(`Model ${MODEL}. Target ${TARGET} leads across ${REGIONS.length} regions x ${GROUPS.length} groups (${firstPass.length} runs + retries), ${MAX_CALLS} calls/run, ${CONCURRENCY} at a time\n`);

  async function runTask(task: Task, pass: 1 | 2): Promise<RunRecord> {
    const { region, group } = task;
    const verifiedNames = [...new Set(found.map(item => item.companyName))];

    const query: DiscoveryQuery = {
      industries: group.industries,
      // City for the prompt, Egypt kept for verification - the target is all of Egypt.
      locations: [region, 'Egypt'],
      companySizes: [],
      keywords: [],
      excludeKeywords: [],
      serviceName: SERVICE_NAME,
      serviceProblem: SERVICE_PROBLEM,
      brainTerms: [],
      goal: `${group.goal} ${NEED}`,
      memory: { known: [...verifiedNames, ...proposedNames], rejected: [...rejectedNames], good: [], wrongFit: [] },
      limit: 60,
    };

    const record: RunRecord = {
      pass, region, group: group.name, proposed: 0, verified: 0, requestsMade: 0, searchCalls: 0,
      inputTokens: 0, outputTokens: 0, seconds: 0, stoppedEarly: null, error: null, rejected: [],
    };
    const runStarted = Date.now();

    try {
      const result = await driver.discover(query, { maxSearchCalls: MAX_CALLS, maxResultsPerQuery: 15, maxResultsPerRun: 60 });
      const payload = result.requestPayload as Record<string, unknown>;
      record.proposed = Number(payload.proposed ?? 0);
      record.verified = result.candidates.length;
      record.requestsMade = Number(payload.requestsMade ?? 0);
      record.searchCalls = result.searchCalls;
      record.inputTokens = result.usage?.inputTokens ?? 0;
      record.outputTokens = result.usage?.outputTokens ?? 0;
      record.stoppedEarly = (payload.stoppedEarly as string | null) ?? null;
      record.rejected = (payload.rejected ?? []) as Rejection[];

      for (const candidate of result.candidates) {
        found.push({ ...candidate, region, group: group.name });
        proposedNames.add(candidate.companyName);
      }
      for (const item of record.rejected) {
        proposedNames.add(item.company);
        if (MODEL_ERRORS.test(item.reason)) rejectedNames.add(item.company);
      }
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error);
      // A run that found nothing still made at least one paid call.
      record.requestsMade = Math.max(record.requestsMade, 1);
      record.searchCalls = Math.max(record.searchCalls, 1);
    }

    record.seconds = Math.round((Date.now() - runStarted) / 1000);
    runs.push(record);
    unique = mergeByCanonicalKey(found).length;
    save();

    console.log(
      `[pass ${pass} #${runs.length}] ${region} / ${group.name}: proposed ${record.proposed}, verified ${record.verified}, calls ${record.requestsMade}, ${record.seconds}s` +
        `${record.error ? ` | ERROR ${record.error.slice(0, 120)}` : ''} | unique so far ${unique}/${TARGET}`,
    );
    return record;
  }

  async function runPool(tasks: Task[], pass: 1 | 2): Promise<RunRecord[]> {
    let next = 0;
    const done: RunRecord[] = [];
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        while (next < tasks.length && unique < TARGET) {
          const task = tasks[next++]!;
          done.push(await runTask(task, pass));
        }
      }),
    );
    return done;
  }

  const firstRecords = await runPool(firstPass, 1);

  // --- Second pass: runs that errored or came back with nothing --------------
  const retry = firstRecords
    .filter(record => record.error || (record.verified === 0 && record.proposed === 0))
    .map(record => ({ region: record.region, group: GROUPS.find(group => group.name === record.group)! }));
  if (retry.length > 0 && unique < TARGET) {
    console.log(`\nRetrying ${retry.length} runs that errored or returned nothing...\n`);
    await runPool(retry, 2);
  }

  // --- Scoring ------------------------------------------------------------
  const merged = mergeByCanonicalKey(found);
  const context: AssessmentContext = {
    inScopeRules: IN_SCOPE_RULES,
    outScopeRules: OUT_SCOPE_RULES,
    target: { industries: GROUPS.flatMap(group => group.industries), locations: [...REGIONS, 'Egypt'], companySizes: [] },
  };
  const scored = merged
    .map(candidate => ({ candidate, score: computeScore(assess(candidate, context).scoreInput, 'EN') }))
    .sort((a, b) => b.score.score - a.score.score);

  // --- Rates --------------------------------------------------------------
  const sum = (pick: (run: RunRecord) => number, list = runs) => list.reduce((total, run) => total + pick(run), 0);
  const totalProposed = sum(run => run.proposed);
  const totalVerified = sum(run => run.verified);
  const totalCalls = sum(run => run.searchCalls);
  const inputTokens = sum(run => run.inputTokens);
  const outputTokens = sum(run => run.outputTokens);
  const sampledRejects = runs.flatMap(run => run.rejected);
  const classes: Record<string, number> = {};
  for (const item of sampledRejects) classes[classify(item.reason)] = (classes[classify(item.reason)] ?? 0) + 1;

  const price = TOKEN_PRICES[MODEL];
  const searchCost = totalCalls * SEARCH_CALL_COST;
  const tokenCost = price ? (inputTokens * price.input + outputTokens * price.output) / 1_000_000 : null;
  const totalCost = searchCost + (tokenCost ?? 0);

  const status = (name: string) => scored.filter(item => item.score.qualificationStatus === name).length;
  const withContact = scored.filter(item => (item.candidate.contacts ?? []).length > 0).length;
  const avgScore = scored.length ? scored.reduce((total, item) => total + item.score.score, 0) / scored.length : 0;
  const minutes = (Date.now() - startedAt) / 60000;
  const secondPass = runs.filter(run => run.pass === 2);
  const firstPassErrored = runs.filter(run => run.pass === 1 && run.error).length;

  const byRegion = REGIONS.map(region => ({ region, leads: merged.filter(item => (item as Tagged).region === region).length }));
  const byGroup = GROUPS.map(group => ({ group: group.name, leads: merged.filter(item => (item as Tagged).group === group.name).length }));

  const summary = {
    model: MODEL,
    target: TARGET,
    uniqueLeads: merged.length,
    targetRate: pct(merged.length, TARGET),
    runs: runs.length,
    firstPassErrored,
    secondPassRuns: secondPass.length,
    secondPassRecoveredLeads: sum(run => run.verified, secondPass),
    stillErrored: secondPass.filter(run => run.error).length,
    proposed: totalProposed,
    verifiedBeforeDedupe: totalVerified,
    duplicatesAcrossRuns: found.length - merged.length,
    proposalSurvivalRate: pct(totalVerified, totalProposed),
    rejectionClassesSampled: classes,
    rejectionSampleSize: sampledRejects.length,
    qualified: status('QUALIFIED'),
    review: status('REVIEW'),
    lowPriority: status('LOW_PRIORITY'),
    withContactChannel: withContact,
    averageScore: Number(avgScore.toFixed(1)),
    searchCalls: totalCalls,
    inputTokens,
    outputTokens,
    searchCostUsd: Number(searchCost.toFixed(2)),
    tokenCostUsd: tokenCost === null ? 'unknown list price' : Number(tokenCost.toFixed(2)),
    costPerLeadUsd: merged.length ? Number((totalCost / merged.length).toFixed(3)) : null,
    costPerQualifiedUsd: status('QUALIFIED') ? Number((totalCost / status('QUALIFIED')).toFixed(3)) : null,
    costNote: tokenCost === null ? 'per-lead cost is search calls only; token list price not known for this model' : 'search calls + tokens',
    minutes: Number(minutes.toFixed(1)),
    byRegion,
    byGroup,
  };

  writeFileSync(
    RESULTS_FILE,
    JSON.stringify({ summary, runs, leads: scored.map(item => ({ ...item.candidate, score: item.score.score, qualificationStatus: item.score.qualificationStatus, verificationStatus: item.score.verificationStatus, whyThisLead: item.score.whyThisLead })) }, null, 2),
  );

  const header = ['company', 'website', 'region', 'industry group', 'industry', 'location', 'score', 'qualification', 'verification', 'phones', 'emails', 'why this lead'];
  const rows = scored.map(({ candidate, score }) => {
    const tagged = candidate as unknown as Tagged;
    const contacts = candidate.contacts ?? [];
    return [
      candidate.companyName, candidate.website, tagged.region, tagged.group, candidate.industry, candidate.location,
      score.score, score.qualificationStatus, score.verificationStatus,
      contacts.map(item => item.phone).filter(Boolean).join(' | '),
      contacts.map(item => item.email).filter(Boolean).join(' | '),
      score.whyThisLead,
    ].map(csvCell).join(',');
  });
  // BOM so Excel opens Arabic names correctly.
  writeFileSync(LEADS_FILE, `﻿${header.map(csvCell).join(',')}\n${rows.join('\n')}\n`);

  console.log('\n=== AGGRESSIVE TEST SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nTop 15 leads:`);
  for (const { candidate, score } of scored.slice(0, 15)) {
    console.log(`  ${String(score.score).padStart(3)} ${score.qualificationStatus.padEnd(12)} ${candidate.companyName} (${candidate.website}) [${(candidate as unknown as Tagged).region}]`);
  }
  console.log(`\nFiles: ${RESULTS_FILE}\n       ${LEADS_FILE}`);
}

main().catch(error => {
  console.error('Aggressive test crashed:', error);
  process.exitCode = 1;
});
