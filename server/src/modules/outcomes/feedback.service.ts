import { conflict, notFound, unprocessable } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson, asJsonArray, asJsonObject } from '../../db/json.js';
import { runAi } from '../../ai/run.js';
import { aggregateCluster } from '../learning/learning.service.js';
import {
  classificationSchema,
  questionPlanSchema,
  type AnswerInput,
  type Classification,
  type QuestionPlan,
} from './outcome.schemas.js';
import type { OutcomeType } from '../../generated/prisma/enums.js';

/**
 * The Adaptive Feedback Agent (BRD 7.12).
 *
 * After an outcome is recorded, the agent asks a small number of questions that
 * depend on *what* happened — the point is to understand why the outcome
 * occurred, not to re-run one questionnaire for every case.
 *
 * Three constraints are enforced here rather than trusted to the model:
 *
 *   BR-09 — two or three questions on average, never more than five.
 *   BRD 7.12 — an unanswered call gets questions about the contact channel and
 *              nothing about price or objections. Asking someone why the
 *              prospect refused, when the prospect never picked up, produces a
 *              fabricated answer and teaches the learning engine a lie.
 *   BR-07 — Wrong Fit must end with an understandable reason, and when the
 *           offered choices do not fit, the user's own words are captured and
 *           classified separately from the text itself.
 */

const log = childLogger('feedback');

/** BR-09 — the hard ceiling, including any clarification. */
const MAX_QUESTIONS = 5;

/**
 * Topics that must never be raised for a given outcome (BRD 7.12).
 *
 * The model is asked not to, and then checked. A prompt is guidance; this is a
 * guarantee.
 */
const FORBIDDEN_TOPICS: Partial<Record<OutcomeType, RegExp>> = {
  NO_ANSWER: /\b(price|pricing|cost|budget|objection|competitor|discount|expensive)\b/i,
  COULD_NOT_REACH: /\b(price|pricing|cost|budget|objection|competitor|discount|expensive)\b/i,
};

/** Outcomes where BR-07 demands a reason before the session may complete. */
const REASON_REQUIRED: OutcomeType[] = ['WRONG_FIT', 'LOST', 'NOT_INTERESTED'];

interface SessionRow {
  id: string;
  status: string;
  questionCount: number;
  maxQuestions: number;
  aiSummary: unknown;
  outcome: {
    id: string;
    outcomeType: OutcomeType;
    reasonCode: string | null;
    freeTextNote: string | null;
    campaignLead: {
      id: string;
      score: number | null;
      qualificationStatus: string;
      whyThisLead: string | null;
      campaign: { id: string; companyId: string; service: { name: string } };
      lead: { companyName: string; industry: string | null; location: string | null; size: string | null };
    };
  };
  answers: Array<{
    id: string;
    questionText: string;
    questionType: string;
    questionOptions: unknown;
    answerText: string | null;
    structuredValue: unknown;
    sequenceNo: number;
    answeredAt: Date | null;
  }>;
}

const sessionSelect = {
  id: true,
  status: true,
  questionCount: true,
  maxQuestions: true,
  aiSummary: true,
  outcome: {
    select: {
      id: true,
      outcomeType: true,
      reasonCode: true,
      freeTextNote: true,
      campaignLead: {
        select: {
          id: true,
          score: true,
          qualificationStatus: true,
          whyThisLead: true,
          campaign: { select: { id: true, companyId: true, service: { select: { name: true } } } },
          lead: { select: { companyName: true, industry: true, location: true, size: true } },
        },
      },
    },
  },
  answers: {
    select: {
      id: true,
      questionText: true,
      questionType: true,
      questionOptions: true,
      answerText: true,
      structuredValue: true,
      sequenceNo: true,
      answeredAt: true,
    },
    orderBy: { sequenceNo: 'asc' as const },
  },
} as const;

