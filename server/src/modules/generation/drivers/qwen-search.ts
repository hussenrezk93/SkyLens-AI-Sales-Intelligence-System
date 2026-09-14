import { Agent, fetch as undiciFetch } from 'undici';
import { z } from 'zod';
import { env } from '../../../config/env.js';
import { childLogger } from '../../../core/logger.js';
import { verifyCandidate, type VerifierDeps } from '../pipeline/page-verifier.js';
import { namedCities, targetsSmallFirms } from './osm-places.js';
import { EMPTY_MEMORY, nameSet } from '../discovery-memory.js';

/**
 * The places a result must be in, most specific first.
 *
 * A city named in the goal outranks a country in the locations, as it does for
 * the map source. A live job for "ERP in Alexandria" with location "Egypt"
 * was verified against "Egypt", so Cairo firms passed and made up half of it.
 */
export function targetPlaces(query: Pick<DiscoveryQuery, 'locations' | 'goal'>): { prompt: string; verify: string[] } {
  // Only cities the campaign names. A country-wide campaign stays
  // country-wide here; spreading it over the main cities is a limit of the map
  // server, not something web search needs.
  const cities = namedCities(query);
  if (cities.length === 0) return { prompt: query.locations.join(', '), verify: query.locations };

  const verify = cities.map(place => place.split(',')[0]!.trim());
  // A city in the goal narrows on purpose (above). Cities listed beside a
  // country in the locations do not: the campaign asked for both, and a Tanta
  // firm whose site says only "Egypt" is inside a campaign for Egypt.
  const goalNamesCity = namedCities({ locations: [], goal: query.goal ?? null }).length > 0;
  const regions = goalNamesCity
    ? []
    : query.locations.filter(location => location.trim() && namedCities({ locations: [location], goal: null }).length === 0);
  return { prompt: cities.join(' or '), verify: [...verify, ...regions] };
}

/** The cities searched one per batch, so a many-city campaign is not answered with one country's famous names. */
export const searchPlaces = (query: Pick<DiscoveryQuery, 'locations' | 'goal'>): string[] => namedCities(query);
import type { DiscoveredCandidate, DiscoveryQuery, DiscoveryResult, SourceDriver } from './types.js';

/**
 * Live discovery through Qwen with web search (Alibaba Cloud Model Studio).
 *
 * Uses DashScope's native generation endpoint rather than the OpenAI-compatible
 * one, because only the native protocol can enable search on these models.
 * Thinking is switched off: live runs with it on took 83-131 seconds and five
 * thousand reasoning tokens per call, past the request timeout, for answers no
 * better than the six-second non-thinking ones.
 *
 * The model's answer is treated as a list of leads to check, never as facts.
 * Live runs showed Qwen's search returning zero or one source for most calls
 * while the JSON answer still carried confident websites, one of them a
 * misspelled domain - it was answering from memory. So every candidate goes
 * through `verifyCandidate`, which fetches the website and each cited page and
 * keeps only what loads and names the company (BR-05, FR-VF-06).
 */

const log = childLogger('discovery-qwen');

const ENDPOINT_PATH = '/api/v1/services/aigc/multimodal-generation/generation';
const TEXT_ENDPOINT_PATH = '/api/v1/services/aigc/text-generation/generation';

/**
 * What each model turned out to need, learned from its first refusal and kept
 * for the life of the process so later calls do not pay for the same 400.
 *
 *   textOnly     - refuses the multimodal endpoint ("url error"): qwen3.7-max, DeepSeek, Kimi
 *   keepThinking - refuses enable_thinking=false: qwen3.8-2.4t-a95b
 *   noJsonMode   - refuses response_format
 */
const MODEL_PARAMETER_FIXES = new Map<string, { textOnly?: boolean; keepThinking?: boolean; noJsonMode?: boolean }>();

const OPTIONAL_FIELDS = ['industry', 'location', 'size', 'description', 'sourceUrl', 'claim'] as const;

