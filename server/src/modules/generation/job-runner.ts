import { childLogger } from '../../core/logger.js';
import { env } from '../../config/env.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson, asJsonArray, asJsonObject } from '../../db/json.js';
import { driverFor, discoveryIsSimulated } from './drivers/registry.js';
import { mergeByCanonicalKey } from './pipeline/canonical.js';
import { assess, type FitRule } from './pipeline/assess.js';
import { isDecisionMaker } from './pipeline/decision-maker.js';
import { recordExternalUsage } from '../../ai/run.js';
import { loadDiscoveryMemory } from './discovery-memory.js';
import {
  applyRulesToCandidate,
  applyRulesToQuery,
  resolveActiveRules,
  type ActiveRule,
} from '../learning/rules.service.js';
import { computeScore } from './pipeline/scoring.js';
import type { DiscoveredCandidate, DiscoveryQuery } from './drivers/types.js';
import type { GenerationStage, QualityMode } from '../../generated/prisma/enums.js';

/**
 * The generation job runner (BRD 7.8, FR-GN-01..06).
 *
 * Runs in-process with bounded concurrency. That is the right size for the MVP
 * — internal use, one node, jobs measured in minutes — and the boundary is kept
 * narrow (`start`, `cancel`, plus job rows in the database) so moving to a
 * durable queue later is a change of scheduler, not a rewrite. What that does
 * *not* survive is a process restart mid-job, which is why `recoverOrphanedJobs`
 * exists and why partial results are written continuously rather than at the end.
 *
 * Progress is written to the job row as it happens, so `GET /jobs/:id` reports
 * X/Y ready and the current stage without the runner having to push anything.
 */

const log = childLogger('generation');

/** How many candidates are enriched, verified and scored at once per job. */
const CONCURRENCY: Record<QualityMode, number> = {
  HIGH_QUALITY: 3,
  BALANCED: 5,
  MORE_LEADS: 8,
};

/**
 * How many candidates to discover per requested lead.
 *
 * Discovery over-fetches because merging duplicates (BR-13) and dropping
 * unusable results both shrink the set, and returning fewer leads than asked
 * for is a worse outcome than a little extra search cost.
 *
 * Raised from 1.4 after staged live testing (see scripts/TEST-FINDINGS.md)
 * measured a 5%-60% survival rate from proposed candidate to verified lead
 * across small/medium/national-scale runs against real targeting - 1.4 was
 * not close to enough headroom and left most jobs short of what was asked
 * for. 2.5 is a working estimate from a small number of live samples, not a
 * measured constant; revisit once real campaign volume exists.
 */
const OVERFETCH = 2.5;

/** Jobs currently running in this process, so cancellation can reach them. */
const running = new Map<string, { cancelled: boolean }>();

export interface StartJobOptions {
  jobId: string;
  companyId: string;
  campaignId: string;
}

/** Runs up to `limit` tasks at a time, preserving nothing but completion. */
async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let cursor = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]!, index);
    }
  });

  await Promise.all(runners);
}

/**
 * Executes a generation job.
 *
 * Deliberately not awaited by the HTTP handler: FR-GN-04 requires completed
 * leads to appear while the rest are still running, so the request that starts
 * a job returns as soon as the job row exists.
 */
