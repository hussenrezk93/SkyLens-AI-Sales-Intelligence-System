# AI Sales Intelligence *(working name)* — Implementation Plan

## Goal Description

Build the customer app for a multi-tenant, pay-as-you-go **AI sales intelligence platform for
any business** — a simple, premium, lightly animated workspace on the **Aurora Free** admin
template (MIT), keeping Aurora's layout, components, colours and visual language exactly, and
wiring every screen to the `/api/v1` backend.

The product name is **not decided**. Until it is, the app uses the working name
*AI Sales Intelligence* and Aurora's own palette, with every brand-specific value in one file
(`web/src/config/branding.ts`). SkyLens, the agency whose services drove the discovery tests, is
the **first pilot account**, not the product.

It covers two scopes:

1. **Dashboard over what the backend already does** — KPIs, leads, copilot, outcomes,
   feedback, learning, company brain, admin.
2. **New product modules**, each planned in detail:

| Module | What it adds | Detail |
|---|---|---|
| **Smart Setup** | A base form, then one adaptive question at a time from a simple model, producing the business JSON and a written brief | [smart_setup.md](smart_setup.md) |
| **Target Groups & Accuracy** | Saved, versioned customer groups with an accuracy bar that moves with each campaign's findings, and evidence-based refinements | [target_groups_accuracy.md](target_groups_accuracy.md) |
| **Campaign Manager** | Meta-Ads-Manager-style campaign groups → campaigns → runs, performance table, bulk actions, budget caps | [campaign_manager.md](campaign_manager.md) |
| **Model Routing** | Warm-up on kimi-k3 + deepseek-v4-pro until a group has data and a good score, then an automatic switch to qwen3.8-max for quality campaigns | [model_routing.md](model_routing.md) |
| **Platform Account** | One main provider key for every account, a main wallet that pays the provider and allocates credit, account wallets, reconciliation | [platform_account.md](platform_account.md) |
| **Billing** | Pay-as-you-go account wallets on real provider costs plus margin — test mode now, real payments after testing | [billing.md](billing.md) |
| **Test Environment** | The real system running locally with spend guards and an acceptance walk-through | [test_environment.md](test_environment.md) |

**The Aurora source is already in `web/`** (copied without `node_modules`; `npm ci` and
`npm run build` succeed as-is), so Phase 1 starts by adapting it.

## Decisions confirmed

| Date | Decision |
|---|---|
| 2026-09-14 | Separate `web/` app, built into the repo-root `dist/` that Express already serves; old `src/` preview removed at parity |
| 2026-09-14 | Read-only `GET /dashboard/trends?bucket=day\|week` for trend charts |
| 2026-09-14 | Light theme by default, dark via the app-bar toggle |
| 2026-09-14 | Removed from Aurora: sign-up, notifications, search box, settings panel / colour presets / font picker, Pro CTA, demo menu, documentation link |
| 2026-09-14 | Aurora's exact look — layout, spacing, components, colours, motion; Cairo added for Arabic |
| 2026-09-14 | **For all businesses; name to be decided** — working name, Aurora palette, one branding file |
| 2026-09-14 | **Discovery models:** kimi-k3 + deepseek-v4-pro for the first campaigns, then an automatic switch once data and scores are good |
| 2026-09-14 | **One main API key** owned by the platform, routed to every account; a main wallet funds the provider and routes credit to account wallets |

> [!IMPORTANT]
> **User Review Required — open decisions, each with a recommendation in its document:**
>
> | # | Decision | Recommendation | Where |
> |---|---|---|---|
> | 1 | Confirm the Quality model after warm-up is qwen3.8-max (for some campaigns, not all) | As planned; re-test it first | [model_routing.md](model_routing.md) |
> | 2 | Switch thresholds, and whether customers see model names | Starting values in the doc; show plan names only | [model_routing.md](model_routing.md) |
> | 3 | Turn off *Free Quota Only* on the main provider account | Yes, with a provider spend alert and platform caps | [platform_account.md](platform_account.md) |
> | 4 | Scheduled / automatic runs (BR-12 forbids today) | Keep manual; add *Run all ready campaigns* | [campaign_manager.md](campaign_manager.md) |
> | 5 | Read the customer's website during setup | Yes, with a visible checkbox | [smart_setup.md](smart_setup.md) |
> | 6 | Setup question model, and whether setup is charged | Live-test both flash models; setup free | [smart_setup.md](smart_setup.md) |
> | 7 | Auto-accept target-group refinements | Off — a person accepts | [target_groups_accuracy.md](target_groups_accuracy.md) |
> | 8 | Pricing model, multiplier, per-lead cap, trial credit | Metered with a per-lead cap | [billing.md](billing.md) |
> | 9 | A platform staff role | Separate `PLATFORM_ADMIN` role | [billing.md](billing.md) |
> | 10 | Payment provider, currency, tax — before the payments phase | Decide after testing | [billing.md](billing.md) |
> | 11 | Docker or native Postgres for local testing | Docker | [test_environment.md](test_environment.md) |
> | 12 | The product name, logo and brand colour | Decide before public launch; one-file change | this document |

