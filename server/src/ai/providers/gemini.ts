import { GoogleGenAI, ApiError } from '@google/genai';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { childLogger } from '../../core/logger.js';
import { internal, rateLimited, upstreamUnavailable } from '../../core/errors.js';
import type { AiModelTier, AiProvider, AiRequest, AiResult } from '../types.js';

/**
 * Google Gemini provider, built on the official `@google/genai` SDK.
 *
 * Structured requests use `responseJsonSchema` with a JSON response type, so
 * the model is constrained to the schema rather than asked for JSON and parsed
 * hopefully — the same guarantee the other two providers give.
 */

const log = childLogger('ai-gemini');

/**
 * Defaults when AI_MODEL_* are unset. Chosen by running every text model on a
 * live key on 2026-09-11 and keeping what answered, which ruled out most of the
 * catalogue:
 *
 * - The 2.5 family answers 404. Google has retired it for accounts created
 *   since, so the obvious default is a dead one.
 * - Every Pro model answers 429 until billing is enabled.
 * - Every full flash model — 3.8, 3.7, 3.6, 3.5 — answered 503 "experiencing
 *   high demand" across a whole sweep. They do work between spikes, but a
 *   default that fails during load is a default that fails during a generation
 *   job, which is the only time this code runs hard.
 *
 * The lite tier answered every time, in under a second, and is priced in
 * pricing.ts so spend is real. Both tiers use it: an unreliable reasoning model
 * is worse than a cheaper one, since the job fails either way.
 *
 * Upgrade paths, in order of preference, once the account can sustain them:
 *   AI_MODEL_REASONING=gemini-3.1-pro-preview   (needs billing)
 *   AI_MODEL_REASONING=gemini-3.6-flash         (needs the 503s to settle)
 */
const DEFAULT_MODELS: Record<AiModelTier, string> = {
  reasoning: 'gemini-3.5-flash-lite',
  fast: 'gemini-3.5-flash-lite',
};

export class GeminiAiProvider implements AiProvider {
  readonly name = 'gemini';
  readonly #client: GoogleGenAI;

  constructor() {
    if (!env.GEMINI_API_KEY) {
      throw new Error('GEMINI_API_KEY is required when AI_PROVIDER=gemini');
    }

    this.#client = new GoogleGenAI({
      apiKey: env.GEMINI_API_KEY,
      // Without this the request inherits undici's 300s header timeout, which a
      // live call hit: a generation worker sat on a hung request for five
      // minutes while the job showed no progress and no error. The other two
      // providers set the same knob on their clients.
      httpOptions: { timeout: env.AI_REQUEST_TIMEOUT_MS },
    });
  }

  modelFor(tier: AiModelTier): string {
    const configured = tier === 'reasoning' ? env.AI_MODEL_REASONING : env.AI_MODEL_FAST;
    return configured ?? DEFAULT_MODELS[tier];
  }

  async complete<T>(request: AiRequest<T>): Promise<AiResult<T>> {
    const startedAt = performance.now();
    const model = this.modelFor(request.tier ?? 'fast');
    const maxOutputTokens = request.maxTokens ?? env.AI_MAX_OUTPUT_TOKENS;

    // Gemini has no assistant-turn concept in a single generation, so the
    // conversation is flattened into ordered parts.
    const contents = request.messages.map(message => ({
      role: message.role === 'assistant' ? ('model' as const) : ('user' as const),
      parts: [{ text: message.content }],
    }));

    try {
      const response = await this.#client.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: request.system,
          maxOutputTokens,
          ...(request.schema
            ? {
                responseMimeType: 'application/json',
                // Zod 4 converts natively; dates are declared explicitly
                // because JSON Schema has no date type.
                responseJsonSchema: z.toJSONSchema(request.schema, {
                  io: 'output',
                  unrepresentable: 'any',
                  override: context => {
                    if (context.zodSchema._zod.def.type === 'date') {
                      context.jsonSchema.type = 'string';
                      context.jsonSchema.format = 'date-time';
                    }
                  },
                }),
              }
            : {}),
        },
      });

      const text = response.text ?? '';

      let data: T | null = null;
      if (request.schema && text.length > 0) {
        try {
          const parsed = request.schema.safeParse(JSON.parse(text));
          data = parsed.success ? parsed.data : null;

          if (!parsed.success) {
            log.warn({ model, operation: request.operation }, 'Gemini returned JSON that did not match the schema');
          }
        } catch {
          log.warn({ model, operation: request.operation }, 'Gemini returned a non-JSON body for a schema request');
        }
      }

      const usage = response.usageMetadata;

      return {
        data,
        text,
        usage: {
          inputTokens: usage?.promptTokenCount ?? 0,
          // Thinking tokens are billed as output, so leaving them out would
          // under-count spend and quietly weaken the budget cap (BR-15).
          outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
          searchCalls: 0,
        },
        provider: this.name,
        model,
        durationMs: Math.round(performance.now() - startedAt),
        simulated: false,
      };
    } catch (error) {
      throw this.#toAppError(error, model, request.operation);
    }
  }

  /**
   * Maps SDK errors onto the application taxonomy so callers can tell a
   * transient 429 from a permanent 400.
   */
  #toAppError(error: unknown, model: string, operation: string): Error {
    if (error instanceof ApiError) {
      const status = error.status;

      if (status === 429) {
        log.warn({ model, operation }, 'Gemini rate limit reached');
        return rateLimited('The AI provider is rate limiting requests', {
          messageAr: 'مزود الذكاء الاصطناعي مشغول حاليًا، حاول بعد قليل',
          cause: error,
        });
      }

      if (status === 401 || status === 403) {
        log.error({ model, operation, status }, 'Gemini rejected the API key');
        return internal('The AI provider rejected our credentials', { cause: error });
      }

      log.error({ model, operation, status }, error.message);
      return upstreamUnavailable('The AI provider returned an error', {
        messageAr: 'حدث خطأ من مزود الذكاء الاصطناعي',
        cause: error,
      });
    }

    return internal('Unexpected AI provider failure', { cause: error });
  }
}
