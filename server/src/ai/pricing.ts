import { childLogger } from '../core/logger.js';
import { env } from '../config/env.js';

/**
 * Token pricing, in US dollars per million tokens.
 *
 * BRD 7.15 requires input tokens, output tokens and search calls to be recorded
 * as separate cost components, and BRD 12 requires the totals to be reconcilable
 * with the provider's real billing. That only works if these rates are right, so
 * an unknown model records **zero** cost and logs a warning rather than
 * inventing a plausible-looking number that would quietly corrupt the budget.
 *
 * Override or extend at deploy time with AI_PRICING_JSON, e.g.
 *   AI_PRICING_JSON={"gpt-4.1":{"input":2,"output":8}}
 */

const log = childLogger('ai-pricing');

export interface ModelRate {
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
}

/**
 * Anthropic list prices (first-party API, verified 2026-06-24).
 * Bedrock and Vertex are partner-operated and priced separately.
 */
const ANTHROPIC_RATES: Record<string, ModelRate> = {
  'claude-fable-5-1': { input: 10, output: 50 },
  'claude-fable-5': { input: 10, output: 50 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-opus-4-6': { input: 5, output: 25 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};

/**
 * Google Gemini list prices, paid tier (verified 2026-09-11).
 *
 * Two caveats worth knowing. The 3.x flash prices are promotional and double on
 * 1 January 2027, so they need revisiting. And the Pro tiers charge more above a
 * 200k-token context, which this flat table does not model — it prices the
 * under-200k tier, so a very long prompt under-counts. Override with
 * AI_PRICING_JSON if that matters for a given deployment.
 */
const GEMINI_RATES: Record<string, ModelRate> = {
  'gemini-2.5-pro': { input: 1.25, output: 10 },
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  'gemini-3.1-pro-preview': { input: 2, output: 12 },
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
  'gemini-3.5-flash': { input: 1.5, output: 9 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-3.6-flash': { input: 0.75, output: 3.75 },
  'gemini-3.7-flash': { input: 0.75, output: 3.75 },
  'gemini-3.8-flash': { input: 0.75, output: 3.75 },
};

/**
 * Qwen list prices, Alibaba Cloud Model Studio, International (Singapore)
 * deployment, verified 2026-09-12. Other regions price differently - override
 * with AI_PRICING_JSON when the key belongs to one.
 */
const QWEN_RATES: Record<string, ModelRate> = {
  'qwen3.8-max': { input: 2, output: 6 },
  'qwen3.8-flash': { input: 0.15, output: 0.47 },
};

/**
 * OpenAI rates are deliberately empty.
 *
 * They are not published in any source this code can verify, and a guessed rate
 * would silently produce wrong spend figures and wrong budget enforcement. Set
 * them through AI_PRICING_JSON from the provider's current price list before
 * running OpenAI in production.
 */
const OPENAI_RATES: Record<string, ModelRate> = {};

/** The mock provider costs nothing, which keeps local development free. */
const MOCK_RATES: Record<string, ModelRate> = {};

function loadOverrides(): Record<string, ModelRate> {
  if (!env.AI_PRICING_JSON) return {};

  try {
    const parsed: unknown = JSON.parse(env.AI_PRICING_JSON);
    if (typeof parsed !== 'object' || parsed === null) throw new Error('not an object');

    const rates: Record<string, ModelRate> = {};
    for (const [model, rate] of Object.entries(parsed as Record<string, unknown>)) {
      const candidate = rate as Partial<ModelRate>;
      if (typeof candidate?.input === 'number' && typeof candidate?.output === 'number') {
        rates[model] = { input: candidate.input, output: candidate.output };
      } else {
        log.warn({ model }, 'Ignoring AI_PRICING_JSON entry without numeric input/output rates');
      }
    }
    return rates;
  } catch (error) {
    log.error({ err: error }, 'AI_PRICING_JSON could not be parsed; falling back to built-in rates');
    return {};
  }
}

const RATES: Record<string, ModelRate> = {
  ...MOCK_RATES,
  ...OPENAI_RATES,
  ...ANTHROPIC_RATES,
  ...GEMINI_RATES,
  ...QWEN_RATES,
  ...loadOverrides(),
};

const warnedModels = new Set<string>();

export function rateFor(model: string): ModelRate | null {
  const rate = RATES[model];
  if (rate) return rate;

  // Warn once per model: a per-call warning would drown the log during a
  // generation job that makes hundreds of calls.
  if (!warnedModels.has(model)) {
    warnedModels.add(model);
    log.warn(
      { model },
      'No token pricing configured for this model — its cost will be recorded as 0. Set AI_PRICING_JSON from the provider price list.',
    );
  }

  return null;
}

/** Token cost in USD for one call. Returns 0 for models with no known rate. */
export function tokenCost(model: string, inputTokens: number, outputTokens: number): number {
  const rate = rateFor(model);
  if (!rate) return 0;

  return (inputTokens / 1_000_000) * rate.input + (outputTokens / 1_000_000) * rate.output;
}

/** Search/tool call cost in USD. Priced per call, not per token. */
export function searchCost(searchCalls: number): number {
  return searchCalls * env.AI_SEARCH_CALL_COST;
}

/** True when spend figures for this model can be trusted. */
export const hasKnownPricing = (model: string): boolean => RATES[model] !== undefined;
