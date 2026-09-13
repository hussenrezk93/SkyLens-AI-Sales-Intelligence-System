/**
 * Shows what the feedback agent actually asks, in Arabic, for several outcomes.
 *
 * The questions this product asks are the whole of BRD 7.12 — and the ones a
 * seller sees are the part nobody reads in a code review. So this calls the
 * real prompt against the real provider and prints the result, which is the
 * only honest way to judge whether a wording change made them better or just
 * different.
 *
 * It spends real money, a fraction of a cent per case.
 *
 * Run: node --import tsx scripts/prompt-preview.mjs
 */

import { z } from 'zod';
import { questionPlanSchema } from '../server/src/modules/outcomes/outcome.schemas.js';
import { QUESTION_PROMPT } from '../server/src/modules/outcomes/feedback.service.js';
import { getAiProvider } from '../server/src/ai/provider.js';

const PROSPECT = {
  companyName: 'مطاعم النيل',
  industry: 'Hospitality',
  location: 'القاهرة',
  companySize: '51-200',
  language: 'AR',
};

const CASES = [
  {
    label: 'NO_ANSWER — nobody picked up',
    outcome: { type: 'NO_ANSWER', reasonAlreadyGiven: null, noteAlreadyWritten: null },
  },
  {
    label: 'WRONG_FIT — with a reason already given',
    outcome: { type: 'WRONG_FIT', reasonAlreadyGiven: 'BUDGET', noteAlreadyWritten: 'الميزانية بتاعتهم صغيرة أوي' },
  },
  {
    label: 'INTERESTED — wants to know why',
    outcome: { type: 'INTERESTED', reasonAlreadyGiven: null, noteAlreadyWritten: null },
  },
  {
    label: 'EXISTING_PROVIDER — already has someone',
    outcome: { type: 'EXISTING_PROVIDER', reasonAlreadyGiven: null, noteAlreadyWritten: null },
  },
];

const provider = await getAiProvider();
console.log(`provider: ${provider.name} · model: ${provider.modelFor('fast')}\n`);

for (const testCase of CASES) {
  const input = {
    outcome: testCase.outcome,
    prediction: { score: 78, status: 'QUALIFIED', whyThisLead: 'سلسلة مطاعم بتتوسع وبتفتح فروع جديدة' },
    prospect: PROSPECT,
    service: 'إنتاج محتوى وإدارة حملات',
    companyLearning: [],
    limits: { maxQuestions: 5, typical: 3 },
  };

  try {
    const result = await provider.complete({
      operation: 'FEEDBACK_QUESTIONS',
      tier: 'fast',
      system: QUESTION_PROMPT,
      messages: [{ role: 'user', content: `Plan the feedback questions.\n\n${JSON.stringify(input, null, 2)}` }],
      schema: questionPlanSchema,
    });

    console.log(`── ${testCase.label}`);

    if (!result.data) {
      console.log(`   (no structured answer) ${result.text.slice(0, 160)}\n`);
      continue;
    }

    result.data.questions.forEach((question, index) => {
      console.log(`   ${index + 1}. ${question.text}`);
      if (question.options.length > 0) console.log(`      [ ${question.options.join(' | ')} ]`);
    });
    console.log('');
  } catch (error) {
    console.log(`── ${testCase.label}\n   FAILED: ${error?.message ?? error}\n`);
  }
}