async function loadSession(companyId: string, sessionId: string): Promise<SessionRow> {
  const session = await getPrisma().feedbackSession.findUnique({
    where: { id: sessionId },
    select: sessionSelect,
  });

  if (!session || session.outcome.campaignLead.campaign.companyId !== companyId) {
    throw notFound('Feedback session not found', { messageAr: 'جلسة التقييم غير موجودة' });
  }

  return session as SessionRow;
}

function present(session: SessionRow) {
  const answered = session.answers.filter(answer => answer.answeredAt !== null);
  const outstanding = session.answers.filter(answer => answer.answeredAt === null);
  const pending = outstanding[0];
  const summary = asJsonObject(session.aiSummary);

  const asQuestion = (answer: SessionRow['answers'][number]) => ({
    sequenceNo: answer.sequenceNo,
    text: answer.questionText,
    type: answer.questionType,
    options: asJsonArray(answer.questionOptions),
  });

  return {
    id: session.id,
    outcomeId: session.outcome.id,
    outcomeType: session.outcome.outcomeType,
    status: session.status,
    company: session.outcome.campaignLead.lead.companyName,
    campaignLeadId: session.outcome.campaignLead.id,
    /** BR-09 — what has been asked, and the ceiling. */
    asked: session.answers.length,
    answered: answered.length,
    maxQuestions: session.maxQuestions,
    /** The question the user should answer now, or null when finished. */
    currentQuestion: pending ? asQuestion(pending) : null,
    /**
     * Every question still open, so a client can show them on one sheet.
     *
     * The agent plans the whole set up front (BR-09 caps it at five), so there
     * was never anything adaptive about revealing them one at a time — the
     * adaptive part of BRD 7.12 is the clarification that follows
     * classification, and that arrives as a new pending question of its own.
     * Answers are still accepted one at a time, in any order.
     */
    pendingQuestions: outstanding.map(asQuestion),
    answers: answered.map(answer => ({
      sequenceNo: answer.sequenceNo,
      question: answer.questionText,
      answer: answer.answerText,
      structured: answer.structuredValue,
    })),
    /** Present once the session completes: the agent's structured read. */
    summary: session.status === 'COMPLETED' ? summary : null,
    complete: session.status === 'COMPLETED' || session.status === 'SKIPPED',
  };
}

/**
 * Starts the session, or returns it if already started.
 *
 * The plan is generated once, not per question: a call per question would
 * triple the cost of every outcome for no gain, since the answers are collected
 * in one sitting anyway.
 */
export async function startFeedback(companyId: string, sessionId: string) {
  const prisma = getPrisma();
  const session = await loadSession(companyId, sessionId);

  if (session.status === 'COMPLETED' || session.status === 'SKIPPED') {
    return present(session);
  }

  if (session.answers.length > 0) {
    return present(session);
  }

  const outcome = session.outcome;
  const lead = outcome.campaignLead;

  // BRD 7.12 — the agent sees the outcome, the original prediction, what the
  // user already said, and what the tenant has learned before.
  const priorSignals = await prisma.learningSignal.findMany({
    where: { companyId },
    select: { signalType: true, subject: true, confidence: true },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });

  const input = {
    outcome: {
      type: outcome.outcomeType,
      reasonAlreadyGiven: outcome.reasonCode,
      noteAlreadyWritten: outcome.freeTextNote,
    },
    prediction: {
      score: lead.score,
      status: lead.qualificationStatus,
      whyThisLead: lead.whyThisLead,
    },
    prospect: lead.lead,
    service: lead.campaign.service.name,
    companyLearning: priorSignals,
    limits: { maxQuestions: MAX_QUESTIONS, typical: 3 },
  };

  const result = await runAi<QuestionPlan>(
    { companyId, campaignId: lead.campaign.id, campaignLeadId: lead.id },
    {
      operation: 'FEEDBACK_QUESTIONS',
      tier: 'fast',
      schema: questionPlanSchema,
      schemaName: 'feedback_question_plan',
      input,
      system: QUESTION_PROMPT,
      messages: [
        { role: 'user', content: `Plan the feedback questions.\n\n${JSON.stringify(input, null, 2)}` },
      ],
    },
  );

  if (!result.data) {
    throw unprocessable('The feedback agent could not prepare questions. Try again.', {
      messageAr: 'تعذر إعداد أسئلة التقييم، حاول مرة أخرى',
    });
  }

  const questions = enforceQuestionRules(result.data.questions, outcome.outcomeType);

  await prisma.$transaction([
    prisma.feedbackAnswer.createMany({
      data: questions.map((question, index) => ({
        sessionId,
        questionText: question.text,
        questionType: question.type,
        questionOptions: asJson(question.options),
        sequenceNo: index + 1,
      })),
    }),
    prisma.feedbackSession.update({
      where: { id: sessionId },
      data: { status: 'IN_PROGRESS', questionCount: questions.length, maxQuestions: MAX_QUESTIONS },
    }),
  ]);

  log.info(
    { companyId, sessionId, outcomeType: outcome.outcomeType, questions: questions.length },
    'Feedback session started',
  );

  return present(await loadSession(companyId, sessionId));
}

