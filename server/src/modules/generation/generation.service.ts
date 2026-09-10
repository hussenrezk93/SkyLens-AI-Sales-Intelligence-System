import { conflict, notFound, unprocessable } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { getPrisma } from '../../db/prisma.js';
import { assertBudgetAllows } from '../budget/budget.service.js';
import { estimateJob } from '../budget/estimation.js';
import { cancelJob, concurrencyFor, isJobRunning, runJob, stageOrder } from './job-runner.js';
import { discoveryIsSimulated } from './drivers/registry.js';
import type { QualityMode } from '../../generated/prisma/enums.js';

/**
 * Starting, watching and retrying generation jobs
 * (BRD 7.8; AC-04 — an async job with visible stages, X/Y ready counts and
 * leads appearing before the job finishes; AC-16 — recovery after a stop).
 *
 * BR-12 and FR-CA-05: generation begins only when a user presses Generate
 * Leads. Nothing in this module runs on a schedule.
 */

const log = childLogger('generation-service');

const jobSelect = {
  id: true,
  campaignId: true,
  status: true,
  stage: true,
  qualityMode: true,
  requestedLeads: true,
  completedLeads: true,
  discoveredLeads: true,
  failedLeads: true,
  qualifiedLeads: true,
  stageProgress: true,
  estimatedCost: true,
  actualCost: true,
  estimatedSeconds: true,
  firstLeadReadyAt: true,
  startedAt: true,
  completedAt: true,
  cancelledAt: true,
  errorMessage: true,
  attempt: true,
  isSimulated: true,
  createdAt: true,
} as const;

async function loadOwnedCampaign(companyId: string, campaignId: string) {
  const campaign = await getPrisma().campaign.findUnique({
    where: { id: campaignId },
    select: {
      id: true,
      companyId: true,
      status: true,
      qualityMode: true,
      requestedLeads: true,
      archivedAt: true,
      service: { select: { isActive: true } },
      _count: { select: { campaignLeads: true, sources: true } },
    },
  });

  if (!campaign || campaign.companyId !== companyId) {
    throw notFound('Campaign not found', { messageAr: 'الحملة غير موجودة' });
  }

  return campaign;
}

/**
 * FR-GN-03 — remaining time, when it can be computed.
 *
 * Derived from this job's own measured pace once a lead has finished, because
 * an estimate made before the run started tells you nothing about how the
 * sources are actually responding today. Before that, there is no honest
 * number and the field stays null rather than guessing.
 */
function estimateRemainingSeconds(job: {
  status: string;
  completedLeads: number;
  requestedLeads: number;
  startedAt: Date | null;
}): number | null {
  if (job.status !== 'RUNNING' || !job.startedAt || job.completedLeads === 0) return null;

  const elapsed = (Date.now() - job.startedAt.getTime()) / 1000;
  const perLead = elapsed / job.completedLeads;
  const remaining = Math.max(0, job.requestedLeads - job.completedLeads);

  return Math.round(perLead * remaining);
}

function presentJob(job: {
  id: string;
  campaignId: string;
  status: string;
  stage: string;
  qualityMode: QualityMode;
  requestedLeads: number;
  completedLeads: number;
  discoveredLeads: number;
  failedLeads: number;
  qualifiedLeads: number;
  stageProgress: unknown;
  estimatedCost: unknown;
  actualCost: unknown;
  estimatedSeconds: number | null;
  firstLeadReadyAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  errorMessage: string | null;
  attempt: number;
  isSimulated: boolean;
  createdAt: Date;
}) {
  const remainingSeconds = estimateRemainingSeconds(job);

  return {
    id: job.id,
    campaignId: job.campaignId,
    status: job.status,
    stage: job.stage,
    stageOrder,
    qualityMode: job.qualityMode,
    /** FR-GN-03 — the X/Y Leads Ready indicator. */
    progress: {
      ready: job.completedLeads,
      total: job.requestedLeads,
      discovered: job.discoveredLeads,
      qualified: job.qualifiedLeads,
      failed: job.failedLeads,
      percent: job.requestedLeads > 0 ? Math.round((job.completedLeads / job.requestedLeads) * 100) : 0,
    },
    stageProgress: job.stageProgress,
    concurrency: concurrencyFor(job.qualityMode),
    estimatedCost: job.estimatedCost === null ? null : Number(job.estimatedCost),
    actualCost: Number(job.actualCost),
    estimatedSeconds: job.estimatedSeconds,
    /** Null until the job's own pace can be measured — never a guess. */
    estimatedSecondsRemaining: remainingSeconds,
    firstLeadReadyAt: job.firstLeadReadyAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    cancelledAt: job.cancelledAt,
    errorMessage: job.errorMessage,
    attempt: job.attempt,
    /** BR-05 — true when this run produced clearly-labelled simulated leads. */
    simulated: job.isSimulated,
    isRunning: isJobRunning(job.id),
    canRetryRemaining: job.status === 'PARTIAL' && job.completedLeads < job.requestedLeads,
    createdAt: job.createdAt,
  };
}

