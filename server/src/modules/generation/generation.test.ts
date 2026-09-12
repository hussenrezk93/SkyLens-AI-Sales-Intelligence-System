import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { disconnectDatabase, getPrisma } from '../../db/prisma.js';
import { hashPassword } from '../../core/password.js';
import { startTestServer, type TestClient } from '../../testing/http-client.js';
import { canonicalKey, mergeByCanonicalKey, normaliseName } from './pipeline/canonical.js';
import { QUALIFIED_THRESHOLD, SCORE_WEIGHTS, computeScore } from './pipeline/scoring.js';

/**
 * Lead generation
 * (BRD 7.8; FR-GN-01..06, FR-DD-04..06, FR-VF-06, BR-13; AC-04, AC-06, AC-07, AC-16).
 *
 * Runs against the simulation driver, so the whole pipeline is exercised
 * end to end without source credentials — and the tests assert that everything
 * it produces is labelled as simulated.
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;
const PASSWORD = 'generation-suite-passphrase';

interface Fixture {
  companyId: string;
  serviceId: string;
  fastConnectorId: string;
  slowConnectorId: string;
  suffix: string;
}

let client: TestClient;
let fixture: Fixture;
let adminToken: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function seedFixture(): Promise<Fixture> {
  const prisma = getPrisma();
  const suffix = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const passwordHash = await hashPassword(PASSWORD);

  const company = await prisma.company.create({ data: { name: `Gen Co ${suffix}`, language: 'EN' } });

  await prisma.user.create({
    data: { companyId: company.id, name: 'Gen Admin', email: `gen-admin.${suffix}@gen.test`, passwordHash, role: 'ADMIN' },
  });

  await prisma.companyBrain.create({
    data: {
      companyId: company.id,
      profileJson: { raw: { name: 'Gen Co' }, structured: null, structuredAt: null },
      icpJson: { raw: { industries: ['Manufacturing'] }, structured: null, structuredAt: null },
      inScopeRules: [{ dimension: 'industry', operator: 'in', values: ['Manufacturing'], weight: 1 }],
      outScopeRules: [{ dimension: 'industry', operator: 'in', values: ['Government'], weight: 1 }],
      salesKnowledge: {},
    },
  });

  const service = await prisma.service.create({
    data: { companyId: company.id, name: 'Reporting Platform', problemSolved: 'Slow month-end close' },
  });

  const fast = await prisma.sourceConnector.create({
    data: {
      companyId: company.id,
      name: `Sim Search ${suffix}`,
      provider: 'WEB_SEARCH',
      // Zero latency keeps the suite quick; the driver still yields to the loop.
      config: { simulatedLatencyMs: 0 },
    },
  });

  // Discovery blocks on this one long enough that a job is reliably still
  // running when the next assertion looks at it. Without it the interruption
  // tests race the pipeline and pass or fail on machine speed.
  const slow = await prisma.sourceConnector.create({
    data: {
      companyId: company.id,
      name: `Slow Sim Search ${suffix}`,
      provider: 'BUSINESS_DIRECTORY',
      config: { simulatedLatencyMs: 1500 },
    },
  });

  return {
    companyId: company.id,
    serviceId: service.id,
    fastConnectorId: fast.id,
    slowConnectorId: slow.id,
    suffix,
  };
}

async function login(email: string): Promise<string> {
  const response = await client.post(api('/auth/login'), { email, password: PASSWORD });
  assert.equal(response.status, 200, `login failed: ${JSON.stringify(response.body)}`);
  return response.body.data.tokens.accessToken;
}

/** Creates a campaign wired to exactly one of this tenant's connectors. */
async function createCampaign(
  requestedLeads = 6,
  qualityMode = 'BALANCED',
  speed: 'fast' | 'slow' = 'fast',
): Promise<string> {
  const connectorId = speed === 'slow' ? fixture.slowConnectorId : fixture.fastConnectorId;

  const response = await client.post(
    api('/campaigns'),
    {
      name: `Gen Campaign ${Math.random().toString(36).slice(2, 7)}`,
      serviceId: fixture.serviceId,
      targetFilters: { industries: ['Manufacturing'], locations: ['Egypt'], companySizes: ['51-200'] },
      qualityMode,
      requestedLeads,
      connectorIds: [connectorId],
    },
    bearer(adminToken),
  );

  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data.id;
}

