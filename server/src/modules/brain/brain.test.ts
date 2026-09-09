import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { disconnectDatabase, getPrisma } from '../../db/prisma.js';
import { hashPassword } from '../../core/password.js';
import { startTestServer, type TestClient } from '../../testing/http-client.js';

/**
 * Company Brain, services and AI structuring (BRD 7.1, AC-01).
 *
 * Runs against the mock AI provider, so the structuring path is exercised
 * without a key, a network call or a bill.
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;
const PASSWORD = 'brain-suite-passphrase';

interface Fixture {
  companyId: string;
  otherCompanyId: string;
  otherServiceId: string;
  suffix: string;
}

let client: TestClient;
let fixture: Fixture;
let adminToken: string;
let salesToken: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const validBrain = {
  profile: {
    name: 'Northwind Consulting',
    industry: 'Professional Services',
    description: 'We help mid-market manufacturers modernise their supply chain reporting.',
    websites: ['https://northwind.example'],
    businessModel: 'B2B' as const,
    targetSummary: 'Manufacturers with 50-500 staff running spreadsheet-based reporting.',
  },
  icp: {
    customerType: 'B2B' as const,
    industries: ['Manufacturing', 'Logistics'],
    companySizes: ['51-200', '201-500'],
    locations: ['Egypt', 'Jordan'],
    buyerRoles: ['Operations Director', 'CFO'],
    importantTraits: ['Runs multiple warehouses', 'No BI tooling in place'],
  },
  inScopeRules: [{ dimension: 'industry', operator: 'in' as const, values: ['Manufacturing', 'Logistics'], weight: 1 }],
  outScopeRules: [
    { dimension: 'companySize', operator: 'in' as const, values: ['1-10'], weight: 1, reason: 'Too small to fund a project' },
  ],
  salesKnowledge: {
    sellingPoints: ['Reporting live in four weeks'],
    commonObjections: [{ objection: 'We already have Excel', guidance: 'Ask how long month-end close takes.' }],
    pastWinnerPatterns: ['Recently opened a second facility'],
    competitors: ['In-house BI teams'],
  },
};

async function seedFixture(): Promise<Fixture> {
  const prisma = getPrisma();
  const suffix = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const passwordHash = await hashPassword(PASSWORD);

  const company = await prisma.company.create({ data: { name: `Brain Co ${suffix}`, language: 'EN' } });
  const other = await prisma.company.create({ data: { name: `Other Co ${suffix}`, language: 'EN' } });

  await prisma.user.create({
    data: { companyId: company.id, name: 'Brain Admin', email: `brain-admin.${suffix}@brain.test`, passwordHash, role: 'ADMIN' },
  });
  await prisma.user.create({
    data: { companyId: company.id, name: 'Brain Sales', email: `brain-sales.${suffix}@brain.test`, passwordHash, role: 'SALES' },
  });

  // A service belonging to the *other* tenant, used to prove isolation.
  const otherService = await prisma.service.create({
    data: { companyId: other.id, name: 'Foreign Service', description: 'Belongs to another tenant' },
  });

  return { companyId: company.id, otherCompanyId: other.id, otherServiceId: otherService.id, suffix };
}

async function login(email: string): Promise<string> {
  const response = await client.post(api('/auth/login'), { email, password: PASSWORD });
  assert.equal(response.status, 200, `login failed: ${JSON.stringify(response.body)}`);
  return response.body.data.tokens.accessToken;
}

describe('Company Brain and services', () => {
  before(async () => {
    client = await startTestServer(createApp());
    fixture = await seedFixture();
    adminToken = await login(`brain-admin.${fixture.suffix}@brain.test`);
    salesToken = await login(`brain-sales.${fixture.suffix}@brain.test`);
  });

  after(async () => {
    await getPrisma().company.deleteMany({
      where: { id: { in: [fixture.companyId, fixture.otherCompanyId] } },
    });
    await client.close();
    await disconnectDatabase();
  });

  // --- Readiness (AC-01) ---------------------------------------------------

  test('a fresh tenant is not ready to run a campaign', async () => {
    const response = await client.get(api('/company/readiness'), bearer(adminToken));

    assert.equal(response.status, 200);
    assert.equal(response.body.data.hasBrain, false);
    assert.equal(response.body.data.hasActiveService, false);
    assert.equal(response.body.data.readyForCampaign, false);
  });

  test('the brain reads as 404 before it is created', async () => {
    const response = await client.get(api('/company/brain'), bearer(adminToken));
    assert.equal(response.status, 404);
  });

  // --- Authorisation (BRD 5) ----------------------------------------------

  test('sales users can read the brain but not change it', async () => {
    const write = await client.request('PUT', api('/company/brain'), validBrain, bearer(salesToken));
    assert.equal(write.status, 403);
    assert.deepEqual(write.body.error.details.requiredPermissions, ['brain:edit']);
  });

  test('sales users can read services but not create them', async () => {
    const create = await client.post(api('/services'), { name: 'Nope' }, bearer(salesToken));
    assert.equal(create.status, 403);

    const list = await client.get(api('/services'), bearer(salesToken));
    assert.equal(list.status, 200);
  });

  // --- Validation (BRD 7.1 form table) ------------------------------------

  test('a brain without fit rules or industries is rejected with field paths', async () => {
    const response = await client.request(
      'PUT',
      api('/company/brain'),
      { ...validBrain, inScopeRules: [], icp: { ...validBrain.icp, industries: [] } },
      bearer(adminToken),
    );

    assert.equal(response.status, 400);
    const paths = response.body.error.details.map((issue: any) => issue.path);
    assert.ok(paths.includes('inScopeRules'), `expected inScopeRules in ${JSON.stringify(paths)}`);
    assert.ok(paths.includes('icp.industries'), `expected icp.industries in ${JSON.stringify(paths)}`);
  });

  // --- Create and read -----------------------------------------------------

  test('an admin can save the brain and read it back unchanged', async () => {
    const saved = await client.request('PUT', api('/company/brain'), validBrain, bearer(adminToken));
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.profile.name, 'Northwind Consulting');
    assert.equal(saved.body.data.isStructured, false);

    const read = await client.get(api('/company/brain'), bearer(adminToken));
    assert.deepEqual(read.body.data.icp.industries, ['Manufacturing', 'Logistics']);
    assert.equal(read.body.data.outScopeRules[0].reason, 'Too small to fund a project');
  });

  test('a patch replaces only the section it names', async () => {
    const response = await client.request(
      'PATCH',
      api('/company/brain'),
      { salesKnowledge: { sellingPoints: ['Replaced'], commonObjections: [], pastWinnerPatterns: [], competitors: [] } },
      bearer(adminToken),
    );

    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data.salesKnowledge.sellingPoints, ['Replaced']);
    assert.equal(response.body.data.profile.name, 'Northwind Consulting', 'the profile must be untouched');
  });

  // --- Services ------------------------------------------------------------

  test('services can be created, listed, updated and retired', async () => {
    const created = await client.post(
      api('/services'),
      { name: 'Supply Chain Reporting', description: 'Live dashboards', priceRange: '$4k-12k', problemSolved: 'Month-end close takes three weeks' },
      bearer(adminToken),
    );
    assert.equal(created.status, 201);
    const serviceId = created.body.data.id;

    const duplicate = await client.post(api('/services'), { name: 'Supply Chain Reporting' }, bearer(adminToken));
    assert.equal(duplicate.status, 409);

    const updated = await client.request('PATCH', api(`/services/${serviceId}`), { keyBenefit: 'Four-week delivery' }, bearer(adminToken));
    assert.equal(updated.body.data.keyBenefit, 'Four-week delivery');

    const retired = await client.request('DELETE', api(`/services/${serviceId}`), undefined, bearer(adminToken));
    assert.equal(retired.body.data.isActive, false, 'retiring must deactivate, not delete');

    // Retired services are hidden by default so campaigns cannot pick them.
    const active = await client.get(api('/services'), bearer(adminToken));
    assert.ok(!active.body.data.some((service: any) => service.id === serviceId));

    const all = await client.get(api('/services?includeInactive=true'), bearer(adminToken));
    assert.ok(all.body.data.some((service: any) => service.id === serviceId));

    // Restore it for the structuring test below.
    await client.request('PATCH', api(`/services/${serviceId}`), { isActive: true }, bearer(adminToken));
  });

  test('a service belonging to another tenant is not reachable', async () => {
    const read = await client.get(api(`/services/${fixture.otherServiceId}`), bearer(adminToken));
    assert.equal(read.status, 404, 'cross-tenant reads must look like absence');

    const write = await client.request(
      'PATCH',
      api(`/services/${fixture.otherServiceId}`),
      { name: 'Hijacked' },
      bearer(adminToken),
    );
    assert.equal(write.status, 404);

    const untouched = await getPrisma().service.findUnique({
      where: { id: fixture.otherServiceId },
      select: { name: true },
    });
    assert.equal(untouched?.name, 'Foreign Service');
  });

  // --- AI structuring (FR-CB-05) ------------------------------------------

  test('structuring derives a profile without overwriting what the user typed', async () => {
    const response = await client.post(api('/company/brain/structure'), undefined, bearer(adminToken));

    assert.equal(response.status, 200, JSON.stringify(response.body));
    const { brain, meta } = response.body.data;

    // FR-CB-05: the original input survives untouched.
    assert.equal(brain.profile.name, 'Northwind Consulting');
    assert.equal(brain.profile.description, validBrain.profile.description);
    assert.deepEqual(brain.icp.industries, ['Manufacturing', 'Logistics']);

    // ...and the derived view sits beside it.
    assert.equal(brain.isStructured, true);
    assert.ok(brain.structured.profile.searchContext);
    assert.deepEqual(brain.structured.profile.idealCustomerProfile.industries, ['Manufacturing', 'Logistics']);

    // Without a real key the answer is simulated, and says so.
    assert.equal(meta.simulated, true);
    assert.equal(meta.provider, 'mock');
    assert.equal(meta.costUsd, 0);
  });

  test('structuring records an AI usage row for cost tracking (BRD 7.15)', async () => {
    const usage = await getPrisma().aiUsageLog.findFirst({
      where: { companyId: fixture.companyId, operationType: 'BRAIN_STRUCTURING' },
      orderBy: { createdAt: 'desc' },
    });

    assert.ok(usage, 'an ai_usage_logs row must be written for every AI call');
    assert.equal(usage.provider, 'mock');
    assert.ok(usage.inputTokens > 0);
    assert.ok(usage.outputTokens > 0);
  });

  test('the tenant is ready for a campaign once brain and service exist', async () => {
    const response = await client.get(api('/company/readiness'), bearer(adminToken));

    assert.equal(response.body.data.hasBrain, true);
    assert.equal(response.body.data.hasFitRules, true);
    assert.equal(response.body.data.hasActiveService, true);
    assert.equal(response.body.data.readyForCampaign, true);
    assert.equal(response.body.data.aiSimulated, true);
  });
});
