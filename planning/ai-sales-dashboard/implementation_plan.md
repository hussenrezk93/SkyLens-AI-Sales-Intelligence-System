# SkyLens AI Sales Dashboard — Implementation Plan

## Goal Description

Replace the plain preview UI in `src/` (six Tailwind views written "to make what the API does
visible, expected to be replaced once a real design arrives") with a simple, professional,
animated dashboard built from the **Aurora Free** admin template
(`C:\Personal\Data\Draft projects\templates\aurora-free-1.0.0`, MIT licensed).

The template's source is kept — layout, theme system, MUI component overrides, ECharts
wrappers, router — and adapted to SkyLens: our brand tokens, Arabic/English with real RTL,
our permission model, and every screen wired to the existing `/api/v1` backend. No new
product features: the dashboard exposes what the backend already does, better.

Success looks like: a sales user signs in, sees the live KPIs animate in, opens a campaign,
presses Generate, watches leads arrive, opens a lead, reads its evidence and copilot advice,
records the call outcome and answers the feedback — in either language, on desktop or phone.

> [!IMPORTANT]
> **User Review Required — where the new app lives.**
> **Recommendation: a separate `web/` app** (its own `package.json`, TypeScript, ESLint, MUI),
> built into the repo-root `dist/` so the Express server keeps serving it exactly as it
> serves the preview today (`server/src/app.ts` → `mountSpa`). The old `src/` preview stays
> runnable until the new app reaches parity, then is deleted with its Tailwind dependencies.
> *Why not replace `src/` in place:* Aurora brings TypeScript, path aliases, ESLint/Prettier
> config and ~20 dependencies; mixing them into the root package (which is also the API
> server's package) would tangle frontend and backend builds and break the working preview
> on day one.

> [!IMPORTANT]
> **User Review Required — trend charts need one small backend addition.**
> `GET /dashboard` returns totals for a period, not time series — the backend deliberately
> left "time buckets for charts" until a design existed (README, *Dashboard and KPIs*).
> An animated dashboard without any trend line looks static. **Recommendation:** add one
> read-only endpoint, `GET /dashboard/trends?bucket=day|week`, returning leads generated,
> qualified and outcomes per bucket, in Phase 2. Without it, Phase 2 ships totals, rings,
> bars and funnels only.

> [!IMPORTANT]
> **User Review Required — light or dark by default.**
> The SkyLens website ships both modes (`skylens-v2/src/styles/index.css`). **Recommendation:
> light by default, dark via the app-bar toggle** — a sales team reads long tables of leads
> for hours, and light mode is easier on dense tabular text. The orange accent works in both.

> [!IMPORTANT]
> **User Review Required — template features removed.** Aurora demo parts with no SkyLens
> backend are removed rather than faked: Sign-up page (accounts are created by an admin via
> `POST /users`), notifications menu (no notifications API), global search box (no search
> endpoint yet), settings panel / colour presets / font picker, the "Upgrade to Pro" CTA,
> the multi-level demo menu and the documentation link. Confirm none of these are wanted.

## Architecture & Core Components

**App shell (from Aurora, adapted)**
- `MainLayout` — collapsible side nav (300 / 136 px), app bar, content area. The nav is
  generated from `routes/sitemap.ts`, filtered by `user.permissions` (the README's rule:
  check the permission string, never infer capability from `role`).
- App bar — language toggle (EN / العربية), light/dark toggle, profile menu (name, company,
  role, *Account*, *Sign out*).
- `AuthLayout` — sign-in screen only.
- `SimulationBanner` — site-wide warning when the backend reports simulated AI (BR-05),
  ported from the preview's `SimulationNotice`.

**Providers (root, before any screen)**
- `SettingsProvider` (Aurora) — nav collapse, theme mode.
- `LocaleProvider` (new) — language state, `document.documentElement.dir/lang`, adopts the
  account's language on sign-in (BRD 7.2), persists the user's pick.
- `ThemeProvider` (Aurora, extended) — SkyLens palette, per-language font family, and an
  Emotion cache with `stylis-plugin-rtl` switched by direction (Aurora Free has no RTL cache —
  RTL is a Pro feature — so this is added, not ported).
- `SessionProvider` (new) — session state, sign-in/out, permission helper `can()`.
- Data fetching: **TanStack Query** — caching, background refetch, polling for running jobs,
  and loading/error states for free, so every screen gets the four states consistently.

**API layer (`web/src/api/`)** — a TypeScript port of `src/api.js`, one module per backend
area (`auth`, `company`, `brain`, `services`, `connectors`, `campaigns`, `jobs`, `leads`,
`outcomes`, `feedback`, `learning`, `budget`, `dashboard`, `users`), sharing one `request()`
helper that keeps the preview's hard-won behaviour exactly:
- access token in memory + storage; **single-flight refresh** on 401 (concurrent 401s share
  one rotation, because presenting a spent refresh token revokes every session);
- `ApiError` carrying the stable `code`, `messageAr`, `details` and `requestId`;
- user-facing error copy from `messageAr` / `message` by language, never a raw status.

**Animation layer** — GSAP is already an Aurora dependency but unused in its source. A small
set of shared primitives (see `ui_ux_design.md`): route-enter stagger, KPI count-up, chart
draw-in via ECharts' own animation, live job-progress transitions. All disabled under
`prefers-reduced-motion`.

## Technology Stack Alignment

| Concern | Choice | Source |
|---|---|---|
| Framework | React 19 + TypeScript + Vite 7 | Aurora (matches repo's React 19 / Vite 7) |
| UI kit | MUI 7 (+ `@mui/x-data-grid` for lead tables) | Aurora |
| Charts | ECharts 6 via `echarts-for-react` | Aurora |
| Animation | GSAP 3 + `@gsap/react` | Aurora (dependency, currently unused) |
| Routing | React Router 7 | Aurora |
| Icons | Iconify (Material Symbols) | Aurora |
| RTL | `@emotion/cache` + `stylis-plugin-rtl` | **new** |
| Server state | `@tanstack/react-query` | **new** |
| i18n | Port of `src/i18n.jsx` dictionary to TypeScript (English strings as keys, as today) | existing |
| Tests | Vitest + React Testing Library + MSW | **new** (the repo has no frontend tests) |
| Backend | Existing Express 5 API at `/api/v1`, unchanged except the optional trends endpoint | existing |

Dev: Vite on `127.0.0.1:5173` proxying `/api` to `127.0.0.1:3001`, same as the preview's
`vite.config.js`, so `npm run dev` keeps working.

## Proposed File Structure

```
web/
  package.json · vite.config.ts · tsconfig.json · eslint.config.mjs · LICENSE.md (Aurora MIT notice)
  index.html                     # Montserrat + Cairo fonts, lang/dir set at runtime
  public/assets/                 # SkyLens logo, favicon (Aurora demo images removed)
  src/
    main.tsx · App.tsx
    api/                         # request.ts, session.ts, errors.ts, one module per area, types.ts
    i18n/                        # ar.ts (ported dictionary), useT.ts, LocaleProvider.tsx
    providers/                   # Settings, Theme (+ RTL cache), Session, Query
    theme/                       # Aurora theme, palette re-pointed to SkyLens tokens
    layouts/main-layout/ · layouts/auth-layout/     # Aurora, trimmed
    routes/                      # paths.ts, sitemap.ts (permission-tagged), router.tsx, RequirePermission.tsx
    components/
      base/ · common/            # Aurora primitives kept (IconifyIcon, ReactEchart, Logo…)
      motion/                    # FadeInStagger, CountUp, useReducedMotion
      states/                    # LoadingState, ErrorState, EmptyState, SimulationBanner
      skylens/                   # KpiCard, ScoreRing, StatusChip, JobProgress, EvidenceList, …
      sections/
        dashboard/ · campaigns/ · leads/ · brain/ · learning/ · budget/ · users/ · account/
    pages/
      auth/Login.tsx
      dashboard/Dashboard.tsx
      campaigns/CampaignList.tsx · CampaignDetail.tsx · CampaignCreate.tsx
      leads/LeadList.tsx · LeadDetail.tsx
      brain/CompanyBrain.tsx
      learning/Learning.tsx
      budget/Budget.tsx
      admin/Users.tsx · Connectors.tsx · Services.tsx
      account/Account.tsx
      errors/Page404.tsx
    test/                        # setup, MSW handlers, render-in-both-languages helper
planning/ai-sales-dashboard/     # this plan, ui_ux_design.md, system_flow.md, sitemap.md
```

## Phased Delivery

Each phase ends with typecheck, lint and tests clean, and the screens checked in **both
languages** against the local stack. One screen is finished — loading, error, empty,
success, EN and AR — before the next starts.

1. **Foundation** — copy Aurora into `web/`; strip demo pages, data and assets; port SkyLens
   tokens and fonts; RTL Emotion cache and `LocaleProvider`; TypeScript API layer with token
   rotation; `SessionProvider`; sign-in page; permission-filtered sidebar; app bar with
   language, theme and sign-out; `SimulationBanner`; Vitest + MSW setup; build into root
   `dist/` and confirm Express serves it.
2. **Dashboard** *(thin vertical slice — read-only `GET /dashboard`, `/dashboard/accuracy`,
   `/follow-ups`)* — animated KPI row, accuracy ring vs 75 %, qualification and verification
   charts, sales-outcome breakdown (with no-answer shown separately, BR-08), quality rates,
   learning ladder, AI-usage card for admins only, filters (date range, campaign, include
   simulated). Plus `GET /dashboard/trends` and its line chart if approved.
3. **Leads** — Data Grid list with the API's full filter set (score, qualification,
   verification, industry, location, contact, decision maker, sales state, previously
   contacted, search, sort); lead detail with score breakdown and "why this lead", evidence,
   contacts, history, previous contact (AC-08); Sales Copilot with its disclaimer; outcome
   recording and the adaptive feedback sheet; print view.
4. **Campaigns** — list with status filters; create flow (service, target, quality mode,
   lead count, goal, sources); estimate with the approximate/learned basis shown (AC-03);
   Generate with idempotency key; live job progress (stage stepper, X/Y ready, ETA) by
   polling; stop / retry remaining; source runs.
5. **Company Brain & Services** — brain sections (profile, ICP, fit rules, sales knowledge),
   AI structuring with user input and derived output kept visibly separate (FR-CB-05);
   services CRUD (admin).
6. **Learning, Budget, Admin** — signal/pattern ladder, insights with admin accept / ignore /
   revert; budget summary (sales) vs full usage and limits (admin), budget-to-leads
   calculator; users, connectors; account page (profile, language, change password).
7. **Harden & switch over** — accessibility pass, security review of the auth path, bundle
   size and route-level code splitting, full EN/AR walk-through against the local stack,
   `docs/` for local setup; delete the old `src/` preview and its Tailwind dependencies.

## Out of Scope

- Any backend change other than the optional read-only `GET /dashboard/trends` endpoint.
- New product features, rules or KPIs not already in the API and BRD.
- Public sign-up, notifications, global search, chat, or real-time sockets (progress uses polling).
- Aurora Pro components or pages; the settings panel, colour presets and font picker.
- Mobile apps; offline mode.
- Deployment and production infrastructure — this plan ends at a locally verified build.
- Fixing the discovery issues still open in `scripts/TEST-FINDINGS.md` (region column,
  government-site filter) — tracked separately; the UI will display whatever the API returns.
