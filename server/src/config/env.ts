import { z } from 'zod';

/**
 * Central environment configuration.
 *
 * Every runtime knob lives here so that no module reads `process.env` directly.
 * BRD 7.15 / 11 (Maintainability): the AI provider and model must stay
 * configurable rather than hard-coded.
 */

/** Accepts `true|false|1|0` from the environment and yields a real boolean. */
const booleanish = z
  .enum(['true', 'false', '1', '0'])
  .transform(value => value === 'true' || value === '1');

/**
 * An optional string where an empty variable means "not set".
 *
 * `.env.example` ships every optional key present and blank — `AI_MODEL_FAST=`
 * — and a plain `z.string().optional()` turns that into `''`, not `undefined`.
 * Empty then survives `configured ?? DEFAULT`, because `??` only falls through
 * on null and undefined, and the empty string reaches the provider as the model
 * name. That failed against the live API with "model is required and must be a
 * string" — a blank line in a config file silently beating the default.
 */
export const optionalText = z
  .string()
  .transform(value => value.trim())
  .transform(value => (value.length === 0 ? undefined : value))
  .optional();

/** Splits a comma-separated variable into a trimmed, non-empty list. */
const csv = z
  .string()
  .transform(value =>
    value
      .split(',')
      .map(entry => entry.trim())
      .filter(Boolean),
  );

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  // --- HTTP server ---------------------------------------------------------
  PORT: z.coerce.number().int().positive().default(3001),
  HOST: z.string().default('127.0.0.1'),
  API_PREFIX: z.string().default('/api/v1'),
  CORS_ORIGINS: csv.default(['http://127.0.0.1:5173', 'http://localhost:5173']),
  TRUST_PROXY: booleanish.default(false),
  JSON_BODY_LIMIT: z.string().default('1mb'),

  // --- Observability -------------------------------------------------------
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_PRETTY: booleanish.default(true),

  // --- Database (used from Part 2 onwards) ---------------------------------
  DATABASE_URL: optionalText,

  // --- Auth (used from Part 3 onwards) -------------------------------------
  // Blank means unset, like every optional here: `.env.example` ships
  // `JWT_SECRET=` empty, and that line alone used to stop every script that
  // loads `.env` from starting.
  JWT_SECRET: optionalText.pipe(z.string().min(32).optional()),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),

  // --- AI provider (BRD 12: provider + model must be configurable) ---------
  AI_PROVIDER: z.enum(['openai', 'anthropic', 'gemini', 'mock']).default('mock'),
  /**
   * Leave unset to take the provider's documented default (see
   * `ai/provider.ts`). Set explicitly to pin a model.
   */
  AI_MODEL_FAST: optionalText,
  AI_MODEL_REASONING: optionalText,
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(8_000),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  /** USD per search/tool call, recorded separately from tokens (BRD 7.15). */
  AI_SEARCH_CALL_COST: z.coerce.number().nonnegative().default(0),
  /** JSON map of model id to { input, output } USD per million tokens. */
  AI_PRICING_JSON: optionalText,
  OPENAI_API_KEY: optionalText,
  ANTHROPIC_API_KEY: optionalText,
  /** Google AI Studio key. Starts with `AIza`. */
  GEMINI_API_KEY: optionalText,
  /** Alibaba Cloud Model Studio workspace key (starts with `sk-ws-`). Region-bound. */
  QWEN_API_KEY: optionalText,
  /** Must match the region the key was created in; a mismatch answers 401. */
  QWEN_BASE_URL: z
    .string()
    .url()
    .transform(value => value.replace(/\/+$/, ''))
    .default('https://dashscope-intl.aliyuncs.com'),
  /**
   * A model that supports web search in the key's region. Max by default: on
   * the same live campaign it verified 8 of 20 proposals in the campaign's own
   * industries, where flash verified 3 of 10 and those were steel and oil
   * companies. It costs about 13x more per token - roughly 3.5 cents a run.
   */
  QWEN_SEARCH_MODEL: z.string().trim().min(1).default('qwen3.8-max'),

  // --- Discovery -----------------------------------------------------------
  /**
   * Which engine answers the WEB_SEARCH connector. Unset means Qwen when a
   * Qwen key is configured, otherwise Gemini: grounded Gemini search is not
   * available on a free Google key, and a key the operator did configure is
   * the better guess at what they mean to use.
   */
  // Blank means unset, like every optional here - a bare `DISCOVERY_PROVIDER=`
  // line must not stop the server starting.
  DISCOVERY_PROVIDER: optionalText.pipe(z.enum(['qwen', 'gemini']).optional()),
  /**
   * OpenStreetMap services behind the MAPS_BUSINESS_DATABASE connector. The
   * public instances are free and keyless but ask for modest use; commercial
   * use belongs on a self-hosted or paid instance - point these at it.
   */
  /**
   * Comma-separated, tried in order. The main public instance answers 504 when
   * it is overloaded - its own documentation says so - so a second one is
   * listed as a fallback.
   */
  OSM_OVERPASS_URL: z
    .string()
    .default('https://overpass-api.de/api/interpreter,https://overpass.private.coffee/api/interpreter')
    .transform(value => value.split(',').map(url => url.trim()).filter(Boolean)),
  OSM_NOMINATIM_URL: z.string().url().default('https://nominatim.openstreetmap.org'),
  /** Both services reject anonymous clients; identify the application. */
  OSM_USER_AGENT: z.string().trim().min(3).default('SkyLensLeadDiscovery/1.0 (B2B lead research)'),

  // --- Estimation (BRD 7.3: the default average cost must be adjustable) ---
  /** JSON map of quality mode to { costPerLead, secondsPerLead }. */
  ESTIMATION_DEFAULTS_JSON: optionalText,

  // --- Learning (BRD 7.13; BRD 16 leaves the numbers to design) ------------
  /**
   * The product owner's call, against BR-11's default: a pattern that reaches
   * Confirmed Insight - 8 signals at 0.7 confidence by default - is accepted
   * automatically instead of waiting for an admin. It is marked as the system's
   * decision and can be reverted from the Learning screen. Set false to restore
   * the admin gate.
   */
  LEARNING_AUTO_ACCEPT: booleanish.default(true),
  /**
   * A run that finds fewer companies than it needs widens its own search once -
   * the goal's categories plus the campaign industries, no size preference -
   * instead of waiting for someone to edit the campaign. The place never widens.
   */
  DISCOVERY_AUTO_WIDEN: booleanish.default(true),
  /** JSON map of pattern stage to { minSignals, minConfidence }. */
  LEARNING_THRESHOLDS_JSON: optionalText,
});

export type AppEnv = z.infer<typeof schema>;

function load(): AppEnv {
  const parsed = schema.safeParse(process.env);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map(issue => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }

  return parsed.data;
}

export const env = load();

export const isProduction = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
export const isDevelopment = env.NODE_ENV === 'development';