/**
 * One company as a model actually wrote it, brought to the shape asked for.
 *
 * Live runs lost whole batches ("dropped 15, kept 0") to entries that were
 * real companies with the wrong key names or `null` / "" in a field the model
 * did not know. An unknown optional field means unknown (BR-05), not a broken
 * company. The name and the website stay required.
 */
function normaliseCandidate(item: unknown): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const raw = item as Record<string, unknown>;
  const out: Record<string, unknown> = {
    ...raw,
    companyName: raw.companyName ?? raw.company_name ?? raw.name ?? raw.company,
    website: raw.website ?? raw.url ?? raw.website_url ?? raw.officialWebsite ?? raw.official_website,
    sourceUrl: raw.sourceUrl ?? raw.source_url ?? raw.source,
  };
  for (const field of OPTIONAL_FIELDS) {
    const value = out[field];
    if (typeof value === 'number') out[field] = String(value);
    else if (typeof value !== 'string' || value.trim() === '') delete out[field];
  }
  return out;
}

const candidateSchema = z.preprocess(
  normaliseCandidate,
  z.object({
    companyName: z.string().trim().min(1),
    website: z.string().trim().min(4),
    industry: z.string().trim().min(1).optional(),
    location: z.string().trim().min(1).optional(),
    size: z.string().trim().min(1).optional(),
    description: z.string().trim().min(1).optional(),
    sourceUrl: z.string().trim().optional(),
    claim: z.string().trim().optional(),
  }),
);

const responseSchema = z.object({ companies: z.array(candidateSchema) });

interface QwenResponse {
  output?: {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    search_info?: { search_results?: Array<{ url?: string }> };
  };
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    plugins?: { search?: { count?: number } };
  };
  code?: string;
  message?: string;
}

function numberSetting(config: Record<string, unknown>, key: string, fallback: number, max: number): number {
  const value = config[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(1, Math.floor(value))) : fallback;
}

const textOf = (content: string | Array<{ text?: string }> | undefined): string =>
  Array.isArray(content) ? content.map(part => part.text ?? '').join('') : String(content ?? '');

/**
 * The companies in a model's answer, however it was wrapped.
 *
 * Asked for {"companies":[...]}, DeepSeek models answer with a bare [...]
 * list, and other models add ```json fences or a sentence around the object.
 * The driver used to fail those batches as invalid JSON - 11 of the 13 failed
 * deepseek-v4-pro runs in the 500-lead test. Throws only when neither shape
 * can be read.
 */
export function companiesFromAnswer(answer: string): unknown[] {
  const objectStart = answer.indexOf('{');
  const listStart = answer.indexOf('[');

  if (listStart >= 0 && (objectStart < 0 || listStart < objectStart)) {
    try {
      const list = JSON.parse(answer.slice(listStart, answer.lastIndexOf(']') + 1));
      if (Array.isArray(list)) return list;
    } catch {
      // A bracket in prose before the real object - fall through to it.
    }
  }

  const end = answer.lastIndexOf('}');
  const parsed = JSON.parse(objectStart >= 0 && end > objectStart ? answer.slice(objectStart, end + 1) : answer);
  if (!Array.isArray(parsed?.companies)) throw new Error('no companies array');
  return parsed.companies;
}

