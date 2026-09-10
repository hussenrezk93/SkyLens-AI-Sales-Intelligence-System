import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { disconnectDatabase, getPrisma } from '../../db/prisma.js';
import { hashPassword } from '../../core/password.js';
import { startTestServer, type TestClient } from '../../testing/http-client.js';
import { ACCURACY_TARGET, FIT_REVIEWED_OUTCOMES, SUITABLE_FIT_OUTCOMES } from './dashboard.schemas.js';

/**
 * Dashboard KPIs (BRD 7.14, 15; AC-14).
 *
 * The headline metric decides whether the pilot passes, so most of this file is
 * about its denominator — which leads count, which are excluded, and why.
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;
const PASSWORD = 'dashboard-suite-passphrase';

interface Fixture {
  companyId: string;
  otherCompanyId: string;
  campaignId: string;
  userId: string;
  suffix: string;
}

let client: TestClient;
let fixture: Fixture;
let adminToken: string;
let salesToken: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function seedFixture(): Promise<Fixture> {
  const prisma = getPrisma();
  const suffix = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const passwordHash = await hashPassword(PASSWORD);

  const company = await prisma.company.create({ data: { name: `Dash Co ${suffix}` } });
  const other = await prisma.company.create({ data: { name: `Dash Rival ${suffix}` } });

  const admin = await prisma.user.create({
    data: { companyId: company.id, name: 'Dash Admin', email: `dash-admin.${suffix}@dash.test`, passwordHash, role: 'ADMIN' },
  });
  await prisma.user.create({
    data: { companyId: company.id, name: 'Dash Sales', email: `dash-sales.${suffix}@dash.test`, passwordHash, role: 'SALES' },
  });

  const service = await prisma.service.create({ data: { companyId: company.id, name: 'Reporting Platform' } });
  const campaign = await prisma.campaign.create({
    data: {
      companyId: company.id,
      serviceId: service.id,
      createdByUserId: admin.id,
      name: 'Dash Campaign',
      targetFilters: {},
      qualityMode: 'BALANCED',
      requestedLeads: 50,
      status: 'COMPLETED',
    },
  });

  return { companyId: company.id, otherCompanyId: other.id, campaignId: campaign.id, userId: admin.id, suffix };
}

let counter = 0;

/** Creates one lead in exactly the state a case needs. */
async function makeLead(spec: {
  qualification?: 'QUALIFIED' | 'REVIEW' | 'LOW_PRIORITY';
  verification?: 'VERIFIED' | 'PARTIALLY_VERIFIED' | 'NEEDS_REVIEW';
  score?: number;
  outcome?: string;
  contact?: 'none' | 'email' | 'decision-maker';
  simulated?: boolean;
}): Promise<string> {
  const prisma = getPrisma();
  counter += 1;

  const lead = await prisma.lead.create({
    data: {
      companyId: fixture.companyId,
      companyName: `Dash Prospect ${counter}`,
      industry: 'Manufacturing',
      location: 'Egypt',
      canonicalKey: `d:dash-${counter}-${fixture.suffix}.example`,
    },
  });

  if (spec.contact === 'email') {
    await prisma.leadContact.create({ data: { leadId: lead.id, businessEmail: `a${counter}@dash.example` } });
  }
  if (spec.contact === 'decision-maker') {
    await prisma.leadContact.create({
      data: { leadId: lead.id, name: 'Sara', role: 'COO', businessEmail: `dm${counter}@dash.example`, isDecisionMaker: true },
    });
  }

  const campaignLead = await prisma.campaignLead.create({
    data: {
      campaignId: fixture.campaignId,
      leadId: lead.id,
      score: spec.score ?? 80,
      qualificationStatus: spec.qualification ?? 'QUALIFIED',
      verificationStatus: spec.verification ?? 'VERIFIED',
      isSimulated: spec.simulated ?? false,
      completedAt: new Date(),
    },
  });

  if (spec.outcome) {
    await prisma.salesOutcome.create({
      data: { campaignLeadId: campaignLead.id, userId: fixture.userId, outcomeType: spec.outcome as never },
    });
  }

  return campaignLead.id;
}

