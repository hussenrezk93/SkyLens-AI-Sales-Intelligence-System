import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { env } from '../../config/env.js';
import { getAiProvider, resetAiProvider } from '../provider.js';
import { GeminiAiProvider } from './gemini.js';

/**
 * The Gemini provider.
 *
 * Nothing here calls Google. What is worth testing without a key is the wiring
 * — that selecting `gemini` actually yields this provider rather than silently
 * falling through to the mock, that a missing key fails loudly at construction
 * instead of at the first generation job, and that the model names are the ones
 * the pricing table knows about. A typo in a default model name would not throw;
 * it would record every call at zero cost and quietly disarm the budget cap.
 */

/** Sets env fields for one assertion and always puts them back. */
async function withEnv(patch: Partial<typeof env>, body: () => void | Promise<void>): Promise<void> {
  const mutable = env as Record<string, unknown>;
  const original = Object.fromEntries(Object.keys(patch).map(key => [key, mutable[key]]));

  Object.assign(mutable, patch);
  try {
    await body();
  } finally {
    Object.assign(mutable, original);
    resetAiProvider();
  }
}

describe('gemini provider', () => {
  test('a missing key fails at construction, not at the first AI call', async () => {
    await withEnv({ GEMINI_API_KEY: undefined }, () => {
      assert.throws(() => new GeminiAiProvider(), /GEMINI_API_KEY/);
    });
  });

  test('the default models are the ones the pricing table prices', async () => {
    // Checked against pricing.ts rather than asserted in isolation: a model with
    // no known rate records zero cost, which would disarm BR-15 silently.
    const { hasKnownPricing } = await import('../pricing.js');

    await withEnv({ GEMINI_API_KEY: 'AIza-test-key', AI_MODEL_FAST: undefined, AI_MODEL_REASONING: undefined }, () => {
      const provider = new GeminiAiProvider();

      // See DEFAULT_MODELS for why both tiers are lite. The two families that
      // must never come back as defaults are 2.5 (404, retired) and Pro (429
      // without billing); the full flash models 503 under load.
      assert.equal(provider.modelFor('reasoning'), 'gemini-3.5-flash-lite');
      assert.equal(provider.modelFor('fast'), 'gemini-3.5-flash-lite');
      assert.ok(hasKnownPricing(provider.modelFor('reasoning')));
      assert.ok(hasKnownPricing(provider.modelFor('fast')));
    });
  });

  test('AI_MODEL_* overrides the defaults, per BRD section 12', async () => {
    await withEnv(
      { GEMINI_API_KEY: 'AIza-test-key', AI_MODEL_FAST: 'gemini-3.1-flash-lite', AI_MODEL_REASONING: 'gemini-3.1-pro-preview' },
      () => {
        const provider = new GeminiAiProvider();

        assert.equal(provider.modelFor('fast'), 'gemini-3.1-flash-lite');
        assert.equal(provider.modelFor('reasoning'), 'gemini-3.1-pro-preview');
      },
    );
  });

  test('AI_PROVIDER=gemini resolves to this provider, not the mock', async () => {
    await withEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'AIza-test-key' }, async () => {
      resetAiProvider();
      const provider = await getAiProvider();

      assert.equal(provider.name, 'gemini');
      assert.ok(provider instanceof GeminiAiProvider);
    });
  });
});