/** Polls until the job leaves RUNNING, or the deadline passes. */
async function waitForJob(jobId: string, timeoutMs = 20_000): Promise<any> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const response = await client.get(api(`/jobs/${jobId}`), bearer(adminToken));
    const job = response.body.data;

    if (job.status !== 'RUNNING' && job.status !== 'QUEUED') return job;
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  throw new Error(`Job ${jobId} did not finish within ${timeoutMs}ms`);
}

describe('Lead generation pipeline', () => {
  before(async () => {
    client = await startTestServer(createApp());
    fixture = await seedFixture();
    adminToken = await login(`gen-admin.${fixture.suffix}@gen.test`);
  });

  after(async () => {
    await getPrisma().company.deleteMany({ where: { id: fixture.companyId } });
    await client.close();
    await disconnectDatabase();
  });

  // --- Canonical identity and de-duplication (BR-13, FR-DD-05) ------------

  test('legal suffixes and punctuation do not create separate businesses', () => {
    assert.equal(normaliseName('Acme Trading LLC'), normaliseName('ACME TRADING, L.L.C.'));
    assert.equal(normaliseName('Acme Trading Co.'), normaliseName('acme trading company'));
  });

  test('a domain identifies a business more strongly than its name', () => {
    const byDomain = canonicalKey({ companyName: 'Acme Trading', website: 'https://www.acme.com/about' });
    const sameDomain = canonicalKey({ companyName: 'Acme Trading LLC', website: 'http://acme.com' });

    assert.equal(byDomain, sameDomain);
    assert.ok(byDomain.startsWith('d:'));
  });

  test('two businesses sharing a name in different places stay separate', () => {
    const cairo = canonicalKey({ companyName: 'Delta Foods', location: 'Cairo' });
    const amman = canonicalKey({ companyName: 'Delta Foods', location: 'Amman' });

    assert.notEqual(cairo, amman);
  });

  test('a name-derived key can never collide with a domain-derived one', () => {
    const byName = canonicalKey({ companyName: 'acme.com' });
    const byDomain = canonicalKey({ companyName: 'Acme', website: 'https://acme.com' });

    assert.notEqual(byName, byDomain);
  });

  test('duplicates merge into one candidate that pools what each source knew', () => {
    const merged = mergeByCanonicalKey([
      { companyName: 'Acme', website: 'https://acme.com', evidence: [{ claim: 'a' }] },
      { companyName: 'Acme LLC', website: 'https://www.acme.com', industry: 'Manufacturing', evidence: [{ claim: 'b' }] },
    ]);

    assert.equal(merged.length, 1);
    assert.equal(merged[0]!.industry, 'Manufacturing', 'the richer record should fill the gap');
    assert.equal(merged[0]!.evidence!.length, 2, 'evidence must be pooled, not dropped');
    assert.equal(merged[0]!.sourceCount, 2);
  });

  // --- Scoring (BRD 7.6, AC-07, FR-VF-06) ---------------------------------

  test('the BRD 7.6 factor weights sum to exactly 1', () => {
    const total = Object.values(SCORE_WEIGHTS).reduce((sum, weight) => sum + weight, 0);
    assert.equal(Number(total.toFixed(10)), 1);
  });

  test('a perfect lead scores 100 and every factor is explained', () => {
    const result = computeScore({
      customerFit: { value: 1, matched: ['industry'], missed: [], excluded: [] },
      evidenceOfNeed: { value: 1, signals: ['Hiring'] },
      campaignLocationFit: { value: 1, industryMatch: true, locationMatch: true, sizeMatch: true },
      verificationQuality: { value: 1, evidenceCount: 3, sourceCount: 3, verifiedIdentity: true },
      contactability: { value: 1, hasChannel: true, hasDecisionMaker: true },
      informationFreshness: { value: 1, newestEvidenceDays: 5 },
    });

    assert.equal(result.score, 100);
    assert.equal(result.qualificationStatus, 'QUALIFIED');
    assert.equal(result.verificationStatus, 'VERIFIED');
    assert.equal(result.factors.length, 6, 'AC-07 requires every factor to be reported');
    assert.ok(result.factors.every(factor => factor.reason.length > 0));
    assert.ok(result.whyThisLead.length > 0);
  });

  test('an unverifiable lead is held in Review however high it scores (FR-VF-06)', () => {
    const result = computeScore({
      customerFit: { value: 1, matched: ['industry'], missed: [], excluded: [] },
      evidenceOfNeed: { value: 1, signals: ['Hiring'] },
      campaignLocationFit: { value: 1, industryMatch: true, locationMatch: true, sizeMatch: true },
      // High score, but nothing confirms the business is real.
      verificationQuality: { value: 1, evidenceCount: 0, sourceCount: 1, verifiedIdentity: false },
      contactability: { value: 1, hasChannel: true, hasDecisionMaker: true },
      informationFreshness: { value: 1, newestEvidenceDays: 5 },
    });

    assert.ok(result.score > QUALIFIED_THRESHOLD, 'the raw score should clear the threshold');
    assert.equal(result.qualificationStatus, 'REVIEW', 'but the verification gate must hold it back');
    assert.ok(result.qualificationBlockedReason?.includes('FR-VF-06'));
  });

  test('an excluded business scores zero on Customer Fit and lands Low Priority', () => {
    const result = computeScore({
      customerFit: { value: 0, matched: [], missed: [], excluded: ['industry'] },
      evidenceOfNeed: { value: 0, signals: [] },
      campaignLocationFit: { value: 0.2, industryMatch: false, locationMatch: true, sizeMatch: null },
      verificationQuality: { value: 0.2, evidenceCount: 0, sourceCount: 1, verifiedIdentity: false },
      contactability: { value: 0, hasChannel: false, hasDecisionMaker: false },
      informationFreshness: { value: 0.5, newestEvidenceDays: null },
    });

    assert.equal(result.qualificationStatus, 'LOW_PRIORITY');
    assert.ok(result.weakSignals.length > 0);
  });

  test('the score band boundaries follow BR-01', () => {
    const at = (value: number) =>
      computeScore({
        customerFit: { value, matched: [], missed: [], excluded: [] },
        evidenceOfNeed: { value, signals: ['x'] },
        campaignLocationFit: { value, industryMatch: true, locationMatch: true, sizeMatch: null },
        verificationQuality: { value, evidenceCount: 2, sourceCount: 2, verifiedIdentity: true },
        contactability: { value, hasChannel: true, hasDecisionMaker: false },
        informationFreshness: { value, newestEvidenceDays: 10 },
      });

    assert.equal(at(1).qualificationStatus, 'QUALIFIED');
    assert.equal(at(0.6).qualificationStatus, 'REVIEW');
    assert.equal(at(0.2).qualificationStatus, 'LOW_PRIORITY');
  });

  // --- Running a job (FR-GN-01..05) ---------------------------------------

  test('Generate returns 202 immediately rather than waiting for the run', async () => {
    const campaignId = await createCampaign(6);
    const started = Date.now();

    const response = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));

    assert.equal(response.status, 202, JSON.stringify(response.body));
    assert.ok(Date.now() - started < 3000, 'the request must not block on the job');
    assert.ok(['QUEUED', 'RUNNING'].includes(response.body.data.status));
    assert.equal(response.body.data.progress.total, 6);

    await waitForJob(response.body.data.id);
  });

  test('widens its own search once, without anyone editing the campaign', async () => {
    const prisma = getPrisma();
    const scarce = await prisma.sourceConnector.create({
      data: {
        companyId: fixture.companyId,
        name: `Scarce Search ${Math.random().toString(36).slice(2, 7)}`,
        provider: 'WEB_SEARCH',
        config: { simulatedLatencyMs: 0, simulatedMaxResults: 2 },
      },
    });

    const created = await client.post(
      api('/campaigns'),
      {
        name: `Short ${Math.random().toString(36).slice(2, 7)}`,
        serviceId: fixture.serviceId,
        targetFilters: { industries: ['Manufacturing'], locations: ['Egypt'] },
        qualityMode: 'BALANCED',
        requestedLeads: 6,
        connectorIds: [scarce.id],
      },
      bearer(adminToken),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const start = await client.post(api(`/campaigns/${created.body.data.id}/generate`), {}, bearer(adminToken));
    const job = await waitForJob(start.body.data.id);

    const runs = await prisma.sourceRun.count({ where: { jobId: job.id } });
    const stored = await prisma.generationJob.findUniqueOrThrow({ where: { id: job.id }, select: { stageProgress: true } });

    assert.equal(runs, 2, 'a second, wider pass ran');
    assert.equal((stored.stageProgress as Record<string, unknown>).widened, true);
  });

  test('when every source fails, the job fails loudly and invents nothing (BR-05)', async () => {
    // What a Gemini key without billing produces today: grounded search answers
    // 429, and it is the only discovery source. The job must end FAILED with a
    // reason a person can act on - not COMPLETED with nothing, and never with
    // a fallback to made-up companies.
    const prisma = getPrisma();
    const refusing = await prisma.sourceConnector.create({
      data: {
        companyId: fixture.companyId,
        name: `Refusing Search ${Math.random().toString(36).slice(2, 7)}`,
        provider: 'WEB_SEARCH',
        config: { simulatedLatencyMs: 0, simulatedFailure: 'You exceeded your current quota (429)' },
      },
    });

    const created = await client.post(
      api('/campaigns'),
      {
        name: `Refused ${Math.random().toString(36).slice(2, 7)}`,
        serviceId: fixture.serviceId,
        targetFilters: { industries: ['Manufacturing'], locations: ['Egypt'] },
        qualityMode: 'BALANCED',
        requestedLeads: 4,
        connectorIds: [refusing.id],
      },
      bearer(adminToken),
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const start = await client.post(api(`/campaigns/${created.body.data.id}/generate`), {}, bearer(adminToken));
    const job = await waitForJob(start.body.data.id);

    assert.equal(job.status, 'FAILED');
    assert.match(job.errorMessage ?? '', /every configured discovery source failed/i);
    // The job's own message names the source and its reason, so nobody has to
    // dig through the source-run log to learn why.
    assert.match(job.errorMessage ?? '', /WEB_SEARCH: You exceeded your current quota \(429\)/);

    const leads = await prisma.campaignLead.count({ where: { campaignId: created.body.data.id } });
    assert.equal(leads, 0, 'a failed discovery must not produce a single lead');

    // The source's own error is kept where an admin will look for it.
    const runs = await client.get(api(`/jobs/${job.id}/source-runs`), bearer(adminToken));
    assert.equal(runs.body.data[0].status, 'FAILED');
    assert.match(runs.body.data[0].errorMessage, /429/);
  });

  test('a completed job reports X/Y ready, stages and its qualified count', async () => {
    const campaignId = await createCampaign(5);
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    const job = await waitForJob(start.body.data.id);

    assert.equal(job.status, 'COMPLETED', job.errorMessage ?? '');
    assert.equal(job.progress.ready, 5);
    assert.equal(job.progress.total, 5);
    assert.equal(job.progress.percent, 100);
    assert.equal(job.stage, 'DONE');
    // FR-GN-02 — the stage vocabulary the UI renders.
    assert.deepEqual(job.stageOrder, ['QUEUED', 'DISCOVERY', 'ENRICHMENT', 'VERIFICATION', 'SCORING', 'FINALIZING', 'DONE']);
    assert.ok(job.firstLeadReadyAt, 'first-lead time is a BRD 15 metric');
  });

  test('generated leads are written with scores, evidence and history', async () => {
    const prisma = getPrisma();
    const campaignId = await createCampaign(4);
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    await waitForJob(start.body.data.id);

    const leads = await prisma.campaignLead.findMany({
      where: { campaignId },
      select: {
        score: true,
        qualificationStatus: true,
        verificationStatus: true,
        whyThisLead: true,
        scoreComponents: true,
        isSimulated: true,
        potentialNeed: true,
        evidence: { select: { claim: true, sourceName: true } },
        history: { select: { eventType: true } },
      },
    });

    assert.equal(leads.length, 4);

    for (const lead of leads) {
      assert.ok(lead.score !== null && lead.score >= 0 && lead.score <= 100);
      // AC-07 — every lead carries an explanation.
      assert.ok(lead.whyThisLead && lead.whyThisLead.length > 0);
      assert.ok((lead.scoreComponents as any).factors.length === 6);
      // FR-VF-02 — evidence carries its source.
      assert.ok(lead.evidence.every(item => item.sourceName !== null));
      assert.ok(lead.history.some(event => event.eventType === 'GENERATED'));
    }
  });

  // --- BR-05: simulated data must be unmistakable -------------------------

  test('every simulated lead is labelled, on the row and in its name', async () => {
    const prisma = getPrisma();
    const campaignId = await createCampaign(3);
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    const job = await waitForJob(start.body.data.id);

    assert.equal(job.simulated, true, 'the job must report that it produced simulated data');

    const leads = await prisma.campaignLead.findMany({
      where: { campaignId },
      select: { isSimulated: true, lead: { select: { companyName: true, website: true } } },
    });

    for (const lead of leads) {
      assert.equal(lead.isSimulated, true, 'BR-05: the row must carry the marker');
      assert.ok(
        lead.lead.companyName.startsWith('[SIMULATED]'),
        `a fabricated business must be obvious in its name: ${lead.lead.companyName}`,
      );
    }
  });

  test('simulated leads can never reach Qualified, because nothing verifies them', async () => {
    const prisma = getPrisma();
    const campaignId = await createCampaign(6);
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    await waitForJob(start.body.data.id);

    const qualified = await prisma.campaignLead.count({
      where: { campaignId, qualificationStatus: 'QUALIFIED' },
    });

    assert.equal(qualified, 0, 'simulated evidence has no source URL, so FR-VF-06 must hold every lead in Review');
  });

  // --- De-duplication across campaigns (BR-03, FR-CA-06) ------------------

  test('the same business found again reuses its lead identity and history', async () => {
    const prisma = getPrisma();

    const first = await createCampaign(4);
    await waitForJob((await client.post(api(`/campaigns/${first}/generate`), {}, bearer(adminToken))).body.data.id);
    const leadsAfterFirst = await prisma.lead.count({ where: { companyId: fixture.companyId } });

    const second = await createCampaign(4);
    await waitForJob((await client.post(api(`/campaigns/${second}/generate`), {}, bearer(adminToken))).body.data.id);
    const leadsAfterSecond = await prisma.lead.count({ where: { companyId: fixture.companyId } });

    // The simulation driver is deterministic, so the same targeting finds the
    // same businesses — which is exactly the case BR-03 describes.
    assert.equal(
      leadsAfterSecond,
      leadsAfterFirst,
      'a repeat sighting must reuse the canonical lead rather than create a second one',
    );

    const shared = await prisma.lead.findFirst({
      where: { companyId: fixture.companyId },
      select: { _count: { select: { campaignLeads: true } } },
      orderBy: { createdAt: 'asc' },
    });

    assert.ok(shared!._count.campaignLeads >= 2, 'one business should now appear in two campaigns');
  });

  // --- Concurrency guard, retry and stop (FR-GN-06, AC-16) ----------------

  test('a second Generate press while one is running is refused', async () => {
    // The slow connector keeps the job inside discovery long enough that the
    // second press is guaranteed to arrive while the first is still running.
    const campaignId = await createCampaign(5, 'BALANCED', 'slow');
    const first = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    assert.equal(first.status, 202);

    const second = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'CONFLICT');
    assert.equal(second.body.error.details.jobId, first.body.data.id);

    await waitForJob(first.body.data.id);
  });

  test('an idempotency key makes a resubmitted press return the same job', async () => {
    const campaignId = await createCampaign(3);
    const key = `press-${Date.now()}`;

    const first = await client.post(api(`/campaigns/${campaignId}/generate`), { idempotencyKey: key }, bearer(adminToken));
    await waitForJob(first.body.data.id);

    const repeat = await client.post(api(`/campaigns/${campaignId}/generate`), { idempotencyKey: key }, bearer(adminToken));

    assert.equal(repeat.body.data.id, first.body.data.id, 'a duplicate press must not start a second paid run');
  });

  test('stopping a running job never loses what it already finished (AC-16)', async () => {
    const campaignId = await createCampaign(5, 'BALANCED', 'slow');
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    const jobId = start.body.data.id;

    const stopped = await client.post(api(`/jobs/${jobId}/stop`), {}, bearer(adminToken));
    assert.equal(stopped.status, 200);

    const job = await waitForJob(jobId);
    assert.ok(['PARTIAL', 'COMPLETED'].includes(job.status), `unexpected status ${job.status}`);

    // The invariant that actually matters: the row count and the reported
    // progress agree, so nothing finished was thrown away.
    const kept = await getPrisma().campaignLead.count({ where: { campaignId } });
    assert.equal(kept, job.progress.ready, 'completed leads must survive the interruption');
  });

  test('an interrupted job becomes retryable rather than stuck at RUNNING', async () => {
    const prisma = getPrisma();
    const campaignId = await createCampaign(10);
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    const jobId = start.body.data.id;
    await waitForJob(jobId);

    // Reproduce the state a crash leaves behind: some leads done, the job row
    // still claiming to be running. This is what recoverOrphanedJobs is for.
    await prisma.campaignLead.deleteMany({ where: { campaignId, isSimulated: true, score: { lt: 200 } } });
    await prisma.generationJob.update({
      where: { id: jobId },
      data: { status: 'RUNNING', stage: 'ENRICHMENT', completedLeads: 4, completedAt: null },
    });
    await prisma.campaign.update({ where: { id: campaignId }, data: { status: 'GENERATING' } });

    const { recoverOrphanedJobs } = await import('./job-runner.js');
    const recovered = await recoverOrphanedJobs();
    assert.ok(recovered >= 1, 'the orphaned job should be recovered');

    const job = await client.get(api(`/jobs/${jobId}`), bearer(adminToken));
    assert.equal(job.body.data.status, 'PARTIAL');
    assert.equal(job.body.data.canRetryRemaining, true, 'FR-GN-06 requires a retry path');
    assert.match(job.body.data.errorMessage, /restart/i);
  });

  test('Retry Remaining continues the same job instead of starting a new one', async () => {
    const prisma = getPrisma();
    const campaignId = await createCampaign(10);
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    const jobId = start.body.data.id;
    await waitForJob(jobId);

    // Force the PARTIAL state a stop or a restart leaves behind, so the retry
    // path is tested without racing the pipeline.
    await prisma.generationJob.update({
      where: { id: jobId },
      data: { status: 'PARTIAL', stage: 'DONE', completedLeads: 4 },
    });

    const before = await client.get(api(`/jobs/${jobId}`), bearer(adminToken));
    assert.equal(before.body.data.canRetryRemaining, true);

    const retried = await client.post(api(`/jobs/${jobId}/retry`), {}, bearer(adminToken));
    assert.equal(retried.status, 202, JSON.stringify(retried.body));
    assert.equal(retried.body.data.id, jobId, 'the same job must continue');
    assert.equal(retried.body.data.attempt, before.body.data.attempt + 1);

    const after = await waitForJob(jobId, 30_000);
    assert.ok(after.progress.ready >= 4, 'a retry must not lose finished work');

    const jobCount = await prisma.generationJob.count({ where: { campaignId } });
    assert.equal(jobCount, 1, 'retrying must not create a second job row');
  });

  test('a job that already produced everything cannot be retried', async () => {
    const campaignId = await createCampaign(3);
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    const job = await waitForJob(start.body.data.id);

    assert.equal(job.canRetryRemaining, false);

    const retried = await client.post(api(`/jobs/${job.id}/retry`), {}, bearer(adminToken));
    assert.equal(retried.status, 409);
  });

  // --- Budget enforcement before spend (BR-15) ----------------------------

  test('Generate is refused when the run would pass the budget cap', async () => {
    const prisma = getPrisma();
    const now = new Date();
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    await prisma.budget.upsert({
      where: { companyId_month: { companyId: fixture.companyId, month } },
      update: { monthlyLimit: 1, hardLimit: null, spentAmount: 0.99 },
      create: { companyId: fixture.companyId, month, monthlyLimit: 1, spentAmount: 0.99, currency: 'USD' },
    });

    try {
      const campaignId = await createCampaign(500);
      const response = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));

      assert.equal(response.status, 402);
      assert.equal(response.body.error.code, 'BUDGET_EXCEEDED');
      assert.equal(response.body.error.details.reason, 'monthly-limit');

      const jobs = await prisma.generationJob.count({ where: { campaignId } });
      assert.equal(jobs, 0, 'BR-15: no job may exist for a run that was refused');
    } finally {
      await prisma.budget.deleteMany({ where: { companyId: fixture.companyId } });
    }
  });

  // --- Auditability (BRD 17) ----------------------------------------------

  test('every source run is recorded with what was asked and what came back', async () => {
    const campaignId = await createCampaign(3);
    const start = await client.post(api(`/campaigns/${campaignId}/generate`), {}, bearer(adminToken));
    const jobId = start.body.data.id;
    await waitForJob(jobId);

    const response = await client.get(api(`/jobs/${jobId}/source-runs`), bearer(adminToken));

    assert.equal(response.status, 200);
    assert.ok(response.body.data.length >= 1);

    const run = response.body.data[0];
    assert.equal(run.status, 'SUCCEEDED');
    assert.ok(run.resultCount > 0);
    assert.ok(run.connector.name);
    assert.ok(run.requestPayload, 'the query must be reproducible from the record');
    assert.ok(typeof run.durationMs === 'number');
  });

  // --- Tenant isolation ----------------------------------------------------

  test('a job belonging to another tenant is not readable', async () => {
    const prisma = getPrisma();
    const other = await prisma.company.create({ data: { name: `Gen Rival ${fixture.suffix}` } });

    try {
      const service = await prisma.service.create({ data: { companyId: other.id, name: 'Rival Service' } });
      const user = await prisma.user.create({
        data: {
          companyId: other.id,
          name: 'Rival',
          email: `gen-rival.${fixture.suffix}@gen.test`,
          passwordHash: await hashPassword(PASSWORD),
          role: 'ADMIN',
        },
      });
      const campaign = await prisma.campaign.create({
        data: {
          companyId: other.id,
          serviceId: service.id,
          createdByUserId: user.id,
          name: 'Rival Campaign',
          targetFilters: {},
          qualityMode: 'BALANCED',
          requestedLeads: 5,
        },
      });
      const job = await prisma.generationJob.create({
        data: { companyId: other.id, campaignId: campaign.id, qualityMode: 'BALANCED', requestedLeads: 5 },
      });

      const read = await client.get(api(`/jobs/${job.id}`), bearer(adminToken));
      assert.equal(read.status, 404);

      const retry = await client.post(api(`/jobs/${job.id}/retry`), {}, bearer(adminToken));
      assert.equal(retry.status, 404);

      const generate = await client.post(api(`/campaigns/${campaign.id}/generate`), {}, bearer(adminToken));
      assert.equal(generate.status, 404);
    } finally {
      await prisma.company.deleteMany({ where: { id: other.id } });
    }
  });
});

describe('sources take turns', () => {
  test('one source cannot fill every slot before the next is heard', async () => {
    const { interleaveBySource } = await import('./job-runner.js');
    const order = interleaveBySource([
      { connectorId: 'search', name: 'big 1' },
      { connectorId: 'search', name: 'big 2' },
      { connectorId: 'search', name: 'big 3' },
      { connectorId: 'maps', name: 'local 1' },
      { connectorId: 'maps', name: 'local 2' },
    ]).map(item => item.name);

    assert.deepEqual(order, ['big 1', 'local 1', 'big 2', 'local 2', 'big 3']);
  });
});

describe('why a job came up short', () => {
  test('says the sources found too few, when that is what happened', async () => {
    // A live job produced 3 of 10 and blamed "the quality threshold" - the
    // sources had only found 3.
    const { shortfallReason } = await import('./job-runner.js');
    assert.match(shortfallReason(3, 10, 3, 0), /sources found only 3 usable companies/);
    assert.match(shortfallReason(6, 10, 14, 0), /quality threshold/);
    assert.match(shortfallReason(6, 10, 14, 2), /excluded by accepted learning rules/);
  });
});
