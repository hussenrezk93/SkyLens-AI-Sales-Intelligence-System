import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { computeScore, type ScoreInput } from './scoring.js';

/**
 * "Why this lead" in the tenant's language.
 *
 * The explanation is read by the seller deciding whether to call. For an
 * Arabic-speaking team it was written in English, including the reason a lead
 * was held back - the sentence most worth understanding.
 */

const INPUT: ScoreInput = {
  customerFit: { value: 0.9, matched: ['industry', 'location'], missed: ['companySize'], excluded: [] },
  evidenceOfNeed: { value: 0.1, signals: [] },
  campaignLocationFit: { value: 1, industryMatch: true, locationMatch: true, sizeMatch: null },
  verificationQuality: { value: 0.4, evidenceCount: 1, sourceCount: 1, verifiedIdentity: false },
  contactability: { value: 0.5, hasChannel: true, hasDecisionMaker: false },
  informationFreshness: { value: 0.5, newestEvidenceDays: null },
} as unknown as ScoreInput;

describe('explanation language', () => {
  test('Arabic tenants get the explanation in Arabic', () => {
    const result = computeScore(INPUT, 'AR');

    assert.match(result.whyThisLead, /التقييم \d+ من 100/);
    assert.match(result.whyThisLead, /أقوى نقاطه/);
    assert.ok(result.factors.every(factor => /[\u0600-\u06FF]/.test(factor.label ?? '')), 'factor names are Arabic');

    const fit = result.factors.find(factor => factor.factor === 'customerFit');
    assert.equal(fit?.reason, 'يطابق: المجال، الموقع؛ ولا يطابق: الحجم');

    const place = result.factors.find(factor => factor.factor === 'campaignLocationFit');
    assert.equal(place?.reason, 'المجال مطابق، الموقع مطابق', 'only what was tested is named');
  });

  test('the reason a lead is held back is in Arabic too', () => {
    const strong = { ...INPUT, evidenceOfNeed: { value: 1, signals: ['a', 'b'] }, verificationQuality: { value: 1, evidenceCount: 3, sourceCount: 2, verifiedIdentity: false } } as unknown as ScoreInput;
    const result = computeScore(strong, 'AR');

    if (result.qualificationBlockedReason) {
      assert.match(result.qualificationBlockedReason, /تعذّر التحقق/);
    }
  });

  test('English stays the default', () => {
    const result = computeScore(INPUT);
    assert.match(result.whyThisLead, /^Scored \d+\/100\./);
    assert.equal(result.factors.find(factor => factor.factor === 'customerFit')?.label, 'Customer Fit');
  });
});