## Architecture & Core Components

**Shell (Aurora, adapted)** — `MainLayout` with the collapsible side nav generated from a
permission-filtered sitemap; app bar with wallet status, language, theme and profile menu;
`AuthLayout` for sign-in and the full-screen Smart Setup; site-wide `SimulationBanner` (BR-05).
A separate **Platform** section appears only for platform staff.

**Providers, at the root before any screen:** `SettingsProvider` (Aurora: nav, theme mode) ·
`LocaleProvider` (new: language, `<html lang dir>`, account language on sign-in) ·
`ThemeProvider` (Aurora palette + branding config + per-language font + Emotion RTL cache) ·
`SessionProvider` (new: session, `can(permission)`, platform role) · TanStack Query (server
state, polling, consistent loading and error states).

**API layer (`web/src/api/`)** — TypeScript port of `src/api.js` (single-flight token refresh,
`ApiError` with `code`, `messageAr`, `requestId`), one module per area: auth, company, brain,
setup, target groups, campaign groups, campaigns, jobs, leads, outcomes, feedback, learning,
billing, dashboard, reports, users, connectors, platform.

**AI access** — all provider calls go through the platform's main key on the server; accounts
never hold keys. The job runner asks the **model router** which discovery plan and connectors a
run uses, records it on the job, and every call's cost is logged per account
([platform_account.md](platform_account.md), [model_routing.md](model_routing.md)).

**Backend additions** (Express modules in the existing style — Zod schemas, tenant scoping,
tests beside the code):

| Module | New tables / columns | Endpoints |
|---|---|---|
| `setup` | `setup_sessions`, `setup_questions` | `/setup/sessions/*` |
| `target-groups` | `target_groups` (+ discovery plan), `target_group_versions`, `target_group_accuracy_events` | `/target-groups/*` |
| `campaign-groups` | `campaign_groups`; campaigns + `group_id`, `target_group_id`, `target_group_version`, `budget_cap`, `pinned_plan`, `PAUSED` | `/campaign-groups/*`, campaign lifecycle, `/reports/performance` |
| `generation` | `model_routing_events`; jobs + `model_plan`; platform web-search connectors per model; driver reads the model from the connector | `/target-groups/:id/discovery-plan` |
| `billing` | `wallets`, `ledger_entries`, `price_books`; usage + `customer_price` | `/billing/*` |
| `platform` | `provider_accounts`, `platform_ledger_entries`, `reconciliation_runs`; `PLATFORM_ADMIN` role | `/platform/*` |
| `dashboard` | — | `/dashboard/trends` |
| `learning` | signals/insights + `target_group_id` | scoped suggestions |

**Motion** — GSAP (in Aurora) and ECharts' own animation, used sparingly: route-enter fade,
KPI count-up, accuracy-bar sweep, live progress, question-card slide. Off under reduced motion.

## Technology Stack Alignment

| Concern | Choice | Source |
|---|---|---|
| Framework | React 19 + TypeScript + Vite 7 | Aurora |
| UI kit | MUI 7, `@mui/x-data-grid` (MIT community edition) | Aurora |
| Charts / animation | ECharts 6 · GSAP 3 + `@gsap/react` | Aurora |
| Routing / icons | React Router 7 · Iconify | Aurora |
| RTL | `@emotion/cache` + `stylis-plugin-rtl` | new |
| Server state | `@tanstack/react-query` | new |
| i18n | Port of `src/i18n.jsx` (English strings as keys) | existing |
| Tests | Vitest + React Testing Library + MSW | new |
| Backend | Express 5, Prisma 7, PostgreSQL 18, Zod 4, undici | existing |
| AI provider | Alibaba Cloud Model Studio (Singapore) through one main key: kimi-k3, deepseek-v4-pro, qwen3.8-max, plus flash models for setup | existing key |