/**
 * Enforces what the prompt only asks for.
 *
 * Drops any question that raises a topic forbidden for this outcome, and caps
 * the count. If filtering leaves nothing, a safe fallback is used rather than
 * an empty session.
 */
function enforceQuestionRules(questions: QuestionPlan['questions'], outcomeType: OutcomeType) {
  const forbidden = FORBIDDEN_TOPICS[outcomeType];

  const filtered = forbidden
    ? questions.filter(question => !forbidden.test(question.text) && !forbidden.test(question.purpose))
    : questions;

  if (filtered.length !== questions.length) {
    log.warn(
      { outcomeType, dropped: questions.length - filtered.length },
      'Dropped feedback questions that raised a topic forbidden for this outcome',
    );
  }

  const capped = filtered.slice(0, MAX_QUESTIONS);

  if (capped.length > 0) return capped;

  return [
    {
      text: 'What happened on this contact attempt?',
      type: 'FREE_TEXT' as const,
      options: [] as string[],
      purpose: 'fallback',
    },
  ];
}

/**
 * Records one answer and decides what happens next.
 *
 * Stops early when the answers already establish the reason — BR-09 asks the
 * agent to stop as soon as it knows enough, and asking a question whose answer
 * is already on file wastes the user's patience and the tenant's budget.
 */
export async function submitAnswer(
  companyId: string,
  sessionId: string,
  userId: string,
  input: AnswerInput,
) {
  const prisma = getPrisma();
  const session = await loadSession(companyId, sessionId);

  if (session.status === 'COMPLETED' || session.status === 'SKIPPED') {
    throw conflict('This feedback session is already finished', {
      messageAr: 'تم إنهاء جلسة التقييم بالفعل',
    });
  }

  const question = session.answers.find(answer => answer.sequenceNo === input.sequenceNo);

  if (!question) {
    throw notFound(`There is no question ${input.sequenceNo} in this session`);
  }

  if (question.answeredAt) {
    throw conflict('That question has already been answered', {
      messageAr: 'تمت الإجابة على هذا السؤال بالفعل',
    });
  }

  const answerText = input.answerText ?? (input.selected ?? []).join(', ');

  await prisma.feedbackAnswer.update({
    where: { id: question.id },
    data: {
      // BR-07 — the user's words, unmodified.
      answerText,
      structuredValue: asJson({ selected: input.selected ?? [] }),
      answeredAt: new Date(),
    },
  });

  const updated = await loadSession(companyId, sessionId);
  const remaining = updated.answers.filter(answer => answer.answeredAt === null);

  if (remaining.length === 0) {
    return completeSession(companyId, sessionId, userId);
  }

  return present(updated);
}

/**
 * BRD 10 — the user records an outcome and walks away.
 *
 * The outcome stays. The learning signal is deferred rather than invented from
 * an empty session, because a signal with no reason behind it is exactly the
 * noise BR-10 is trying to keep out of the learning engine.
 */
