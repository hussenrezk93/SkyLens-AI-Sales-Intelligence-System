import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { env } from '../../config/env.js';
import { childLogger } from '../../core/logger.js';
import { upstreamUnavailable, rateLimited, internal } from '../../core/errors.js';
import type { AiModelTier, AiProvider, AiRequest, AiResult } from '../types.js';

/**
 * Anthropic provider, built on the official SDK.
 *
 * Structured requests go through `messages.parse()` with a Zod-derived output
 * format, so a malformed answer is caught by the SDK rather than by a `try {
 * JSON.parse }` further downstream.
 */

const log = childLogger('ai-anthropic');

/** Defaults when AI_MODEL_* are unset. Opus for judgement, Haiku for bulk. */
const DEFAULT_MODELS: Record<AiModelTier, string> = {
  reasoning: 'claude-opus-5',
  fast: 'claude-haiku-4-5',
};

export class AnthropicAiProvider implements AiProvider {
  readonly name = 'anthropic';
  readonly #client: Anthropic;

  constructor() {
    if (!env.ANTHROPIC_API_KEY) {
      throw new Error('ANTHROPIC_API_KEY is required when AI_PROVIDER=anthropic');
    }

    this.#client = new Anthropic({
      apiKey: env.ANTHROPIC_API_KEY,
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
    const tier = request.tier ?? 'fast';
    const model = this.modelFor(tier);
    const maxTokens = request.maxTokens ?? env.AI_MAX_OUTPUT_TOKENS;

    const messages = request.messages.map(message => ({
      role: message.role,
      content: message.content,
    }));

    try {
      if (request.schema) {
        const response = await this.#client.messages.parse({
          model,
          max_tokens: maxTokens,
          system: request.system,
          messages,
          // This SDK derives the schema name itself; `request.schemaName` is
          // only needed by providers that require one explicitly.
          output_config: { format: zodOutputFormat(request.schema) },
        });

        return this.#toResult<T>(
          response,
          (response.parsed_output as T | null) ?? null,
          model,
          startedAt,
        );
      }

      const response = await this.#client.messages.create({
        model,
        max_tokens: maxTokens,
        system: request.system,
        messages,
      });

      return this.#toResult<T>(response, null, model, startedAt);
    } catch (error) {
      throw this.#toAppError(error, model, request.operation);
    }
  }

  #toResult<T>(
    response: { content: unknown[]; usage: { input_tokens: number; output_tokens: number }; stop_reason?: string | null },
    parsed: T | null,
    model: string,
    startedAt: number,
  ): AiResult<T> {
    // `content` is a discriminated union; only text blocks carry prose.
    const text = response.content
      .filter((block): block is { type: 'text'; text: string } => {
        const candidate = block as { type?: string };
        return candidate.type === 'text';
      })
      .map(block => block.text)
      .join('\n');

    if (response.stop_reason === 'max_tokens') {
      log.warn({ model }, 'Response hit max_tokens and may be truncated');
    }

    return {
      data: parsed,
      text,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        searchCalls: 0,
      },
      provider: this.name,
      model,
      durationMs: Math.round(performance.now() - startedAt),
      simulated: false,
    };
  }

  /**
   * Maps SDK errors onto the application taxonomy, most specific first, so a
   * transient 429 is distinguishable from a permanent 400 by callers deciding
   * whether to retry.
   */
  #toAppError(error: unknown, model: string, operation: string): Error {
    if (error instanceof Anthropic.RateLimitError) {
      log.warn({ model, operation }, 'Anthropic rate limit reached');
      return rateLimited('The AI provider is rate limiting requests', {
        messageAr: 'مزود الذكاء الاصطناعي مشغول حاليًا، حاول بعد قليل',
        cause: error,
      });
    }

    if (error instanceof Anthropic.AuthenticationError) {
      log.error({ model, operation }, 'Anthropic rejected the API key');
      return internal('The AI provider rejected our credentials', { cause: error });
    }

    if (error instanceof Anthropic.APIError) {
      log.error({ model, operation, status: error.status }, error.message);
      return upstreamUnavailable('The AI provider returned an error', {
        messageAr: 'حدث خطأ من مزود الذكاء الاصطناعي',
        cause: error,
      });
    }

    if (error instanceof Anthropic.APIConnectionError) {
      return upstreamUnavailable('Could not reach the AI provider', {
        messageAr: 'تعذر الوصول لمزود الذكاء الاصطناعي',
        cause: error,
      });
    }

    return internal('Unexpected AI provider failure', { cause: error });
  }
}
