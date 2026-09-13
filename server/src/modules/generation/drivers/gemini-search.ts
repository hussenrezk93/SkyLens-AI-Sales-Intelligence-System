import { ApiError, GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { env } from '../../../config/env.js';
import type { GenerateContentResponse } from '@google/genai';
import type { DiscoveredCandidate, DiscoveryQuery, DiscoveryResult, SourceDriver } from './types.js';

const evidenceSchema = z.object({
  claim: z.string().trim().min(1),
  sourceUrl: z.string().trim().url(),
  sourceName: z.string().trim().min(1).optional(),
  confidence: z.number().min(0).max(1),
});

const candidateSchema = z.object({
  companyName: z.string().trim().min(1),
  website: z.string().trim().url(),
  industry: z.string().trim().min(1).optional(),
  location: z.string().trim().min(1).optional(),
  size: z.string().trim().min(1).optional(),
  description: z.string().trim().min(1).optional(),
  contacts: z.array(z.object({
    name: z.string().trim().min(1).optional(),
    role: z.string().trim().min(1).optional(),
    email: z.string().trim().email().optional(),
    phone: z.string().trim().min(5).optional(),
    profileUrl: z.string().trim().url().optional(),
    isDecisionMaker: z.boolean().optional(),
  })).optional(),
  evidence: z.array(evidenceSchema).min(1),
});

const responseSchema = z.object({ candidates: z.array(candidateSchema) });

function numberSetting(config: Record<string, unknown>, key: string, fallback: number, max: number): number {
  const value = config[key];
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(1, Math.floor(value)))
    : fallback;
}

/** Rejects local/private URLs before a model-returned reference reaches the database. */
function publicHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;

    const hostname = url.hostname.toLowerCase();
    return !(
      hostname === 'localhost' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.invalid') ||
      hostname === '0.0.0.0' ||
      hostname === '::1' ||
      /^127\./.test(hostname) ||
      /^10\./.test(hostname) ||
      /^192\.168\./.test(hostname) ||
      /^169\.254\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
    );
  } catch {
    return false;
  }
}

const hostOf = (value: string): string | null => {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** The redirect host Google wraps grounded links in; it names no source. */
const GROUNDING_REDIRECT = 'vertexaisearch.cloud.google.com';

/**
 * The domains Google Search actually returned for one call.
 *
 * On the Gemini API a grounding chunk's `uri` is a redirect through Google and
 * its `domain` field is unsupported, so the source is identified by `title`,
 * which carries the domain (e.g. "uefa.com"). A title that is not a domain is
 * skipped rather than guessed at, which can only ever cost a result, never
 * admit one.
 */
export function groundedDomains(response: GenerateContentResponse): Set<string> {
  const domains = new Set<string>();

  for (const candidate of response.candidates ?? []) {
    for (const chunk of candidate.groundingMetadata?.groundingChunks ?? []) {
      const title = chunk.web?.title?.trim().toLowerCase().replace(/^www\./, '');
      if (title && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(title)) domains.add(title);

      const host = chunk.web?.uri ? hostOf(chunk.web.uri) : null;
      if (host && host !== GROUNDING_REDIRECT) domains.add(host);
    }
  }

  return domains;
}

/** True when a URL is on a grounded domain or one of its subdomains. */
export function isGrounded(url: string, domains: Set<string>): boolean {
  const host = hostOf(url);
  if (!host) return false;

  for (const domain of domains) {
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

/**
 * Keeps a candidate only if something Google actually returned supports it.
 *
 * Asking for JSON with search enabled does not stop a model writing a plausible
 * URL it never visited, and FR-VF-06 treats a sourced claim as verification. So
 * each evidence item's URL must sit on a domain from this call's grounding
 * metadata; a claim that cannot be traced there is dropped, and a candidate left
 * with none is dropped with it (BR-05). A call that never searched has no
 * grounded domains, so everything it returned from memory is dropped.
 *
 * No `evidenceDate` is set. The version this replaces stamped every claim with
 * the moment it was parsed, so Information Freshness scored every claim as
 * published today - a date invented for data whose date nobody knew.
 */
export function toCandidate(value: z.infer<typeof candidateSchema>, domains: Set<string>): DiscoveredCandidate | null {
  if (!publicHttpUrl(value.website)) return null;

  const evidence = value.evidence.filter(item => publicHttpUrl(item.sourceUrl) && isGrounded(item.sourceUrl, domains));
  if (evidence.length === 0) return null;

  const contacts = value.contacts
    ?.filter(contact => !contact.profileUrl || publicHttpUrl(contact.profileUrl))
    .map(contact => ({
      name: contact.name,
      role: contact.role,
      email: contact.email,
      phone: contact.phone,
      profileUrl: contact.profileUrl,
      isDecisionMaker: contact.isDecisionMaker,
    }));

  return {
    companyName: value.companyName,
    website: value.website,
    industry: value.industry,
    location: value.location,
    size: value.size,
    description: value.description,
    contacts,
    evidence,
  };
}

/**
 * Turns a failed call into a sentence someone can act on.
 *
 * The raw errors are a JSON blob from Google or a bare "fetch failed", and a
 * job that failed with only "every source failed" left the person looking at
 * it to go and dig. The three causes that actually happen each have one fix,
 * so name the fix.
 */
export function explainSearchFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) {
      return 'Google Search quota exceeded (429). Grounded search needs billing enabled on the Gemini API key, or the quota to reset.';
    }
    if (error.status === 401 || error.status === 403) {
      return `Google rejected the Gemini API key (${error.status}). Check GEMINI_API_KEY.`;
    }
    return `Google Search returned an error (${error.status}): ${error.message.slice(0, 200)}`;
  }

  // Undici reports an unreachable host as a TypeError with this message and the
  // real reason in `cause`. It fails in milliseconds, before any request leaves
  // the machine - typically a sandboxed process with outbound network blocked.
  if (error instanceof TypeError && /fetch failed/i.test(error.message)) {
    const cause = (error as TypeError & { cause?: { code?: string } }).cause?.code;
    return `Could not reach Google${cause ? ` (${cause})` : ''}. The server has no outbound network access - check a firewall, proxy or sandbox.`;
  }

  return error instanceof Error ? error.message : String(error);
}

