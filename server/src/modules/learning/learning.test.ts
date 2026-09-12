import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { disconnectDatabase, getPrisma } from '../../db/prisma.js';
import { hashPassword } from '../../core/password.js';
import { startTestServer, type TestClient } from '../../testing/http-client.js';
import { aggregateCluster, patternKeyFor, stageFor } from './learning.service.js';
import { applyRulesToCandidate, applyRulesToQuery, type ActiveRule } from './rules.service.js';
import { ACCEPTABLE_STAGE, DEFAULT_THRESHOLDS } from './learning.schemas.js';

/**
 * The learning engine (BRD 7.13; BR-10, BR-11; AC-13).
 *
 * The property under test throughout is governance: repetition is required
 * before anything is proposed, an Admin is required before anything applies,
 * and what applies only ever affects future work.
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;
const PASSWORD = 'learning-suite-passphrase';

interface Fixture {
  companyId: string;
  otherCompanyId: string;
  campaignId: string;
  leadIds: string[];
  suffix: string;
}

let client: TestClient;
let fixture: Fixture;
let adminToken: string;
let salesToken: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function seedFixture(): Promise<Fixture> {
  const prisma = getPrisma();
  const suffix = `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const passwordHash = await hashPassword(PASSWORD);

  const company = await prisma.company.create({ data: { name: `Learn Co ${suffix}` } });
  const other = await prisma.company.create({ data: { name: `Learn Rival ${suffix}` } });

  const admin = await prisma.user.create({
    data: { companyId: company.id, name: 'Learn Admin', email: `learn-admin.${suffix}@learn.test`, passwordHash, role: 'ADMIN' },
  });
  await prisma.user.create({
    data: { companyId: company.id, name: 'Learn Sales', email: `learn-sales.${suffix}@learn.test`, passwordHash, role: 'SALES' },
  });

  await prisma.companyBrain.create({
    data: {
      companyId: company.id,
      profileJson: { raw: { name: 'Learn Co' }, structured: null, structuredAt: null },
      icpJson: { raw: {}, structured: null, structuredAt: null },
      inScopeRules: [{ dimension: 'industry', operator: 'in', values: ['Manufacturing'], weight: 1 }],
      outScopeRules: [],
      salesKnowledge: {},
    },
  });

  const service = await prisma.service.create({ data: { companyId: company.id, name: 'Reporting Platform' } });
  const campaign = await prisma.campaign.create({
    data: {
      companyId: company.id,
      serviceId: service.id,
      createdByUserId: admin.id,
      name: 'Learning Campaign',
      targetFilters: {},
      qualityMode: 'BALANCED',
      requestedLeads: 50,
    },
  });

  // A handful of leads for signals to hang off.
  const leadIds: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    const lead = await prisma.lead.create({
      data: {
        companyId: company.id,
        companyName: `Learn Prospect ${index}`,
        industry: 'Retail',
        location: 'Egypt',
        canonicalKey: `d:learn-${index}-${suffix}.example`,
      },
    });
    const campaignLead = await prisma.campaignLead.create({
      data: { campaignId: campaign.id, leadId: lead.id, score: 70 },
    });
    leadIds.push(campaignLead.id);
  }

  return { companyId: company.id, otherCompanyId: other.id, campaignId: campaign.id, leadIds, suffix };
}

async function login(email: string): Promise<string> {
  const response = await client.post(api('/auth/login'), { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data.tokens.accessToken;
}

/** Writes `count` signals about one subject, then aggregates them. */
async function emitSignals(options: {
  signalType: string;
  subject: string;
  count: number;
  confidence: number;
}) {
  const prisma = getPrisma();

  await prisma.learningSignal.createMany({
    data: Array.from({ length: options.count }, (_, index) => ({
      companyId: fixture.companyId,
      campaignLeadId: fixture.leadIds[index % fixture.leadIds.length]!,
      signalType: options.signalType as never,
      subject: options.subject,
      value: { observation: `signal ${index}` },
      confidence: options.confidence,
    })),
  });

  return aggregateCluster(fixture.companyId, options.signalType as never, options.subject);
}

const clearSignals = async () => {
  const prisma = getPrisma();
  await prisma.learningSignal.deleteMany({ where: { companyId: fixture.companyId } });
  await prisma.learningInsight.deleteMany({ where: { companyId: fixture.companyId } });
};

