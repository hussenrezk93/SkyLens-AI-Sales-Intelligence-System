/**
 * Renders every preview screen against real API payloads, in both languages.
 *
 * This exists because of a bug the earlier checks all missed. A refactor moved
 * the draft helpers into their own module and took `toLines` out of Brain.jsx
 * with them; every file still transformed, still served a 200, and still
 * rendered its loading state perfectly — the screen only died once the fetch
 * resolved and the form was built. Proving a module loads proves nothing about
 * the screen.
 *
 * So this mounts each screen for real: a jsdom document, `fetch` answering from
 * payloads captured off a running server, and effects flushed through `act`, so
 * what runs is the loaded state where the real code path lives. A screen that
 * renders an error note counts as a failure — the first version of this script
 * called that a pass while all six screens were broken.
 *
 * It asserts nothing about behaviour; the API tests do that. It answers one
 * question: does the screen actually come up.
 *
 * Fixtures come from scripts/ui-fixtures.json. Refresh them with
 * `node scripts/capture-ui-fixtures.mjs` against a dev server.
 *
 * Run: npm run smoke:ui
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = JSON.parse(readFileSync(join(here, 'ui-fixtures.json'), 'utf8'));

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:5173/',
  pretendToBeVisual: true,
});

globalThis.window = dom.window;
globalThis.document = dom.window.document;
// Node 26 defines navigator as a getter-only global, so redefine rather than assign.
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Element = dom.window.Element;
globalThis.Node = dom.window.Node;
globalThis.localStorage = dom.window.localStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// A signed-in admin, so permission-gated controls render rather than hide.
const SESSION = {
  user: {
    id: 'user-1',
    name: 'Smoke Admin',
    email: 'admin@example.test',
    role: 'ADMIN',
    language: 'EN',
    companyId: 'company-1',
    company: { id: 'company-1', name: 'Smoke Co', language: 'EN', isActive: true },
    permissions: [
      'company:view', 'brain:view', 'brain:edit', 'service:view',
      'campaign:view', 'campaign:create', 'campaign:edit', 'leads:generate',
      'lead:view', 'lead:print', 'outcome:record', 'feedback:answer',
      'learning:view', 'learning:decide', 'budget:view-summary', 'budget:view-spend',
      'dashboard:view', 'user:view',
    ],
  },
  tokens: { accessToken: 'smoke', refreshToken: 'smoke' },
};
localStorage.setItem('skylens.session', JSON.stringify(SESSION));

const EMPTY_PAGE = { data: [], meta: { page: 1, pageSize: 25, total: 0, totalPages: 0, hasNext: false } };

globalThis.fetch = async url => {
  const pathname = new URL(String(url), 'http://localhost').pathname.replace('/api/v1', '');

  // An unmodelled route answers with an empty collection rather than a 404: a
  // screen asking for something not captured should still come up.
  const body = FIXTURES[pathname] ?? EMPTY_PAGE;

  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { LANGUAGES, setLanguage } = await import('../src/i18n.jsx');

const SCREENS = ['Brain', 'Dashboard', 'Campaigns', 'Leads', 'Learning', 'Budget'];

let failures = 0;

for (const language of [LANGUAGES.EN, LANGUAGES.AR]) {
  setLanguage(language);
  console.log(`\n${language}`);

  for (const screen of SCREENS) {
    const host = document.createElement('div');
    document.body.appendChild(host);

    let caught = null;
    const onError = event => { caught = event.error ?? new Error(event.message); };
    dom.window.addEventListener('error', onError);

    try {
      const module = await import(`../src/views/${screen}.jsx`);
      const root = createRoot(host, { onUncaughtError: error => { caught = error; } });

      await act(async () => {
        root.render(React.createElement(module.default, {}));
      });
      // A second flush: the first settles the fetch, the second renders it.
      await act(async () => {});

      if (caught) throw caught;

      const text = (host.textContent ?? '').trim();

      if (text.length === 0) throw new Error('rendered nothing');
      // The check that matters: a failed fetch still renders — it renders an
      // error note — and that must not read as success.
      if (/ERROR\s+—/.test(text)) throw new Error(`rendered an error: ${text.slice(0, 140)}`);
      if (/Loading|جارٍ التحميل/i.test(text) && text.length < 60) throw new Error('never left the loading state');
      if (text.length < 120) throw new Error(`suspiciously empty: ${text.slice(0, 120)}`);

      console.log(`  ok    ${screen.padEnd(10)} ${String(text.length).padStart(5)} chars  ${text.replace(/\s+/g, ' ').slice(0, 55)}`);
      await act(async () => root.unmount());
    } catch (error) {
      failures += 1;
      console.log(`  FAIL  ${screen.padEnd(10)} ${error?.message ?? error}`);
    } finally {
      dom.window.removeEventListener('error', onError);
      host.remove();
    }
  }
}

console.log(
  failures === 0
    ? '\nEvery screen renders with data, in both languages.'
    : `\n${failures} screen render(s) failed.`,
);
process.exit(failures === 0 ? 0 : 1);