export async function runJob(options: StartJobOptions): Promise<void> {
  const { jobId, companyId, campaignId } = options;
  const prisma = getPrisma();
  const token = { cancelled: false };
  running.set(jobId, token);

  const jobLog = log.child({ jobId, campaignId });
  const startedAt = Date.now();

  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: {
        id: true,
        qualityMode: true,
        requestedLeads: true,
        targetFilters: true,
        goal: true,
        serviceId: true,
        service: { select: { name: true, problemSolved: true } },
        sources: {
          where: { enabled: true },
          select: { connector: { select: { id: true, provider: true, config: true, status: true } } },
        },
      },
    });

    if (!campaign) throw new Error('Campaign disappeared while its job was starting');

    const job = await prisma.generationJob.findUnique({
      where: { id: jobId },
      select: { requestedLeads: true, completedLeads: true },
    });

    const brain = await prisma.companyBrain.findUnique({
      where: { companyId },
      select: { inScopeRules: true, outScopeRules: true, profileJson: true, icpJson: true },
    });

    const remaining = (job?.requestedLeads ?? campaign.requestedLeads) - (job?.completedLeads ?? 0);
    if (remaining <= 0) {
      await finish(jobId, 'COMPLETED');
      return;
    }

    await prisma.generationJob.update({
      where: { id: jobId },
      data: { status: 'RUNNING', stage: 'DISCOVERY', startedAt: new Date() },
    });

    // --- Discovery (FR-DD-01..06) -----------------------------------------

    const filters = asJsonObject(campaign.targetFilters);
    const structured = asJsonObject(asJsonObject(brain?.profileJson).structured);

    // FR-CB-02 — the roles the tenant says decide a purchase. Used when a
    // connector hands over a contact without judging whether it is one.
    const buyerRoles = asStringList(asJsonObject(asJsonObject(brain?.icpJson).raw).buyerRoles);

    // BRD 7.16 - "why this lead" is written for the tenant's sellers, in their
    // language, not in the language the code happens to be written in.
    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { language: true } });
    const explanationLanguage = company?.language === 'AR' ? 'AR' : 'EN';
    const searchContext = asJsonObject(structured.searchContext);

    // BR-11 / FR-DD-01 — only ACCEPTED insights reach this point, and they are
    // resolved now rather than stored on the campaign, so a rule accepted after
    // a campaign was created still applies to its next run and a rule revoked
    // stops applying immediately.
    const activeRules: ActiveRule[] = await resolveActiveRules(companyId, campaign.serviceId);
    const tuned = applyRulesToQuery(
      { keywords: asStringList(filters.keywords), excludeKeywords: asStringList(filters.excludeKeywords) },
      activeRules,
    );

    if (activeRules.length > 0) {
      jobLog.info(
        { rules: activeRules.length, appliedToSearch: tuned.appliedRuleIds.length },
        'Applying accepted learning rules to this run',
      );
    }

    const query: DiscoveryQuery = {
      industries: asStringList(filters.industries),
      locations: asStringList(filters.locations),
      companySizes: asStringList(filters.companySizes),
      keywords: tuned.keywords,
      excludeKeywords: tuned.excludeKeywords,
      serviceName: campaign.service.name,
      serviceProblem: campaign.service.problemSolved,
      // FR-DD-01 — the brain contributes to the search strategy.
      brainTerms: asStringList(searchContext.primaryTerms),
      goal: campaign.goal,
      // Each run learns from the last: what was found, what was fake, and
      // what the sellers thought of it.
      memory: await loadDiscoveryMemory(companyId, campaignId),
      limit: 0,
    };

    const activeSources = campaign.sources.filter(source => source.connector.status === 'ACTIVE');

    // Each source's share of the target, divided among the sources that will
    // actually run. Dividing by every source on the campaign - disabled ones
    // included - left a campaign with one live source out of five asking it for
    // a fifth of what it needed.
    query.limit = Math.ceil((remaining * OVERFETCH) / Math.max(1, activeSources.length));

    if (activeSources.length === 0) {
      await fail(jobId, 'No active source connectors are attached to this campaign');
      return;
    }

    const discovered: Array<DiscoveredCandidate & { connectorId: string }> = [];
    let searchCalls = 0;
    let simulated = false;
    let successfulSources = 0;
    const sourceErrors: string[] = [];

    // Self-correcting: a run that comes up short widens its own search once
    // rather than waiting for someone to edit the campaign. Only the search
    // widens - the goal's categories plus the industries, and no size
    // preference - never the place: an Alexandria campaign stays in Alexandria.
    let widened = false;
    for (let pass = 1; pass <= 2; pass += 1) {
      if (pass === 2) {
        const found = mergeByCanonicalKey(discovered).length;
        if (found >= remaining || token.cancelled || !env.DISCOVERY_AUTO_WIDEN || successfulSources === 0) break;

        widened = true;
        query.widen = true;
        query.memory = {
          ...(query.memory ?? { known: [], rejected: [], good: [], wrongFit: [] }),
          known: [...(query.memory?.known ?? []), ...discovered.map(candidate => candidate.companyName)],
        };
        query.limit = Math.ceil(((remaining - found) * OVERFETCH) / Math.max(1, activeSources.length));
        jobLog.info({ found, remaining }, 'Came up short; widening the search once');
      }

      for (const source of activeSources) {
        if (token.cancelled) break;

        const { connector } = source;
        const run = await prisma.sourceRun.create({
          data: {
            jobId,
            connectorId: connector.id,
            stage: 'DISCOVERY',
            requestPayload: asJson({ provider: connector.provider }),
          },
          select: { id: true },
        });

        const runStartedAt = Date.now();

        try {
          const driver = driverFor(connector.provider);
          simulated = simulated || driver.simulated;

          const result = await driver.discover(query, asJsonObject(connector.config));
          successfulSources += 1;
          searchCalls += result.searchCalls;

          // BR-15 - discovery is the most expensive stage of a job, and a driver
          // that calls a model itself bypasses runAi. Record it the same way, or
          // the budget cap never sees it.
          if (result.usage || result.searchCalls > 0) {
            await recordExternalUsage(
              { companyId, campaignId, jobId },
              {
                operation: 'DISCOVERY',
                provider: result.usage?.provider ?? connector.provider.toLowerCase(),
                model: result.usage?.model ?? 'search',
                inputTokens: result.usage?.inputTokens ?? 0,
                outputTokens: result.usage?.outputTokens ?? 0,
                searchCalls: result.searchCalls,
                durationMs: result.usage?.durationMs ?? Date.now() - runStartedAt,
              },
            );
          }
          discovered.push(...result.candidates.map(candidate => ({ ...candidate, connectorId: connector.id })));

          await prisma.sourceRun.update({
            where: { id: run.id },
            data: {
              status: 'SUCCEEDED',
              resultCount: result.candidates.length,
              requestPayload: asJson(result.requestPayload),
              completedAt: new Date(),
              durationMs: Date.now() - runStartedAt,
            },
          });
        } catch (error) {
          // FR-DD-06 and BRD 10: a failed source is recorded and the run
          // continues with what is left. It is never papered over with invented
          // results, and it never kills the whole job.
          const message = error instanceof Error ? error.message : String(error);
          sourceErrors.push(`${connector.provider}: ${message}`);
          jobLog.warn({ connectorId: connector.id, err: error }, 'Source failed; continuing with the others');

          await Promise.all([
            prisma.sourceRun.update({
              where: { id: run.id },
              data: { status: 'FAILED', errorMessage: message, completedAt: new Date(), durationMs: Date.now() - runStartedAt },
            }),
            prisma.sourceConnector.update({
              where: { id: connector.id },
              data: { lastErrorAt: new Date(), lastErrorMessage: message.slice(0, 1000) },
            }),
          ]);
        }
      }
    }

    // BR-13 / FR-DD-05 — duplicates inside one job become a single candidate
    // with the union of what each source knew.
    if (token.cancelled) {
      await finish(jobId, 'PARTIAL', 'Cancelled while running');
      return;
    }

    if (successfulSources === 0) {
      // The job's own message carries the reason. Before, it said only that
      // every source failed, and the cause sat in the source-run log where the
      // person looking at the failed job had to go and find it.
      await fail(
        jobId,
        `Every configured discovery source failed. ${sourceErrors.join(' | ') || 'Check source errors, credentials and quota.'}`.slice(0, 2000),
      );
      return;
    }

    // Sources take turns. Concatenated, the first source's results filled
    // every slot: a live job's ten leads were Qwen's large companies first,
    // with the map's local businesses cut off after them.
    const merged = mergeByCanonicalKey(interleaveBySource(discovered)).slice(0, remaining);

    await prisma.generationJob.update({
      where: { id: jobId },
      data: {
        stage: 'ENRICHMENT',
        discoveredLeads: merged.length,
        isSimulated: simulated,
        stageProgress: asJson({ discovered: merged.length, searchCalls, sources: activeSources.length, widened }),
      },
    });

    if (merged.length === 0) {
      // BRD 10: returning nothing is a legitimate outcome, reported honestly.
      await finish(jobId, 'COMPLETED', 'No candidates matched this targeting');
      return;
    }

    // --- Enrichment, verification and scoring -----------------------------

    const context = {
      inScopeRules: asJsonArray(brain?.inScopeRules) as FitRule[],
      outScopeRules: asJsonArray(brain?.outScopeRules) as FitRule[],
      target: {
        industries: query.industries,
        locations: query.locations,
        companySizes: query.companySizes,
      },
    };

    let completed = 0;
    let qualified = 0;
    let failed = 0;
    let excluded = 0;
    let firstReadyAt: Date | null = null;

    await mapWithConcurrency(merged, CONCURRENCY[campaign.qualityMode], async candidate => {
      if (token.cancelled) return;

      try {
        const outcome = await persistLead({
          companyId,
          campaignId,
          jobId,
          candidate,
          context,
          activeRules,
          buyerRoles,
          explanationLanguage,
          simulated: simulated || candidate.companyName.startsWith('[SIMULATED]'),
        });

        // A rule may exclude a candidate outright; it produced no lead.
        if (outcome.excluded) {
          excluded += 1;
          return;
        }

        completed += 1;
        if (outcome.qualified) qualified += 1;
        const isFirst = completed === 1;
        firstReadyAt ??= new Date();

        // Written per lead, not per batch: FR-GN-04 requires finished leads to
        // be visible while the rest are still running.
        //
        // Incremented rather than assigned. Workers run concurrently, so an
        // absolute write races: the worker that counted 2 can be overtaken by
        // the one that counted 1, leaving the job permanently believing it
        // finished less than it did — and Retry Remaining then reruns work that
        // is already done. The database does the addition instead.
        await prisma.generationJob.update({
          where: { id: jobId },
          data: {
            completedLeads: { increment: 1 },
            ...(outcome.qualified ? { qualifiedLeads: { increment: 1 } } : {}),
            ...(isFirst && firstReadyAt ? { firstLeadReadyAt: firstReadyAt } : {}),
          },
        });
      } catch (error) {
        failed += 1;
        jobLog.error({ err: error, company: candidate.companyName }, 'Failed to process a candidate');
        await prisma.generationJob.update({ where: { id: jobId }, data: { failedLeads: { increment: 1 } } });
      }
    });

    if (token.cancelled) {
      // FR-GN-06 / AC-16 — completed leads survive; the rest can be retried.
      await finish(jobId, 'PARTIAL', 'Cancelled while running');
      return;
    }

    await prisma.generationJob.update({ where: { id: jobId }, data: { stage: 'FINALIZING' } });

    const status = completed >= remaining ? 'COMPLETED' : 'PARTIAL';
    await finish(
      jobId,
      status,
      status === 'PARTIAL' ? shortfallReason(completed, remaining, merged.length, excluded) : null,
    );

    jobLog.info(
      { completed, qualified, failed, excluded, durationMs: Date.now() - startedAt, simulated },
      'Generation job finished',
    );
  } catch (error) {
    jobLog.error({ err: error }, 'Generation job failed');
    await fail(jobId, error instanceof Error ? error.message : String(error));
  } finally {
    running.delete(jobId);
  }
}

const asStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/**
 * Writes one finished lead.
 *
 * The canonical `leads` row is upserted per tenant so the same business found
 * in a later campaign reuses its identity and history (BR-03, AC-08), while the
 * `campaign_leads` row carries the score and status for *this* campaign.
 */
async function persistLead(input: {
  companyId: string;
  campaignId: string;
  jobId: string;
  candidate: DiscoveredCandidate & { canonicalKey: string; sourceCount: number };
  context: Parameters<typeof assess>[1];
  activeRules: ActiveRule[];
  /** FR-CB-02 — roles the tenant treats as decision makers. */
  buyerRoles: string[];
  /** The language the lead's explanation is written in. */
  explanationLanguage: 'AR' | 'EN';
  simulated: boolean;
}): Promise<{ qualified: boolean; excluded: boolean }> {
  const prisma = getPrisma();
  const { candidate } = input;

  const assessment = assess(candidate, input.context);

  // BRD 7.13 — accepted rules shape this run's scoring. They are applied here,
  // as the score is first computed, and never retroactively: a score already
  // recorded stays as the AI predicted it, which is the whole basis for
  // measuring accuracy later.
  const adjustment = applyRulesToCandidate(candidate, input.activeRules);

  if (adjustment.excluded) {
    return { qualified: false, excluded: true };
  }

  if (adjustment.delta !== 0) {
    assessment.scoreInput.customerFit = {
      ...assessment.scoreInput.customerFit,
      value: Math.min(1, Math.max(0, assessment.scoreInput.customerFit.value + adjustment.delta)),
    };
  }

  const score = computeScore(assessment.scoreInput, input.explanationLanguage);

  const lead = await prisma.lead.upsert({
    where: { companyId_canonicalKey: { companyId: input.companyId, canonicalKey: candidate.canonicalKey } },
    // A later sighting may know something the first did not; it never erases
    // what was already recorded.
    update: {
      website: candidate.website ?? undefined,
      industry: candidate.industry ?? undefined,
      location: candidate.location ?? undefined,
      size: candidate.size ?? undefined,
      description: candidate.description ?? undefined,
    },
    create: {
      companyId: input.companyId,
      companyName: candidate.companyName,
      website: candidate.website ?? null,
      industry: candidate.industry ?? null,
      location: candidate.location ?? null,
      size: candidate.size ?? null,
      description: candidate.description ?? null,
      canonicalKey: candidate.canonicalKey,
    },
    select: { id: true },
  });

  const campaignLead = await prisma.campaignLead.upsert({
    where: { campaignId_leadId: { campaignId: input.campaignId, leadId: lead.id } },
    update: {
      generationJobId: input.jobId,
      score: score.score,
      qualificationStatus: score.qualificationStatus,
      verificationStatus: score.verificationStatus,
      potentialNeed: assessment.potentialNeed,
      scoreComponents: asJson({ factors: score.factors, blocked: score.qualificationBlockedReason }),
      whyThisLead: score.whyThisLead,
      strongSignals: asJson(score.strongSignals),
      weakSignals: asJson([...score.weakSignals, ...adjustment.reasons]),
      appliedRuleIds: asJson(adjustment.appliedRuleIds),
      pipelineStage: 'DONE',
      isSimulated: input.simulated,
      completedAt: new Date(),
    },
    create: {
      campaignId: input.campaignId,
      leadId: lead.id,
      generationJobId: input.jobId,
      score: score.score,
      qualificationStatus: score.qualificationStatus,
      verificationStatus: score.verificationStatus,
      currentSalesState: 'READY_TO_CONTACT',
      potentialNeed: assessment.potentialNeed,
      scoreComponents: asJson({ factors: score.factors, blocked: score.qualificationBlockedReason }),
      whyThisLead: score.whyThisLead,
      strongSignals: asJson(score.strongSignals),
      weakSignals: asJson([...score.weakSignals, ...adjustment.reasons]),
      appliedRuleIds: asJson(adjustment.appliedRuleIds),
      pipelineStage: 'DONE',
      isSimulated: input.simulated,
      completedAt: new Date(),
    },
    select: { id: true },
  });

  // Evidence is replaced rather than appended so a re-run does not duplicate it.
  await prisma.leadEvidence.deleteMany({ where: { campaignLeadId: campaignLead.id } });

  if (assessment.sourcedEvidence.length > 0) {
    await prisma.leadEvidence.createMany({
      data: assessment.sourcedEvidence.map(item => ({
        campaignLeadId: campaignLead.id,
        claim: item.claim,
        sourceUrl: item.sourceUrl ?? null,
        sourceName: item.sourceName ?? null,
        evidenceDate: item.evidenceDate ?? null,
        confidence: item.confidence,
      })),
    });
  }

  // Contacts live on the canonical lead so they carry across campaigns.
  for (const contact of candidate.contacts ?? []) {
    const existing = await prisma.leadContact.findFirst({
      where: {
        leadId: lead.id,
        OR: [
          contact.email ? { businessEmail: contact.email } : { id: '' },
          contact.phone ? { businessPhone: contact.phone } : { id: '' },
        ],
      },
      select: { id: true },
    });

    if (existing) continue;

    await prisma.leadContact.create({
      data: {
        leadId: lead.id,
        name: contact.name ?? null,
        role: contact.role ?? null,
        businessEmail: contact.email ?? null,
        businessPhone: contact.phone ?? null,
        profileUrl: contact.profileUrl ?? null,
        isDecisionMaker: isDecisionMaker(contact, input.buyerRoles),
        verifiedStatus: 'UNVERIFIED',
      },
    });
  }

  await prisma.leadHistory.create({
    data: {
      campaignLeadId: campaignLead.id,
      eventType: 'GENERATED',
      eventData: asJson({
        score: score.score,
        qualificationStatus: score.qualificationStatus,
        verificationStatus: score.verificationStatus,
        sourceCount: candidate.sourceCount,
        simulated: input.simulated,
      }),
    },
  });

  return { qualified: score.qualificationStatus === 'QUALIFIED', excluded: false };
}

