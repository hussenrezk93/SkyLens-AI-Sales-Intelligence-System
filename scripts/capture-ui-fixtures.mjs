/**
 * Captures real API responses for the UI render smoke test.
 *
 * Hand-written fixtures drift from the API and then lie: the first attempt at
 * them had `averageScore` where the API returns a nested `generation` block,
 * and four screens "failed" for reasons that had nothing to do with the screens.
 * These are recorded from a running server instead, so a shape change shows up
 * as a smoke-test failure rather than as a fixture nobody updated.
 *
 * Run against a dev server with the demo data loaded:
 *   npm run dev            # in another terminal
 *   node scripts/capture-ui-fixtures.mjs
 *
 * It writes scripts/ui-fixtures.json, which is committed.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BASE = process.env.SMOKE_API ?? 'http://127.0.0.1:3001/api/v1';
const EMAIL = process.env.SMOKE_EMAIL ?? 'admin@skylens.local';
const PASSWORD = process.env.SMOKE_PASSWORD ?? 'Admin!2345';

const PATHS = [
  '/company',
  '/company/brain',
  '/company/readiness',
  '/services',
  '/connectors',
  '/campaigns',
  '/leads',
  '/follow-ups',
  '/budget',
  '/budget/usage',
  '/budget/calculator?monthlyBudget=300&qualityMode=BALANCED',
  '/learning/summary',
  '/learning/insights',
  '/dashboard',
  '/dashboard/accuracy',
];

const login = await fetch(`${BASE}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
});

if (!login.ok) {
  console.error(`Sign-in failed with ${login.status}. Is the dev server running, and is the rate limit clear?`);
  process.exit(1);
}

const token = (await login.json()).data.tokens.accessToken;
const fixtures = {};

for (const path of PATHS) {
  const response = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await response.json();

  if (!response.ok) {
    console.error(`  ${response.status}  ${path}`);
    continue;
  }

  // Keyed by pathname only: the smoke server answers a request regardless of
  // the query string it carries.
  fixtures[path.split('?')[0]] = body;
  console.log(`  ok  ${path}`);
}

const target = join(dirname(fileURLToPath(import.meta.url)), 'ui-fixtures.json');
writeFileSync(target, `${JSON.stringify(fixtures, null, 2)}\n`, 'utf8');
console.log(`\nWrote ${Object.keys(fixtures).length} fixtures to ${target}`);