/** Live discovery through Gemini's Google Search grounding tool. */
export class GeminiSearchDriver implements SourceDriver {
  readonly provider = 'WEB_SEARCH' as const;
  readonly simulated = false;
  readonly #client: GoogleGenAI;

  constructor() {
    if (!env.GEMINI_API_KEY) {
      throw new Error('GEMINI_API_KEY is required for the WEB_SEARCH discovery source');
    }

    this.#client = new GoogleGenAI({
      apiKey: env.GEMINI_API_KEY,
      httpOptions: { timeout: env.AI_REQUEST_TIMEOUT_MS },
    });
  }

  async discover(query: DiscoveryQuery, config: Record<string, unknown>): Promise<DiscoveryResult> {
    const perCall = numberSetting(config, 'maxResultsPerQuery', 10, 20);
    const maxResults = numberSetting(config, 'maxResultsPerRun', 50, 100);
    const maxCalls = numberSetting(config, 'maxSearchCalls', 5, 20);
    const requested = Math.min(query.limit, maxResults);
    const model = env.AI_MODEL_FAST ?? 'gemini-3.5-flash-lite';
    const candidates: DiscoveredCandidate[] = [];
    const seenDomains = new Set<string>();
    const startedAt = performance.now();
    let searchCalls = 0;
    let requestsMade = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let droppedUngrounded = 0;
    let stoppedEarly: string | null = null;

    for (let offset = 0; offset < requested && requestsMade < maxCalls; offset += perCall) {
      const batchSize = Math.min(perCall, requested - offset);
      const alreadyFound = candidates.map(candidate => candidate.companyName);
      const response = await this.#client.models
        .generateContent({
        model,
        contents: [{ role: 'user', parts: [{ text: this.#prompt(query, batchSize, alreadyFound) }] }],
        config: {
          systemInstruction:
            'You are a B2B company researcher. Use Google Search for every company. Return only real operating companies. Never invent a company, URL, person, email, phone number, size, location, or claim. Omit any unknown optional field.',
          tools: [{ googleSearch: {} }],
          responseMimeType: 'application/json',
          responseJsonSchema: z.toJSONSchema(responseSchema, { io: 'output' }),
          maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
        },
      })
        .catch((error: unknown) => {
          throw new Error(explainSearchFailure(error), { cause: error });
        });

      requestsMade += 1;
      const groundedQueries = response.candidates?.reduce(
        (count, item) => count + (item.groundingMetadata?.webSearchQueries?.length ?? 0),
        0,
      ) ?? 0;
      searchCalls += Math.max(1, groundedQueries);

      // BR-15 - paid whether or not the answer turns out usable. Search results
      // fed back to the model bill as input; thinking bills as output.
      const usage = response.usageMetadata;
      inputTokens += (usage?.promptTokenCount ?? 0) + (usage?.toolUsePromptTokenCount ?? 0);
      outputTokens += (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0);

      const domains = groundedDomains(response);

      // A batch that fails after earlier ones succeeded keeps what they found:
      // that work is already paid for, and throwing would discard it.
      const text = response.text ?? '';
      let json: unknown;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        stoppedEarly = 'a batch returned a non-JSON response';
        break;
      }

      const parsed = responseSchema.safeParse(json);
      if (!parsed.success) {
        stoppedEarly = 'a batch returned a response that did not match the discovery schema';
        break;
      }

      for (const raw of parsed.data.candidates) {
        const candidate = toCandidate(raw, domains);
        if (!candidate) {
          droppedUngrounded += 1;
          continue;
        }
        if (!candidate.website) continue;

        const domain = new URL(candidate.website).hostname.toLowerCase().replace(/^www\./, '');
        if (seenDomains.has(domain)) continue;
        seenDomains.add(domain);
        candidates.push(candidate);
      }
    }

    if (candidates.length === 0 && stoppedEarly) {
      throw new Error(`Gemini Search failed: ${stoppedEarly}`);
    }

    return {
      candidates: candidates.slice(0, requested),
      searchCalls,
      usage: {
        provider: 'gemini',
        model,
        inputTokens,
        outputTokens,
        durationMs: Math.round(performance.now() - startedAt),
      },
      requestPayload: {
        provider: this.provider,
        model,
        live: true,
        industries: query.industries,
        locations: query.locations,
        companySizes: query.companySizes,
        keywords: query.keywords,
        excludeKeywords: query.excludeKeywords,
        requested,
        maxResultsPerQuery: perCall,
        maxSearchCalls: maxCalls,
        requestsMade,
        // Auditable (BRD 17): results thrown away because no grounded source
        // supported them, and whether the run ended before its budget of calls.
        droppedUngrounded,
        stoppedEarly,
      },
    };
  }

  #prompt(query: DiscoveryQuery, batchSize: number, alreadyFound: string[]): string {
    return [
      `Find up to ${batchSize} real companies.`,
      // Without this every batch re-finds the same top results, which the
      // domain de-duplication then discards - paid calls that add nothing.
      alreadyFound.length ? `Already found, do not return these again: ${alreadyFound.join(', ')}.` : '',
      `Service being sold: ${query.serviceName}.`,
      query.goal?.trim() ? `What the seller is looking for, in their words - follow this closely: ${query.goal.trim()}` : '',
      query.serviceProblem ? `Problem solved: ${query.serviceProblem}.` : '',
      query.industries.length ? `Industries: ${query.industries.join(', ')}.` : '',
      query.locations.length ? `Locations: ${query.locations.join(', ')}.` : '',
      query.companySizes.length ? `Company sizes: ${query.companySizes.join(', ')}.` : '',
      query.keywords.length ? `Positive terms: ${query.keywords.join(', ')}.` : '',
      query.brainTerms.length ? `Company Brain terms: ${query.brainTerms.join(', ')}.` : '',
      query.excludeKeywords.length ? `Exclude companies matching: ${query.excludeKeywords.join(', ')}.` : '',
      'For every result, provide its official public website and at least one exact public source URL supporting a useful business claim.',
      'Public business contacts are optional. Include them only when the source explicitly publishes them. Do not infer email patterns or personal details.',
      'Do not return directories, social profiles, articles, closed businesses, or companies without a verifiable official website.',
    ].filter(Boolean).join('\n');
  }
}