/**
 * Why a job produced fewer leads than asked - the actual reason.
 *
 * It used to say "the quality threshold limited the volume" every time. A live
 * job that produced 3 of 10 had not dropped a single lead for quality: the
 * sources had only found 3. Telling someone to lower a quality bar that was
 * never the problem sends them the wrong way.
 */
export function shortfallReason(completed: number, requested: number, discovered: number, excluded: number): string {
  const head = `Produced ${completed} of ${requested} requested leads`;
  if (discovered < requested) {
    return `${head}: the sources found only ${discovered} usable ${discovered === 1 ? 'company' : 'companies'}. Broaden the campaign - a clearer goal, more industries, or a named city.`;
  }
  if (excluded > 0) return `${head}: ${excluded} found ${excluded === 1 ? 'company was' : 'companies were'} excluded by accepted learning rules.`;
  return `${head}; the quality threshold limited the volume.`;
}

/** Round-robin across sources, keeping each source's own order. */
export function interleaveBySource<T extends { connectorId: string }>(candidates: T[]): T[] {
  const queues = new Map<string, T[]>();
  for (const candidate of candidates) {
    const queue = queues.get(candidate.connectorId) ?? [];
    queue.push(candidate);
    queues.set(candidate.connectorId, queue);
  }

  const out: T[] = [];
  const lanes = [...queues.values()];
  for (let index = 0; out.length < candidates.length; index += 1) {
    for (const lane of lanes) {
      const next = lane[index];
      if (next) out.push(next);
    }
  }
  return out;
}

