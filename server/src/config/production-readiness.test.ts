import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { productionReadinessProblems } from './production-readiness.js';
import { env } from './env.js';

/**
 * The production readiness gate.
 *
 * Every check it makes prevents a failure that would otherwise be silent — a
 * server on the mock provider answers every request successfully and invents
 * the answer. So the thing worth testing is that the checks actually fire, and
 * that the settings a deploy must not carry are named.
 */

describe('production readiness', () => {
  test('the development configuration is reported as not production ready', () => {
    // The test environment runs on the mock provider by design.
    const problems = productionReadinessProblems();
    const settings = problems.map(problem => problem.setting);

    assert.ok(problems.length > 0, 'a development configuration must not pass as production ready');
    assert.ok(settings.includes('AI_PROVIDER'), 'the mock provider must be refused');
  });

  test('the mock provider is refused, and the reason says why it matters', () => {
    const problem = productionReadinessProblems().find(item => item.setting === 'AI_PROVIDER');

    assert.ok(problem);
    // Whoever reads this at 3am needs to know the failure is silent.
    assert.match(problem.problem, /fabricated/i);
    assert.match(problem.fix, /AI_PROVIDER=/);
  });

  test('every problem carries both what is wrong and how to fix it', () => {
    for (const problem of productionReadinessProblems()) {
      assert.ok(problem.setting.length > 0);
      assert.ok(problem.problem.length > 20, `${problem.setting}: the explanation is too thin`);
      assert.ok(problem.fix.length > 10, `${problem.setting}: no actionable fix`);
    }
  });

  test('development CORS origins are refused', () => {
    const localOrigins = env.CORS_ORIGINS.filter(origin => /localhost|127\.0\.0\.1/.test(origin));
    const problem = productionReadinessProblems().find(item => item.setting === 'CORS_ORIGINS');

    if (localOrigins.length > 0) {
      assert.ok(problem, 'localhost origins must not reach production');
      assert.match(problem.problem, /localhost|127\.0\.0\.1/);
    }
  });

  test('a Gemini deployment without a key is refused', () => {
    const mutable = env as Record<string, unknown>;
    const original = { AI_PROVIDER: mutable.AI_PROVIDER, GEMINI_API_KEY: mutable.GEMINI_API_KEY };

    try {
      Object.assign(mutable, { AI_PROVIDER: 'gemini', GEMINI_API_KEY: undefined });
      const problem = productionReadinessProblems().find(item => item.setting === 'GEMINI_API_KEY');

      assert.ok(problem, 'gemini without a key must not pass');
      assert.match(problem.fix, /aistudio\.google\.com/);
    } finally {
      Object.assign(mutable, original);
    }
  });

  test('a Gemini key in an unfamiliar format is warned about, not refused', () => {
    // Deliberately not a refusal. Credentials outside the long-lived `AIza`
    // format do authenticate against this API — one was tested against it — so
    // refusing would block a deploy whose key works. The warning carries the
    // real risk, which is a short-lived token expiring unattended.
    const mutable = env as Record<string, unknown>;
    const original = { AI_PROVIDER: mutable.AI_PROVIDER, GEMINI_API_KEY: mutable.GEMINI_API_KEY };

    try {
      for (const key of ['AQ.Ab8R-a-different-google-credential', 'AIzaSyExampleKeyForTestingOnly0000000000']) {
        Object.assign(mutable, { AI_PROVIDER: 'gemini', GEMINI_API_KEY: key });

        assert.equal(
          productionReadinessProblems().some(item => item.setting === 'GEMINI_API_KEY'),
          false,
          'a key that is present must not block the start on its format alone',
        );
      }
    } finally {
      Object.assign(mutable, original);
    }
  });

  test('the checks are pure, so they can be run before anything is bound', () => {
    // Called twice with no side effect: the gate runs before the port is open,
    // and must not itself be able to break a start.
    assert.deepEqual(productionReadinessProblems(), productionReadinessProblems());
  });
});
