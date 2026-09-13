import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { disconnectDatabase, getPrisma } from '../../db/prisma.js';
import { hashPassword } from '../../core/password.js';
import { startTestServer, type TestClient } from '../../testing/http-client.js';
import { OUTCOME_TO_SALES_STATE } from './outcome.schemas.js';
import { resolveActiveRules } from '../learning/rules.service.js';
import { Prisma } from '../../generated/prisma/client.js';

/**
 * Sales outcomes and the Adaptive Feedback Agent
 * (BRD 7.11, 7.12; BR-07, BR-08, BR-09, BR-10; AC-10, AC-11, AC-12).
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;
const PASSWORD = 'outcome-suite-passphrase';

interface Fixture {
  companyId: string;
  otherCompanyId: string;
  campaignId: string;
  foreignLeadId: string;
  suffix: string;
}

let client: TestClient;
let fixture: Fixture;
let salesToken: string;
let salesUserId: string;

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function seedFixture(): Promise<Fixture> {
  const prisma = getPrisma();
  const suffix = `o${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const passwordHash = await hashPassword(PASSWORD);

  const company = await prisma.company.create({ data: { name: `Outcome Co ${suffix}` } });
  const other = await prisma.company.create({ data: { name: `Outcome Rival ${suffix}` } });

  const sales = await prisma.user.create({
    data: { companyId: company.id, name: 'Outcome Sales', email: `out-sales.${suffix}@out.test`, passwordHash, role: 'SALES' },
  });
  salesUserId = sales.id;

  const service = await prisma.service.create({
    data: { companyId: company.id, name: 'Reporting Platform', problemSolved: 'Slow month-end close' },
  });

  const campaign = await prisma.campaign.create({
    data: {
      companyId: company.id,
      serviceId: service.id,
      createdByUserId: sales.id,
      name: 'Outcome Campaign',
      targetFilters: {},
      qualityMode: 'BALANCED',
      requestedLeads: 50,
      status: 'COMPLETED',
    },
  });

  // The other tenant, for isolation.
  const foreignUser = await prisma.user.create({
    data: { companyId: other.id, name: 'Rival', email: `out-rival.${suffix}@out.test`, passwordHash, role: 'ADMIN' },
  });
  const foreignService = await prisma.service.create({ data: { companyId: other.id, name: 'Rival Service' } });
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
    data: { campaignId: foreignCampaign.id, leadId: foreignLead.id, score: 80 },
  });

  return {
    companyId: company.id,
    otherCompanyId: other.id,
    campaignId: campaign.id,
    foreignLeadId: foreignCampaignLead.id,
    suffix,
  };
}

/** A fresh lead per test, so outcomes never collide. */
let leadCounter = 0;
async function makeLead(overrides: { industry?: string; size?: string; score?: number } = {}): Promise<string> {
  const prisma = getPrisma();
  leadCounter += 1;

  const lead = await prisma.lead.create({
    data: {
      companyId: fixture.companyId,
      companyName: `Prospect ${leadCounter}`,
      website: `https://prospect-${leadCounter}.example`,
      industry: overrides.industry ?? 'Manufacturing',
      location: 'Egypt',
      size: overrides.size ?? '51-200',
      canonicalKey: `d:prospect-${leadCounter}-${fixture.suffix}.example`,
    },
  });

  const campaignLead = await prisma.campaignLead.create({
    data: {
      campaignId: fixture.campaignId,
      leadId: lead.id,
      score: overrides.score ?? 82,
      qualificationStatus: 'QUALIFIED',
      verificationStatus: 'VERIFIED',
      currentSalesState: 'READY_TO_CONTACT',
      whyThisLead: 'Scored 82/100.',
    },
  });

  return campaignLead.id;
}

async function login(email: string): Promise<string> {
  const response = await client.post(api('/auth/login'), { email, password: PASSWORD });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data.tokens.accessToken;
}

const recordOutcome = async (campaignLeadId: string, body: Record<string, unknown>) => {
  const response = await client.post(api(`/leads/${campaignLeadId}/outcomes`), body, bearer(salesToken));
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data;
};