## Aurora Source Map (`web/src`)

**Keep as-is:** `theme/*` (components, palette, shadows, typography, styles),
`components/base/*`, `components/styled/*`, `components/loading/*`, `components/pagination/*`,
`helpers/echart-utils.ts`, `hooks/*`, `lib/utils.ts`, `layouts/main-layout/sidenav/*`,
`layouts/main-layout/footer`, `providers/BreakpointsProvider.tsx`, `reducers/SettingsReducer.ts`.

**Adapt:**

| File | Change |
|---|---|
| `config/branding.ts` (new) | Working name (EN/AR), placeholder logo, primary palette key |
| `providers/ThemeProvider.tsx` | `direction` + RTL Emotion cache; Plus Jakarta Sans / Cairo by language; primary from branding |
| `providers/SettingsProvider.tsx`, `config.ts` | Drop font picker and demo credentials; add theme mode |
| `routes/paths.ts`, `sitemap.ts`, `router.tsx` | Product routes ([sitemap.md](sitemap.md)), permission tags, platform section, guards |
| `layouts/main-layout/common/AppbarActionItems.tsx` | Wallet status · language · theme · profile only |
| `layouts/main-layout/common/LanguageMenu.tsx` | English / العربية only |
| `layouts/main-layout/common/ProfileMenu.tsx` | Real session: name, account, role, Account, Sign out |
| `components/common/Logo.tsx` | Placeholder logo and name from branding |
| `pages/authentication/Login.tsx` + `LoginForm` | `POST /auth/login`, API errors in both languages |
| `layouts/auth-layout` | Also hosts Smart Setup |
| `index.html` | Working-name title, Cairo font, no demo metadata |
| `vite.config.ts` | Proxy `/api` → `127.0.0.1:3001`; `base: '/'`; output to root `dist/` |
| `.env` / `.env.example` | Local asset base (the template loads assets from a remote GitHub Pages URL) |
| `package.json` | Neutral package name; remove `gh-pages` deploy scripts |

**Reuse as patterns, then replace the demo content:**

| Aurora piece | Becomes |
|---|---|
| `dashboards/analytics/kpi/AnalyticKPI` | `KpiCard` |
| `user-engagement/UserEngagementChart` | Leads trend chart |
| `top-campaigns/TopCampaignsChart` | Campaign performance chart |
| `user-by-country/UserByCountryTable` | Leads by city |
| `sections/user-table` | Campaign Manager, Leads, Transactions and platform grids |
| `sections/account` tabs | Account, Billing and Settings tabs |
| `data/countries.ts` | Country picker |

**Remove:** `pages/authentication/Signup.tsx`, `sections/authentications/SignupForm`,
`pages/others/Starter.tsx`, `pages/users/UserList.tsx`, `data/users.tsx`, `data/dashboard.tsx`,
`sections/notification/*`, `common/NotificationMenu.tsx`, `data/notifications.tsx`,
`common/search-box/*`, `components/settings-panel/*`, `providers/SettingsPanelProvider.tsx`,
`data/color-presets.ts`, `common/ProSnackbar.tsx`, `analytics/cta/ProPlanCTA.tsx`,
`common/PromoCard.tsx`, store and documentation links in `lib/constants.ts`, `pnpm-lock.yaml`,
demo images in `public/assets`.

## Neutral Naming in the Existing Code

The backend and preview still say *SkyLens*. Renamed in Phase 1 to the working name:

| Where | Current | Note |
|---|---|---|
| `server/src/app.ts`, `modules/health/health.routes.ts`, `docs/docs.routes.ts`, `docs/openapi.ts`, `index.ts` | "SkyLens AI Sales Intelligence" | Display names |
| `server/src/core/logger.ts` | `skylens-sales-api` | Log service name |
| `server/src/core/tokens.ts` | issuer `skylens-sales-api`, audience `skylens-sales-app` | Changing these ends existing sessions — do it once, before real users |
| `config/env.ts`, `page-verifier.ts`, `.env*.example` | `SkyLensLeadDiscovery`, `SkyLensLeadVerifier` user agents | Websites should see the product's real name — change when the name is final |
| `package.json` | `skylens-ai-sales-intelligence` | Package name and description |
| `.env*.example`, README | `skylens` database role and database | Optional; renaming needs a matching DB change |
| `prisma/seed.ts` | "SkyLens Media Agency" demo tenant | Becomes a generic demo agency |