async function finish(jobId: string, status: 'COMPLETED' | 'PARTIAL', note?: string | null): Promise<void> {
  const prisma = getPrisma();

  const job = await prisma.generationJob.update({
    where: { id: jobId },
    data: {
      status,
      stage: 'DONE',
      completedAt: new Date(),
      ...(note ? { errorMessage: note } : {}),
    },
    select: { campaignId: true },
  });

  await prisma.campaign.update({
    where: { id: job.campaignId },
    data: { status: status === 'COMPLETED' ? 'COMPLETED' : 'PARTIAL' },
  });
}

async function fail(jobId: string, message: string): Promise<void> {
  const prisma = getPrisma();

  const job = await prisma.generationJob.update({
    where: { id: jobId },
    data: { status: 'FAILED', stage: 'DONE', errorMessage: message, completedAt: new Date() },
    select: { campaignId: true, completedLeads: true },
  });

  await prisma.campaign.update({
    where: { id: job.campaignId },
    // Leads already produced are not lost just because the job ended badly.
    data: { status: job.completedLeads > 0 ? 'PARTIAL' : 'FAILED' },
  });
}

/** Asks a running job to stop. It finishes the lead in flight, then reports PARTIAL. */
export function cancelJob(jobId: string): boolean {
  const token = running.get(jobId);
  if (!token) return false;

  token.cancelled = true;
  return true;
}