/** A website as the model wrote it, made into a URL if it left the scheme off. */
const asUrl = (value: string): string => (/^https?:\/\//i.test(value) ? value : `https://${value}`);

/**
 * Turns a failed call into a sentence someone can act on - the Qwen
 * counterpart of the Gemini driver's explanation.
 */
export function explainQwenFailure(status: number, body: QwenResponse | null, error?: unknown): string {
  if (error) {
    // A slow model hitting our own time limit is not a network outage. Live:
    // qwen3.8-2.4t-a95b took over five minutes for one search, and the old
    // message sent the reader off to check the firewall.
    const name = (error as { name?: string }).name ?? '';
    // Node's fetch gives up on its own after 300s with no response headers
    // (UND_ERR_HEADERS_TIMEOUT) - the same slow-model case, under another name.
    const causeCode = (error as { cause?: { code?: string } }).cause?.code ?? '';
    if (
      name === 'TimeoutError' ||
      /UND_ERR_(HEADERS|BODY)_TIMEOUT/.test(causeCode) ||
      /timed? ?out|aborted due to timeout/i.test(String((error as { message?: string }).message ?? ''))
    ) {
      return 'Qwen did not answer before the request time limit. The model is slow for this search (thinking models can take minutes) - this is not a network problem.';
    }
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    return `Could not reach Alibaba Cloud${cause ? ` (${cause})` : ''}. The server has no outbound network access - check a firewall, proxy or sandbox.`;
  }
  if (status === 401) return 'Alibaba Cloud rejected the Qwen API key (401). Check QWEN_API_KEY and that it belongs to the region in QWEN_BASE_URL.';
  if (status === 429) return 'Qwen rate limit or quota reached (429). Wait and retry, or check the Model Studio balance.';
  if (body?.code === 'Arrearage') return 'The Alibaba Cloud account has an overdue balance, so Qwen refused the call. Top up the account.';
  return `Qwen returned an error (${status})${body?.code ? ` ${body.code}` : ''}${body?.message ? `: ${body.message.slice(0, 200)}` : ''}`;
}

export interface QwenDriverOptions {
  fetchImpl?: typeof fetch;
  verifier?: VerifierDeps;
}

export class QwenSearchDriver implements SourceDriver {
  readonly provider = 'WEB_SEARCH' as const;
  readonly simulated = false;
  readonly #key: string;
  readonly #fetch: typeof fetch;
  readonly #verifier: VerifierDeps;

  constructor(options: QwenDriverOptions = {}) {
    if (!env.QWEN_API_KEY) throw new Error('QWEN_API_KEY is required for Qwen web-search discovery');
    this.#key = env.QWEN_API_KEY;
    // Node's built-in fetch abandons a request after 300s with no response
    // headers (UND_ERR_HEADERS_TIMEOUT), whatever the AbortSignal allows, and a
    // thinking model with search takes longer than that. undici's own fetch on
    // a longer-waiting agent leaves the per-call limit in #call as the real one.
    if (options.fetchImpl) {
      this.#fetch = options.fetchImpl;
    } else {
      const agent = new Agent({ headersTimeout: 600_000, bodyTimeout: 600_000 });
      this.#fetch = ((input: string | URL, init?: RequestInit) =>
        undiciFetch(input, { ...(init as Parameters<typeof undiciFetch>[1]), dispatcher: agent })) as unknown as typeof fetch;
    }
    this.#verifier = options.verifier ?? {};
  }

  async discover(query: DiscoveryQuery, config: Record<string, unknown>): Promise<DiscoveryResult> {
    // Defaults raised after staged live testing (scripts/TEST-FINDINGS.md,
    // Issue 5): 5 calls / 10 per call was too small to matter for anything
    // beyond a tiny request, and the model stops itself once it has no new
    // companies left to propose - so a higher ceiling costs nothing extra
    // when it isn't needed, and actually helps when it is.
    const perCall = numberSetting(config, 'maxResultsPerQuery', 15, 20);
    const maxResults = numberSetting(config, 'maxResultsPerRun', 100, 200);
    const maxCalls = numberSetting(config, 'maxSearchCalls', 10, 20);
    const requested = Math.min(query.limit, maxResults);
    const model = env.QWEN_SEARCH_MODEL;
    const startedAt = performance.now();

    const memory = query.memory ?? EMPTY_MEMORY;
    const verified: DiscoveredCandidate[] = [];
    const proposed = new Set<string>();
    // Known leads and known fakes are never worth a fetch.
    const skip = new Set([...nameSet(memory.known), ...nameSet(memory.rejected)]);
    const rejections: Record<string, number> = {};
    // Which companies were turned away and why - kept on the source run so a
    // thin result can be explained without re-running (and re-paying for) it.
    const rejected: Array<{ company: string; website: string; reason: string }> = [];
    let requestsMade = 0;
    let searchCalls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let stoppedEarly: string | null = null;
    // The job's second pass starts wide; a first pass earns it by coming back empty.
    let relaxed = query.widen === true;

    // A many-city campaign is searched one city per batch (see searchPlaces).
    const places = searchPlaces(query);
    const exhausted = new Set<string>();
    let turn = 0;
    // Live: the identical request answered {"companies":[]} in ~2s, then eight
    // companies in ~13s. An instant empty answer is not evidence that nothing
    // exists, so it is asked again - a bounded number of times, each a paid call.
    const EMPTY_RETRIES = 2;
    let emptyRetries = 0;

    while (verified.length < requested && requestsMade < maxCalls) {
      const open = places.filter(item => !exhausted.has(item));
      const place = places.length > 1 ? open[turn % open.length] : undefined;
      turn += 1;
      const batchSize = Math.min(perCall, requested - verified.length);
      let response: QwenResponse;
      try {
        // After an empty answer, also name the place in Arabic: local
        // businesses in smaller Egyptian cities often list themselves only so.
        response = await this.#call(model, this.#prompt(query, batchSize, [...proposed], relaxed, place, emptyRetries > 0));
      } catch (error) {
        // A failed call mid-run no longer discards what earlier calls already
        // found and verified - that work is paid for. Only a run with nothing
        // to show reports the failure.
        if (verified.length === 0) throw error;
        stoppedEarly = `a later call failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300);
        break;
      }
      requestsMade += 1;

      inputTokens += response.usage?.input_tokens ?? 0;
      outputTokens += response.usage?.output_tokens ?? 0;
      searchCalls += response.usage?.plugins?.search?.count ?? 1;

      let rawCompanies: unknown[];
      try {
        rawCompanies = companiesFromAnswer(textOf(response.output?.choices?.[0]?.message?.content));
      } catch {
        // The whole answer was not even JSON, or had no companies array at
        // all - nothing to salvage. Keep what earlier batches verified.
        stoppedEarly = 'a batch returned JSON that did not match the discovery schema';
        break;
      }

      // One malformed entry (most often a missing website - the model is told
      // to omit the whole company when it does not know one, and sometimes
      // sends an empty string instead) must not cost the whole batch. Each
      // entry is checked on its own, so paid-for companies survive a sibling's
      // bad field.
      const companies: z.infer<typeof candidateSchema>[] = [];
      let dropped = 0;
      // The first failure is kept with a sample, so a dropped batch in a live
      // log says what was wrong instead of only how many.
      let firstProblem: { issue: string; sample: string } | null = null;
      for (const item of rawCompanies) {
        const result = candidateSchema.safeParse(item);
        if (result.success) {
          companies.push(result.data);
        } else {
          dropped += 1;
          firstProblem ??= {
            issue: result.error.issues.slice(0, 2).map(issue => `${issue.path.join('.') || '(entry)'}: ${issue.message}`).join('; '),
            sample: JSON.stringify(item).slice(0, 300),
          };
        }
      }
      if (dropped > 0) {
        log.warn({ dropped, kept: companies.length, model, ...firstProblem }, 'Dropped malformed companies from a Qwen batch');
      }

      if (rawCompanies.length > 0) emptyRetries = 0;

      const fresh = companies.filter(
        item => !proposed.has(item.companyName.toLowerCase()) && !skip.has(item.companyName.trim().toLowerCase()),
      );
      if (fresh.length === 0) {
        // The same prompt that returned twenty companies in one live run came
        // back empty in the next - the model is not deterministic about it.
        // Before giving up, ask once more with the size preference and the
        // industry hint dropped; scoring still weighs them afterwards.
        if (verified.length === 0 && !relaxed && requestsMade < maxCalls) {
          relaxed = true;
          continue;
        }
        // A completely empty answer is retried as-is, on the same city. An
        // answer that only repeats known companies is genuinely dry and is not.
        if (rawCompanies.length === 0 && emptyRetries < EMPTY_RETRIES && requestsMade < maxCalls) {
          emptyRetries += 1;
          if (place) turn -= 1;
          continue;
        }
        // One city running dry is not the campaign running dry.
        if (place) {
          exhausted.add(place);
          if (exhausted.size < places.length) continue;
        }
        stoppedEarly =
          verified.length === 0 && proposed.size === 0
            ? 'Qwen found no companies matching this targeting. Try broader industries, locations or company sizes.'
            : 'the model had no new companies to propose';
        break;
      }

      for (const item of fresh) proposed.add(item.companyName.toLowerCase());

      // Checked a few at a time: each check is one to three page fetches.
      for (let index = 0; index < fresh.length; index += 4) {
        const slice = fresh.slice(index, index + 4);
        const outcomes = await Promise.all(slice.map(item => this.#verify(item, targetPlaces(query).verify)));
        for (const [position, outcome] of outcomes.entries()) {
          if (outcome.candidate) {
            const domain = hostOf(outcome.candidate.website);
            if (domain && verified.some(existing => hostOf(existing.website) === domain)) continue;
            verified.push(outcome.candidate);
          } else if (outcome.reason) {
            const key = outcome.reason.replace(/\s*\(.*\)$/, '');
            rejections[key] = (rejections[key] ?? 0) + 1;
            if (rejected.length < 40) {
              rejected.push({ company: slice[position]?.companyName ?? '', website: slice[position]?.website ?? '', reason: outcome.reason });
            }
          }
        }
      }
    }

    log.info(
      { requested, verified: verified.length, proposed: proposed.size, rejections, requestsMade },
      'Qwen discovery finished',
    );

    if (verified.length === 0 && stoppedEarly && proposed.size === 0) {
      throw new Error(`Qwen search failed: ${stoppedEarly}`);
    }

    return {
      candidates: verified.slice(0, requested),
      searchCalls,
      usage: {
        provider: 'qwen',
        model,
        inputTokens,
        outputTokens,
        durationMs: Math.round(performance.now() - startedAt),
      },
      requestPayload: {
        provider: this.provider,
        engine: 'qwen-web-search',
        model,
        live: true,
        industries: query.industries,
        locations: query.locations,
        companySizes: query.companySizes,
        keywords: query.keywords,
        excludeKeywords: query.excludeKeywords,
        requested,
        requestsMade,
        // Auditable (BRD 17): how many the model proposed, how many survived
        // fetching, and why the rest did not.
        proposed: proposed.size,
        verified: verified.length,
        rejections,
        rejected,
        stoppedEarly,
        // What this run was told by earlier ones (discovery-memory.ts).
        memory: { known: memory.known.length, rejected: memory.rejected.length, good: memory.good.length, wrongFit: memory.wrongFit.length },
      },
    };
  }

  async #call(model: string, prompt: string): Promise<QwenResponse> {
    let status = 0;
    let body: QwenResponse | null = null;

    const fixes = MODEL_PARAMETER_FIXES.get(model) ?? {};
    const send = () => {
      const textOnly = fixes.textOnly === true;
      return this.#fetch(`${env.QWEN_BASE_URL}${textOnly ? TEXT_ENDPOINT_PATH : ENDPOINT_PATH}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.#key}`, 'Content-Type': 'application/json' },
        // A thinking model reasons before it searches: qwen3.8-2.4t-a95b took
        // 241s for one call live, and the next ran past a 300s limit.
        signal: AbortSignal.timeout(fixes.keepThinking ? Math.max(env.AI_REQUEST_TIMEOUT_MS, 600_000) : env.AI_REQUEST_TIMEOUT_MS),
        body: JSON.stringify({
          model,
          input: {
            messages: textOnly
              ? [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }]
              : [{ role: 'system', content: [{ text: SYSTEM_PROMPT }] }, { role: 'user', content: [{ text: prompt }] }],
          },
          parameters: {
            result_format: 'message',
            enable_search: true,
            ...(fixes.keepThinking ? {} : { enable_thinking: false }),
            search_options: { forced_search: true, search_strategy: 'max', enable_source: true },
            ...(fixes.noJsonMode ? {} : { response_format: { type: 'json_object' } }),
            max_tokens: env.AI_MAX_OUTPUT_TOKENS,
          },
        }),
      });
    };

    try {
      // A refusal of one of our defaults is corrected once and remembered for
      // the model; any other 400 is a real error and is reported as one.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const response = await send();
        status = response.status;
        body = (await response.json().catch(() => null)) as QwenResponse | null;
        if (status !== 400) break;

        const message = body?.message ?? '';
        if (/url error/i.test(message) && !fixes.textOnly) fixes.textOnly = true;
        else if (/enable_thinking/i.test(message) && !fixes.keepThinking) fixes.keepThinking = true;
        else if (/response_format/i.test(message) && !fixes.noJsonMode) fixes.noJsonMode = true;
        else break;
        MODEL_PARAMETER_FIXES.set(model, fixes);
      }
    } catch (error) {
      throw new Error(explainQwenFailure(0, null, error), { cause: error });
    }

    if (status !== 200 || !body) throw new Error(explainQwenFailure(status, body));
    return body;
  }

  async #verify(item: z.infer<typeof candidateSchema>, locations: string[]) {
    const candidate: DiscoveredCandidate = {
      companyName: item.companyName,
      website: asUrl(item.website),
      industry: item.industry,
      location: item.location,
      size: item.size,
      description: item.description,
      evidence: item.sourceUrl
        ? [{ claim: item.claim ?? `Listed for ${item.companyName}`, sourceUrl: asUrl(item.sourceUrl), confidence: 0.7 }]
        : [],
    };

    return verifyCandidate(candidate, this.#verifier, { locations });
  }

  /**
   * The search request.
   *
   * Written as "find prospects for this service", with size as a preference,
   * because the literal form returned nothing. A live run of the exact targeting
   * a real campaign sent - "Industries: food. Locations: Egypt. Company sizes:
   * 11-50." - came back as an empty list: the model cannot know a restaurant's
   * headcount, so a hard size requirement left it nothing it could vouch for.
   * The same targeting framed as prospects, with size preferred rather than
   * required, returned fifteen real Egyptian restaurant chains. Size is scored
   * later, and an unknown size costs nothing there (BR-05), so there is no
   * reason to demand it here.
   *
   * The brain's search terms describe what the seller offers, and are labelled
   * as such - listed bare, a model can read "performance marketing, media
   * buying" as traits the prospects must have.
   */
  #prompt(query: DiscoveryQuery, batchSize: number, alreadyProposed: string[], relaxed = false, placeOverride?: string, arabicHint = false): string {
    const ARABIC_NAMES: Record<string, string> = {
      'Alexandria, Egypt': 'الإسكندرية', 'Borg El Arab, Egypt': 'برج العرب', 'North Coast, Egypt': 'الساحل الشمالي',
      'Cairo, Egypt': 'القاهرة', 'Giza, Egypt': 'الجيزة', 'Mansoura, Egypt': 'المنصورة', 'Tanta, Egypt': 'طنطا',
      'Port Said, Egypt': 'بورسعيد', 'Suez, Egypt': 'السويس', 'Ismailia, Egypt': 'الإسماعيلية', 'Hurghada, Egypt': 'الغردقة',
      'Luxor, Egypt': 'الأقصر', 'Aswan, Egypt': 'أسوان', 'Riyadh, Saudi Arabia': 'الرياض', 'Jeddah, Saudi Arabia': 'جدة',
    };
    const base = placeOverride ?? targetPlaces(query).prompt;
    const arabic = arabicHint ? base.split(' or ').map(item => ARABIC_NAMES[item.trim()]).filter(Boolean).join(' / ') : '';
    const place = arabic ? `${base} (${arabic})` : base;
    const where = place ? ` located in ${place}` : '';
    const goal = query.goal?.trim();
    // With a goal, the industry is only a hint: a goal asking for restaurants
    // beside an industry field saying "food" returned food manufacturers when
    // the industry led the sentence.
    const what = query.industries.length && !goal && !relaxed ? ` in the ${query.industries.join(', ')} industry` : '';

    return [
      goal ? `The seller is looking for, in their words - this decides what kind of company to return: ${goal}` : '',
      `Find up to ${batchSize} real, currently operating companies${what}${where} that match that.`,
      place
        ? `Only companies that operate in ${place} - headquartered there or with a branch there. A company elsewhere in the country does not qualify.`
        : '',
      goal && query.industries.length && !relaxed ? `Industry hint: ${query.industries.join(', ')}.` : '',
      `They are prospective clients for a company selling: ${query.serviceName}.`,
      query.serviceProblem ? `That service helps with: ${query.serviceProblem}.` : '',
      query.companySizes.length && !relaxed
        ? `Prefer companies of about ${query.companySizes.join(' or ')} employees when that is known. Do not leave a company out because its size is unknown.`
        : '',
      // Without this the model reaches for the names it knows best - live runs
      // for small Alexandria firms returned a steel maker, a hospital group and
      // universities.
      targetsSmallFirms(query.companySizes)
        ? 'Prefer small and mid-sized independent local businesses. Avoid national chains, multinationals, listed companies, government bodies and universities.'
        : '',
      query.keywords.length ? `Prefer companies matching: ${query.keywords.join(', ')}.` : '',
      query.excludeKeywords.length ? `Leave out companies matching: ${query.excludeKeywords.join(', ')}.` : '',
      query.brainTerms.length
        ? `For context, the seller offers: ${query.brainTerms.join(', ')}. The companies do not need to do these things themselves.`
        : '',
      ...memoryLines(query.memory ?? EMPTY_MEMORY, alreadyProposed),
    ]
      .filter(Boolean)
      .join('\n');
  }
}

