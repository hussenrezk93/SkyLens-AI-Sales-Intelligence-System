import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { disconnectDatabase, getPrisma } from '../../db/prisma.js';
import { hashPassword } from '../../core/password.js';
import { startTestServer, type TestClient } from '../../testing/http-client.js';

/**
 * Campaign setup, budget enforcement and the cost calculator
 * (BRD 7.2, 7.3, 7.15; FR-CA-01..06; BR-15; AC-02, AC-03, AC-15).
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;
const PASSWORD = 'campaign-suite-passphrase';

interface Fixture {
  companyId: string;
  otherCompanyId: string;
  serviceId: string;
  retiredServiceId: string;
  otherCampaignId: string;
  connectorId: string;
  suffix: string;
}

let client: TestClient;
let fixture: Fixture;
let adminToken: string;
let salesToken: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const validCampaign = () => ({
  name: 'Q4 Manufacturing Push',
  serviceId: fixture.serviceId,
  goal: 'Fill the pipeline for the reporting product',
  targetFilters: {
    industries: ['Manufacturing'],
    locations: ['Egypt'],
    companySizes: ['51-200'],
    keywords: ['supply chain'],
    excludeKeywords: ['recruitment'],
  },
  qualityMode: 'BALANCED' as const,
  requestedLeads: 50,
});

async function seedFixture(): Promise<Fixture> {
  const prisma = getPrisma();
  const suffix = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const passwordHash = await hashPassword(PASSWORD);

  const company = await prisma.company.create({ data: { name: `Campaign Co ${suffix}`, language: 'EN' } });
  const other = await prisma.company.create({ data: { name: `Rival Co ${suffix}`, language: 'EN' } });

  await prisma.user.create({
    data: { companyId: company.id, name: 'Camp Admin', email: `camp-admin.${suffix}@camp.test`, passwordHash, role: 'ADMIN' },
  });
  await prisma.user.create({
    data: { companyId: company.id, name: 'Camp Sales', email: `camp-sales.${suffix}@camp.test`, passwordHash, role: 'SALES' },
  });
  const otherUser = await prisma.user.create({
    data: { companyId: other.id, name: 'Rival Admin', email: `rival-admin.${suffix}@camp.test`, passwordHash, role: 'ADMIN' },
  });

  // A campaign needs a brain with Good Fit rules (FR-DD-01, AC-01).
  for (const tenant of [company.id, other.id]) {
    await prisma.companyBrain.create({
      data: {
        companyId: tenant,
        profileJson: { raw: { name: 'Test', description: 'Test tenant' }, structured: null, structuredAt: null },
        icpJson: { raw: { industries: ['Manufacturing'] }, structured: null, structuredAt: null },
        inScopeRules: [{ dimension: 'industry', operator: 'in', values: ['Manufacturing'], weight: 1 }],
        outScopeRules: [],
        salesKnowledge: {},
      },
    });
  }

  const service = await prisma.service.create({ data: { companyId: company.id, name: 'Reporting Platform' } });
  const retired = await prisma.service.create({
    data: { companyId: company.id, name: 'Legacy Service', isActive: false },
  });
  const otherService = await prisma.service.create({ data: { companyId: other.id, name: 'Rival Service' } });

  const connector = await prisma.sourceConnector.create({
    data: { companyId: company.id, name: `Private Search ${suffix}`, provider: 'WEB_SEARCH', config: {} },
  });

  const otherCampaign = await prisma.campaign.create({
    data: {
      companyId: other.id,
      serviceId: otherService.id,
      createdByUserId: otherUser.id,
      name: 'Rival Campaign',
      targetFilters: { industries: ['Retail'], locations: ['Jordan'] },
      qualityMode: 'BALANCED',
      requestedLeads: 20,
      status: 'READY',
    },
  });

  return {
    companyId: company.id,
    otherCompanyId: other.id,
    serviceId: service.id,
    retiredServiceId: retired.id,
    otherCampaignId: otherCampaign.id,
    connectorId: connector.id,
    suffix,
  };
}

async function login(email: string): Promise<string> {
  const response = await client.post(api('/auth/login'), { email, password: PASSWORD });
  assert.equal(response.status, 200, `login failed: ${JSON.stringify(response.body)}`);
  return response.body.data.tokens.accessToken;
}

/** Sets this month's budget straight in the database. */
async function setBudget(monthlyLimit: number, hardLimit: number | null, spent = 0) {
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  await getPrisma().budget.upsert({
    where: { companyId_month: { companyId: fixture.companyId, month } },
    update: { monthlyLimit, hardLimit, spentAmount: spent },
    create: { companyId: fixture.companyId, month, monthlyLimit, hardLimit, spentAmount: spent, currency: 'USD' },
  });
}