describe('Learning engine', () => {
  // Most of this suite is the admin-gated flow, which is what the product runs
  // when LEARNING_AUTO_ACCEPT is off. The one test that turns it on says so.
  const autoAccept = env.LEARNING_AUTO_ACCEPT;

  before(async () => {
    (env as Record<string, unknown>).LEARNING_AUTO_ACCEPT = false;
    client = await startTestServer(createApp());
    fixture = await seedFixture();
    adminToken = await login(`learn-admin.${fixture.suffix}@learn.test`);
    salesToken = await login(`learn-sales.${fixture.suffix}@learn.test`);
  });

  after(async () => {
    (env as Record<string, unknown>).LEARNING_AUTO_ACCEPT = autoAccept;
    await getPrisma().company.deleteMany({
      where: { id: { in: [fixture.companyId, fixture.otherCompanyId] } },
    });
    await client.close();
    await disconnectDatabase();
  });

  // --- The ladder (BRD 7.13) ----------------------------------------------

  test('the stage ladder needs both repetition and confidence', () => {
    // One signal is never a pattern, however certain it is (BR-10).
    assert.equal(stageFor(1, 1), 'NEW_SIGNAL');
    assert.equal(stageFor(2, 1), 'NEW_SIGNAL');

    assert.equal(stageFor(3, 0.5), 'EMERGING_PATTERN');
    assert.equal(stageFor(5, 0.65), 'STRONG_PATTERN');
    assert.equal(stageFor(8, 0.75), 'CONFIRMED_INSIGHT');

    // Volume without confidence does not promote.
    assert.equal(stageFor(20, 0.3), 'NEW_SIGNAL');
    assert.equal(stageFor(20, 0.5), 'EMERGING_PATTERN');
  });

  test('the thresholds match the documented ladder', () => {
    assert.ok(DEFAULT_THRESHOLDS.EMERGING_PATTERN.minSignals < DEFAULT_THRESHOLDS.STRONG_PATTERN.minSignals);
    assert.ok(DEFAULT_THRESHOLDS.STRONG_PATTERN.minSignals < DEFAULT_THRESHOLDS.CONFIRMED_INSIGHT.minSignals);
    assert.equal(ACCEPTABLE_STAGE, 'CONFIRMED_INSIGHT');
  });

  test('a pattern key is stable and case-insensitive', () => {
    assert.equal(patternKeyFor('ICP_ADJUSTMENT', 'industry:Retail'), patternKeyFor('icp_adjustment', 'INDUSTRY:retail'));
  });

  // --- Aggregation ---------------------------------------------------------

  test('one signal creates a record but never a recommendation (BR-10)', async () => {
    await clearSignals();
    const result = await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:retail', count: 1, confidence: 0.9 });

    assert.equal(result?.stage, 'NEW_SIGNAL');

    const insight = await getPrisma().learningInsight.findUniqueOrThrow({
      where: { companyId_patternKey: { companyId: fixture.companyId, patternKey: 'icp_adjustment:industry:retail' } },
    });

    assert.equal(insight.proposedRule, null, 'a single signal must propose nothing');
    assert.equal(insight.status, 'NEW');
  });

  test('repeated signals climb the ladder and gain a proposal', async () => {
    await clearSignals();
    const emerging = await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:retail', count: 3, confidence: 0.8 });
    assert.equal(emerging?.stage, 'EMERGING_PATTERN');

    await clearSignals();
    const confirmed = await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:retail', count: 9, confidence: 0.8 });
    assert.equal(confirmed?.stage, 'CONFIRMED_INSIGHT');

    const insight = await getPrisma().learningInsight.findUniqueOrThrow({
      where: { companyId_patternKey: { companyId: fixture.companyId, patternKey: 'icp_adjustment:industry:retail' } },
    });

    assert.ok(insight.proposedRule, 'a confirmed pattern should propose something');
    assert.equal((insight.proposedRule as any).dimension, 'industry');
    assert.equal((insight.proposedRule as any).value, 'retail');
  });

  test('signals are linked to the pattern they support, as evidence', async () => {
    await clearSignals();
    await emitSignals({ signalType: 'WIN_DRIVER', subject: 'industry:manufacturing', count: 9, confidence: 0.8 });

    const orphaned = await getPrisma().learningSignal.count({
      where: { companyId: fixture.companyId, insightId: null },
    });
    assert.equal(orphaned, 0, 'every signal should point at its cluster');
  });

  test('a contact-quality cluster never proposes excluding a segment', async () => {
    await clearSignals();
    await emitSignals({ signalType: 'CONTACT_QUALITY', subject: 'industry:retail', count: 12, confidence: 0.9 });

    const insight = await getPrisma().learningInsight.findUniqueOrThrow({
      where: { companyId_patternKey: { companyId: fixture.companyId, patternKey: 'contact_quality:industry:retail' } },
    });

    // Nobody answered the phone. That says nothing about whether the segment
    // is worth selling to.
    assert.equal(insight.proposedRule, null);
    assert.match(insight.summary, /contact|reach/i);
  });

  // --- The Admin decision (BR-11, AC-13) ----------------------------------

  test('a pattern below the threshold cannot be accepted (BR-11)', async () => {
    await clearSignals();
    await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:retail', count: 3, confidence: 0.8 });

    const insight = await getPrisma().learningInsight.findFirstOrThrow({ where: { companyId: fixture.companyId } });

    const response = await client.post(
      api(`/learning/insights/${insight.id}/decision`),
      { decision: 'ACCEPT' },
      bearer(adminToken),
    );

    assert.equal(response.status, 409);
    assert.match(response.body.error.message, /not gathered enough evidence/i);
  });

  test('a pattern below the threshold can still be ignored', async () => {
    const insight = await getPrisma().learningInsight.findFirstOrThrow({ where: { companyId: fixture.companyId } });

    const response = await client.post(
      api(`/learning/insights/${insight.id}/decision`),
      { decision: 'IGNORE', note: 'Not worth acting on.' },
      bearer(adminToken),
    );

    // Refusing advice needs no evidence.
    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, 'IGNORED');
  });

  test('a sales user cannot decide on a pattern (BRD 5)', async () => {
    await clearSignals();
    await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:retail', count: 9, confidence: 0.8 });
    const insight = await getPrisma().learningInsight.findFirstOrThrow({ where: { companyId: fixture.companyId } });

    const response = await client.post(
      api(`/learning/insights/${insight.id}/decision`),
      { decision: 'ACCEPT' },
      bearer(salesToken),
    );

    assert.equal(response.status, 403);
    assert.deepEqual(response.body.error.details.requiredPermissions, ['learning:decide']);
  });

  test('a sales user can read what the system has learned', async () => {
    const response = await client.get(api('/learning/insights'), bearer(salesToken));
    assert.equal(response.status, 200);
  });

  test('an admin can accept a confirmed insight', async () => {
    const insight = await getPrisma().learningInsight.findFirstOrThrow({ where: { companyId: fixture.companyId } });

    const before = await client.get(api(`/learning/insights/${insight.id}`), bearer(adminToken));
    assert.equal(before.body.data.canAccept, true);
    assert.equal(before.body.data.blockedReason, null);
    assert.ok(before.body.data.evidence.length > 0, 'the decision should rest on visible evidence');

    const response = await client.post(
      api(`/learning/insights/${insight.id}/decision`),
      { decision: 'ACCEPT', note: 'Matches what the team has been saying.' },
      bearer(adminToken),
    );

    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, 'ACCEPTED');
    assert.ok(response.body.data.decidedAt);
    assert.equal(response.body.data.acceptedBy.name, 'Learn Admin');
  });

  test('a decision cannot be made twice', async () => {
    const insight = await getPrisma().learningInsight.findFirstOrThrow({
      where: { companyId: fixture.companyId, status: 'ACCEPTED' },
    });

    const response = await client.post(
      api(`/learning/insights/${insight.id}/decision`),
      { decision: 'IGNORE' },
      bearer(adminToken),
    );

    assert.equal(response.status, 409);
  });

  test('an accepted rule can be revoked', async () => {
    const insight = await getPrisma().learningInsight.findFirstOrThrow({
      where: { companyId: fixture.companyId, status: 'ACCEPTED' },
    });

    const response = await client.post(api(`/learning/insights/${insight.id}/revert`), {}, bearer(adminToken));

    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, 'NEW');
    assert.equal(response.body.data.decidedAt, null);
  });

  test('an admin can accept while overriding what the rule does', async () => {
    await clearSignals();
    await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:retail', count: 9, confidence: 0.8 });
    const insight = await getPrisma().learningInsight.findFirstOrThrow({ where: { companyId: fixture.companyId } });

    const response = await client.post(
      api(`/learning/insights/${insight.id}/decision`),
      {
        decision: 'ACCEPT',
        // The evidence is sound but the proposed exclusion is too aggressive.
        ruleOverride: { action: 'DEPRIORITISE', dimension: 'industry', value: 'retail', weightDelta: -0.15, note: 'Softened' },
      },
      bearer(adminToken),
    );

    assert.equal(response.status, 200);
    assert.equal((response.body.data.proposedRule as any).action, 'DEPRIORITISE');
    assert.equal((response.body.data.proposedRule as any).weightDelta, -0.15);
  });

  test('a decided pattern is not resurrected by more signals (BR-11)', async () => {
    const prisma = getPrisma();
    const insight = await prisma.learningInsight.findFirstOrThrow({
      where: { companyId: fixture.companyId, status: 'ACCEPTED' },
    });

    await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:retail', count: 5, confidence: 0.9 });

    const after = await prisma.learningInsight.findUniqueOrThrow({ where: { id: insight.id } });

    assert.equal(after.status, 'ACCEPTED', 'the Admin decision must stand');
    assert.ok(after.signalCount > insight.signalCount, 'but the evidence keeps accumulating');
  });

  test('with auto-accept on, a confirmed pattern is accepted by the system itself', async () => {
    // The product owner's choice: learn without an admin approving each rule.
    // Same evidence bar, marked as the system's decision, still revertible.
    (env as Record<string, unknown>).LEARNING_AUTO_ACCEPT = true;
    try {
      await clearSignals();
      await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:hospitality', count: 9, confidence: 0.8 });
      const insight = await getPrisma().learningInsight.findFirstOrThrow({
        where: { companyId: fixture.companyId, patternKey: { contains: 'industry:hospitality' } },
      });

      const response = await client.get(api(`/learning/insights/${insight.id}`), bearer(adminToken));
      assert.equal(response.body.data.status, 'ACCEPTED');
      assert.equal(response.body.data.acceptedAutomatically, true);
      assert.equal(response.body.data.acceptedBy, null, 'no person is credited with a decision nobody made');

      const reverted = await client.post(api(`/learning/insights/${insight.id}/revert`), {}, bearer(adminToken));
      assert.equal(reverted.body.data.status, 'NEW', 'an automatic decision can still be undone');
    } finally {
      (env as Record<string, unknown>).LEARNING_AUTO_ACCEPT = false;
    }
  });

  test('below the confirmed bar, even auto-accept waits', async () => {
    (env as Record<string, unknown>).LEARNING_AUTO_ACCEPT = true;
    try {
      await clearSignals();
      await emitSignals({ signalType: 'ICP_ADJUSTMENT', subject: 'industry:education', count: 4, confidence: 0.8 });
      const insight = await getPrisma().learningInsight.findFirstOrThrow({
        where: { companyId: fixture.companyId, patternKey: { contains: 'industry:education' } },
      });
      assert.equal(insight.status, 'NEW');
    } finally {
      (env as Record<string, unknown>).LEARNING_AUTO_ACCEPT = false;
    }
  });

  // --- Applying accepted rules (FR-DD-01, BRD 7.13) -----------------------

  test('accepted rules reshape the discovery query', () => {
    const rules: ActiveRule[] = [
      { insightId: 'a', patternKey: 'k', signalCount: 9, action: 'EXCLUDE', dimension: 'industry', value: 'retail', weightDelta: 0, note: '' },
      { insightId: 'b', patternKey: 'k2', signalCount: 9, action: 'ADD_SEARCH_TERM', dimension: 'keyword', value: 'warehouse', weightDelta: 0, note: '' },
    ];

    const tuned = applyRulesToQuery({ keywords: ['supply chain'], excludeKeywords: [] }, rules);

    assert.deepEqual(tuned.excludeKeywords, ['retail']);
    assert.deepEqual(tuned.keywords, ['supply chain', 'warehouse']);
    assert.deepEqual(tuned.appliedRuleIds.sort(), ['a', 'b']);
  });

  test('an exclusion rule drops a matching candidate', () => {
    const rules: ActiveRule[] = [
      { insightId: 'a', patternKey: 'k', signalCount: 9, action: 'EXCLUDE', dimension: 'industry', value: 'retail', weightDelta: 0, note: '' },
    ];

    const excluded = applyRulesToCandidate({ industry: 'Retail' }, rules);
    assert.equal(excluded.excluded, true);
    assert.deepEqual(excluded.appliedRuleIds, ['a']);
    assert.ok(excluded.reasons[0]?.includes('accepted learning rule'));

    const untouched = applyRulesToCandidate({ industry: 'Manufacturing' }, rules);
    assert.equal(untouched.excluded, false);
    assert.deepEqual(untouched.appliedRuleIds, []);
  });

  test('a rule never fires on a field nobody established (BR-05)', () => {
    const rules: ActiveRule[] = [
      { insightId: 'a', patternKey: 'k', signalCount: 9, action: 'EXCLUDE', dimension: 'industry', value: 'retail', weightDelta: 0, note: '' },
    ];

    // The source did not say what industry this is. That is not a match.
    const unknown = applyRulesToCandidate({ industry: undefined, location: 'Egypt' }, rules);
    assert.equal(unknown.excluded, false);
    assert.deepEqual(unknown.appliedRuleIds, []);
  });

  test('weight rules move the score in the direction they name', () => {
    const down = applyRulesToCandidate({ size: '1-10' }, [
      { insightId: 'a', patternKey: 'k', signalCount: 9, action: 'DEPRIORITISE', dimension: 'size', value: '1-10', weightDelta: -0.3, note: '' },
    ]);
    const up = applyRulesToCandidate({ industry: 'Manufacturing' }, [
      { insightId: 'b', patternKey: 'k', signalCount: 9, action: 'PRIORITISE', dimension: 'industry', value: 'manufacturing', weightDelta: 0.25, note: '' },
    ]);

    assert.equal(down.delta, -0.3);
    assert.equal(up.delta, 0.25);
    assert.ok(down.reasons[0]?.includes('Scored down'));
    assert.ok(up.reasons[0]?.includes('Scored up'));
  });

  test('a search-term rule changes discovery but not scoring', () => {
    const adjustment = applyRulesToCandidate({ industry: 'Retail' }, [
      { insightId: 'a', patternKey: 'k', signalCount: 9, action: 'ADD_SEARCH_TERM', dimension: 'industry', value: 'retail', weightDelta: 0, note: '' },
    ]);

    assert.equal(adjustment.delta, 0);
    assert.equal(adjustment.excluded, false);
    assert.deepEqual(adjustment.appliedRuleIds, []);
  });

  // --- Summary and isolation ------------------------------------------------

  test('the learning summary reports the ladder and what is pending', async () => {
    const response = await client.get(api('/learning/summary'), bearer(adminToken));

    assert.equal(response.status, 200);
    const data = response.body.data;

    assert.ok(data.signals.total > 0);
    assert.ok('newSignal' in data.patterns && 'confirmed' in data.patterns);
    assert.ok('pendingAdminReview' in data.decisions);
    assert.ok(data.thresholds.CONFIRMED_INSIGHT.minSignals > 0, 'the bar should be visible');
  });

  test('reviewableOnly returns just what an admin can act on', async () => {
    const response = await client.get(api('/learning/insights?reviewableOnly=true'), bearer(adminToken));

    assert.equal(response.status, 200);
    for (const insight of response.body.data) {
      assert.equal(insight.status, 'NEW');
      assert.equal(insight.stage, 'CONFIRMED_INSIGHT');
      assert.equal(insight.canAccept, true);
    }
  });

  test('an insight from another tenant is unreachable', async () => {
    const prisma = getPrisma();
    const foreign = await prisma.learningInsight.create({
      data: {
        companyId: fixture.otherCompanyId,
        patternKey: 'icp_adjustment:industry:foreign',
        summary: 'Rival pattern',
        stage: 'CONFIRMED_INSIGHT',
        signalCount: 20,
        proposedRule: { action: 'EXCLUDE', dimension: 'industry', value: 'foreign', weightDelta: 0, note: '' },
      },
    });

    const read = await client.get(api(`/learning/insights/${foreign.id}`), bearer(adminToken));
    assert.equal(read.status, 404);

    const decide = await client.post(
      api(`/learning/insights/${foreign.id}/decision`),
      { decision: 'ACCEPT' },
      bearer(adminToken),
    );
    assert.equal(decide.status, 404);

    const untouched = await prisma.learningInsight.findUniqueOrThrow({ where: { id: foreign.id } });
    assert.equal(untouched.status, 'NEW');
  });

  test('one tenant never sees another tenant\'s learning', async () => {
    const response = await client.get(api('/learning/insights?pageSize=200'), bearer(adminToken));
    const keys = response.body.data.map((insight: any) => insight.patternKey);

    assert.ok(!keys.includes('icp_adjustment:industry:foreign'));
  });
});