/**
 * The memory, as instructions. Lists are capped so a long-running campaign
 * does not grow the prompt without bound.
 */
function memoryLines(memory: import('../discovery-memory.js').DiscoveryMemory, alreadyProposed: string[]): string[] {
  const already = [...new Set([...alreadyProposed, ...memory.known])].slice(0, 80);
  return [
    // Without this every run proposes the same best-known names again.
    already.length ? `Already found, do not return these again: ${already.join(', ')}.` : '',
    memory.rejected.length
      ? `Checked before and found wrong - the website did not exist or belonged to someone else. Do not propose these: ${memory.rejected.slice(0, 40).join(', ')}.`
      : '',
    memory.good.length
      ? `The sales team found these to be good clients. Find more businesses like them: ${memory.good
          .map(item => [item.name, item.industry, item.location].filter(Boolean).join(' - '))
          .join('; ')}.`
      : '',
    memory.wrongFit.length
      ? `The sales team marked these a wrong fit. Avoid businesses like them: ${memory.wrongFit
          .map(item => (item.reason ? `${item.name} (${item.reason})` : item.name))
          .join('; ')}.`
      : '',
  ];
}

const hostOf = (value: string | undefined): string | null => {
  try {
    return value ? new URL(value).hostname.toLowerCase().replace(/^www\./, '') : null;
  } catch {
    return null;
  }
};

const SYSTEM_PROMPT = [
  'You research companies for a B2B sales team. Use web search.',
  'Answer only with JSON in exactly this shape:',
  '{"companies":[{"companyName":string,"website":string,"industry":string,"location":string,"size":string,"description":string,"sourceUrl":string,"claim":string}]}',
  'Rules:',
  '- Only real companies that operate today. Never invent a company.',
  "- website is the company's own official site. If you do not know it, leave the company out.",
  '- Only give a website you actually saw in a search result. Never construct one by guessing a',
  '  plausible-looking domain from the company name (e.g. assuming "companyname.com" exists because it',
  '  sounds right) - an invented domain wastes a real check and is worse than leaving the company out.',
  '- sourceUrl is a page that supports claim, which is one short factual statement about the company.',
  '- Omit industry, location, size or description when you do not know them. Do not guess.',
  '- No directories, social media profiles or news aggregators as the website.',
].join('\n');
