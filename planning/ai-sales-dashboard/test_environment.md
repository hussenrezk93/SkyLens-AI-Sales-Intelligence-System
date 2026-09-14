# Test Environment — the real system, locally

Test the actual product — real Qwen search, real verification, a real database, the real
dashboard — end to end, repeatably, **without touching production and without surprise
spend.** All testing is local.

## The stack

| Piece | How | Status on this machine today |
|---|---|---|
| PostgreSQL 18 | Docker container (recommended) or native install | **Not installed** — nothing can run end to end yet |
| API | `npm run dev:server` → `127.0.0.1:3001` | Ready once a database exists |
| New dashboard | `web/` Vite dev server → proxies `/api` to 3001 | Aurora source copied; adaptation is Phase 1 |
| Old preview | root `npm run dev:client` → `127.0.0.1:5173` | Works; removed at switch-over |
| AI | `QWEN_API_KEY` in `.env` | Account is in *Free Quota Only* mode; web search is always billed |

> [!IMPORTANT]
> **User Review Required — Docker or native Postgres.** **Recommendation: Docker Desktop** — one
> command to start, isolated from the rest of the machine, and a clean reset is deleting a volume.
> Native install works too and avoids Docker, at the cost of a manual reset.

## One-time setup

1. **Start Postgres 18** (Docker: an `ai-sales-db` container with a named volume, bound to
   `127.0.0.1:5432` only).
2. **Create the role and database** exactly as the README describes — a dedicated `skylens`
   role, not `postgres`.
3. **`.env`:** `DATABASE_URL` pointing at `127.0.0.1`, and a generated 48-byte `JWT_SECRET`.
4. **`npm run db:deploy`** — apply migrations.
5. **`npm run db:bootstrap`** — create a real test account ("Pilot account") and its admin from
   `BOOTSTRAP_*`. Not `db:seed`: the seed builds a demo tenant for the preview.
6. **Safety cap:** `PUT /budget` with a small monthly limit and hard cap (e.g. $10 / $15). Runs
   are refused *before* spend once reached.
7. **Test credits** (once billing test mode exists): grant a credit to the test account.
8. **Connectors:** the three platform web-search connectors (kimi-k3, deepseek-v4-pro,
   qwen3.8-max — [model_routing.md](model_routing.md)) and Maps (OpenStreetMap), all on the one
   main provider key ([platform_account.md](platform_account.md)).
9. **Re-test qwen3.8-max** on the 500-lead test with the current driver before trusting the
   Quality plan (its only 500-lead result predates the driver fixes).
10. **A Sales user:** create one through `POST /users` to test the second role.

## The run script

A planned `scripts/dev-stack` that, in order:

- **refuses to start** if `DATABASE_URL`'s host is not `localhost` / `127.0.0.1`;
- checks Postgres is reachable and migrations are applied;
- starts the API and the dashboard;
- waits for `GET /api/v1/ready` to report the database healthy;
- prints the URLs, the signed-in test accounts, the remaining budget and wallet balance.

## Safety rails

- **Spend:** the account hard cap stops runs before any provider call; test campaigns default to
  10–25 leads; the estimate and hold are shown before every Generate.
- **Models fixed per test round** — the setup question and brief models are pinned; discovery
  follows the routing plans, and lowered switch thresholds are used in test so the switch can
  actually be observed.
- **Data stays local:** lead exports and test outputs are gitignored (they contain real
  companies' contact details).
- **Keep the machine awake** during long runs — a sleeping laptop froze a test for three hours.

## Acceptance walk-through

Run once in **English** and once in **Arabic**, on desktop and phone width, as Admin and Sales.

| # | Scenario | Passes when |
|---|---|---|
| 1 | Smart Setup for a pilot business (e.g. a creative agency) | Brain, services, 2–3 target groups and a brief are saved; the brief reads correctly in both languages |
| 2 | Create campaign group *Alexandria — test* with two campaigns (hospitals, developers) | Estimate per campaign, total vs wallet and caps, hold placed on Generate |
| 3 | Watch a run | Stages advance, leads appear while running, stop → Partial, retry remaining continues the same job |
| 4 | Budget refusal | Lowering the group cap below the estimate disables Generate and names the group cap |
| 5 | Work leads | Evidence and contacts shown, copilot answers with its disclaimer, outcomes recorded (won, wrong fit, no answer), feedback completes in ≤ 5 questions |
| 6 | Accuracy bar | The group's bar moves with a delta and the history names the campaign; *no answer* does not lower it |
| 7 | Refine a group | Accepting a suggestion creates v2; a duplicated campaign uses v2; versions compare |
| 8 | Money | Hold, charge and release appear in Transactions; balance matches the ledger; an empty wallet blocks Generate with a clear message |
| 9 | Permissions | A Sales user sees no admin screens or budget-cap controls, and a hidden action's API call is refused |
| 10 | Quality | No layout break in RTL, light and dark mode, 400 px width; keyboard-only path through setup and a lead |
| 11 | Model routing | A new group's runs use kimi-k3 + deepseek-v4-pro; once the (test) thresholds are met the next run uses qwen3.8-max; the switch appears in the group history; a pin stops it |
| 12 | Main wallet | Allocating credit from the main wallet appears in both ledgers; provider cost and customer charge for a run appear on the platform overview with the margin |

Results are recorded in `scripts/TEST-FINDINGS.md` (the same log as the discovery tests), with
cost per verified lead measured against the price book.

## Test phase is done when

All twelve scenarios pass locally in both languages, cost per verified and per qualified lead is
measured on real runs, and no blocking bug is open. Then the real payments phase starts.