export const isJobRunning = (jobId: string): boolean => running.has(jobId);

/**
 * Marks jobs that were RUNNING when the process died.
 *
 * Without this they would sit at RUNNING forever and their campaigns could
 * never be retried. Their completed leads are already durable, so they become
 * PARTIAL — exactly the state Retry Remaining is designed for (AC-16).
 */
export async function recoverOrphanedJobs(): Promise<number> {
  const prisma = getPrisma();

  const orphaned = await prisma.generationJob.findMany({
    where: { status: { in: ['QUEUED', 'RUNNING'] } },
    select: { id: true, campaignId: true, completedLeads: true },
  });

  const stale = orphaned.filter(job => !running.has(job.id));
  if (stale.length === 0) return 0;

  await prisma.$transaction([
    prisma.generationJob.updateMany({
      where: { id: { in: stale.map(job => job.id) } },
      data: {
        status: 'PARTIAL',
        stage: 'DONE',
        completedAt: new Date(),
        errorMessage: 'Interrupted by a server restart. Completed leads were kept; retry the remainder.',
      },
    }),
    prisma.campaign.updateMany({
      where: { id: { in: stale.map(job => job.campaignId) }, status: 'GENERATING' },
      data: { status: 'PARTIAL' },
    }),
  ]);

  log.warn({ count: stale.length }, 'Recovered generation jobs interrupted by a restart');
  return stale.length;
}

/** Concurrency actually in use, for the job status response. */
export const concurrencyFor = (mode: QualityMode): number => CONCURRENCY[mode];

export const stageOrder: GenerationStage[] = [
  'QUEUED',
  'DISCOVERY',
  'ENRICHMENT',
  'VERIFICATION',
  'SCORING',
  'FINALIZING',
  'DONE',
];

