import { lookup } from 'node:dns/promises';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { env } from '../server/src/config/env.js';
import { QwenSearchDriver } from '../server/src/modules/generation/drivers/qwen-search.js';
import { OsmPlacesDriver } from '../server/src/modules/generation/drivers/osm-places.js';
import type { DiscoveryQuery } from '../server/src/modules/generation/drivers/types.js';

/**
 * Borg El Arab: is the empty result a model problem or a flow problem?
 *
 * For each model, two layers are measured separately:
 *   RAW  - the model alone, three direct searches, no driver: does it name real
 *          Borg El Arab companies, and do their domains exist?
 *   FLOW - the same targeting through QwenSearchDriver (prompt, retries,
 *          verification): how many survive, and why the rest are rejected.
 * Plus a model-free control: what OpenStreetMap lists there.
 *
 * Usage: node --env-file=.env --import tsx scripts/test-models-borg.ts [model,model,...]
 */

const MODELS = (process.argv[2] ?? 'qwen3.8-max,qwen3.7-max,kimi-k3,deepseek-v4-pro,glm-5.2').split(',').map(item => item.trim());
const RAW_REPEATS = 3;
const OUT = fileURLToPath(new URL('./borg-model-comparison.json', import.meta.url));

const QUERY: DiscoveryQuery = {
  industries: ['manufacturing', 'factories', 'real estate', 'hotels', 'medical', 'hospitals', 'schools', 'universities', 'restaurants', 'corporate'],
  locations: ['Borg El Arab', 'Egypt'],
  companySizes: [],
  keywords: [],
  excludeKeywords: [],
  serviceName: 'Website creation, video/photo/reels production, brand identity and social media & paid ads marketing',
  serviceProblem: 'Weak or outdated website, no professional video/photo content, and little to no social media or paid ads presence',
  brainTerms: [],
  goal: 'Businesses that need a professional website, cinematic video/photo production, and social media or paid ads marketing - factories and manufacturers, real estate developers, hotels, hospitals and clinics, schools and universities, restaurants, and corporate B2B companies',
  memory: { known: [], rejected: [], good: [], wrongFit: [] },
  limit: 15,
};

const RAW_PROMPT =
  'Use web search. List up to 15 real, currently operating companies located in Borg El Arab (برج العرب), Alexandria governorate, Egypt - factories and manufacturers, hospitals and clinics, schools and universities, hotels, real estate developers, restaurants or corporate offices - with the official website of each. Only websites you saw in search results. Reply only with JSON: {"companies":[{"companyName":string,"website":string}]}';

const MULTIMODAL = '/api/v1/services/aigc/multimodal-generation/generation';
const TEXT = '/api/v1/services/aigc/text-generation/generation';

type Json = Record<string, any>;

