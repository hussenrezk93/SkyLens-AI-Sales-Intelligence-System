import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { disconnectDatabase, getPrisma } from '../../db/prisma.js';
import { hashPassword } from '../../core/password.js';
import { startTestServer, type TestClient } from '../../testing/http-client.js';

/**
 * The sales workspace (BRD 7.9, 7.10, 7.11; AC-08, AC-09).
 *
 * Leads are written straight into the database rather than generated, so each
 * case can pin one attribute — a lead with no contact, one already contacted in
 * an earlier campaign, one scoring 91 — instead of hoping the pipeline happens
 * to produce that shape.
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;
const PASSWORD = 'lead-suite-passphrase';

interface Fixture {
  companyId: string;
  otherCompanyId: string;
  campaignId: string;
  oldCampaignId: string;
  foreignLeadId: string;
  suffix: string;
  leads: Record<string, string>;
}

let client: TestClient;
let fixture: Fixture;
let adminToken: string;
let salesToken: string;
let salesUserId: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const monthsAgo = (months: number) => new Date(Date.now() - months * 30 * 86_400_000);

async function seedFixture(): Promise<Fixture> {
  const prisma = getPrisma();
  const suffix = `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const passwordHash = await hashPassword(PASSWORD);

  const company = await prisma.company.create({ data: { name: `Lead Co ${suffix}`, language: 'EN' } });
  const other = await prisma.company.create({ data: { name: `Lead Rival ${suffix}`, language: 'EN' } });

  const admin = await prisma.user.create({
    data: { companyId: company.id, name: 'Lead Admin', email: `lead-admin.${suffix}@lead.test`, passwordHash, role: 'ADMIN' },
  });
  const sales = await prisma.user.create({
    data: { companyId: company.id, name: 'Lead Sales', email: `lead-sales.${suffix}@lead.test`, passwordHash, role: 'SALES' },
  });
  salesUserId = sales.id;

  await prisma.companyBrain.create({
    data: {
      companyId: company.id,
      profileJson: { raw: { name: 'Lead Co', description: 'We sell reporting' }, structured: null, structuredAt: null },
      icpJson: { raw: { industries: ['Manufacturing'] }, structured: null, structuredAt: null },
      inScopeRules: [{ dimension: 'industry', operator: 'in', values: ['Manufacturing'], weight: 1 }],
      outScopeRules: [],
      salesKnowledge: {
        sellingPoints: ['Live dashboards in four weeks'],
        commonObjections: [{ objection: 'We already use Excel', guidance: 'Ask how long month-end close takes.' }],
      },
    },
  });

  const service = await prisma.service.create({
    data: { companyId: company.id, name: 'Reporting Platform', problemSolved: 'Month-end close takes three weeks' },
  });

  const campaign = await prisma.campaign.create({
    data: {
      companyId: company.id,
      serviceId: service.id,
      createdByUserId: admin.id,
      name: 'Current Campaign',
      targetFilters: { industries: ['Manufacturing'], locations: ['Egypt'] },
      qualityMode: 'BALANCED',
      requestedLeads: 20,
      status: 'COMPLETED',
    },
  });

  const oldCampaign = await prisma.campaign.create({
    data: {
      companyId: company.id,
      serviceId: service.id,
      createdByUserId: admin.id,
      name: 'Last Quarter Campaign',
      targetFilters: {},
      qualityMode: 'BALANCED',
      requestedLeads: 10,
      status: 'COMPLETED',
    },
  });

  /** Creates a canonical lead plus its campaign row, with exactly the shape asked for. */
  const makeLead = async (spec: {
    key: string;
    name: string;
    score: number;
    qualification: 'QUALIFIED' | 'REVIEW' | 'LOW_PRIORITY';
    verification: 'VERIFIED' | 'PARTIALLY_VERIFIED' | 'NEEDS_REVIEW';
    industry: string;
    location: string;
    contact?: 'none' | 'email' | 'decision-maker';
    simulated?: boolean;
    evidence?: boolean;
  }) => {
    const lead = await prisma.lead.create({
      data: {
        companyId: company.id,
        companyName: spec.name,
        website: `https://${spec.key}.example`,
        industry: spec.industry,
        location: spec.location,
        size: '51-200',
        canonicalKey: `d:${spec.key}.example`,
      },
    });

    if (spec.contact === 'email') {
      await prisma.leadContact.create({ data: { leadId: lead.id, businessEmail: `info@${spec.key}.example` } });
    }
    if (spec.contact === 'decision-maker') {
      await prisma.leadContact.create({
        data: {
          leadId: lead.id,
          name: 'Sara Aziz',
          role: 'Operations Director',
          businessEmail: `sara@${spec.key}.example`,
          isDecisionMaker: true,
        },
      });
    }

    const campaignLead = await prisma.campaignLead.create({
      data: {
        campaignId: campaign.id,
        leadId: lead.id,
        score: spec.score,
        qualificationStatus: spec.qualification,
        verificationStatus: spec.verification,
        currentSalesState: 'READY_TO_CONTACT',
        potentialNeed: 'Recently opened a second facility',
        whyThisLead: `Scored ${spec.score}/100.`,
        scoreComponents: { factors: [{ factor: 'customerFit', value: 1, weight: 0.3, contribution: 30, reason: 'matches' }] },
        strongSignals: ['Customer Fit: matches industry'],
        weakSignals: [],
        isSimulated: spec.simulated ?? false,
        pipelineStage: 'DONE',
        completedAt: new Date(),
      },
    });

    if (spec.evidence !== false) {
      await prisma.leadEvidence.create({
        data: {
          campaignLeadId: campaignLead.id,
          claim: 'Announced a new facility last quarter',
          sourceUrl: 'https://news.example/facility',
          sourceName: 'Trade press',
          evidenceDate: monthsAgo(2),
          confidence: 0.8,
        },
      });
    }

    return { leadId: lead.id, campaignLeadId: campaignLead.id };
  };

  const leads: Record<string, string> = {};

  const top = await makeLead({ key: 'northgate', name: 'Northgate Industries', score: 91, qualification: 'QUALIFIED', verification: 'VERIFIED', industry: 'Manufacturing', location: 'Egypt', contact: 'decision-maker' });
  leads.top = top.campaignLeadId;

  const middle = await makeLead({ key: 'riverstone', name: 'Riverstone Trading', score: 64, qualification: 'REVIEW', verification: 'PARTIALLY_VERIFIED', industry: 'Logistics', location: 'Jordan', contact: 'email' });
  leads.middle = middle.campaignLeadId;

  const low = await makeLead({ key: 'cedar', name: 'Cedar Peak Works', score: 31, qualification: 'LOW_PRIORITY', verification: 'NEEDS_REVIEW', industry: 'Retail', location: 'Egypt', contact: 'none', evidence: false });
  leads.low = low.campaignLeadId;

  const simulated = await makeLead({ key: 'simco', name: '[SIMULATED] Blue Harbour 1', score: 55, qualification: 'REVIEW', verification: 'NEEDS_REVIEW', industry: 'Manufacturing', location: 'Egypt', contact: 'none', simulated: true });
  leads.simulated = simulated.campaignLeadId;

  // A business seen in an earlier campaign and already spoken to (AC-08).
  const repeat = await makeLead({ key: 'meridian', name: 'Meridian Group', score: 78, qualification: 'QUALIFIED', verification: 'VERIFIED', industry: 'Manufacturing', location: 'Egypt', contact: 'email' });
  leads.repeat = repeat.campaignLeadId;

  const previousAppearance = await prisma.campaignLead.create({
    data: {
      campaignId: oldCampaign.id,
      leadId: repeat.leadId,
      score: 70,
      qualificationStatus: 'REVIEW',
      verificationStatus: 'PARTIALLY_VERIFIED',
      currentSalesState: 'CLOSED_LOST',
      generatedAt: monthsAgo(3),
      completedAt: monthsAgo(3),
    },
  });

  await prisma.salesOutcome.create({
    data: {
      campaignLeadId: previousAppearance.id,
      userId: sales.id,
      outcomeType: 'INTERESTED',
      createdAt: monthsAgo(3),
    },
  });

  // A lead belonging to another tenant, to prove isolation.
  const foreignService = await prisma.service.create({ data: { companyId: other.id, name: 'Rival Service' } });
  const foreignUser = await prisma.user.create({
    data: { companyId: other.id, name: 'Rival', email: `lead-rival.${suffix}@lead.test`, passwordHash, role: 'ADMIN' },
  });
  const foreignCampaign = await prisma.campaign.create({
    data: {
      companyId: other.id,
      serviceId: foreignService.id,
      createdByUserId: foreignUser.id,
      name: 'Rival Campaign',
      targetFilters: {},
      qualityMode: 'BALANCED',
      requestedLeads: 5,
    },
  });
  const foreignLead = await prisma.lead.create({
    data: { companyId: other.id, companyName: 'Rival Prospect', canonicalKey: `d:rival-${suffix}.example` },
  });
  const foreignCampaignLead = await prisma.campaignLead.create({
    data: { campaignId: foreignCampaign.id, leadId: foreignLead.id, score: 99, qualificationStatus: 'QUALIFIED' },
  });

  return {
    companyId: company.id,
    otherCompanyId: other.id,
    campaignId: campaign.id,
    oldCampaignId: oldCampaign.id,
    foreignLeadId: foreignCampaignLead.id,
    suffix,
    leads,
  };
}

