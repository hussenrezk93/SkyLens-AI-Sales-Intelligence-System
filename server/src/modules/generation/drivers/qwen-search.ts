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
  if (cities.length > 0) {
    return { prompt: cities.join(' or '), verify: cities.map(place => place.split(',')[0]!.trim()) };
  }
  return { prompt: query.locations.join(', '), verify: query.locations };
}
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

const candidateSchema = z.object({
  companyName: z.string().trim().min(1),
  website: z.string().trim().min(4),
  industry: z.string().trim().min(1).optional(),
  location: z.string().trim().min(1).optional(),
  size: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1).optional(),
  sourceUrl: z.string().trim().optional(),
  claim: z.string().trim().optional(),
});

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

/** A website as the model wrote it, made into a URL if it left the scheme off. */
const asUrl = (value: string): string => (/^https?:\/\//i.test(value) ? value : `https://${value}`);

/**
 * Turns a failed call into a sentence someone can act on - the Qwen
 * counterpart of the Gemini driver's explanation.
 */
export function explainQwenFailure(status: number, body: QwenResponse | null, error?: unknown): string {
  if (error) {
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
    this.#fetch = options.fetchImpl ?? fetch;
    this.#verifier = options.verifier ?? {};
  }

  async discover(query: DiscoveryQuery, config: Record<string, unknown>): Promise<DiscoveryResult> {
    const perCall = numberSetting(config, 'maxResultsPerQuery', 10, 20);
    const maxResults = numberSetting(config, 'maxResultsPerRun', 50, 100);
    const maxCalls = numberSetting(config, 'maxSearchCalls', 5, 20);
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

    while (verified.length < requested && requestsMade < maxCalls) {
      const batchSize = Math.min(perCall, requested - verified.length);
      const response = await this.#call(model, this.#prompt(query, batchSize, [...proposed], relaxed));
      requestsMade += 1;

      inputTokens += response.usage?.input_tokens ?? 0;
      outputTokens += response.usage?.output_tokens ?? 0;
      searchCalls += response.usage?.plugins?.search?.count ?? 1;

      let parsed: z.infer<typeof responseSchema>;
      try {
        parsed = responseSchema.parse(JSON.parse(textOf(response.output?.choices?.[0]?.message?.content)));
      } catch {
        // Keep what earlier batches verified; that work is already paid for.
        stoppedEarly = 'a batch returned JSON that did not match the discovery schema';
        break;
      }

      const fresh = parsed.companies.filter(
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

    try {
      const response = await this.#fetch(`${env.QWEN_BASE_URL}${ENDPOINT_PATH}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.#key}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(env.AI_REQUEST_TIMEOUT_MS),
        body: JSON.stringify({
          model,
          input: {
            messages: [
              { role: 'system', content: [{ text: SYSTEM_PROMPT }] },
              { role: 'user', content: [{ text: prompt }] },
            ],
          },
          parameters: {
            result_format: 'message',
            enable_search: true,
            enable_thinking: false,
            search_options: { forced_search: true, search_strategy: 'max', enable_source: true },
            response_format: { type: 'json_object' },
            max_tokens: env.AI_MAX_OUTPUT_TOKENS,
          },
        }),
      });

      status = response.status;
      body = (await response.json().catch(() => null)) as QwenResponse | null;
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
  #prompt(query: DiscoveryQuery, batchSize: number, alreadyProposed: string[], relaxed = false): string {
    const place = targetPlaces(query).prompt;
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
  '- sourceUrl is a page that supports claim, which is one short factual statement about the company.',
  '- Omit industry, location, size or description when you do not know them. Do not guess.',
  '- No directories, social media profiles or news aggregators as the website.',
].join('\n');
