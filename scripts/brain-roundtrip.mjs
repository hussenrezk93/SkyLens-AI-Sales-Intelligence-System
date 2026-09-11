/**
 * Drives the Company Brain wizard the way a person does, and checks what it saves.
 *
 * The render smoke test proves the screen comes up. This proves the screen does
 * not destroy anything on the way out, which is the failure a form rewrite
 * actually risks. Two regressions it pins, both found in review rather than in
 * testing:
 *
 *   - The "avoid" boxes re-rendered from parsed rules on every keystroke, so a
 *     space or a new line vanished as it was typed. "Real Estate" could not be
 *     entered; neither could almost any Arabic place name.
 *   - The first keystroke in a box replaced the stored, seller-facing reason
 *     (BR-07) with a generic label.
 *
 * It types into a box, saves, and compares the request against the brain it
 * started from: every rule, weight and reason must survive except the one
 * value that was added.
 *
 * Run: npm run smoke:brain
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = JSON.parse(readFileSync(join(here, 'ui-fixtures.json'), 'utf8'));
const ORIGINAL = FIXTURES['/company/brain'].data;

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173/', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.Node = dom.window.Node;
globalThis.localStorage = dom.window.localStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

localStorage.setItem('skylens.session', JSON.stringify({
  user: {
    id: 'user-1', name: 'Admin', email: 'admin@example.test', role: 'ADMIN', language: 'EN',
    companyId: 'company-1', company: { id: 'company-1', name: 'Smoke Co', language: 'EN', isActive: true },
    permissions: ['company:view', 'brain:view', 'brain:edit'],
  },
  tokens: { accessToken: 'smoke', refreshToken: 'smoke' },
}));

let saved = null;

globalThis.fetch = async (url, init = {}) => {
  const pathname = new URL(String(url), 'http://localhost').pathname.replace('/api/v1', '');

  if (pathname === '/company/brain' && init.method === 'PUT') {
    saved = JSON.parse(init.body);
    return new Response(JSON.stringify({ data: ORIGINAL }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  const body = FIXTURES[pathname] ?? { data: [] };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: Brain } = await import('../src/views/Brain.jsx');

const host = document.createElement('div');
document.body.appendChild(host);
const root = createRoot(host);

const flush = async () => { await act(async () => {}); await act(async () => {}); };
const button = label => [...host.querySelectorAll('button')].find(item => item.textContent.trim() === label);

/** Types the way React sees typing: the native setter, then an input event. */
async function type(element, value) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set;
  await act(async () => {
    setter.call(element, value);
    element.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

const failures = [];
const check = (condition, message) => { if (!condition) failures.push(message); };

await act(async () => { root.render(React.createElement(Brain)); });
await flush();

// Walk to the "avoid" step.
while (button('Continue')) {
  await act(async () => button('Continue').click());
}

const box = [...host.querySelectorAll('label, div')]
  .find(item => item.textContent.startsWith('Excluded industries'))
  ?.parentElement?.querySelector('textarea') ?? host.querySelectorAll('textarea')[0];

check(Boolean(box), 'could not find the excluded-industries box');

// The exact keystrokes the old version ate: a space, and a new line.
const typed = 'Government\nDefense\nReal Estate\n';
await type(box, typed);
check(box.value === typed, `the box rewrote what was typed: ${JSON.stringify(box.value)} instead of ${JSON.stringify(typed)}`);

await act(async () => host.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
await flush();

check(saved !== null, 'the form never sent a save');

if (saved) {
  const find = (rules, dimension, value) =>
    rules.find(rule => rule.dimension.toLowerCase().replace(/[\s_-]/g, '') === dimension && rule.values.some(item => String(item) === value));

  // Every Good Fit rule survives with its weight.
  for (const rule of ORIGINAL.inScopeRules) {
    const key = rule.dimension.toLowerCase().replace(/[\s_-]/g, '');
    const kept = find(saved.inScopeRules, key, String(rule.values[0]));
    check(Boolean(kept), `Good Fit rule on ${rule.dimension} was lost`);
    check(!kept || kept.weight === rule.weight, `Good Fit weight on ${rule.dimension} changed from ${rule.weight} to ${kept?.weight}`);
    for (const value of rule.values) {
      check(Boolean(find(saved.inScopeRules, key, String(value))), `Good Fit value "${value}" on ${rule.dimension} was lost`);
    }
  }

  // Every exclusion keeps the reason a seller reads.
  for (const rule of ORIGINAL.outScopeRules) {
    const key = rule.dimension.toLowerCase().replace(/[\s_-]/g, '');
    for (const value of rule.values) {
      const kept = find(saved.outScopeRules, key, String(value));
      check(Boolean(kept), `exclusion "${value}" on ${rule.dimension} was lost`);
      check(!kept || kept.reason === rule.reason, `the reason on "${value}" became ${JSON.stringify(kept?.reason)} instead of ${JSON.stringify(rule.reason)}`);
    }
  }

  // The new value arrived intact, and without an invented reason.
  const added = find(saved.outScopeRules, 'industry', 'Real Estate');
  check(Boolean(added), 'the typed value "Real Estate" did not reach the save');
  check(!added || !added.reason, `the new value was given an invented reason: ${JSON.stringify(added?.reason)}`);
}

await act(async () => root.unmount());

if (failures.length === 0) {
  console.log('Brain round trip: typing is kept, and every rule, weight and reason survives a save.');
  process.exit(0);
}

console.log('Brain round trip FAILED:');
for (const failure of failures) console.log(`  - ${failure}`);
process.exit(1);
