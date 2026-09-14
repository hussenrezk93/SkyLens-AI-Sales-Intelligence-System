# SkyLens AI Sales Dashboard — Sitemap

Routes are the same in both languages; the language is a user setting, not a URL prefix
(it is an authenticated app, not an indexed site). Nav items are shown only when the user
holds the listed permission.

## Routes

| Path | Page | Nav group | EN label | AR label | Permission | API |
|---|---|---|---|---|---|---|
| `/auth/login` | Sign in | — | Sign in | تسجيل الدخول | public | `POST /auth/login` |
| `/` | Dashboard | Overview | Dashboard | لوحة التحكم | `dashboard:view` | `GET /dashboard`, `GET /dashboard/accuracy`, `GET /follow-ups`, *(proposed)* `GET /dashboard/trends` |
| `/campaigns` | Campaign list | Sales | Campaigns | الحملات | `campaign:view` | `GET /campaigns` |
| `/campaigns/new` | Create campaign | Sales | — | — | `campaign:create` | `GET /services`, `GET /connectors`, `POST /campaigns` |
| `/campaigns/:campaignId` | Campaign detail · estimate · generate · jobs | Sales | — | — | `campaign:view` (+ `leads:generate` for actions) | `GET /campaigns/:id`, `GET /campaigns/:id/estimate`, `POST /campaigns/:id/generate`, `GET /campaigns/:id/jobs`, `PUT /campaigns/:id/sources`, `PATCH/DELETE /campaigns/:id` |
| `/jobs/:jobId` | Live job progress | Sales | — | — | `campaign:view` | `GET /jobs/:id`, `POST /jobs/:id/stop`, `POST /jobs/:id/retry`, `GET /jobs/:id/source-runs` |
| `/leads` | Lead list (all campaigns, filters) | Sales | Leads | العملاء المحتملون | `lead:view` | `GET /leads` |
| `/campaigns/:campaignId/leads` | Leads in one campaign | Sales | — | — | `lead:view` | `GET /campaigns/:id/leads` |
| `/campaigns/:campaignId/leads/print` | Printable lead list | — | — | — | `lead:print` | `GET /campaigns/:id/leads/print` |
| `/leads/:campaignLeadId` | Lead detail · copilot · outcomes · feedback | Sales | — | — | `lead:view` (+ `outcome:record`, `feedback:answer`) | `GET/PATCH /leads/:id`, `POST /leads/:id/copilot`, `GET/POST /leads/:id/outcomes`, `PATCH /outcomes/:id`, `/feedback/*` |
| `/follow-ups` | Follow-ups due | Sales | Follow-ups | المتابعات | `lead:view` | `GET /follow-ups` |
| `/brain` | Company Brain | Company | Company Brain | عقل الشركة | `brain:view` (edit: `brain:edit`) | `GET/PUT/PATCH /company/brain`, `POST /company/brain/structure`, `GET/PATCH /company`, `GET /company/readiness` |
| `/services` | Services | Company | Services | الخدمات | `service:view` (edit: `service:manage`) | `GET/POST/PATCH/DELETE /services` |
| `/learning` | Learning ladder & insights | Company | Learning | التعلّم | `learning:view` (decide: `learning:decide`) | `GET /learning/summary`, `GET /learning/insights`, `GET /learning/signals`, `POST …/decision`, `POST …/revert`, `POST /learning/recompute` |
| `/budget` | Budget & calculator | Company | Budget | الميزانية | `budget:view-summary` (full: `budget:view-full`, edit: `budget:manage`) | `GET/PUT /budget`, `GET /budget/usage`, `GET /budget/calculator` |
| `/admin/users` | Users | Administration | Users | المستخدمون | `user:manage` | `GET/POST /users`, `PATCH /users/:id` |
| `/admin/connectors` | Source connectors | Administration | Connectors | مصادر البحث | `connector:manage` | `GET/POST /connectors`, `PATCH /connectors/:id` |
| `/account` | My account | Profile menu | Account | حسابي | signed in | `GET/PATCH /auth/me`, `POST /auth/change-password` |
| `/404`, `*` | Not found | — | — | — | — | — |

## Navigation

```
Overview
  Dashboard
Sales
  Campaigns
  Leads
  Follow-ups
Company
  Company Brain
  Services
  Learning
  Budget
Administration          (admin only — whole group hidden for Sales)
  Users
  Connectors
───────────────
App bar: language (EN / العربية) · theme (light / dark) · profile menu (Account · Sign out)
```

## Removed from the Aurora template

| Aurora page / feature | Why |
|---|---|
| `/auth/sign-up` | Accounts are created by an admin (`POST /users`); there is no public sign-up API |
| `/users` demo list, `/starter` | Replaced by SkyLens pages |
| Notifications menu | No notifications API |
| Search box | No search endpoint (lead search lives on the Leads page) |
| Settings panel, colour presets, font picker | Brand tokens are fixed; language drives the font |
| Pro plan CTA, documentation link, multi-level demo menu | Template marketing / demo content |

## Deep links used across screens

- Dashboard follow-up item → `/leads/:campaignLeadId`
- Dashboard learning ladder → `/learning`
- Campaign detail *View leads* → `/campaigns/:campaignId/leads`
- Running job banner on a campaign → `/jobs/:jobId`
- Lead detail *Campaign* → `/campaigns/:campaignId`; *Other campaigns* (AC-08) → each campaign
- `BUDGET_EXCEEDED` message (admin) → `/budget`