/**
 * BR-12 — the Generate Leads press.
 *
 * Checks the budget before anything is spent (BR-15), creates the job row, then
 * returns immediately. The work runs detached so completed leads can appear
 * while the rest are still being processed (FR-GN-04).
 */
export async function startGeneration(
  companyId: string,
  campaignId: string,
  options: { idempotencyKey?: string | undefined } = {},
) {
  const prisma = getPrisma();
  const campaign = await loadOwnedCampaign(companyId, campaignId);

  if (campaign.archivedAt) {
    throw conflict('This campaign is archived', { messageAr: 'هذه الحملة مؤرشفة' });
  }

  if (!campaign.service.isActive) {
    throw unprocessable('The campaign\'s service has been retired', { messageAr: 'خدمة الحملة موقوفة' });
  }

  if (campaign._count.sources === 0) {
    throw unprocessable('Attach at least one source connector before generating', {
      messageAr: 'أضف مصدر بحث واحدًا على الأقل قبل التوليد',
    });
  }

  const active = await prisma.generationJob.findFirst({
    where: { campaignId, status: { in: ['QUEUED', 'RUNNING'] } },
    select: { id: true },
  });

  if (active) {
    throw conflict('A generation job is already running for this campaign', {
      messageAr: 'يوجد عملية توليد جارية بالفعل لهذه الحملة',
      details: { jobId: active.id },
    });
  }

  // A resubmitted Generate press returns the original job instead of starting a
  // second one and charging for it twice.
  if (options.idempotencyKey) {
    const existing = await prisma.generationJob.findUnique({
      where: { idempotencyKey: options.idempotencyKey },
      select: jobSelect,
    });
    if (existing) return presentJob(existing);
  }

  const estimate = await estimateJob(companyId, campaign.qualityMode, campaign.requestedLeads);

  // BR-15 — refused before a single call reaches the provider.
  await assertBudgetAllows(companyId, estimate.estimatedCost);

  const job = await prisma.generationJob.create({
    data: {
      companyId,
      campaignId,
      qualityMode: campaign.qualityMode,
      requestedLeads: campaign.requestedLeads,
      estimatedCost: estimate.estimatedCost,
      estimatedSeconds: estimate.estimatedSeconds,
      idempotencyKey: options.idempotencyKey ?? null,
      isSimulated: discoveryIsSimulated(),
    },
    select: jobSelect,
  });

  await prisma.campaign.update({ where: { id: campaignId }, data: { status: 'GENERATING' } });

  // Detached on purpose (FR-GN-04). A rejection here cannot reach the HTTP
  // response, so runJob owns its own error handling and the catch is a
  // last-resort guard against an unhandled rejection taking the process down.
  void runJob({ jobId: job.id, companyId, campaignId }).catch(error => {
    log.error({ err: error, jobId: job.id }, 'Generation job rejected outside its own handler');
  });

  log.info({ companyId, campaignId, jobId: job.id }, 'Generation started');
  return presentJob(job);
}

/**
 * FR-GN-06 / AC-16 — Retry Remaining.
 *
 * Continues the same job rather than starting a fresh one, so leads that
 * already completed are not generated or paid for twice.
 */