async function clearBudget() {
  await getPrisma().budget.deleteMany({ where: { companyId: fixture.companyId } });
}

describe('Campaigns, budget and estimation', () => {
  before(async () => {
    client = await startTestServer(createApp());
    fixture = await seedFixture();
    adminToken = await login(`camp-admin.${fixture.suffix}@camp.test`);
    salesToken = await login(`camp-sales.${fixture.suffix}@camp.test`);
  });

  after(async () => {
    await getPrisma().company.deleteMany({
      where: { id: { in: [fixture.companyId, fixture.otherCompanyId] } },
    });
    await client.close();
    await disconnectDatabase();
  });

  // --- Source connectors (FR-DD-02, FR-DD-03) -----------------------------

  test('connectors list both the tenant\'s own and the shared platform sources', async () => {
    const response = await client.get(api('/connectors'), bearer(adminToken));

    assert.equal(response.status, 200);
    const scopes = new Set(response.body.data.map((connector: any) => connector.scope));
    assert.ok(scopes.has('private'), 'the tenant\'s own connector should appear');
    assert.ok(scopes.has('shared'), 'seeded platform connectors should appear');
  });

  test('a shared platform connector cannot be edited by a tenant', async () => {
    const list = await client.get(api('/connectors'), bearer(adminToken));
    const shared = list.body.data.find((connector: any) => connector.scope === 'shared');

    const response = await client.request(
      'PATCH',
      api(`/connectors/${shared.id}`),
      { status: 'INACTIVE' },
      bearer(adminToken),
    );

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'CONFLICT');
  });

  // --- Campaign creation (FR-CA-01, FR-CA-02) ------------------------------

  test('sales users can create a campaign (FR-CA-01)', async () => {
    const response = await client.post(api('/campaigns'), validCampaign(), bearer(salesToken));

    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.data.status, 'READY');
    assert.equal(response.body.data.qualityMode, 'BALANCED');
    assert.equal(response.body.data.service.id, fixture.serviceId);
    // FR-CA-04: the estimate is computed and stored at creation.
    assert.ok(response.body.data.estimatedCost > 0);
    assert.ok(response.body.data.estimatedSeconds > 0);
  });

  test('targeting without an industry or a location is rejected', async () => {
    const response = await client.post(
      api('/campaigns'),
      { ...validCampaign(), targetFilters: { industries: [], locations: [] } },
      bearer(adminToken),
    );

    assert.equal(response.status, 400);
    const paths = response.body.error.details.map((issue: any) => issue.path);
    assert.ok(paths.includes('targetFilters.industries'));
    assert.ok(paths.includes('targetFilters.locations'));
  });

  test('an invalid quality mode is rejected (FR-CA-03)', async () => {
    const response = await client.post(
      api('/campaigns'),
      { ...validCampaign(), qualityMode: 'FASTEST' },
      bearer(adminToken),
    );

    assert.equal(response.status, 400);
  });

  test('a retired service cannot start a new campaign', async () => {
    const response = await client.post(
      api('/campaigns'),
      { ...validCampaign(), serviceId: fixture.retiredServiceId },
      bearer(adminToken),
    );

    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, 'UNPROCESSABLE');
  });

  test('a service from another tenant is not selectable', async () => {
    const rival = await getPrisma().service.findFirst({
      where: { companyId: fixture.otherCompanyId },
      select: { id: true },
    });

    const response = await client.post(
      api('/campaigns'),
      { ...validCampaign(), serviceId: rival!.id },
      bearer(adminToken),
    );

    assert.equal(response.status, 404);
  });

  // --- Tenant isolation ----------------------------------------------------

  test('another tenant\'s campaign is neither listed nor readable', async () => {
    const list = await client.get(api('/campaigns'), bearer(adminToken));
    const ids = list.body.data.map((campaign: any) => campaign.id);
    assert.ok(!ids.includes(fixture.otherCampaignId));

    const read = await client.get(api(`/campaigns/${fixture.otherCampaignId}`), bearer(adminToken));
    assert.equal(read.status, 404);

    const write = await client.request(
      'PATCH',
      api(`/campaigns/${fixture.otherCampaignId}`),
      { name: 'Hijacked' },
      bearer(adminToken),
    );
    assert.equal(write.status, 404);

    const untouched = await getPrisma().campaign.findUnique({
      where: { id: fixture.otherCampaignId },
      select: { name: true },
    });
    assert.equal(untouched?.name, 'Rival Campaign');
  });

  // --- Editing and archiving ----------------------------------------------

  test('a campaign can be edited while it has generated nothing', async () => {
    const created = await client.post(api('/campaigns'), validCampaign(), bearer(adminToken));
    const campaignId = created.body.data.id;

    const updated = await client.request(
      'PATCH',
      api(`/campaigns/${campaignId}`),
      { qualityMode: 'HIGH_QUALITY', requestedLeads: 25 },
      bearer(adminToken),
    );

    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.qualityMode, 'HIGH_QUALITY');
    // The estimate is recomputed, not left stale.
    assert.notEqual(updated.body.data.estimatedCost, created.body.data.estimatedCost);
  });

  test('a campaign that has generated leads can no longer be edited', async () => {
    const prisma = getPrisma();
    const created = await client.post(api('/campaigns'), validCampaign(), bearer(adminToken));
    const campaignId = created.body.data.id;

    // Simulate one generated lead, as Part 6 will produce.
    const lead = await prisma.lead.create({
      data: { companyId: fixture.companyId, companyName: 'Acme Manufacturing', canonicalKey: `acme-${fixture.suffix}` },
    });
    await prisma.campaignLead.create({ data: { campaignId, leadId: lead.id } });

    const response = await client.request(
      'PATCH',
      api(`/campaigns/${campaignId}`),
      { name: 'Renamed after generation' },
      bearer(adminToken),
    );

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'CONFLICT');
    assert.equal(response.body.error.details.generatedLeads, 1);
  });

  test('archiving hides a campaign without deleting its history (BR-03)', async () => {
    const created = await client.post(api('/campaigns'), validCampaign(), bearer(adminToken));
    const campaignId = created.body.data.id;

    const archived = await client.request('DELETE', api(`/campaigns/${campaignId}`), undefined, bearer(adminToken));
    assert.equal(archived.body.data.status, 'ARCHIVED');

    const still = await getPrisma().campaign.findUnique({ where: { id: campaignId }, select: { id: true } });
    assert.ok(still, 'archiving must not delete the row');

    const list = await client.get(api('/campaigns'), bearer(adminToken));
    assert.ok(!list.body.data.some((campaign: any) => campaign.id === campaignId));

    const withArchived = await client.get(api('/campaigns?includeArchived=true'), bearer(adminToken));
    assert.ok(withArchived.body.data.some((campaign: any) => campaign.id === campaignId));
  });

  // --- Estimation (FR-CA-04, AC-03) ---------------------------------------

  test('the estimate reports cost, time and an explicit approximate flag', async () => {
    await clearBudget();
    const created = await client.post(api('/campaigns'), validCampaign(), bearer(adminToken));
    const campaignId = created.body.data.id;

    const response = await client.get(api(`/campaigns/${campaignId}/estimate`), bearer(adminToken));

    assert.equal(response.status, 200);
    const data = response.body.data;
    assert.equal(data.requestedLeads, 50);
    assert.equal(data.qualityMode, 'BALANCED');
    assert.ok(data.estimatedCost > 0);
    assert.ok(data.estimatedSeconds > 0);
    // AC-03: with no history the figure must read as an initial estimate.
    assert.equal(data.rate.basis, 'initial');
    assert.equal(data.rate.approximate, true);
    assert.ok(data.estimatedCostRange.low < data.estimatedCost);
    assert.ok(data.estimatedCostRange.high > data.estimatedCost);
  });

  test('the estimate accepts overrides without saving the campaign', async () => {
    const created = await client.post(api('/campaigns'), validCampaign(), bearer(adminToken));
    const campaignId = created.body.data.id;

    const response = await client.get(
      api(`/campaigns/${campaignId}/estimate?requestedLeads=200&qualityMode=HIGH_QUALITY`),
      bearer(adminToken),
    );

    assert.equal(response.body.data.requestedLeads, 200);
    assert.equal(response.body.data.qualityMode, 'HIGH_QUALITY');

    const unchanged = await client.get(api(`/campaigns/${campaignId}`), bearer(adminToken));
    assert.equal(unchanged.body.data.requestedLeads, 50, 'an estimate query must not mutate the campaign');
  });

  // --- Budget (BRD 7.15, BR-15) -------------------------------------------

  test('an unconfigured budget reports itself as unconfigured rather than zero', async () => {
    await clearBudget();
    const response = await client.get(api('/budget'), bearer(adminToken));

    assert.equal(response.status, 200);
    assert.equal(response.body.data.configured, false);
  });

  test('an admin sees the full budget; a sales user sees only a summary (BRD 5)', async () => {
    await setBudget(100, 120, 25);

    const admin = await client.get(api('/budget'), bearer(adminToken));
    assert.equal(admin.body.data.monthlyLimit, 100);
    assert.equal(admin.body.data.spent, 25);
    assert.equal(admin.body.data.remaining, 75);
    assert.equal(admin.body.data.utilisationPercent, 25);

    const sales = await client.get(api('/budget'), bearer(salesToken));
    assert.equal(sales.status, 200);
    assert.equal(sales.body.data.status, 'ok');
    assert.equal(sales.body.data.hasRemainingBudget, true);
    assert.equal(sales.body.data.monthlyLimit, undefined, 'sales must not see absolute amounts');
    assert.equal(sales.body.data.spent, undefined);
  });

  test('a sales user cannot change the budget', async () => {
    const response = await client.request('PUT', api('/budget'), { monthlyLimit: 999 }, bearer(salesToken));
    assert.equal(response.status, 403);
  });

  test('a hard cap below the monthly limit is rejected', async () => {
    const response = await client.request(
      'PUT',
      api('/budget'),
      { monthlyLimit: 100, hardLimit: 50 },
      bearer(adminToken),
    );

    assert.equal(response.status, 400);
    assert.ok(response.body.error.details.some((issue: any) => issue.path === 'hardLimit'));
  });

  test('the estimate refuses a run that would pass the monthly limit (BR-15)', async () => {
    // Almost exhausted: 99.99 of a 100 budget spent.
    await setBudget(100, null, 99.99);

    const created = await client.post(api('/campaigns'), validCampaign(), bearer(adminToken));
    const response = await client.get(api(`/campaigns/${created.body.data.id}/estimate`), bearer(adminToken));

    assert.equal(response.status, 200, 'asking is always allowed');
    assert.equal(response.body.data.budget.allowed, false);
    assert.equal(response.body.data.budget.reason, 'monthly-limit');
    assert.ok(response.body.data.budget.projectedSpend > 100);
  });

  test('the estimate allows a run that fits, and reports the projected spend', async () => {
    await setBudget(100, null, 1);

    const created = await client.post(api('/campaigns'), validCampaign(), bearer(adminToken));
    const response = await client.get(api(`/campaigns/${created.body.data.id}/estimate`), bearer(adminToken));

    assert.equal(response.body.data.budget.allowed, true);
    assert.equal(response.body.data.budget.reason, 'within-budget');
    assert.ok(response.body.data.budget.projectedSpend > 1);
  });

  test('an unconfigured budget never blocks work', async () => {
    await clearBudget();

    const created = await client.post(api('/campaigns'), validCampaign(), bearer(adminToken));
    const response = await client.get(api(`/campaigns/${created.body.data.id}/estimate`), bearer(adminToken));

    assert.equal(response.body.data.budget.allowed, true);
    assert.equal(response.body.data.budget.reason, 'no-budget-configured');
  });

  // --- Budget-to-Leads calculator (BRD 7.3) -------------------------------

  test('the calculator converts a monthly budget into daily, weekly and monthly leads', async () => {
    const response = await client.get(
      api('/budget/calculator?monthlyBudget=70&qualityMode=BALANCED'),
      bearer(adminToken),
    );

    assert.equal(response.status, 200);
    const data = response.body.data;

    // 70 USD at the seeded 0.07 per balanced lead is 1000 leads a month.
    assert.equal(data.leadsPerMonth, 1000);
    assert.equal(data.leadsPerDay, 33);
    assert.ok(data.leadsPerWeek > data.leadsPerDay);
    assert.equal(data.rate.basis, 'initial');
    assert.equal(data.rate.approximate, true);
    assert.ok(data.range.low < data.leadsPerMonth && data.range.high > data.leadsPerMonth);
  });

  test('a stricter quality mode buys fewer leads for the same budget (BRD 7.7)', async () => {
    const [high, balanced, more] = await Promise.all([
      client.get(api('/budget/calculator?monthlyBudget=100&qualityMode=HIGH_QUALITY'), bearer(adminToken)),
      client.get(api('/budget/calculator?monthlyBudget=100&qualityMode=BALANCED'), bearer(adminToken)),
      client.get(api('/budget/calculator?monthlyBudget=100&qualityMode=MORE_LEADS'), bearer(adminToken)),
    ]);

    assert.ok(
      high.body.data.leadsPerMonth < balanced.body.data.leadsPerMonth,
      'high quality must cost more per lead than balanced',
    );
    assert.ok(
      balanced.body.data.leadsPerMonth < more.body.data.leadsPerMonth,
      'more-leads mode must be the cheapest per lead',
    );
  });

  test('a sales user may use the calculator - it reports capacity, not spend', async () => {
    const response = await client.get(api('/budget/calculator?monthlyBudget=50'), bearer(salesToken));
    assert.equal(response.status, 200);
    assert.ok(response.body.data.leadsPerMonth > 0);
  });

  // --- Usage breakdown (BRD 7.15) -----------------------------------------

  test('usage is broken down per operation, with cost components separated', async () => {
    const response = await client.get(api('/budget/usage'), bearer(adminToken));

    assert.equal(response.status, 200);
    assert.ok('tokenCost' in response.body.data.totals);
    assert.ok('searchCost' in response.body.data.totals);
    assert.ok('totalCost' in response.body.data.totals);
    assert.ok(Array.isArray(response.body.data.byOperation));

    const sales = await client.get(api('/budget/usage'), bearer(salesToken));
    assert.equal(sales.status, 403, 'the full usage breakdown is admin-only');
  });
});
