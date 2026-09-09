import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { env } from '../../config/env.js';
import { childLogger } from '../../core/logger.js';
import { internal, rateLimited, upstreamUnavailable } from '../../core/errors.js';
import type { AiModelTier, AiProvider, AiRequest, AiResult } from '../types.js';

/**
 * OpenAI provider — the primary provider named in BRD section 1.
 *
 * Structured requests use the Responses API with a Zod-derived text format, so
 * the model is constrained to the schema instead of being asked politely for
 * JSON and then parsed hopefully.
 *
 * Note: no OpenAI token prices ship in `ai/pricing.ts`. Set them through
 * AI_PRICING_JSON from the current price list before relying on spend figures,
 * or budget enforcement will under-count (BRD 7.15).
 */

const log = childLogger('ai-openai');

/**
 * Model ids are configuration, not a hard-coded product decision (BRD 12).
 * These are only fallbacks; pin AI_MODEL_FAST / AI_MODEL_REASONING in `.env`.
 */
const DEFAULT_MODELS: Record<AiModelTier, string> = {
  reasoning: 'gpt-4.1',
  fast: 'gpt-4.1-mini',
};

export class OpenAiProvider implements AiProvider {
  readonly name = 'openai';
  readonly #client: OpenAI;

  constructor() {
    if (!env.OPENAI_API_KEY) {
      throw new Error('OPENAI_API_KEY is required when AI_PROVIDER=openai');
    }

    this.#client = new OpenAI({
      apiKey: env.OPENAI_API_KEY,
      timeout: env.AI_REQUEST_TIMEOUT_MS,
      maxRetries: 2,
    });
  }

  modelFor(tier: AiModelTier): string {
    const configured = tier === 'reasoning' ? env.AI_MODEL_REASONING : env.AI_MODEL_FAST;
    return configured ?? DEFAULT_MODELS[tier];
  }

  async complete<T>(request: AiRequest<T>): Promise<AiResult<T>> {
    const startedAt = performance.now();
    const model = this.modelFor(request.tier ?? 'fast');
    const maxTokens = request.maxTokens ?? env.AI_MAX_OUTPUT_TOKENS;

    const input = request.messages.map(message => ({
      role: message.role,
      content: message.content,
    }));

    try {
      if (request.schema) {
        const response = await this.#client.responses.parse({
          model,
          instructions: request.system,
          input,
          max_output_tokens: maxTokens,
          text: { format: zodTextFormat(request.schema, request.schemaName ?? 'result') },
        });

        return this.#toResult<T>(response, (response.output_parsed as T | null) ?? null, model, startedAt);
      }

      const response = await this.#client.responses.create({
        model,
        instructions: request.system,
        input,
        max_output_tokens: maxTokens,
      });

      return this.#toResult<T>(response, null, model, startedAt);
    } catch (error) {
      throw this.#toAppError(error, model, request.operation);
    }
  }

  #toResult<T>(
    response: { output_text?: string; usage?: { input_tokens?: number; output_tokens?: number } | null },
    parsed: T | null,
    model: string,
    startedAt: number,
  ): AiResult<T> {
    return {
      data: parsed,
      text: response.output_text ?? '',
      usage: {
        inputTokens: response.usage?.input_tokens ?? 0,
        outputTokens: response.usage?.output_tokens ?? 0,
        searchCalls: 0,
      },
      provider: this.name,
      model,
      durationMs: Math.round(performance.now() - startedAt),
      simulated: false,
    };
  }

  #toAppError(error: unknown, model: string, operation: string): Error {
    if (error instanceof OpenAI.RateLimitError) {
      log.warn({ model, operation }, 'OpenAI rate limit reached');
      return rateLimited('The AI provider is rate limiting requests', {
        messageAr: 'مزود الذكاء الاصطناعي مشغول حاليًا، حاول بعد قليل',
        cause: error,
      });
    }

    if (error instanceof OpenAI.AuthenticationError) {
      log.error({ model, operation }, 'OpenAI rejected the API key');
      return internal('The AI provider rejected our credentials', { cause: error });
    }

    if (error instanceof OpenAI.APIConnectionError) {
      return upstreamUnavailable('Could not reach the AI provider', {
        messageAr: 'تعذر الوصول لمزود الذكاء الاصطناعي',
        cause: error,
      });
    }

    if (error instanceof OpenAI.APIError) {
      log.error({ model, operation, status: error.status }, error.message);
      return upstreamUnavailable('The AI provider returned an error', {
        messageAr: 'حدث خطأ من مزود الذكاء الاصطناعي',
        cause: error,
      });
    }

    return internal('Unexpected AI provider failure', { cause: error });
  }
}
