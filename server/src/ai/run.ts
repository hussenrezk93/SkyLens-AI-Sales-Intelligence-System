import { childLogger } from '../core/logger.js';
import { getPrisma } from '../db/prisma.js';
import { searchCost, tokenCost } from './pricing.js';
import { getAiProvider } from './provider.js';
import type { AiRequest, AiResult } from './types.js';

/**
 * The single entry point for every AI call in the product.
 *
 * Going through here — rather than touching a provider directly — guarantees
 * that BRD 7.15 holds: input tokens, output tokens, search calls and the
 * resulting cost are recorded per operation, per campaign and per lead, and the
 * tenant's monthly spend is kept current so budget enforcement has real numbers
 * to work with.
 */

const log = childLogger('ai-run');

export interface AiRunContext {
  companyId: string;
  campaignId?: string | undefined;
  campaignLeadId?: string | undefined;
  jobId?: string | undefined;
}

export interface AiRunResult<T> extends AiResult<T> {
  totalCost: number;
  usageLogId: string | null;
}

/** First day of the current month at UTC midnight — the budget period key. */
function currentMonth(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Runs an AI request and records what it cost.
 *
 * Telemetry failures are logged but never thrown: losing a usage row is bad,
 * losing the user's generated result because a logging insert failed is worse.
 */
export async function runAi<T>(context: AiRunContext, request: AiRequest<T>): Promise<AiRunResult<T>> {
  const provider = await getAiProvider();
  const result = await provider.complete(request);

  const tokens = tokenCost(result.model, result.usage.inputTokens, result.usage.outputTokens);
  const search = searchCost(result.usage.searchCalls);
  const total = tokens + search;

  let usageLogId: string | null = null;

  try {
    usageLogId = await recordUsage(context, request, result, { tokens, search, total });
  } catch (error) {
    log.error(
      { err: error, companyId: context.companyId, operation: request.operation },
      'Failed to record AI usage; the result is still returned',
    );
  }

  return { ...result, totalCost: total, usageLogId };
}

/** Spend from a model call that did not go through `runAi`. */
export interface ExternalUsage {
  operation: AiRequest<unknown>['operation'];
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  searchCalls: number;
  durationMs: number;
}

/**
 * Prices and records a model call made outside `runAi`.
 *
 * A source driver talks to its API directly — it needs tool settings `runAi`
 * does not expose — and until this existed that meant its spend was never
 * recorded at all. Discovery with Google Search grounding is the most expensive
 * stage of a generation job, and none of it reached the usage log, the monthly
 * total or the budget cap (BR-15). Same pricing, same row, same running total
 * as every other call.
 */
export async function recordExternalUsage(context: AiRunContext, usage: ExternalUsage): Promise<number> {
  const tokens = tokenCost(usage.model, usage.inputTokens, usage.outputTokens);
  const search = searchCost(usage.searchCalls);
  const total = tokens + search;

  try {
    await recordUsage(
      context,
      { operation: usage.operation } as AiRequest<unknown>,
      {
        data: null,
        text: '',
        usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, searchCalls: usage.searchCalls },
        provider: usage.provider,
        model: usage.model,
        durationMs: usage.durationMs,
        simulated: false,
      },
      { tokens, search, total },
    );
  } catch (error) {
    log.error({ err: error, companyId: context.companyId, operation: usage.operation }, 'Failed to record external AI usage');
  }

  return total;
}

async function recordUsage<T>(
  context: AiRunContext,
  request: AiRequest<T>,
  result: AiResult<T>,
  cost: { tokens: number; search: number; total: number },
): Promise<string> {
  const prisma = getPrisma();

  const usage = await prisma.aiUsageLog.create({
    data: {
      companyId: context.companyId,
      campaignId: context.campaignId ?? null,
      campaignLeadId: context.campaignLeadId ?? null,
      jobId: context.jobId ?? null,
      operationType: request.operation,
      provider: result.provider,
      model: result.model,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      searchCalls: result.usage.searchCalls,
      tokenCost: cost.tokens,
      searchCost: cost.search,
      totalCost: cost.total,
      durationMs: result.durationMs,
    },
    select: { id: true },
  });

  // Keep the month's running total current so the budget check in Part 5 reads
  // a fresh number instead of aggregating the whole usage table on every call.
  if (cost.total > 0) {
    await prisma.budget.updateMany({
      where: { companyId: context.companyId, month: currentMonth() },
      data: { spentAmount: { increment: cost.total } },
    });
  }

  return usage.id;
}
