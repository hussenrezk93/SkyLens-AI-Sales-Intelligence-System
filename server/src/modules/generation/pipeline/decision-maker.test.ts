import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { isDecisionMaker } from './decision-maker.js';

/**
 * Deciding who counts as a decision maker.
 *
 * The rule exists because the Company Brain's buyer roles were dead input:
 * a tenant listed the titles that decide a purchase and nothing read the list,
 * so the verdict came entirely from whatever a connector chose to assert. A
 * connector that says nothing used to leave every lead at zero on half of
 * Contactability no matter how carefully that field had been filled in.
 */

const ROLES = ['Marketing Manager', 'CMO', 'صاحب المطعم'];

describe('decision maker', () => {
  test('the connector wins when it makes a call', () => {
    // It may have seen a source this code never will — including a negative
    // judgement about someone whose title looks senior.
    assert.equal(isDecisionMaker({ role: 'Intern', isDecisionMaker: true }, ROLES), true);
    assert.equal(isDecisionMaker({ role: 'CMO', isDecisionMaker: false }, ROLES), false);
  });

  test('a silent connector falls back to the roles the tenant named', () => {
    assert.equal(isDecisionMaker({ role: 'CMO' }, ROLES), true);
    assert.equal(isDecisionMaker({ role: 'Marketing Manager' }, ROLES), true);
    assert.equal(isDecisionMaker({ role: 'Junior Designer' }, ROLES), false);
  });

  test('a title carrying the role among other words still matches', () => {
    // Real titles are rarely the bare phrase a tenant typed.
    assert.equal(isDecisionMaker({ role: 'Head of Marketing Manager, MENA' }, ROLES), true);
    assert.equal(isDecisionMaker({ role: 'Group CMO & Partner' }, ROLES), true);
  });

  test('matching is case and whitespace insensitive', () => {
    assert.equal(isDecisionMaker({ role: '  cmo  ' }, ROLES), true);
    assert.equal(isDecisionMaker({ role: 'MARKETING MANAGER' }, ROLES), true);
  });

  test('Arabic titles match, because tenants write the brain in Arabic', () => {
    assert.equal(isDecisionMaker({ role: 'صاحب المطعم' }, ROLES), true);
    assert.equal(isDecisionMaker({ role: 'صاحب المطعم والفرع الجديد' }, ROLES), true);
    assert.equal(isDecisionMaker({ role: 'كاشير' }, ROLES), false);
  });

  test('an unknown title is not promoted, and not punished either (BR-05)', () => {
    // Contactability rewards a decision maker who was *found*. Someone whose
    // title nobody recorded has not been found — but nothing else about the
    // lead is docked for it.
    assert.equal(isDecisionMaker({ role: null }, ROLES), false);
    assert.equal(isDecisionMaker({ role: '   ' }, ROLES), false);
    assert.equal(isDecisionMaker({}, ROLES), false);
  });

  test('a tenant who named no roles gets the old behaviour, not a free pass', () => {
    assert.equal(isDecisionMaker({ role: 'CMO' }, []), false);
    assert.equal(isDecisionMaker({ role: 'CMO', isDecisionMaker: true }, []), true);
  });

  test('a blank entry in the role list never matches everyone', () => {
    // An empty string is a substring of every title, so an accidental blank
    // line in the brain would otherwise promote every contact in the tenant.
    assert.equal(isDecisionMaker({ role: 'Junior Designer' }, ['', '   ']), false);
  });
});