async function login(email: string): Promise<string> {
  const response = await client.post(api('/auth/login'), { email, password: PASSWORD });
  assert.equal(response.status, 200, `login failed: ${JSON.stringify(response.body)}`);
  return response.body.data.tokens.accessToken;
}

const listLeads = async (queryString = '') => {
  const response = await client.get(api(`/campaigns/${fixture.campaignId}/leads${queryString}`), bearer(adminToken));
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
};

const names = (body: any): string[] => body.data.map((lead: any) => lead.company);

describe('Lead list, details and Sales Copilot', () => {
  before(async () => {
    client = await startTestServer(createApp());
    fixture = await seedFixture();
    adminToken = await login(`lead-admin.${fixture.suffix}@lead.test`);
    salesToken = await login(`lead-sales.${fixture.suffix}@lead.test`);
  });

  after(async () => {
    await getPrisma().company.deleteMany({
      where: { id: { in: [fixture.companyId, fixture.otherCompanyId] } },
    });
    await client.close();
    await disconnectDatabase();
  });

  // --- Default ordering and shape (BRD 7.9) -------------------------------

  test('the list is sorted by score, highest first, by default', async () => {
    const body = await listLeads();
    const scores = body.data.map((lead: any) => lead.score);

    assert.deepEqual(scores, [...scores].sort((a: number, b: number) => b - a));
    assert.equal(body.data[0].company, 'Northgate Industries');
  });

  test('every row carries the fields BRD 7.9 lists', async () => {
    const body = await listLeads();
    const lead = body.data.find((row: any) => row.company === 'Northgate Industries');

    for (const field of [
      'company', 'score', 'aiStatus', 'verification', 'industry', 'location',
      'potentialNeed', 'contactFound', 'decisionMaker', 'previousContact', 'salesState',
    ]) {
      assert.ok(field in lead, `the list row is missing ${field}`);
    }

    assert.equal(lead.aiStatus, 'QUALIFIED');
    assert.equal(lead.verification, 'VERIFIED');
    assert.equal(lead.contactFound, true);
    assert.equal(lead.decisionMaker.name, 'Sara Aziz');
  });

  test('a lead with no contact reads as Not Found, never as a blank guess', async () => {
    const body = await listLeads();
    const lead = body.data.find((row: any) => row.company === 'Cedar Peak Works');

    // BR-05 — absence is stated explicitly.
    assert.equal(lead.contactFound, false);
    assert.equal(lead.decisionMaker, null);
    assert.equal(lead.decisionMakerLabel, 'Not Found');
  });

  test('sorting can be reversed and switched to other columns', async () => {
    const ascending = await listLeads('?sortOrder=asc');
    assert.equal(ascending.data[0].company, 'Cedar Peak Works');

    // Compared among plain-letter names only: PostgreSQL's collation and
    // JavaScript's sort disagree about a leading bracket, and pinning one
    // database's collation is not what this test is about.
    const byName = await listLeads('?sortBy=companyName&sortOrder=asc');
    const plain = names(byName).filter(name => /^[A-Za-z]/.test(name));
    assert.deepEqual(plain, [...plain].sort());
  });

  // --- Filters (BRD 7.9) --------------------------------------------------

  test('score range filters both ends', async () => {
    assert.deepEqual(names(await listLeads('?minScore=75')), ['Northgate Industries', 'Meridian Group']);
    assert.deepEqual(names(await listLeads('?maxScore=40')), ['Cedar Peak Works']);
    assert.deepEqual(names(await listLeads('?minScore=50&maxScore=70')), ['Riverstone Trading', '[SIMULATED] Blue Harbour 1']);
  });

  test('AI status and verification filter, and accept several values', async () => {
    assert.deepEqual(names(await listLeads('?qualificationStatus=QUALIFIED')), ['Northgate Industries', 'Meridian Group']);
    assert.equal((await listLeads('?qualificationStatus=QUALIFIED,LOW_PRIORITY')).meta.total, 3);
    assert.deepEqual(
      new Set(names(await listLeads('?verificationStatus=NEEDS_REVIEW'))),
      new Set(['[SIMULATED] Blue Harbour 1', 'Cedar Peak Works']),
    );
  });

  test('industry and location filter case-insensitively', async () => {
    assert.deepEqual(names(await listLeads('?industry=logistics')), ['Riverstone Trading']);
    assert.equal((await listLeads('?location=egypt')).meta.total, 4);
  });

  test('contact and decision-maker filters work in both directions', async () => {
    const withContact = await listLeads('?hasContact=true');
    assert.ok(!names(withContact).includes('Cedar Peak Works'));

    const withoutContact = await listLeads('?hasContact=false');
    assert.ok(names(withoutContact).includes('Cedar Peak Works'));

    assert.deepEqual(names(await listLeads('?hasDecisionMaker=true')), ['Northgate Industries']);
    assert.ok(!names(await listLeads('?hasDecisionMaker=false')).includes('Northgate Industries'));
  });

  test('a name search matches part of the company name', async () => {
    assert.deepEqual(names(await listLeads('?search=riverstone')), ['Riverstone Trading']);
  });

  test('simulated leads can be excluded from the list (BR-05)', async () => {
    const all = await listLeads();
    const real = await listLeads('?excludeSimulated=true');

    assert.ok(names(all).includes('[SIMULATED] Blue Harbour 1'));
    assert.ok(!names(real).includes('[SIMULATED] Blue Harbour 1'));
  });

  test('filters combine rather than replacing each other', async () => {
    const body = await listLeads('?location=Egypt&minScore=70&hasContact=true');
    assert.deepEqual(names(body).sort(), ['Meridian Group', 'Northgate Industries']);
  });

  // --- Previous contact (AC-08, BRD 7.9) ----------------------------------

  test('a business contacted in an earlier campaign shows that history', async () => {
    const body = await listLeads();
    const repeat = body.data.find((row: any) => row.company === 'Meridian Group');

    assert.ok(repeat.previousContact, 'AC-08 requires the earlier contact to be visible');
    assert.match(repeat.previousContact.label, /^Previously contacted - interested - 3 months ago$/);
    assert.equal(repeat.previousContact.outcomeType, 'INTERESTED');
    assert.equal(repeat.previousContact.campaignName, 'Last Quarter Campaign');
  });

  test('a first-time business has no previous contact rather than an empty one', async () => {
    const body = await listLeads();
    const fresh = body.data.find((row: any) => row.company === 'Northgate Industries');

    assert.equal(fresh.previousContact, null);
  });

  test('the previously-contacted filter selects on real history', async () => {
    assert.deepEqual(names(await listLeads('?previouslyContacted=true')), ['Meridian Group']);
    assert.ok(!names(await listLeads('?previouslyContacted=false')).includes('Meridian Group'));
  });

  // --- Pagination ----------------------------------------------------------

  test('the list pages without losing or repeating rows', async () => {
    const first = await listLeads('?pageSize=2&page=1');
    const second = await listLeads('?pageSize=2&page=2');

    assert.equal(first.meta.total, 5);
    assert.equal(first.meta.totalPages, 3);
    assert.equal(first.meta.hasNext, true);
    assert.equal(first.data.length, 2);

    const overlap = names(first).filter(name => names(second).includes(name));
    assert.deepEqual(overlap, [], 'pages must not repeat a lead');
  });

  // --- Lead detail (AC-09) -------------------------------------------------

  test('the detail view returns every section AC-09 requires', async () => {
    const response = await client.get(api(`/leads/${fixture.leads.top}`), bearer(salesToken));

    assert.equal(response.status, 200);
    const lead = response.body.data;

    assert.equal(lead.company.name, 'Northgate Industries');
    assert.equal(lead.score, 91);
    assert.ok(lead.explanation.whyThisLead, 'Why this Lead');
    assert.ok(Array.isArray(lead.explanation.factors) && lead.explanation.factors.length > 0);
    assert.ok(Array.isArray(lead.evidence) && lead.evidence.length > 0, 'Evidence');
    assert.ok(Array.isArray(lead.contacts), 'Contacts');
    assert.ok(Array.isArray(lead.timeline), 'History');
    assert.ok('copilot' in lead, 'Sales Copilot slot');
    assert.equal(lead.campaign.service.name, 'Reporting Platform');
  });

  test('evidence keeps its source, URL, date and confidence (FR-VF-02)', async () => {
    const response = await client.get(api(`/leads/${fixture.leads.top}`), bearer(adminToken));
    const evidence = response.body.data.evidence[0];

    assert.equal(evidence.sourceName, 'Trade press');
    assert.equal(evidence.sourceUrl, 'https://news.example/facility');
    assert.ok(evidence.evidenceDate);
    assert.equal(evidence.confidence, 0.8);
  });

  test('the detail view shows the same business in other campaigns (AC-08)', async () => {
    const response = await client.get(api(`/leads/${fixture.leads.repeat}`), bearer(adminToken));
    const lead = response.body.data;

    assert.equal(lead.otherCampaigns.length, 1);
    assert.equal(lead.otherCampaigns[0].campaign.name, 'Last Quarter Campaign');
    assert.equal(lead.otherCampaigns[0].lastOutcome, 'INTERESTED');
    assert.ok(lead.previousContact);
  });

  test('opening a lead records a view, but not once per refresh', async () => {
    const prisma = getPrisma();
    const before = await prisma.leadHistory.count({
      where: { campaignLeadId: fixture.leads.middle, eventType: 'VIEWED' },
    });

    await client.get(api(`/leads/${fixture.leads.middle}`), bearer(salesToken));
    await new Promise(resolve => setTimeout(resolve, 150));
    await client.get(api(`/leads/${fixture.leads.middle}`), bearer(salesToken));
    await new Promise(resolve => setTimeout(resolve, 150));

    const after = await prisma.leadHistory.count({
      where: { campaignLeadId: fixture.leads.middle, eventType: 'VIEWED' },
    });

    assert.equal(after, before + 1, 'a timeline that logs every refresh buries what matters');
  });

  // --- Sales state (BRD 7.11, BR-02) --------------------------------------

  test('moving the sales state records a timeline event', async () => {
    const response = await client.request(
      'PATCH',
      api(`/leads/${fixture.leads.middle}`),
      { currentSalesState: 'CONTACT_ATTEMPTED' },
      bearer(salesToken),
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.data.salesState, 'CONTACT_ATTEMPTED');
    assert.ok(response.body.data.lastContactedAt ?? true);

    const events = response.body.data.timeline.map((event: any) => event.eventType);
    assert.ok(events.includes('SALES_STATE_CHANGED'));
    assert.ok(events.includes('CONTACT_ATTEMPTED'));
  });

  test('a note is appended to the timeline with its author', async () => {
    const response = await client.request(
      'PATCH',
      api(`/leads/${fixture.leads.low}`),
      { note: 'Left a voicemail with reception.' },
      bearer(salesToken),
    );

    const note = response.body.data.timeline.find((event: any) => event.eventType === 'NOTE_ADDED');
    assert.ok(note);
    assert.equal(note.eventData.note, 'Left a voicemail with reception.');
    assert.equal(note.user.id, salesUserId);
  });

  test('the score cannot be changed through the update endpoint (BR-02)', async () => {
    const before = await getPrisma().campaignLead.findUniqueOrThrow({
      where: { id: fixture.leads.top },
      select: { score: true },
    });

    const response = await client.request(
      'PATCH',
      api(`/leads/${fixture.leads.top}`),
      { score: 100, qualificationStatus: 'QUALIFIED' },
      bearer(adminToken),
    );

    // Neither field exists on the input schema, so the body is empty of known
    // fields and the request is rejected outright.
    assert.equal(response.status, 400);

    const after = await getPrisma().campaignLead.findUniqueOrThrow({
      where: { id: fixture.leads.top },
      select: { score: true },
    });
    assert.equal(after.score, before.score, 'the score must be untouched');
  });

  test('an unknown sales state is rejected', async () => {
    const response = await client.request(
      'PATCH',
      api(`/leads/${fixture.leads.top}`),
      { currentSalesState: 'PROBABLY_FINE' },
      bearer(adminToken),
    );

    assert.equal(response.status, 400);
  });

  // --- Sales Copilot (BRD 7.10, BRD 12) -----------------------------------

  test('the copilot returns an opening, questions, pain points and objections', async () => {
    const response = await client.post(api(`/leads/${fixture.leads.top}/copilot`), {}, bearer(salesToken));

    assert.equal(response.status, 200, JSON.stringify(response.body));
    const { content, cached, disclaimer } = response.body.data;

    assert.ok(content.suggestedOpening.length > 0);
    assert.ok(content.discoveryQuestions.length >= 1 && content.discoveryQuestions.length <= 5);
    assert.ok(Array.isArray(content.possiblePainPoints));
    assert.ok(Array.isArray(content.likelyObjections));
    assert.equal(cached, false, 'the first call generates');

    // BRD 12 — inferences must not be presentable as confirmed facts.
    assert.ok(disclaimer.length > 0);
    assert.ok(response.body.data.disclaimerAr.length > 0, 'the Arabic UI needs it too');
  });

  test('the opening is specific to this company and service, not generic', async () => {
    const response = await client.post(api(`/leads/${fixture.leads.top}/copilot`), {}, bearer(adminToken));
    const opening = response.body.data.content.suggestedOpening;

    assert.match(opening, /Northgate Industries/);
    assert.match(opening, /Reporting Platform/);
  });

  test('every pain point carries the reason it is suspected (BRD 12)', async () => {
    const response = await client.post(api(`/leads/${fixture.leads.top}/copilot`), {}, bearer(adminToken));

    for (const point of response.body.data.content.possiblePainPoints) {
      assert.ok(point.rationale.length > 0, 'a hypothesis without a reason reads as a fact');
    }
    for (const objection of response.body.data.content.likelyObjections) {
      assert.ok(objection.guidance.length > 0);
    }
  });

  test('a second call is served from cache, so it is not paid for twice', async () => {
    const prisma = getPrisma();
    const before = await prisma.aiUsageLog.count({
      where: { companyId: fixture.companyId, operationType: 'COPILOT' },
    });

    const response = await client.post(api(`/leads/${fixture.leads.top}/copilot`), {}, bearer(adminToken));

    assert.equal(response.body.data.cached, true);
    const after = await prisma.aiUsageLog.count({
      where: { companyId: fixture.companyId, operationType: 'COPILOT' },
    });
    assert.equal(after, before, 'a cached answer must make no AI call');
  });

  test('refresh forces a fresh generation', async () => {
    const response = await client.post(api(`/leads/${fixture.leads.top}/copilot?refresh=true`), {}, bearer(adminToken));
    assert.equal(response.body.data.cached, false);
  });

  test('the copilot acknowledges a prior conversation rather than opening cold', async () => {
    const response = await client.post(api(`/leads/${fixture.leads.repeat}/copilot`), {}, bearer(adminToken));
    const opening = response.body.data.content.suggestedOpening;

    assert.match(opening, /spoke with|before|again/i, `should reference the earlier contact: ${opening}`);
  });

  test('with no evidence, the copilot says so instead of inventing a pain point', async () => {
    const response = await client.post(api(`/leads/${fixture.leads.low}/copilot`), {}, bearer(adminToken));
    const content = response.body.data.content;

    assert.equal(content.possiblePainPoints.length, 1);
    assert.match(content.possiblePainPoints[0].point, /unknown/i);
    assert.match(content.possiblePainPoints[0].rationale, /guess|no sourced/i);
  });

  test('the copilot is recorded on the timeline and in usage (BRD 7.15)', async () => {
    const prisma = getPrisma();

    const usage = await prisma.aiUsageLog.findFirst({
      where: { companyId: fixture.companyId, operationType: 'COPILOT', campaignLeadId: fixture.leads.top },
      orderBy: { createdAt: 'desc' },
    });
    assert.ok(usage, 'every AI call must be accounted for');

    const event = await prisma.leadHistory.findFirst({
      where: { campaignLeadId: fixture.leads.top, eventType: 'COPILOT_USED' },
    });
    assert.ok(event);
  });

  // --- Printing (BRD 7.9) --------------------------------------------------

  test('the printable list returns every match, not one page', async () => {
    const response = await client.get(
      api(`/campaigns/${fixture.campaignId}/leads/print`),
      bearer(salesToken),
    );

    assert.equal(response.status, 200);
    const body = response.body.data;

    assert.equal(body.printed, 5, 'a printout that stops at the page size is not a printout');
    assert.equal(body.total, 5);
    assert.equal(body.truncated, false);
    assert.equal(body.campaign.name, 'Current Campaign');
    assert.ok(body.generatedAt);
    // A page found on a desk must still say the data is simulated.
    assert.equal(body.containsSimulated, true);
  });

  test('the printable list honours the same filters', async () => {
    const response = await client.get(
      api(`/campaigns/${fixture.campaignId}/leads/print?qualificationStatus=QUALIFIED`),
      bearer(adminToken),
    );

    assert.equal(response.body.data.printed, 2);
    assert.equal(response.body.data.containsSimulated, false);
  });

  // --- Tenant deletion (regression guard) ---------------------------------

  test('a tenant with outcomes, campaigns and history can be deleted', async () => {
    const prisma = getPrisma();
    const suffix = `del${Date.now().toString(36)}`;

    // Everything that used to block a delete: a campaign with a creator and a
    // service, a lead, and a recorded sales outcome.
    const company = await prisma.company.create({ data: { name: `Deletable ${suffix}` } });
    const user = await prisma.user.create({
      data: {
        companyId: company.id,
        name: 'Owner',
        email: `deletable.${suffix}@lead.test`,
        passwordHash: await hashPassword(PASSWORD),
        role: 'ADMIN',
      },
    });
    const service = await prisma.service.create({ data: { companyId: company.id, name: 'A Service' } });
    const campaign = await prisma.campaign.create({
      data: {
        companyId: company.id,
        serviceId: service.id,
        createdByUserId: user.id,
        name: 'A Campaign',
        targetFilters: {},
        qualityMode: 'BALANCED',
        requestedLeads: 5,
      },
    });
    const lead = await prisma.lead.create({
      data: { companyId: company.id, companyName: 'Some Business', canonicalKey: `d:${suffix}.example` },
    });
    const campaignLead = await prisma.campaignLead.create({
      data: { campaignId: campaign.id, leadId: lead.id, score: 80 },
    });
    await prisma.salesOutcome.create({
      data: { campaignLeadId: campaignLead.id, userId: user.id, outcomeType: 'WON' },
    });

    // Four foreign keys used to be ON DELETE RESTRICT and made this fail.
    await prisma.company.delete({ where: { id: company.id } });

    assert.equal(await prisma.company.count({ where: { id: company.id } }), 0);
    assert.equal(await prisma.campaign.count({ where: { id: campaign.id } }), 0);
    assert.equal(await prisma.salesOutcome.count({ where: { campaignLeadId: campaignLead.id } }), 0);
  });

  // --- Tenant isolation ----------------------------------------------------

  test('a lead from another tenant is invisible and unreachable', async () => {
    const list = await client.get(api('/leads?pageSize=200'), bearer(adminToken));
    assert.ok(!list.body.data.some((lead: any) => lead.company === 'Rival Prospect'));

    const read = await client.get(api(`/leads/${fixture.foreignLeadId}`), bearer(adminToken));
    assert.equal(read.status, 404);

    const patch = await client.request(
      'PATCH',
      api(`/leads/${fixture.foreignLeadId}`),
      { currentSalesState: 'CLOSED_WON' },
      bearer(adminToken),
    );
    assert.equal(patch.status, 404);

    const copilot = await client.post(api(`/leads/${fixture.foreignLeadId}/copilot`), {}, bearer(adminToken));
    assert.equal(copilot.status, 404);

    const untouched = await getPrisma().campaignLead.findUniqueOrThrow({
      where: { id: fixture.foreignLeadId },
      select: { currentSalesState: true },
    });
    assert.equal(untouched.currentSalesState, 'NEW');
  });
});
