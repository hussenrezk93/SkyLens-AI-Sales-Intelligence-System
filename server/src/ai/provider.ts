import { env, isTest } from '../config/env.js';
import { childLogger } from '../core/logger.js';
import { MockAiProvider } from './providers/mock.js';
import type { AiProvider } from './types.js';

/**
 * Resolves the configured AI provider.
 *
 * The real SDK providers are imported lazily so that running with
 * AI_PROVIDER=mock never constructs a client or requires an API key — which is
 * what lets the whole product be developed and tested before a key exists.
 */

const log = childLogger('ai');

let provider: AiProvider | null = null;

async function build(): Promise<AiProvider> {
  switch (env.AI_PROVIDER) {
    case 'anthropic': {
      const { AnthropicAiProvider } = await import('./providers/anthropic.js');
      return new AnthropicAiProvider();
    }
    case 'openai': {
      const { OpenAiProvider } = await import('./providers/openai.js');
      return new OpenAiProvider();
    }
    case 'gemini': {
      const { GeminiAiProvider } = await import('./providers/gemini.js');
      return new GeminiAiProvider();
    }
    case 'mock':
    default:
      if (!isTest) {
        throw new Error('AI_PROVIDER=mock is test-only. Configure a live AI provider.');
      }
      return new MockAiProvider();
  }
}

export async function getAiProvider(): Promise<AiProvider> {
  if (provider) return provider;

  provider = await build();
  log.info(
    { provider: provider.name, fast: provider.modelFor('fast'), reasoning: provider.modelFor('reasoning') },
    provider.name === 'mock'
      ? 'Using the mock AI provider — responses are simulated, not from a model'
      : 'AI provider ready',
  );

  return provider;
}

/** True while no real model is configured, so responses can be labelled. */
export const isSimulated = (): boolean => env.AI_PROVIDER === 'mock';

/** Test seam: drops the memoised provider so configuration can change. */
export function resetAiProvider(): void {
  provider = null;
}
