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
  DATABASE_URL: z.string().optional(),

  // --- Auth (used from Part 3 onwards) -------------------------------------
  JWT_SECRET: z.string().min(32).optional(),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL: z.string().default('30d'),

  // --- AI provider (BRD 12: provider + model must be configurable) ---------
  AI_PROVIDER: z.enum(['openai', 'anthropic', 'gemini', 'mock']).default('mock'),
  /**
   * Leave unset to take the provider's documented default (see
   * `ai/provider.ts`). Set explicitly to pin a model.
   */
  AI_MODEL_FAST: z.string().optional(),
  AI_MODEL_REASONING: z.string().optional(),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(8_000),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  /** USD per search/tool call, recorded separately from tokens (BRD 7.15). */
  AI_SEARCH_CALL_COST: z.coerce.number().nonnegative().default(0),
  /** JSON map of model id to { input, output } USD per million tokens. */
  AI_PRICING_JSON: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Google AI Studio key. Starts with `AIza`. */
  GEMINI_API_KEY: z.string().optional(),

  // --- Estimation (BRD 7.3: the default average cost must be adjustable) ---
  /** JSON map of quality mode to { costPerLead, secondsPerLead }. */
  ESTIMATION_DEFAULTS_JSON: z.string().optional(),

  // --- Discovery -----------------------------------------------------------
  /**
   * BR-05 — permits the simulation driver in production. Off by default: the
   * companies it produces are fabricated, and a product must never present
   * invented businesses as real by accident.
   */
  ALLOW_SIMULATED_DISCOVERY: booleanish.default(false),

  // --- Learning (BRD 7.13; BRD 16 leaves the numbers to design) ------------
  /** JSON map of pattern stage to { minSignals, minConfidence }. */
  LEARNING_THRESHOLDS_JSON: z.string().optional(),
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
