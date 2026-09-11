import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { env, optionalText } from './env.js';

/**
 * Environment parsing.
 *
 * The rule under test here cost a live API call to find. `.env.example` ships
 * every optional setting present and blank (`AI_MODEL_FAST=`), which a plain
 * optional string parses as `''` rather than `undefined`. Empty then survives
 * `configured ?? DEFAULT` — `??` only falls through on null and undefined — and
 * reaches the provider as the model name, where Google answered "model is
 * required and must be a string". A blank line in a config file quietly beat
 * the default it was supposed to fall back to.
 */

describe('optional environment settings', () => {
  test('a blank variable means unset, not an empty value', () => {
    assert.equal(optionalText.parse(''), undefined);
    assert.equal(optionalText.parse('   '), undefined);
    assert.equal(optionalText.parse(undefined), undefined);
  });

  test('a real value survives, with surrounding whitespace trimmed', () => {
    // Trailing whitespace in a .env line is invisible and would otherwise be
    // sent as part of an API key or a model name.
    assert.equal(optionalText.parse('gemini-3.6-flash'), 'gemini-3.6-flash');
    assert.equal(optionalText.parse('  gemini-3.6-flash  '), 'gemini-3.6-flash');
  });

  test('blank never reaches the code that falls back with ??', () => {
    // The defaulting idiom the providers use, asserted against the parser that
    // is supposed to make it safe.
    for (const setting of [env.AI_MODEL_FAST, env.AI_MODEL_REASONING, env.GEMINI_API_KEY, env.OPENAI_API_KEY, env.ANTHROPIC_API_KEY]) {
      assert.notEqual(setting, '', 'an empty string must have been parsed as undefined');
    }

    assert.equal(optionalText.parse('') ?? 'the-default', 'the-default');
  });
});
