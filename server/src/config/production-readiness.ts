import { env, isProduction } from './env.js';
import { discoveryEngine } from '../modules/generation/drivers/registry.js';
import { logger } from '../core/logger.js';

/**
 * Refuses to start a production process on development settings.
 *
 * Every check here exists because the failure it prevents is silent. A server
 * running on `AI_PROVIDER=mock` answers every request successfully — it simply
 * invents the answers. A server with simulated discovery enabled fills a real
 * tenant's pipeline with companies that do not exist. Neither shows up as an
 * error; they show up as a sales team calling businesses that were never there.
 *
 * So these are refusals, not warnings. Outside production they are reported and
 * the process continues, because a developer running on the mock is doing
 * exactly what the mock is for.
 */

export interface ReadinessProblem {
  setting: string;
  problem: string;
  fix: string;
}

function collect(): ReadinessProblem[] {
  const problems: ReadinessProblem[] = [];

  // --- The two that make the product lie ------------------------------------

  if (env.AI_PROVIDER === 'mock') {
    problems.push({
      setting: 'AI_PROVIDER',
      problem:
        'The mock provider is selected. Every AI answer would be fabricated, and the API would report success while doing it.',
      fix: 'Set AI_PROVIDER=anthropic, AI_PROVIDER=openai or AI_PROVIDER=gemini and supply the matching API key.',
    });
  }

  if (env.AI_PROVIDER === 'openai' && !env.OPENAI_API_KEY) {
    problems.push({ setting: 'OPENAI_API_KEY', problem: 'AI_PROVIDER is openai but no key is set.', fix: 'Set OPENAI_API_KEY.' });
  }

  if (env.AI_PROVIDER === 'anthropic' && !env.ANTHROPIC_API_KEY) {
    problems.push({ setting: 'ANTHROPIC_API_KEY', problem: 'AI_PROVIDER is anthropic but no key is set.', fix: 'Set ANTHROPIC_API_KEY.' });
  }

  if (env.AI_PROVIDER === 'gemini' && !env.GEMINI_API_KEY) {
    problems.push({ setting: 'GEMINI_API_KEY', problem: 'AI_PROVIDER is gemini but no key is set.', fix: 'Create a key at https://aistudio.google.com/apikey and set GEMINI_API_KEY.' });
  }

  // The discovery engine needs its own key, whatever AI_PROVIDER is.
  if (discoveryEngine() === 'gemini' && !env.GEMINI_API_KEY) {
    problems.push({
      setting: 'GEMINI_API_KEY',
      problem: 'Discovery uses Gemini with Google Search, but no key is set.',
      fix: 'Set GEMINI_API_KEY (grounded search needs billing on the key), or set QWEN_API_KEY to discover with Qwen.',
    });
  }

  if (discoveryEngine() === 'qwen' && !env.QWEN_API_KEY) {
    problems.push({
      setting: 'QWEN_API_KEY',
      problem: 'DISCOVERY_PROVIDER is qwen, but no Qwen key is set.',
      fix: 'Create a key in Alibaba Cloud Model Studio and set QWEN_API_KEY, with QWEN_BASE_URL for its region.',
    });
  }

  // A warning, not a refusal. A long-lived AI Studio key starts with `AIza`,
  // but other Google credential formats do authenticate against this API — one
  // was tested against it directly — so refusing the start would block a
  // deployment whose key works. The risk worth naming is the opposite kind of
  // failure: a short-lived token passes every test and expires unattended.
  if (env.AI_PROVIDER === 'gemini' && env.GEMINI_API_KEY && !env.GEMINI_API_KEY.startsWith('AIza')) {
    logger.warn(
      'GEMINI_API_KEY is not in the long-lived AI Studio format (which starts with "AIza"). If it is a short-lived ' +
        'token it will authenticate now and expire without warning. Create a durable key at https://aistudio.google.com/apikey',
    );
  }

  // --- Secrets and transport -----------------------------------------------

  if (!env.JWT_SECRET) {
    problems.push({ setting: 'JWT_SECRET', problem: 'No signing secret is configured.', fix: 'Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"' });
  } else if (env.JWT_SECRET.length < 48) {
    problems.push({ setting: 'JWT_SECRET', problem: `The signing secret is only ${env.JWT_SECRET.length} characters.`, fix: 'Use at least 48 characters of random data.' });
  }

  if (!env.DATABASE_URL) {
    problems.push({ setting: 'DATABASE_URL', problem: 'No database is configured.', fix: 'Point DATABASE_URL at the production database.' });
  } else if (/localhost|127\.0\.0\.1/.test(env.DATABASE_URL)) {
    logger.warn('DATABASE_URL points at localhost. Confirm that is intended in this environment.');
  }

  if (env.DATABASE_URL?.includes('postgres:postgres@')) {
    problems.push({
      setting: 'DATABASE_URL',
      problem: 'The application is connecting as the postgres superuser.',
      fix: 'Use a dedicated role that owns only its own database.',
    });
  }

  const localOrigins = env.CORS_ORIGINS.filter(origin => /localhost|127\.0\.0\.1/.test(origin));
  if (localOrigins.length > 0) {
    problems.push({
      setting: 'CORS_ORIGINS',
      problem: `Development origins are still allowed: ${localOrigins.join(', ')}.`,
      fix: 'List only the production web origins.',
    });
  }

  if (env.CORS_ORIGINS.length === 0) {
    problems.push({
      setting: 'CORS_ORIGINS',
      problem: 'No origins are listed, which allows every origin.',
      fix: 'List the production web origins explicitly.',
    });
  }

  // --- Cost controls --------------------------------------------------------

  if (!env.AI_PRICING_JSON && env.AI_PROVIDER === 'openai') {
    problems.push({
      setting: 'AI_PRICING_JSON',
      problem:
        'No OpenAI token prices are configured. Spend would be recorded as zero, so the budget cap would never fire (BR-15).',
      fix: 'Set AI_PRICING_JSON from the provider\'s current price list.',
    });
  }

  if (env.AI_SEARCH_CALL_COST === 0) {
    problems.push({
      setting: 'AI_SEARCH_CALL_COST',
      problem: 'Search-call cost is zero, so grounded discovery spend would not count toward the budget cap.',
      fix: 'Set AI_SEARCH_CALL_COST to the current billed cost per grounded search call.',
    });
  }

  return problems;
}

/**
 * Runs the checks. In production a failure stops the process; elsewhere it is
 * reported so the developer knows what would block a deploy.
 */
export function assertProductionReadiness(): void {
  const problems = collect();

  if (problems.length === 0) {
    if (isProduction) logger.info('Production readiness checks passed');
    return;
  }

  if (!isProduction) {
    logger.debug(
      { blockers: problems.map(problem => problem.setting) },
      `${problems.length} setting(s) would block a production start. This is expected in development.`,
    );
    return;
  }

  logger.fatal(
    { problems },
    `Refusing to start: ${problems.length} production readiness check(s) failed.`,
  );

  for (const problem of problems) {
    process.stderr.write(`\n  ${problem.setting}\n    ${problem.problem}\n    → ${problem.fix}\n`);
  }
  process.stderr.write('\n');

  process.exit(1);
}

/** The same checks as data, for the readiness endpoint and for tests. */
export const productionReadinessProblems = collect;