async function rawCall(model: string): Promise<{ endpoint: string; status: number; body: Json | null; ms: number }> {
  const started = Date.now();
  const parameters = { result_format: 'message', enable_search: true, enable_thinking: false, max_tokens: 3000, search_options: { forced_search: true, search_strategy: 'max' } };
  const post = (path: string, messages: unknown[]) =>
    fetch(`${env.QWEN_BASE_URL}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.QWEN_API_KEY}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({ model, input: { messages }, parameters }),
    });

  let endpoint = 'multimodal';
  let res = await post(MULTIMODAL, [{ role: 'user', content: [{ text: RAW_PROMPT }] }]);
  let body = (await res.json().catch(() => null)) as Json | null;
  if (res.status === 400 && /url error/i.test(body?.message ?? '')) {
    endpoint = 'text';
    res = await post(TEXT, [{ role: 'user', content: RAW_PROMPT }]);
    body = (await res.json().catch(() => null)) as Json | null;
  }
  return { endpoint, status: res.status, body, ms: Date.now() - started };
}

function textOf(body: Json | null): string {
  const content = body?.output?.choices?.[0]?.message?.content;
  return Array.isArray(content) ? content.map((part: Json) => part.text ?? '').join('') : String(content ?? '');
}

function companiesIn(text: string): Array<{ companyName: string; website: string }> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(parsed.companies) ? parsed.companies.filter((item: Json) => typeof item?.companyName === 'string') : [];
  } catch {
    return [];
  }
}

async function resolves(website: string): Promise<boolean> {
  try {
    const host = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).hostname;
    await lookup(host);
    return true;
  } catch {
    return false;
  }
}

function classify(reason: string): string {
  if (/domain does not exist/i.test(reason)) return 'invented domain';
  if (/HTTP (403|429|5\d\d)|timeout|aborted|ECONN|fetch failed|too many redirects/i.test(reason)) return 'real site blocked/unreachable';
  if (/target location/i.test(reason)) return 'site does not show Borg El Arab/Egypt';
  if (/does not belong|different business|parked|for-sale|social media|no website|not a URL/i.test(reason)) return 'wrong company for website';
  return 'other';
}

async function main() {
  const report: Json = { models: {}, osm: null };
  const mutable = env as Record<string, unknown>;

  for (const model of MODELS) {
    console.log(`\n================ ${model} ================`);
    const entry: Json = { raw: [], flow: null };

    // --- RAW: the model alone -------------------------------------------------
    for (let attempt = 1; attempt <= RAW_REPEATS; attempt += 1) {
      try {
        const { endpoint, status, body, ms } = await rawCall(model);
        const text = textOf(body);
        const companies = companiesIn(text);
        let live = 0;
        for (const item of companies) if (item.website && (await resolves(item.website))) live += 1;
        const row = {
          attempt, endpoint, status, seconds: Math.round(ms / 1000), named: companies.length, domainsExist: live,
          searchCalls: body?.usage?.plugins?.search?.count ?? 0,
          error: status !== 200 ? `${body?.code ?? ''} ${body?.message ?? ''}`.slice(0, 160) : null,
          sample: companies.slice(0, 10).map(item => `${item.companyName} <${item.website}>`),
          textIfNoJson: companies.length === 0 ? text.slice(0, 240) : undefined,
        };
        entry.raw.push(row);
        console.log(`RAW #${attempt} [${endpoint} ${status}] ${row.seconds}s named=${row.named} domainsExist=${row.domainsExist}${row.error ? ` ERROR ${row.error}` : ''}`);
        if (row.sample.length) console.log(`   ${row.sample.join(' | ')}`);
        else if (row.textIfNoJson) console.log(`   answer: ${row.textIfNoJson.replace(/\s+/g, ' ')}`);
      } catch (error) {
        entry.raw.push({ attempt, error: String(error).slice(0, 160) });
        console.log(`RAW #${attempt} crashed: ${String(error).slice(0, 160)}`);
      }
    }

    // --- FLOW: the driver end to end ------------------------------------------
    let calls = 0;
    let empties = 0;
    const errors: string[] = [];
    const counting = (async (input: string | URL, init?: RequestInit) => {
      const response = await fetch(input, init);
      if (String(input).includes('/api/v1/services/aigc/')) {
        calls += 1;
        const body = (await response.clone().json().catch(() => null)) as Json | null;
        if (response.status !== 200) errors.push(`${response.status} ${body?.code ?? ''} ${body?.message ?? ''}`.slice(0, 140));
        else if (companiesIn(textOf(body)).length === 0) empties += 1;
      }
      return response;
    }) as typeof fetch;

    mutable.QWEN_SEARCH_MODEL = model;
    const started = Date.now();
    try {
      const result = await new QwenSearchDriver({ fetchImpl: counting }).discover(QUERY, { maxSearchCalls: 6, maxResultsPerQuery: 15, maxResultsPerRun: 15 });
      const payload = result.requestPayload as Json;
      const rejected = (payload.rejected ?? []) as Array<{ company: string; website: string; reason: string }>;
      const classes: Record<string, number> = {};
      for (const item of rejected) classes[classify(item.reason)] = (classes[classify(item.reason)] ?? 0) + 1;
      entry.flow = {
        seconds: Math.round((Date.now() - started) / 1000), apiCalls: calls, emptyAnswers: empties, apiErrors: errors,
        proposed: payload.proposed, verified: result.candidates.length, rejectionClasses: classes, stoppedEarly: payload.stoppedEarly,
        verifiedCompanies: result.candidates.map(item => `${item.companyName} <${item.website}>`),
        rejected: rejected.map(item => `${item.company} <${item.website}> -> ${item.reason}`),
      };
    } catch (error) {
      entry.flow = { seconds: Math.round((Date.now() - started) / 1000), apiCalls: calls, emptyAnswers: empties, apiErrors: errors, threw: error instanceof Error ? error.message : String(error) };
    }
    const flow = entry.flow;
    console.log(`FLOW ${flow.seconds}s calls=${flow.apiCalls} emptyAnswers=${flow.emptyAnswers} proposed=${flow.proposed ?? 0} verified=${flow.verified ?? 0}${flow.threw ? ` THREW ${flow.threw}` : ''}`);
    if (flow.apiErrors.length) console.log(`   api errors: ${[...new Set(flow.apiErrors)].join(' || ')}`);
    if (flow.rejectionClasses) console.log(`   rejections: ${JSON.stringify(flow.rejectionClasses)}`);
    for (const line of flow.verifiedCompanies ?? []) console.log(`   VERIFIED ${line}`);
    for (const line of (flow.rejected ?? []).slice(0, 12)) console.log(`   rejected ${line}`);

    report.models[model] = entry;
    writeFileSync(OUT, JSON.stringify(report, null, 2));
  }

  // --- Control: OpenStreetMap, no model at all ----------------------------------
  console.log('\n================ OpenStreetMap control (no model) ================');
  try {
    const result = await new OsmPlacesDriver().discover({ ...QUERY, limit: 60 }, {});
    const withSite = result.candidates.filter(item => item.website).length;
    report.osm = { candidates: result.candidates.length, withWebsite: withSite, sample: result.candidates.slice(0, 20).map(item => `${item.companyName} | ${item.industry ?? ''} | ${item.website ?? 'no website'}`) };
    console.log(`OSM candidates=${result.candidates.length} withWebsite=${withSite}`);
    for (const line of report.osm.sample) console.log(`   ${line}`);
  } catch (error) {
    report.osm = { error: error instanceof Error ? error.message : String(error) };
    console.log(`OSM failed: ${report.osm.error}`);
  }
  writeFileSync(OUT, JSON.stringify(report, null, 2));

  console.log('\n================ SUMMARY ================');
  const rows = MODELS.map(model => {
    const { raw, flow } = report.models[model];
    const ok = raw.filter((row: Json) => row.status === 200);
    return {
      model,
      rawEmptyRuns: `${ok.filter((row: Json) => row.named === 0).length}/${raw.length}`,
      rawNamedAvg: ok.length ? Math.round(ok.reduce((sum: number, row: Json) => sum + row.named, 0) / ok.length) : 0,
      rawDomainsExist: `${ok.reduce((sum: number, row: Json) => sum + row.domainsExist, 0)}/${ok.reduce((sum: number, row: Json) => sum + row.named, 0)}`,
      flowCalls: flow.apiCalls,
      flowEmpty: flow.emptyAnswers,
      flowProposed: flow.proposed ?? 0,
      flowVerified: flow.verified ?? 0,
      flowError: flow.threw ? flow.threw.slice(0, 50) : (flow.apiErrors[0] ?? '').slice(0, 50),
    };
  });
  console.table(rows);
  console.log(`\nFull detail: ${OUT}`);
}

main().catch(error => {
  console.error('Model comparison crashed:', error);
  process.exitCode = 1;
});
