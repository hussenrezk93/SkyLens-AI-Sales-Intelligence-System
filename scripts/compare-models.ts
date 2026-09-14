import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Side-by-side comparison of the finished 500-lead tests, with real
 * pay-as-you-go cost (web search + tokens) and how much the models' leads overlap.
 *
 * Usage: node --import tsx scripts/compare-models.ts
 * Writes scripts/all-models-leads.csv (every unique lead, with which models found it).
 */

const SEARCH_CALL_COST = 0.01; // $10 per 1,000 calls, Singapore
/** USD per million tokens, Model Studio Singapore list prices. */
const PRICES: Record<string, { input: number; output: number }> = {
  'qwen3.8-max': { input: 2, output: 6 },
  'kimi-k3': { input: 3, output: 15 },
  'deepseek-v4-pro': { input: 2.4, output: 4.8 },
  'qwen3.7-max': { input: 2.5, output: 7.5 },
  'qwen3.6-max-preview': { input: 1.3, output: 7.8 },
  'qwen3.8-2.4t-a95b': { input: 2, output: 6 },
  'qwen3-max': { input: 1.2, output: 6 },
  'deepseek-v4-flash': { input: 0.2, output: 0.4 },
};

const TESTS = [
  { model: 'qwen3.8-max', file: 'aggressive-results.json' },
  { model: 'kimi-k3', file: 'aggressive-results-kimi-k3.json' },
  { model: 'deepseek-v4-pro', file: 'aggressive-results-deepseek-v4-pro.json' },
  { model: 'qwen3.8-2.4t-a95b', file: 'aggressive-results-qwen3.8-2.4t-a95b.json' },
  { model: 'qwen3-max', file: 'aggressive-results-qwen3-max.json' },
  { model: 'deepseek-v4-flash', file: 'aggressive-results-deepseek-v4-flash.json' },
];

const here = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : '-');
const usd = (value: number) => `$${value.toFixed(value < 1 ? 3 : 2)}`;
const csvCell = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;

type Lead = { companyName: string; website?: string; region?: string; score: number; qualificationStatus: string; contacts?: Array<{ phone?: string; email?: string }> };

const domainOf = (website?: string): string => {
  try {
    return new URL(website ?? '').hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};
const keyOf = (lead: Lead) => domainOf(lead.website) || lead.companyName.toLowerCase().trim();

const rows: Array<Record<string, string | number>> = [];
const leadSets = new Map<string, Map<string, Lead>>();
const regionTable: Record<string, Record<string, number>> = {};

for (const { model, file } of TESTS) {
  const path = here(file);
  if (!existsSync(path)) {
    console.log(`(skipping ${model}: ${file} not found)`);
    continue;
  }
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const s = data.summary;
  if (!s) {
    console.log(`(skipping ${model}: run not finished - no summary yet)`);
    continue;
  }

  const price = PRICES[model]!;
  const searchCost = s.searchCalls * SEARCH_CALL_COST;
  const tokenCost = (s.inputTokens * price.input + s.outputTokens * price.output) / 1_000_000;
  const total = searchCost + tokenCost;
  const leads: Lead[] = data.leads ?? [];
  const gov = leads.filter(lead => /\.gov(\.[a-z]{2})?$/.test(domainOf(lead.website))).length;
  const errored = s.firstPassErrored ?? s.runsErrored ?? 0;
  const rejections = s.rejectionClassesSampled ?? {};
  const sample = s.rejectionSampleSize || 1;

  rows.push({
    model,
    'unique leads': s.uniqueLeads,
    'of 500': s.targetRate,
    QUALIFIED: s.qualified,
    REVIEW: s.review,
    LOW: s.lowPriority,
    'with contact': `${s.withContactChannel} (${pct(s.withContactChannel, s.uniqueLeads)})`,
    'avg score': s.averageScore,
    proposed: s.proposed,
    'survival': s.proposalSurvivalRate,
    'invented domains': pct(rejections['hallucinated domain'] ?? 0, sample),
    'runs failed': errored,
    'search calls': s.searchCalls,
    'search $': usd(searchCost),
    'tokens $': usd(tokenCost),
    'total $': usd(total),
    '$ / lead': usd(total / Math.max(1, s.uniqueLeads)),
    '$ / QUALIFIED': s.qualified ? usd(total / s.qualified) : '-',
    '$ / lead w/ contact': s.withContactChannel ? usd(total / s.withContactChannel) : '-',
    minutes: s.minutes,
    'gov sites (should be excluded)': gov,
  });

  leadSets.set(model, new Map(leads.map(lead => [keyOf(lead), lead])));
  for (const item of s.byRegion ?? []) {
    regionTable[item.region] ??= {};
    regionTable[item.region]![model] = item.leads;
  }
}

// Print the main table rotated (one column per model) - it has too many metrics to read sideways.
const models = rows.map(row => String(row.model));
const metrics = Object.keys(rows[0] ?? {}).filter(key => key !== 'model');
console.log('\n=== MODEL COMPARISON - 500-lead test across Egypt ===\n');
console.table(Object.fromEntries(metrics.map(metric => [metric, Object.fromEntries(rows.map(row => [String(row.model), row[metric]]))])));

console.log('\n=== LEADS BY CITY ===\n');
console.table(regionTable);

// --- Overlap ------------------------------------------------------------------
const union = new Map<string, { lead: Lead; foundBy: string[] }>();
for (const [model, set] of leadSets) {
  for (const [key, lead] of set) {
    const entry = union.get(key);
    if (entry) {
      entry.foundBy.push(model);
      if (lead.score > entry.lead.score) entry.lead = lead;
    } else {
      union.set(key, { lead, foundBy: [model] });
    }
  }
}

console.log('\n=== OVERLAP ===\n');
const byCount: Record<string, number> = {};
for (const { foundBy } of union.values()) byCount[`found by ${foundBy.length} model(s)`] = (byCount[`found by ${foundBy.length} model(s)`] ?? 0) + 1;
console.log(`All models combined: ${union.size} unique leads (${pct(union.size, 500)} of 500)`);
console.log(byCount);
for (const model of models) {
  const only = [...union.values()].filter(entry => entry.foundBy.length === 1 && entry.foundBy[0] === model).length;
  console.log(`  only ${model}: ${only}`);
}
const combinedQualified = [...union.values()].filter(entry => entry.lead.qualificationStatus === 'QUALIFIED').length;
console.log(`Combined QUALIFIED: ${combinedQualified}`);

const csvFile = here('all-models-leads.csv');
const header = ['company', 'website', 'region found in', 'best score', 'qualification', 'found by', 'phones', 'emails'];
const lines = [...union.values()]
  .sort((a, b) => b.foundBy.length - a.foundBy.length || b.lead.score - a.lead.score)
  .map(({ lead, foundBy }) =>
    [
      lead.companyName, lead.website, lead.region, lead.score, lead.qualificationStatus, foundBy.join(' + '),
      (lead.contacts ?? []).map(item => item.phone).filter(Boolean).join(' | '),
      (lead.contacts ?? []).map(item => item.email).filter(Boolean).join(' | '),
    ].map(csvCell).join(','),
  );
writeFileSync(csvFile, `﻿${header.map(csvCell).join(',')}\n${lines.join('\n')}\n`);
console.log(`\nCombined leads file: ${csvFile}`);