async function login(email: string): Promise<string> {
  const response = await client.post(api('/auth/login'), { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data.tokens.accessToken;
}

const clearLeads = async () => {
  const prisma = getPrisma();
  await prisma.campaignLead.deleteMany({ where: { campaign: { companyId: fixture.companyId } } });
  await prisma.lead.deleteMany({ where: { companyId: fixture.companyId } });
};

const accuracy = async (queryString = '') => {
  const response = await client.get(api(`/dashboard/accuracy${queryString}`), bearer(adminToken));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
};

describe('Dashboard KPIs', () => {
  before(async () => {
    client = await startTestServer(createApp());
    fixture = await seedFixture();
    adminToken = await login(`dash-admin.${fixture.suffix}@dash.test`);
    salesToken = await login(`dash-sales.${fixture.suffix}@dash.test`);
  });

  after(async () => {
    await getPrisma().company.deleteMany({
      where: { id: { in: [fixture.companyId, fixture.otherCompanyId] } },
    });
    await client.close();
    await disconnectDatabase();
  });

  // --- The KPI definition (BRD 7.14, AC-14) -------------------------------

  test('the outcome sets encode which outcomes are a fit review', () => {
    // BR-08 — nobody spoke to these, so nobody judged fit.
    assert.ok(!FIT_REVIEWED_OUTCOMES.includes('NO_ANSWER'));
    assert.ok(!FIT_REVIEWED_OUTCOMES.includes('COULD_NOT_REACH'));

    // Only WRONG_FIT says the product picked the wrong company.
    assert.ok(FIT_REVIEWED_OUTCOMES.includes('WRONG_FIT'));
    assert.ok(!SUITABLE_FIT_OUTCOMES.includes('WRONG_FIT'));

    // Losing on price does not make the targeting wrong.
    assert.ok(SUITABLE_FIT_OUTCOMES.includes('LOST'));
    assert.ok(SUITABLE_FIT_OUTCOMES.includes('NOT_INTERESTED'));

    assert.equal(ACCURACY_TARGET, 0.75);
  });

  test('with nothing reviewed the KPI is null, not zero', async () => {
    await clearLeads();
    await makeLead({ qualification: 'QUALIFIED' });

    const data = await accuracy();

    // Zero would read as failure. There is simply no answer yet.
    assert.equal(data.salesValidatedLeadAccuracy.value, null);
    assert.equal(data.meetsTarget, null);
    assert.equal(data.breakdown.aiQualified, 1);
    assert.equal(data.breakdown.reviewedForFit, 0);
    assert.equal(data.breakdown.notYetReviewed, 1);
  });

  test('unreviewed leads stay out of the denominator (BRD 7.14)', async () => {
    await clearLeads();

    // Three reviewed, all suitable.
    await makeLead({ outcome: 'WON' });
    await makeLead({ outcome: 'LOST' });
    await makeLead({ outcome: 'INTERESTED' });
    // Seven generated and never called.
    for (let index = 0; index < 7; index += 1) await makeLead({});

    const data = await accuracy();

    assert.equal(data.breakdown.aiQualified, 10);
    assert.equal(data.breakdown.reviewedForFit, 3, 'only the reviewed ones count');
    assert.equal(data.breakdown.notYetReviewed, 7);
    // 3/3, not 3/10 — the whole point of the definition.
    assert.equal(data.salesValidatedLeadAccuracy.value, 1);
    assert.equal(data.salesValidatedLeadAccuracy.denominator, 3);
  });

  test('a lead nobody could reach is not a review either (BR-08)', async () => {
    await clearLeads();
    await makeLead({ outcome: 'WON' });
    await makeLead({ outcome: 'NO_ANSWER' });
    await makeLead({ outcome: 'COULD_NOT_REACH' });

    const data = await accuracy();

    // Counting silence either way would invent a judgement nobody made.
    assert.equal(data.breakdown.reviewedForFit, 1);
    assert.equal(data.salesValidatedLeadAccuracy.value, 1);
  });

  test('Wrong Fit is the only outcome that counts against accuracy', async () => {
    await clearLeads();
    await makeLead({ outcome: 'WON' });
    await makeLead({ outcome: 'LOST' });
    await makeLead({ outcome: 'NOT_INTERESTED' });
    await makeLead({ outcome: 'WRONG_FIT' });

    const data = await accuracy();

    // 3 of 4 were the right kind of company; one was not.
    assert.equal(data.salesValidatedLeadAccuracy.value, 0.75);
    assert.equal(data.wrongFitRate.value, 0.25);
    assert.equal(data.breakdown.confirmedSuitable, 3);
    assert.equal(data.breakdown.confirmedWrongFit, 1);
  });

  test('the target is evaluated, not just reported (AC-14)', async () => {
    await clearLeads();
    // 3 suitable of 4 reviewed is exactly the 75% bar.
    await makeLead({ outcome: 'WON' });
    await makeLead({ outcome: 'INTERESTED' });
    await makeLead({ outcome: 'LOST' });
    await makeLead({ outcome: 'WRONG_FIT' });

    const onTarget = await accuracy();
    assert.equal(onTarget.salesValidatedLeadAccuracy.value, 0.75);
    assert.equal(onTarget.meetsTarget, true, '75% meets a target of "at least 75%"');

    await makeLead({ outcome: 'WRONG_FIT' });
    const below = await accuracy();
    assert.equal(below.salesValidatedLeadAccuracy.value, 0.6);
    assert.equal(below.meetsTarget, false);
  });

  test('only AI-qualified leads are measured', async () => {
    await clearLeads();
    await makeLead({ qualification: 'QUALIFIED', outcome: 'WON' });
    // A lead the system never claimed was qualified says nothing about accuracy.
    await makeLead({ qualification: 'REVIEW', outcome: 'WRONG_FIT' });
    await makeLead({ qualification: 'LOW_PRIORITY', outcome: 'WRONG_FIT' });

    const data = await accuracy();

    assert.equal(data.breakdown.aiQualified, 1);
    assert.equal(data.salesValidatedLeadAccuracy.value, 1);
  });

  test('simulated leads are excluded by default (BR-05)', async () => {
    await clearLeads();
    await makeLead({ outcome: 'WON' });
    await makeLead({ outcome: 'WRONG_FIT', simulated: true });

    const real = await accuracy();
    assert.equal(real.breakdown.reviewedForFit, 1, 'fabricated leads must not move a KPI');
    assert.equal(real.salesValidatedLeadAccuracy.value, 1);

    const withSimulated = await accuracy('?includeSimulated=true');
    assert.equal(withSimulated.breakdown.reviewedForFit, 2);
    assert.equal(withSimulated.salesValidatedLeadAccuracy.value, 0.5);
  });

  test('the definition travels with the number', async () => {
    const data = await accuracy();
    assert.match(data.definition, /denominator/i);
  });

  // --- The five domains (BRD 7.14) ----------------------------------------

  test('the dashboard returns every domain the BRD names', async () => {
    const response = await client.get(api('/dashboard'), bearer(adminToken));

    assert.equal(response.status, 200);
    for (const domain of ['generation', 'sales', 'quality', 'learning', 'aiUsage']) {
      assert.ok(domain in response.body.data, `missing domain: ${domain}`);
    }
    assert.ok('range' in response.body.data);
    assert.equal(response.body.data.range.includesSimulated, false);
  });

  test('generation reports volume, quality and timing', async () => {
    await clearLeads();
    await makeLead({ qualification: 'QUALIFIED', verification: 'VERIFIED', score: 90 });
    await makeLead({ qualification: 'REVIEW', verification: 'NEEDS_REVIEW', score: 60 });
    await makeLead({ qualification: 'LOW_PRIORITY', verification: 'NEEDS_REVIEW', score: 30 });

    const response = await client.get(api('/dashboard'), bearer(adminToken));
    const generation = response.body.data.generation;

    assert.equal(generation.leadsGenerated, 3);
    assert.equal(generation.qualified, 1);
    assert.equal(generation.review, 1);
    assert.equal(generation.lowPriority, 1);
    assert.equal(generation.verified, 1);
    assert.equal(generation.averageScore, 60);
    assert.equal(generation.highestScore, 90);
    assert.ok('generationTime' in generation);
    assert.ok(generation.generationTime.target.leads === 100, 'the BRD 7.8 target should be stated');
  });

  test('sales reports outcomes, and keeps silence separate from loss', async () => {
    await clearLeads();
    await makeLead({ outcome: 'WON' });
    await makeLead({ outcome: 'LOST' });
    await makeLead({ outcome: 'NO_ANSWER' });
    await makeLead({});

    const response = await client.get(api('/dashboard'), bearer(adminToken));
    const sales = response.body.data.sales;

    assert.equal(sales.contacted, 3);
    assert.equal(sales.outcomes.won, 1);
    assert.equal(sales.outcomes.lost, 1);
    assert.equal(sales.outcomes.noAnswer, 1);
    // Rates are on contacted leads, not on everything generated.
    assert.equal(sales.rates.won.denominator, 3);
  });

  test('quality reports the diagnostics BRD 15 lists', async () => {
    await clearLeads();
    await makeLead({ verification: 'VERIFIED', contact: 'decision-maker' });
    await makeLead({ verification: 'VERIFIED', contact: 'email' });
    await makeLead({ verification: 'NEEDS_REVIEW', contact: 'none' });
    await makeLead({ verification: 'NEEDS_REVIEW', contact: 'none' });

    const response = await client.get(api('/dashboard'), bearer(adminToken));
    const quality = response.body.data.quality;

    assert.equal(quality.verificationRate.value, 0.5);
    assert.equal(quality.contactabilityRate.value, 0.5);
    assert.equal(quality.decisionMakerFoundRate.value, 0.25);
  });

  test('every rate carries the counts behind it', async () => {
    const response = await client.get(api('/dashboard'), bearer(adminToken));
    const quality = response.body.data.quality;

    for (const key of ['verificationRate', 'contactabilityRate', 'decisionMakerFoundRate']) {
      assert.ok('numerator' in quality[key], `${key} should be checkable`);
      assert.ok('denominator' in quality[key]);
    }
  });

  test('learning counts come through to the dashboard', async () => {
    const response = await client.get(api('/dashboard'), bearer(adminToken));
    const learning = response.body.data.learning;

    for (const key of ['newSignals', 'emergingPatterns', 'strongPatterns', 'pendingAdminReview', 'acceptedRules']) {
      assert.ok(key in learning, `missing: ${key}`);
    }
  });

  // --- Permissions (BRD 5) -------------------------------------------------

  test('a sales user sees the dashboard but not the spend figures', async () => {
    const response = await client.get(api('/dashboard'), bearer(salesToken));

    assert.equal(response.status, 200);
    assert.ok(response.body.data.generation, 'sales should still see performance');
    assert.equal(response.body.data.aiUsage, null, 'spend is Admin-only (BRD 5)');
  });

  test('an admin sees the spend figures', async () => {
    const response = await client.get(api('/dashboard'), bearer(adminToken));

    assert.ok(response.body.data.aiUsage);
    assert.ok('monthlySpend' in response.body.data.aiUsage);
    assert.ok('averageCostPerCompletedLead' in response.body.data.aiUsage);
    // BRD 7.15 — the cost components stay separable.
    assert.ok('tokenCost' in response.body.data.aiUsage);
    assert.ok('searchCost' in response.body.data.aiUsage);
  });

  // --- Filters and isolation -----------------------------------------------

  test('a date range narrows the numbers', async () => {
    await clearLeads();
    await makeLead({ outcome: 'WON' });

    const future = new Date(Date.now() + 86_400_000).toISOString();
    const data = await accuracy(`?from=${future}`);

    assert.equal(data.breakdown.aiQualified, 0);
    assert.equal(data.salesValidatedLeadAccuracy.value, null);
  });

  test('a campaign filter from another tenant is refused', async () => {
    const prisma = getPrisma();
    const user = await prisma.user.create({
      data: {
        companyId: fixture.otherCompanyId,
        name: 'Rival',
        email: `dash-rival.${fixture.suffix}@dash.test`,
        passwordHash: await hashPassword(PASSWORD),
        role: 'ADMIN',
      },
    });
    const service = await prisma.service.create({ data: { companyId: fixture.otherCompanyId, name: 'Rival Service' } });
    const campaign = await prisma.campaign.create({
      data: {
        companyId: fixture.otherCompanyId,
        serviceId: service.id,
        createdByUserId: user.id,
        name: 'Rival Campaign',
        targetFilters: {},
        qualityMode: 'BALANCED',
        requestedLeads: 5,
      },
    });

    const response = await client.get(api(`/dashboard?campaignId=${campaign.id}`), bearer(adminToken));
    assert.equal(response.status, 404);
  });

  test('another tenant\'s leads never reach these numbers', async () => {
    const prisma = getPrisma();
    await clearLeads();
    await makeLead({ outcome: 'WON' });

    // A lead in the other tenant that would change the answer if it leaked.
    const foreignLead = await prisma.lead.create({
      data: { companyId: fixture.otherCompanyId, companyName: 'Rival Prospect', canonicalKey: `d:rival-${fixture.suffix}.example` },
    });
    const foreignCampaign = await prisma.campaign.findFirstOrThrow({ where: { companyId: fixture.otherCompanyId } });
    const foreignUser = await prisma.user.findFirstOrThrow({ where: { companyId: fixture.otherCompanyId } });
    const foreignCampaignLead = await prisma.campaignLead.create({
      data: { campaignId: foreignCampaign.id, leadId: foreignLead.id, score: 95, qualificationStatus: 'QUALIFIED' },
    });
    await prisma.salesOutcome.create({
      data: { campaignLeadId: foreignCampaignLead.id, userId: foreignUser.id, outcomeType: 'WRONG_FIT' },
    });

    const data = await accuracy();

    assert.equal(data.breakdown.aiQualified, 1, 'only this tenant');
    assert.equal(data.salesValidatedLeadAccuracy.value, 1, "the rival's Wrong Fit must not appear here");
  });
});