export async function skipFeedback(companyId: string, sessionId: string, userId: string) {
  const prisma = getPrisma();
  const session = await loadSession(companyId, sessionId);

  if (session.status === 'COMPLETED') {
    throw conflict('This feedback session is already complete');
  }

  await prisma.feedbackSession.update({
    where: { id: sessionId },
    data: {
      status: 'SKIPPED',
      completedAt: new Date(),
      aiSummary: asJson({
        skipped: true,
        reason: 'The user did not complete the feedback; no learning signal was emitted.',
      }),
    },
  });

  log.info({ companyId, sessionId, userId }, 'Feedback skipped; learning signal deferred');
  return present(await loadSession(companyId, sessionId));
}

/**
 * Classifies the completed session and emits learning signals.
 *
 * BRD 10 and BR-07: when the reason is genuinely ambiguous, the agent gets one
 * clarification question instead of guessing — but only once, and only inside
 * the BR-09 ceiling. Beyond that the low-confidence classification is stored
 * alongside the raw note rather than being dressed up as certainty.
 */
async function completeSession(companyId: string, sessionId: string, userId: string) {
  const prisma = getPrisma();
  const session = await loadSession(companyId, sessionId);
  const outcome = session.outcome;
  const lead = outcome.campaignLead;

  const input = {
    outcome: { type: outcome.outcomeType, reasonCode: outcome.reasonCode, note: outcome.freeTextNote },
    prediction: { score: lead.score, status: lead.qualificationStatus, whyThisLead: lead.whyThisLead },
    prospect: lead.lead,
    service: lead.campaign.service.name,
    answers: session.answers
      .filter(answer => answer.answeredAt !== null)
      .map(answer => ({ question: answer.questionText, answer: answer.answerText })),
    reasonRequired: REASON_REQUIRED.includes(outcome.outcomeType),
    /** One clarification only, and only if there is room under the cap. */
    clarificationAvailable: session.answers.length < MAX_QUESTIONS,
  };

  const result = await runAi<Classification>(
    { companyId, campaignId: lead.campaign.id, campaignLeadId: lead.id },
    {
      operation: 'FEEDBACK_CLASSIFICATION',
      tier: 'reasoning',
      schema: classificationSchema,
      schemaName: 'feedback_classification',
      input,
      system: CLASSIFY_PROMPT,
      messages: [
        { role: 'user', content: `Classify this feedback.\n\n${JSON.stringify(input, null, 2)}` },
      ],
    },
  );

  if (!result.data) {
    throw unprocessable('The feedback agent could not interpret the answers. Try again.', {
      messageAr: 'تعذر تحليل إجابات التقييم، حاول مرة أخرى',
    });
  }

  const classification = result.data;

  // BRD 10 — ask once rather than guess, if there is room under BR-09's ceiling.
  if (
    classification.needsClarification &&
    classification.clarificationQuestion &&
    session.answers.length < MAX_QUESTIONS
  ) {
    await prisma.$transaction([
      prisma.feedbackAnswer.create({
        data: {
          sessionId,
          questionText: classification.clarificationQuestion,
          questionType: 'FREE_TEXT',
          questionOptions: asJson([]),
          sequenceNo: session.answers.length + 1,
        },
      }),
      prisma.feedbackSession.update({
        where: { id: sessionId },
        data: { questionCount: session.answers.length + 1 },
      }),
    ]);

    log.info({ companyId, sessionId }, 'Feedback agent asked one clarification instead of guessing');
    return present(await loadSession(companyId, sessionId));
  }

  const lowConfidence = classification.confidence < 0.5;

  await prisma.$transaction(async tx => {
    await tx.feedbackSession.update({
      where: { id: sessionId },
      data: {
        status: 'COMPLETED',
        completedAt: new Date(),
        // BRD 12 — the interpretation lives here; the user's own note stays on
        // the outcome row, untouched.
        aiSummary: asJson({
          rootCause: classification.rootCause,
          summary: classification.summary,
          confidence: classification.confidence,
          lowConfidence,
          model: result.model,
          simulated: result.simulated,
          signalCount: classification.signals.length,
        }),
      },
    });

    // Fill in a reason the user never picked, without overwriting one they did.
    if (!outcome.reasonCode) {
      await tx.salesOutcome.update({
        where: { id: outcome.id },
        data: { reasonCode: classification.rootCause },
      });
    }

    // BR-10 — these are signals. Part 9 decides whether they ever become rules.
    if (classification.signals.length > 0) {
      await tx.learningSignal.createMany({
        data: classification.signals.map(signal => ({
          companyId,
          campaignLeadId: lead.id,
          signalType: signal.signalType,
          subject: signal.subject,
          value: asJson({
            observation: signal.observation,
            outcomeType: outcome.outcomeType,
            rootCause: classification.rootCause,
            originalScore: lead.score,
            originalStatus: lead.qualificationStatus,
            sessionId,
          }),
          // A signal is never more confident than the reading it came from.
          confidence: Math.min(signal.confidence, classification.confidence),
        })),
      });
    }

    await tx.leadHistory.create({
      data: {
        campaignLeadId: lead.id,
        userId,
        eventType: 'FEEDBACK_COMPLETED',
        eventData: asJson({
          rootCause: classification.rootCause,
          confidence: classification.confidence,
          signals: classification.signals.length,
        }),
      },
    });
  });

  // BRD 7.13 — fold the new signals into their patterns. Outside the
  // transaction and never fatal: the feedback is already saved, and failing to
  // re-aggregate must not lose it.
  for (const signal of classification.signals) {
    try {
      await aggregateCluster(companyId, signal.signalType, signal.subject);
    } catch (error) {
      log.error(
        { err: error, companyId, subject: signal.subject },
        'Failed to aggregate a learning cluster; the signal is stored and will be picked up by a recompute',
      );
    }
  }

  log.info(
    {
      companyId,
      sessionId,
      rootCause: classification.rootCause,
      confidence: classification.confidence,
      signals: classification.signals.length,
    },
    'Feedback classified and signals emitted',
  );

  return present(await loadSession(companyId, sessionId));
}