/** Runs a whole feedback session, answering every question with `answer`. */
async function runFeedback(sessionId: string, answer: string) {
  let state = (await client.post(api(`/feedback/${sessionId}/start`), {}, bearer(salesToken))).body.data;

  // Bounded: BR-09 caps the session, so a runaway loop is itself a failure.
  for (let step = 0; step < 8 && state.currentQuestion; step += 1) {
    const response = await client.post(
      api(`/feedback/${sessionId}/answer`),
      { sequenceNo: state.currentQuestion.sequenceNo, answerText: answer },
      bearer(salesToken),
    );
    assert.equal(response.status, 200, JSON.stringify(response.body));
    state = response.body.data;
  }

  return state;
}

describe('Sales outcomes and adaptive feedback', () => {
  before(async () => {
    client = await startTestServer(createApp());
    fixture = await seedFixture();
    salesToken = await login(`out-sales.${fixture.suffix}@out.test`);
  });

  after(async () => {
    await getPrisma().company.deleteMany({
      where: { id: { in: [fixture.companyId, fixture.otherCompanyId] } },
    });
    await client.close();
    await disconnectDatabase();
  });

  // --- BR-08: silence is not a loss ---------------------------------------

  test('the outcome-to-state map never turns silence into a loss (BR-08)', () => {
    assert.equal(OUTCOME_TO_SALES_STATE.NO_ANSWER, 'CONTACT_ATTEMPTED');
    assert.equal(OUTCOME_TO_SALES_STATE.COULD_NOT_REACH, 'CONTACT_ATTEMPTED');

    assert.notEqual(OUTCOME_TO_SALES_STATE.NO_ANSWER, 'CLOSED_LOST');
    assert.notEqual(OUTCOME_TO_SALES_STATE.COULD_NOT_REACH, 'CLOSED_LOST');
  });

  test('recording No Answer leaves the lead contactable, not closed', async () => {
    const leadId = await makeLead();
    await recordOutcome(leadId, { outcomeType: 'NO_ANSWER' });

    const lead = await getPrisma().campaignLead.findUniqueOrThrow({
      where: { id: leadId },
      select: { currentSalesState: true, lastContactedAt: true },
    });

    assert.equal(lead.currentSalesState, 'CONTACT_ATTEMPTED');
    assert.ok(lead.lastContactedAt);
  });

  test('every outcome maps to the state BRD 7.11 describes', async () => {
    const cases: Array<[string, string]> = [
      ['WON', 'CLOSED_WON'],
      ['LOST', 'CLOSED_LOST'],
      ['INTERESTED', 'NEGOTIATING'],
      ['NOT_INTERESTED', 'CLOSED_LOST'],
      ['WRONG_FIT', 'CLOSED_LOST'],
      ['EXISTING_PROVIDER', 'FOLLOW_UP_NEEDED'],
    ];

    for (const [outcomeType, expected] of cases) {
      const leadId = await makeLead();
      await recordOutcome(leadId, { outcomeType });

      const lead = await getPrisma().campaignLead.findUniqueOrThrow({
        where: { id: leadId },
        select: { currentSalesState: true },
      });
      assert.equal(lead.currentSalesState, expected, `${outcomeType} should move to ${expected}`);
    }
  });

  // --- AC-10: all outcomes save, follow-up stores a date ------------------

  test('a follow-up requires a date and stores it', async () => {
    const leadId = await makeLead();

    const missing = await client.post(api(`/leads/${leadId}/outcomes`), { outcomeType: 'FOLLOW_UP' }, bearer(salesToken));
    assert.equal(missing.status, 400);
    assert.ok(missing.body.error.details.some((issue: any) => issue.path === 'followUpAt'));

    const followUpAt = new Date(Date.now() + 7 * 86_400_000);
    const outcome = await recordOutcome(leadId, { outcomeType: 'FOLLOW_UP', followUpAt: followUpAt.toISOString() });

    assert.ok(outcome.followUpAt);
    const lead = await getPrisma().campaignLead.findUniqueOrThrow({
      where: { id: leadId },
      select: { currentSalesState: true },
    });
    assert.equal(lead.currentSalesState, 'FOLLOW_UP_NEEDED');
  });

  test('a follow-up date in the past is rejected', async () => {
    const leadId = await makeLead();
    const response = await client.post(
      api(`/leads/${leadId}/outcomes`),
      { outcomeType: 'FOLLOW_UP', followUpAt: new Date(Date.now() - 10 * 86_400_000).toISOString() },
      bearer(salesToken),
    );

    assert.equal(response.status, 400);
  });

  test('due follow-ups appear on the worklist', async () => {
    const leadId = await makeLead();
    await recordOutcome(leadId, {
      outcomeType: 'FOLLOW_UP',
      followUpAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      freeTextNote: 'Call back after their board meeting.',
    });

    const response = await client.get(api('/follow-ups?withinDays=7'), bearer(salesToken));

    assert.equal(response.status, 200);
    const entry = response.body.data.find((item: any) => item.campaignLeadId === leadId);
    assert.ok(entry);
    assert.equal(entry.overdue, false);
    assert.equal(entry.note, 'Call back after their board meeting.');
  });

  test('the outcome is recorded on the lead timeline', async () => {
    const leadId = await makeLead();
    await recordOutcome(leadId, { outcomeType: 'WON' });

    const events = await getPrisma().leadHistory.findMany({
      where: { campaignLeadId: leadId },
      select: { eventType: true },
    });
    const types = events.map(event => event.eventType);

    assert.ok(types.includes('OUTCOME_RECORDED'));
    assert.ok(types.includes('SALES_STATE_CHANGED'));
  });

  test('the raw note is stored exactly as typed (BR-07, BRD 12)', async () => {
    const leadId = await makeLead();
    const note = '  They said the PRICE was 3x our budget — revisit in Q3.  ';

    const outcome = await recordOutcome(leadId, { outcomeType: 'LOST', freeTextNote: note });

    // Trimmed of surrounding whitespace by validation, but otherwise untouched.
    assert.equal(outcome.freeTextNote, note.trim());
    assert.match(outcome.freeTextNote, /PRICE was 3x our budget/);
  });

  // --- BRD 7.12: the questions depend on what happened --------------------

  test('an unanswered call is never asked about price or objections (BRD 7.12)', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'NO_ANSWER' });

    const started = await client.post(
      api(`/feedback/${outcome.feedbackSession.id}/start`),
      {},
      bearer(salesToken),
    );

    assert.equal(started.status, 200);
    const questions = await getPrisma().feedbackAnswer.findMany({
      where: { sessionId: outcome.feedbackSession.id },
      select: { questionText: true },
    });

    assert.ok(questions.length > 0);
    for (const question of questions) {
      assert.doesNotMatch(
        question.questionText,
        /price|budget|objection|competitor|expensive/i,
        `nobody spoke to anyone, so this question invents an answer: "${question.questionText}"`,
      );
    }
    // It should be asking about reaching them instead.
    assert.ok(
      questions.some(question => /reach|contact|attempt|detail|number|email/i.test(question.questionText)),
      'an unanswered call should be asked about the contact channel',
    );
  });

  test('a win is asked about the pain point, not about contact details', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'WON' });
    await client.post(api(`/feedback/${outcome.feedbackSession.id}/start`), {}, bearer(salesToken));

    const questions = await getPrisma().feedbackAnswer.findMany({
      where: { sessionId: outcome.feedbackSession.id },
      select: { questionText: true },
    });

    assert.ok(questions.some(question => /problem|pain|decide|why/i.test(question.questionText)));
  });

  test('Wrong Fit is asked what specifically did not fit (BR-07)', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'WRONG_FIT' });
    const started = await client.post(
      api(`/feedback/${outcome.feedbackSession.id}/start`),
      {},
      bearer(salesToken),
    );

    const question = started.body.data.currentQuestion;
    assert.match(question.text, /fit/i);
    // AC-12 — reason choices are offered before falling back to free text.
    assert.ok(question.options.length > 0, 'Wrong Fit must offer reason choices');
    assert.ok(question.options.some((option: string) => /other/i.test(option)));
  });

  test('the agent does not re-ask what the user already wrote', async () => {
    const withNote = await makeLead();
    const outcomeWithNote = await recordOutcome(withNote, {
      outcomeType: 'LOST',
      reasonCode: 'PRICE',
      freeTextNote: 'Too expensive for their budget this year.',
    });
    const startedWithNote = await client.post(
      api(`/feedback/${outcomeWithNote.feedbackSession.id}/start`),
      {},
      bearer(salesToken),
    );

    const bare = await makeLead();
    const outcomeBare = await recordOutcome(bare, { outcomeType: 'LOST' });
    const startedBare = await client.post(
      api(`/feedback/${outcomeBare.feedbackSession.id}/start`),
      {},
      bearer(salesToken),
    );

    assert.ok(
      startedWithNote.body.data.asked < startedBare.body.data.asked,
      'a user who already explained should be asked less',
    );
  });

  // --- BR-09: the question budget ------------------------------------------

  test('a session never exceeds five questions (BR-09)', async () => {
    for (const outcomeType of ['WON', 'LOST', 'WRONG_FIT', 'NO_ANSWER', 'EXISTING_PROVIDER']) {
      const leadId = await makeLead();
      const outcome = await recordOutcome(leadId, { outcomeType });
      const state = await runFeedback(outcome.feedbackSession.id, 'Not sure really.');

      assert.ok(state.asked <= 5, `${outcomeType} asked ${state.asked} questions`);
      assert.equal(state.maxQuestions, 5);
    }
  });

  test('the usual session is two or three questions, not five', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'INTERESTED' });
    const started = await client.post(
      api(`/feedback/${outcome.feedbackSession.id}/start`),
      {},
      bearer(salesToken),
    );

    assert.ok(started.body.data.asked <= 3, `BR-09 expects 2-3, got ${started.body.data.asked}`);
  });

  // --- Completing a session ------------------------------------------------

  test('answering every question completes the session with a classification', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'LOST' });

    const state = await runFeedback(outcome.feedbackSession.id, 'The price was far above their budget.');

    assert.equal(state.complete, true);
    assert.equal(state.status, 'COMPLETED');
    assert.equal(state.currentQuestion, null);
    assert.equal(state.summary.rootCause, 'PRICE');
    assert.ok(state.summary.confidence > 0.5);
  });

  test('the classification fills in a reason the user never picked', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'NOT_INTERESTED' });
    await runFeedback(outcome.feedbackSession.id, 'They already work with another agency.');

    const saved = await getPrisma().salesOutcome.findUniqueOrThrow({
      where: { id: outcome.id },
      select: { reasonCode: true, freeTextNote: true },
    });

    assert.equal(saved.reasonCode, 'EXISTING_PROVIDER');
  });

  test('a reason the user did pick is never overwritten by the AI', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'LOST', reasonCode: 'TIMING' });

    // The answers point at price; the user said timing. The user wins.
    await runFeedback(outcome.feedbackSession.id, 'It was really about the price being too high.');

    const saved = await getPrisma().salesOutcome.findUniqueOrThrow({
      where: { id: outcome.id },
      select: { reasonCode: true },
    });

    assert.equal(saved.reasonCode, 'TIMING', "the user's own answer must stand");
  });

  test('the AI reading is stored apart from the raw note (BRD 12)', async () => {
    const leadId = await makeLead();
    const note = 'Their MD said the timing is wrong, maybe next year.';
    const outcome = await recordOutcome(leadId, { outcomeType: 'LOST', freeTextNote: note });

    await runFeedback(outcome.feedbackSession.id, 'Timing — they will revisit next year.');

    const saved = await getPrisma().salesOutcome.findUniqueOrThrow({
      where: { id: outcome.id },
      select: { freeTextNote: true, feedbackSession: { select: { aiSummary: true } } },
    });

    // The note is exactly what was written; the interpretation lives elsewhere.
    assert.equal(saved.freeTextNote, note);
    assert.ok((saved.feedbackSession!.aiSummary as any).summary);
    assert.ok((saved.feedbackSession!.aiSummary as any).rootCause);
  });

  // --- BR-10: signals, not rules ------------------------------------------

  test('completed feedback emits learning signals, never rules (BR-10)', async () => {
    const prisma = getPrisma();
    const leadId = await makeLead({ industry: 'Retail' });
    const outcome = await recordOutcome(leadId, { outcomeType: 'WRONG_FIT' });

    await runFeedback(outcome.feedbackSession.id, 'Wrong industry — they are retail, not manufacturing.');

    const signals = await prisma.learningSignal.findMany({
      where: { companyId: fixture.companyId, campaignLeadId: leadId },
    });

    assert.ok(signals.length > 0, 'a completed session should produce signals');
    assert.ok(signals.some(signal => signal.signalType === 'WRONG_FIT_REASON'));

    // BR-10 — nothing here becomes an active rule on its own.
    //
    // Cluster rows do exist: the learning engine starts counting as soon as a
    // signal arrives. What must not exist is anything that can affect search or
    // scoring, so the assertion is on rules in force, not on row count.
    const active = await resolveActiveRules(fixture.companyId, null);
    assert.deepEqual(active, [], 'one piece of feedback must not put a rule into force');

    const accepted = await prisma.learningInsight.count({
      where: { companyId: fixture.companyId, status: 'ACCEPTED' },
    });
    assert.equal(accepted, 0, 'nothing may be accepted without an Admin saying so');

    // And a cluster this thin must not even be proposing a change yet.
    const premature = await prisma.learningInsight.count({
      where: { companyId: fixture.companyId, stage: 'NEW_SIGNAL', NOT: { proposedRule: { equals: Prisma.DbNull } } },
    });
    assert.equal(premature, 0, 'a single signal must propose nothing');
  });

  test('an unanswered call produces a contact-quality signal, not an ICP one', async () => {
    const prisma = getPrisma();
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'NO_ANSWER' });

    await runFeedback(outcome.feedbackSession.id, 'Number unreachable, tried three times.');

    const signals = await prisma.learningSignal.findMany({
      where: { companyId: fixture.companyId, campaignLeadId: leadId },
      select: { signalType: true },
    });

    assert.ok(signals.some(signal => signal.signalType === 'CONTACT_QUALITY'));
    assert.ok(
      !signals.some(signal => signal.signalType === 'ICP_ADJUSTMENT'),
      'nobody spoke to them, so this says nothing about fit',
    );
  });

  test('a signal is never more confident than the reading behind it', async () => {
    const prisma = getPrisma();
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'WON' });

    await runFeedback(outcome.feedbackSession.id, 'They needed it fast.');

    const session = await prisma.feedbackSession.findUniqueOrThrow({
      where: { outcomeId: outcome.id },
      select: { aiSummary: true },
    });
    const signals = await prisma.learningSignal.findMany({
      where: { campaignLeadId: leadId },
      select: { confidence: true },
    });

    const overall = (session.aiSummary as any).confidence as number;
    for (const signal of signals) {
      assert.ok(signal.confidence <= overall + 1e-9, `signal ${signal.confidence} > session ${overall}`);
    }
  });

  // --- BRD 10: ambiguity and abandonment ----------------------------------

  test('an ambiguous reason gets one clarification instead of a guess (BRD 10)', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'WRONG_FIT' });

    let state = (await client.post(api(`/feedback/${outcome.feedbackSession.id}/start`), {}, bearer(salesToken)))
      .body.data;
    const plannedQuestions = state.asked;

    // Deliberately uninformative answers.
    while (state.currentQuestion) {
      const response = await client.post(
        api(`/feedback/${outcome.feedbackSession.id}/answer`),
        { sequenceNo: state.currentQuestion.sequenceNo, answerText: 'Other' },
        bearer(salesToken),
      );
      state = response.body.data;
      if (state.asked > plannedQuestions) break;
    }

    assert.ok(state.asked > plannedQuestions, 'the agent should have asked one more rather than guessing');
    assert.ok(state.currentQuestion, 'the clarification should be waiting for an answer');
    assert.ok(state.asked <= 5, 'BR-09 still caps the total');
  });

  test('a still-vague answer is recorded with low confidence, not dressed up', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'WRONG_FIT' });

    const state = await runFeedback(outcome.feedbackSession.id, 'Other');

    assert.equal(state.complete, true);
    assert.ok(state.summary.confidence < 0.5, 'a vague session must not report certainty');
    assert.equal(state.summary.lowConfidence, true);
  });

  test('skipping keeps the outcome and defers the signal (BRD 10)', async () => {
    const prisma = getPrisma();
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'LOST' });

    const skipped = await client.post(
      api(`/feedback/${outcome.feedbackSession.id}/skip`),
      {},
      bearer(salesToken),
    );

    assert.equal(skipped.status, 200);
    assert.equal(skipped.body.data.status, 'SKIPPED');

    // The outcome survives...
    const saved = await prisma.salesOutcome.findUnique({ where: { id: outcome.id } });
    assert.ok(saved, 'the outcome must not depend on the feedback being finished');

    // ...and no signal was invented from an empty session.
    const signals = await prisma.learningSignal.count({ where: { campaignLeadId: leadId } });
    assert.equal(signals, 0);
  });

  test('a finished session cannot be answered again', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'WON' });
    const state = await runFeedback(outcome.feedbackSession.id, 'They needed it fast.');

    assert.equal(state.complete, true);

    const late = await client.post(
      api(`/feedback/${outcome.feedbackSession.id}/answer`),
      { sequenceNo: 1, answerText: 'Changed my mind' },
      bearer(salesToken),
    );
    assert.equal(late.status, 409);
  });

  test('the same question cannot be answered twice', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'INTERESTED' });
    const started = await client.post(
      api(`/feedback/${outcome.feedbackSession.id}/start`),
      {},
      bearer(salesToken),
    );

    const sequenceNo = started.body.data.currentQuestion.sequenceNo;
    await client.post(api(`/feedback/${outcome.feedbackSession.id}/answer`), { sequenceNo, answerText: 'One' }, bearer(salesToken));

    const again = await client.post(
      api(`/feedback/${outcome.feedbackSession.id}/answer`),
      { sequenceNo, answerText: 'Two' },
      bearer(salesToken),
    );
    assert.equal(again.status, 409);
  });

  test('starting an already-started session does not re-plan it', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'WON' });

    const first = await client.post(api(`/feedback/${outcome.feedbackSession.id}/start`), {}, bearer(salesToken));
    const second = await client.post(api(`/feedback/${outcome.feedbackSession.id}/start`), {}, bearer(salesToken));

    assert.equal(second.body.data.asked, first.body.data.asked);
    assert.deepEqual(second.body.data.currentQuestion, first.body.data.currentQuestion);
  });

  // --- Amending -------------------------------------------------------------

  test('a reason can be amended before feedback completes, but not after', async () => {
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'LOST' });

    const amended = await client.request(
      'PATCH',
      api(`/outcomes/${outcome.id}`),
      { reasonCode: 'NO_BUDGET' },
      bearer(salesToken),
    );
    assert.equal(amended.status, 200);
    assert.equal(amended.body.data.reasonCode, 'NO_BUDGET');

    await runFeedback(outcome.feedbackSession.id, 'No budget this year.');

    const late = await client.request(
      'PATCH',
      api(`/outcomes/${outcome.id}`),
      { reasonCode: 'PRICE' },
      bearer(salesToken),
    );
    assert.equal(late.status, 409, 'rewriting history the learning engine has read must be refused');
  });

  // --- Tenant isolation -----------------------------------------------------

  test('an outcome cannot be recorded against another tenant\'s lead', async () => {
    const response = await client.post(
      api(`/leads/${fixture.foreignLeadId}/outcomes`),
      { outcomeType: 'WON' },
      bearer(salesToken),
    );

    assert.equal(response.status, 404);
    assert.equal(await getPrisma().salesOutcome.count({ where: { campaignLeadId: fixture.foreignLeadId } }), 0);
  });

  test('another tenant\'s feedback session is unreachable', async () => {
    const prisma = getPrisma();
    const foreignUser = await prisma.user.findFirstOrThrow({ where: { companyId: fixture.otherCompanyId } });

    const foreignOutcome = await prisma.salesOutcome.create({
      data: { campaignLeadId: fixture.foreignLeadId, userId: foreignUser.id, outcomeType: 'LOST' },
    });
    const foreignSession = await prisma.feedbackSession.create({
      data: { outcomeId: foreignOutcome.id, userId: foreignUser.id, status: 'PENDING' },
    });

    for (const path of [
      `/feedback/${foreignSession.id}`,
      `/outcomes/${foreignOutcome.id}`,
    ]) {
      const response = await client.get(api(path), bearer(salesToken));
      assert.equal(response.status, 404, `${path} should read as absent`);
    }

    const start = await client.post(api(`/feedback/${foreignSession.id}/start`), {}, bearer(salesToken));
    assert.equal(start.status, 404);
  });

  // --- Usage accounting -----------------------------------------------------

  test('every feedback AI call is accounted for (BRD 7.15)', async () => {
    const prisma = getPrisma();
    const leadId = await makeLead();
    const outcome = await recordOutcome(leadId, { outcomeType: 'WON' });
    await runFeedback(outcome.feedbackSession.id, 'They needed it fast.');

    const plan = await prisma.aiUsageLog.count({
      where: { companyId: fixture.companyId, operationType: 'FEEDBACK_QUESTIONS', campaignLeadId: leadId },
    });
    const classify = await prisma.aiUsageLog.count({
      where: { companyId: fixture.companyId, operationType: 'FEEDBACK_CLASSIFICATION', campaignLeadId: leadId },
    });

    assert.equal(plan, 1, 'the plan is generated once per session, not per question');
    assert.equal(classify, 1);
  });
});