export async function retryRemaining(companyId: string, jobId: string) {
  const prisma = getPrisma();

  const job = await prisma.generationJob.findUnique({
    where: { id: jobId },
    select: { ...jobSelect, companyId: true },
  });

  if (!job || job.companyId !== companyId) {
    throw notFound('Generation job not found', { messageAr: 'عملية التوليد غير موجودة' });
  }

  if (job.status === 'RUNNING' || job.status === 'QUEUED') {
    throw conflict('This job is still running', { messageAr: 'العملية لا تزال جارية' });
  }

  const remaining = job.requestedLeads - job.completedLeads;
  if (remaining <= 0) {
    throw conflict('This job already produced every requested lead', {
      messageAr: 'اكتملت هذه العملية بالفعل',
    });
  }

  const estimate = await estimateJob(companyId, job.qualityMode, remaining);
  await assertBudgetAllows(companyId, estimate.estimatedCost);

  const resumed = await prisma.generationJob.update({
    where: { id: jobId },
    data: {
      status: 'QUEUED',
      stage: 'QUEUED',
      attempt: { increment: 1 },
      errorMessage: null,
      completedAt: null,
      cancelledAt: null,
    },
    select: jobSelect,
  });

  await prisma.campaign.update({ where: { id: job.campaignId }, data: { status: 'GENERATING' } });

  void runJob({ jobId, companyId, campaignId: job.campaignId }).catch(error => {
    log.error({ err: error, jobId }, 'Retry rejected outside its own handler');
  });

  log.info({ companyId, jobId, remaining, attempt: resumed.attempt }, 'Retrying the remainder of a job');
  return presentJob(resumed);
}

export async function getJob(companyId: string, jobId: string) {
  const job = await getPrisma().generationJob.findUnique({
    where: { id: jobId },
    select: { ...jobSelect, companyId: true },
  });

  if (!job || job.companyId !== companyId) {
    throw notFound('Generation job not found', { messageAr: 'عملية التوليد غير موجودة' });
  }

  return presentJob(job);
}

export async function listJobs(companyId: string, campaignId: string) {
  await loadOwnedCampaign(companyId, campaignId);

  const jobs = await getPrisma().generationJob.findMany({
    where: { campaignId },
    select: jobSelect,
    orderBy: { createdAt: 'desc' },
    take: 20,
  });

  return jobs.map(presentJob);
}

/** Stops a running job. Completed leads are kept (AC-16). */
export async function stopJob(companyId: string, jobId: string) {
  const prisma = getPrisma();

  const job = await prisma.generationJob.findUnique({
    where: { id: jobId },
    select: { id: true, companyId: true, status: true },
  });

  if (!job || job.companyId !== companyId) {
    throw notFound('Generation job not found', { messageAr: 'عملية التوليد غير موجودة' });
  }

  if (job.status !== 'RUNNING' && job.status !== 'QUEUED') {
    throw conflict('This job is not running', { messageAr: 'هذه العملية غير جارية' });
  }

  const signalled = cancelJob(jobId);
  await prisma.generationJob.update({ where: { id: jobId }, data: { cancelledAt: new Date() } });

  // A job with no in-process token belongs to a previous process life; it is
  // marked PARTIAL directly rather than waiting for a runner that is gone.
  if (!signalled) {
    await prisma.generationJob.update({
      where: { id: jobId },
      data: {
        status: 'PARTIAL',
        stage: 'DONE',
        completedAt: new Date(),
        errorMessage: 'Cancelled; this job was not running in the current process.',
      },
    });
  }

  return getJob(companyId, jobId);
}

/** Source runs for one job — the auditable trail BRD 17 requires. */
export async function getSourceRuns(companyId: string, jobId: string) {
  await getJob(companyId, jobId);

  return getPrisma().sourceRun.findMany({
    where: { jobId },
    select: {
      id: true,
      status: true,
      stage: true,
      resultCount: true,
      errorMessage: true,
      startedAt: true,
      completedAt: true,
      durationMs: true,
      requestPayload: true,
      connector: { select: { id: true, name: true, provider: true } },
    },
    orderBy: { startedAt: 'asc' },
  });
}