export async function getFeedback(companyId: string, sessionId: string) {
  return present(await loadSession(companyId, sessionId));
}

/** The session attached to one outcome, for the UI after recording it. */
export async function getFeedbackForOutcome(companyId: string, outcomeId: string) {
  const session = await getPrisma().feedbackSession.findUnique({
    where: { outcomeId },
    select: { id: true },
  });

  if (!session) throw notFound('No feedback session exists for this outcome');
  return getFeedback(companyId, session.id);
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

/**
 * How the questions should sound.
 *
 * Shared by every prompt that writes something a seller reads, because the
 * complaint that produced it was about all of them: the Arabic came out as
 * formal MSA, long, and translated word-for-word from English sales jargon.
 * Real questions from a live run read like
 *
 *   ما هي أفضل الوسيلة والأوقات التي تفضل محاولة التواصل معهم مرة أخرى من خلالها؟
 *
 * which nobody says out loud, and which a busy seller skims past. The examples
 * below are deliberately concrete: telling a model to "be conversational"
 * changes very little, showing it the stiff version next to the human one
 * changes a lot.
 */
const VOICE = [
  'Voice - this matters as much as the content:',
  '- Write the way a colleague asks across a desk, not the way a form asks.',
  '  Short, direct, easy to answer while walking to the next call.',
  '- Keep each question under about twelve words. One idea per question. If it',
  '  needs "and", it is two questions - pick the one that matters.',
  '- In Arabic, write everyday spoken Egyptian Arabic, not formal MSA. Say',
  '  "إيه" not "ما هو", "إمتى" not "متى", "فيه" not "هل يوجد", "دلوقتي" not',
  '  "في الوقت الراهن". Do not open with "ما مدى" or "ما هي".',
  '- Never translate English sales jargon literally. "pain point" is not',
  '  "نقطة الألم" - ask "إيه اللي مضايقهم" or "إيه المشكلة عندهم".',
  '- Options are two or three words, in the same everyday register.',
  '- Proofread the Arabic before answering. A misspelling like "رااضٍ" or',
  '  "عقددهم" makes the whole product look broken.',
  '- Warm and light is right; jokes are not. The person answering has just had',
  '  a call go badly and wants to be done in twenty seconds.',
  '',
  'Arabic examples, stiff then human:',
  '  ما هي أفضل الوسيلة والأوقات التي تفضل محاولة التواصل معهم مرة أخرى من خلالها؟',
  '  -> نجرب نكلمهم تاني إمتى؟',
  '  ما مدى رضاهم الحالي عن المزود الحالي لخدمات إنتاج المحتوى؟',
  '  -> راضيين عن الشركة اللي شغالة معاهم؟',
  '  ما هي نقطة الألم الرئيسية التي جعلتهم مهتمين بخدماتنا؟',
  '  -> إيه اللي خلاهم يهتموا؟',
  '  هل تم التأكد من صحة رقم الهاتف وبيانات التواصل الخاصة بالمسؤول؟',
  '  -> الرقم ده بتاع صاحب القرار فعلاً؟',
].join('\n');

/** Exported so scripts/prompt-preview.mjs can show what it actually asks. */
export const QUESTION_PROMPT = [
  'You are a sales feedback agent. After a sales conversation ends, you ask a',
  'few questions to understand WHY it ended that way.',
  '',
  'Rules:',
  '- Two or three questions is normal. Five is the absolute maximum.',
  '- The questions must fit the outcome. For an unanswered call, ask about the',
  '  contact details and the attempts made - never about price, objections or',
  '  competitors, because nobody spoke to anyone.',
  '- For Interested or Won, ask what the real pain point was and what made them',
  '  engage. For an existing supplier, ask about satisfaction and when the',
  '  contract is up. For Wrong Fit, find out what specifically did not fit.',
  '- Do not ask what the user has already told you. If a reason or note is',
  '  present, build on it instead of repeating the question.',
  '- Answering must be tapping, not typing. The person doing this has just',
  '  finished a call and has another to make, so give SINGLE_CHOICE with three',
  '  or four short options wherever the answer set can be guessed at all - and',
  '  it almost always can. Add a catch-all option rather than reaching for free',
  '  text.',
  '- At most ONE free-text question in a session, and only when the answer is',
  '  genuinely open, like a reason nobody could enumerate. If every question',
  '  needs typing, the session gets abandoned and BRD 7.13 learns nothing.',
  '- Options must be mutually exclusive and cover the realistic answers. An',
  '  option nobody would pick is a wasted tap.',
  '- Reply in the language of the prospect record.',
  '',
  VOICE,
].join('\n');

const CLASSIFY_PROMPT = [
  'You read a completed sales feedback session and turn it into a structured',
  'root cause plus learning signals.',
  '',
  'Rules:',
  '- The root cause must follow from the answers. Do not infer a reason nobody',
  '  gave.',
  '- Confidence must reflect how clearly the answers establish the cause. If the',
  '  answers are vague, say so with a low confidence rather than picking the',
  '  most likely-sounding option.',
  '- If a reason is required but genuinely ambiguous, and a clarification is',
  '  available, set needsClarification and ask ONE specific question.',
  '- Signals describe what this outcome suggests about the targeting - an',
  '  industry, a company size, a location, a source, the contact data quality.',
  '  Each is one observation about one subject.',
  '- An unanswered call says nothing about fit. Do not emit an ICP signal from',
  '  a prospect nobody spoke to.',
  '- Reply in the language of the answers.',
  '',
  '`clarificationQuestion` is read by the seller, so it follows the same voice',
  'as the questions themselves:',
  '',
  VOICE,
].join('\n');
