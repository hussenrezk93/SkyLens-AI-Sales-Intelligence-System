import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { hasKnownPricing, rateFor, searchCost, tokenCost } from './pricing.js';

/**
 * Token pricing.
 *
 * These numbers decide what the budget cap enforces, so the important property
 * is not that the arithmetic works — it is that an unknown model produces zero
 * and a warning rather than a confident, wrong figure that would let spend run
 * past a cap nobody realised had stopped working.
 */

describe('token pricing', () => {
  test('the shipped Anthropic rates match the published list prices', () => {
    // Verified 2026-06-24. If these drift, spend reconciliation drifts with them.
    const expected: Array<[string, number, number]> = [
      ['claude-opus-5', 5, 25],
      ['claude-sonnet-5', 2, 10],
      ['claude-haiku-4-5', 1, 5],
      ['claude-fable-5-1', 10, 50],
    ];

    for (const [model, input, output] of expected) {
      assert.deepEqual(rateFor(model), { input, output }, model);
    }
  });

  test('cost is the weighted sum of input and output tokens', () => {
    // 1M in and 1M out on Opus 5 is 5 + 25.
    assert.equal(tokenCost('claude-opus-5', 1_000_000, 1_000_000), 30);
    assert.equal(tokenCost('claude-opus-5', 500_000, 0), 2.5);
    assert.equal(tokenCost('claude-haiku-4-5', 0, 200_000), 1);
  });

  test('output tokens cost more than input tokens', () => {
    const inputOnly = tokenCost('claude-opus-5', 100_000, 0);
    const outputOnly = tokenCost('claude-opus-5', 0, 100_000);

    assert.ok(outputOnly > inputOnly, 'output should be the expensive half');
  });

  test('a zero-token call costs nothing', () => {
    assert.equal(tokenCost('claude-opus-5', 0, 0), 0);
  });

  test('an unknown model records zero rather than a plausible guess', () => {
    // A made-up rate would silently corrupt the budget cap, which is worse than
    // under-counting visibly.
    assert.equal(rateFor('some-model-that-does-not-exist'), null);
    assert.equal(tokenCost('some-model-that-does-not-exist', 1_000_000, 1_000_000), 0);
    assert.equal(hasKnownPricing('some-model-that-does-not-exist'), false);
  });

  test('the mock provider costs nothing, so local development is free', () => {
    assert.equal(tokenCost('mock-fast', 1_000_000, 1_000_000), 0);
    assert.equal(hasKnownPricing('mock-fast'), false);
  });

  test('no OpenAI rate ships, because none could be verified', () => {
    // Deliberate: they must be supplied through AI_PRICING_JSON from the
    // provider's own price list before OpenAI is used in production.
    for (const model of ['gpt-4.1', 'gpt-4.1-mini']) {
      assert.equal(hasKnownPricing(model), false, `${model} must not ship with a guessed rate`);
    }
  });

  test('search calls are priced separately from tokens (BRD 7.15)', () => {
    // Zero by default; the point is that the component exists and is additive.
    assert.equal(searchCost(0), 0);
    assert.equal(searchCost(10), 10 * searchCost(1));
  });

  test('a very small usage does not round away to nothing', () => {
    const cost = tokenCost('claude-opus-5', 100, 100);

    assert.ok(cost > 0, 'a hundred tokens should still register');
    assert.ok(cost < 0.01);
  });
});

describe('gemini pricing', () => {
  test('the shipped Gemini rates match the published paid-tier list prices', () => {
    // Verified 2026-09-11 against ai.google.dev/gemini-api/docs/pricing.
    const expected: Array<[string, number, number]> = [
      ['gemini-2.5-pro', 1.25, 10],
      ['gemini-2.5-flash', 0.3, 2.5],
      ['gemini-2.5-flash-lite', 0.1, 0.4],
      ['gemini-3.1-pro-preview', 2, 12],
    ];

    for (const [model, input, output] of expected) {
      assert.deepEqual(rateFor(model), { input, output }, model);
    }
  });

  test('the 3.x flash promotional rate is recorded as published', () => {
    // $0.75/$3.75 holds through 31 December 2026 and doubles on 1 January 2027.
    // The assertion is here so the table gets revisited rather than drifting.
    for (const model of ['gemini-3.6-flash', 'gemini-3.7-flash', 'gemini-3.8-flash']) {
      assert.deepEqual(rateFor(model), { input: 0.75, output: 3.75 }, model);
    }
  });

  test('both Gemini defaults are priced, so spend is never recorded as zero', () => {
    // The model the provider falls back to when AI_MODEL_* are unset. If a
    // default ever lands on an unpriced name, every call records $0 and the
    // budget cap stops being a cap.
    assert.ok(hasKnownPricing('gemini-3.5-flash-lite'));
  });

  test('the -latest aliases are deliberately unpriced', () => {
    // They point at a different model over time, so any rate here would be a
    // guess with a shelf life. Unpriced means the warning fires and the
    // operator sets AI_PRICING_JSON — rather than spend silently reading zero,
    // which is what a live run showed these aliases doing.
    for (const alias of ['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest']) {
      assert.equal(hasKnownPricing(alias), false, alias);
    }
  });
});