The BRD and ERD file names (`SkyLens_AI_Sales_BRD_AR_v1.0`, `SkyLens_AI_Sales_ERD`) stay — they
are the source documents' real names.

## Proposed File Structure

```
web/                                   # Aurora source, adapted
  src/
    config/branding.ts                 # name, logo, primary colour — the one brand file
    api/                               # request, session, errors, one module per area
    i18n/                              # ar.ts, useT, LocaleProvider
    providers/  theme/  layouts/  routes/
    components/
      base/ common/ styled/ loading/   # Aurora
      motion/                          # FadeInStagger, CountUp, useReducedMotion
      states/                          # Loading / Error / Empty, SimulationBanner
      product/                         # KpiCard, AccuracyBar, StatusChip, ScoreRing, JobProgress,
                                       # WalletStatus, DeliveryCell, DiscoveryPlanBadge, QuestionCard…
      sections/                        # dashboard, setup, target-groups, campaigns, leads,
                                       # brain, learning, billing, admin, platform, account
    pages/
      auth/ setup/ dashboard/ target-groups/ campaigns/ leads/
      brain/ learning/ billing/ admin/ platform/ account/ errors/
    test/                              # setup, MSW handlers, both-languages render helper
server/src/modules/
  setup/ target-groups/ campaign-groups/ billing/ platform/   # new, same layout as existing modules
  generation/model-router.ts                                  # new
planning/ai-sales-dashboard/           # this plan and its detail documents
```

## Phased Delivery

Every phase ends with typecheck, lint and tests clean and its screens checked **in English and
Arabic against the local stack**. One screen is finished — loading, error, empty, success, both
languages — before the next begins.

| # | Phase | Delivers |
|---|---|---|
| 0 | **Test environment** | Postgres, migrations, bootstrapped pilot account, spend cap, `dev-stack` script; **re-run the 500-lead test on qwen3.8-max** with the current driver ([test_environment.md](test_environment.md)) |
| 1 | **Foundation** | Aurora adapted: branding file, RTL, locale, session, API layer, sign-in, permission sidebar, app bar, removed demo parts, test setup, build served by Express; neutral naming in the backend |
| 2 | **Dashboard** | KPIs, accuracy ring, charts, outcomes, quality, learning ladder, follow-ups, AI usage (admin), filters, `GET /dashboard/trends` |
| 3 | **Smart Setup** | Model check, backend sessions and question engine, base form, question flow, live profile panel, brief and review, apply |
| 4 | **Target Groups & Accuracy** | Groups and versions, accuracy events and bar, history, suggestions, duplicate / split / archive |
| 5 | **Campaign Manager & Model Routing** | Campaign groups, lifecycle, budget caps, performance report, manager grid, side editor, create flow, run all, live run view; per-model connectors, router, plan checklist, pins |
| 6 | **Leads workspace** | Lead grid and filters, detail, evidence, copilot, outcomes, feedback, print — feeding group accuracy and routing |
| 7 | **Billing & Platform Account (test mode)** | Price book, account wallets, ledger, holds and settlement in the job runner, billing screens; main wallet, allocations, provider accounts, platform limits and fair queue, reconciliation, platform screens |
| 8 | **Learning, brain, admin, account** | Insights and decisions, brain editing and brief, services, users, connectors, account settings |
| 9 | **Harden & switch over** | Accessibility, security review (auth, billing, platform role, shared key), bundle splitting, the twelve-scenario walk-through, docs; remove old preview |
| 10 | **Real payments** *(after testing)* | Provider checkout, webhooks, top-ups, invoices — its own plan once decision 10 is made |

## Out of Scope

- Customers bringing their own AI key, or choosing a model directly.
- Automatic or scheduled generation (unless decision 4 changes BR-12).
- A real payment provider, tax invoices and payouts — Phase 10, planned separately.
- The final product name and brand — the app is built to take them later in one change.
- B2C targeting (BRD 4: the MVP is B2B).
- Public sign-up, notifications, global search, real-time sockets (progress uses polling).
- Aurora Pro components; Meta Ads features with no equivalent here (creatives, placements, pixels, bidding).
- Mobile apps and offline mode.
- Deployment and production infrastructure — this plan ends at a locally verified build.
- The open discovery issues in `scripts/TEST-FINDINGS.md` (region column, government filter),
  tracked separately.
