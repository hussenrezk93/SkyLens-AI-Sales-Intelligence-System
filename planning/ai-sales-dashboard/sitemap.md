# AI Sales Intelligence *(working name)* — Sitemap

Routes are the same in both languages; language is a user setting, not a URL prefix (an
authenticated app, not an indexed site). Nav items show only when the user holds the permission.

## Routes

### Access and onboarding

| Path | Page | Permission | API |
|---|---|---|---|
| `/auth/login` | Sign in | public | `POST /auth/login` |
| `/setup` | Smart Setup — base form (full screen) | `brain:edit` | `POST /setup/sessions` |
| `/setup/:sessionId` | Smart Setup — questions · review · apply | `brain:edit` | `/setup/sessions/:id/*` |

### Overview

| Path | Page | Permission | API |
|---|---|---|---|
| `/` | Dashboard | `dashboard:view` | `GET /dashboard`, `/dashboard/accuracy`, `/dashboard/trends`, `/follow-ups` |

### Grow

| Path | Page | Permission | API |
|---|---|---|---|
| `/campaigns` | Campaign Manager — tabs `?level=groups\|campaigns\|runs` | `campaign:view` | `GET /reports/performance`, `/campaign-groups`, `/campaigns` |
| `/campaigns/new` | Create flow (group → campaigns → review → publish) | `campaign:create` | `POST /campaign-groups`, `POST /campaigns`, `GET /campaigns/:id/estimate` |
| `/campaigns/groups/:groupId` | Campaign group detail | `campaign:view` | `GET/PATCH /campaign-groups/:id`, lifecycle, `POST …/run` |
| `/campaigns/:campaignId` | Campaign detail · estimate · generate · runs | `campaign:view` (+ `leads:generate`) | `GET /campaigns/:id`, `/estimate`, `POST /generate`, `/jobs`, lifecycle |
| `/runs/:jobId` | Live run | `campaign:view` | `GET /jobs/:id`, `/stop`, `/retry`, `/source-runs` |
| `/target-groups` | Target groups with accuracy bars | `campaign:view` | `GET /target-groups` |
| `/target-groups/new` | New group (short Smart Setup or manual) | `campaign:create` | `POST /setup/sessions` (`TARGET_GROUP`), `POST /target-groups` |
| `/target-groups/:groupId` | Definition · versions · accuracy history · suggestions · discovery plan | `campaign:view` (decide / pin: `learning:decide`) | `/target-groups/:id/*`, `/target-groups/:id/discovery-plan` |
| `/leads` | Leads (all campaigns, filters) | `lead:view` | `GET /leads` |
| `/campaigns/:campaignId/leads` | Leads in one campaign | `lead:view` | `GET /campaigns/:id/leads` |
| `/campaigns/:campaignId/leads/print` | Printable list | `lead:print` | `GET /campaigns/:id/leads/print` |
| `/leads/:campaignLeadId` | Lead detail · copilot · outcomes · feedback | `lead:view` (+ `outcome:record`, `feedback:answer`) | `/leads/:id/*`, `/outcomes/*`, `/feedback/*` |
| `/follow-ups` | Follow-ups due | `lead:view` | `GET /follow-ups` |

### Company

| Path | Page | Permission | API |
|---|---|---|---|
| `/brain` | Company Brain + business brief | `brain:view` (edit: `brain:edit`) | `/company/brain/*`, `/company`, `/company/readiness` |
| `/services` | Services | `service:view` (edit: `service:manage`) | `/services/*` |
| `/learning` | Learning ladder & insights | `learning:view` (decide: `learning:decide`) | `/learning/*` |

### Billing

| Path | Page | Permission | API |
|---|---|---|---|
| `/billing` | Overview — balance, holds, spend, add funds | `billing:view` | `GET /billing/wallet` |
| `/billing/transactions` | Ledger | `billing:view` | `GET /billing/transactions` |
| `/billing/usage` | Spend by group → campaign → run, by operation | `billing:view` | `GET /billing/usage` |
| `/billing/limits` | Account limit & hard cap, group caps (replaces the old Budget page) | `billing:manage` | `GET/PUT /budget`, `PATCH /campaign-groups/:id` |
| `/billing/prices` | Current price list | signed in | `GET /billing/prices` |
| `/billing/invoices` | Statements & receipts *(payments phase)* | `billing:view` | — |

### Administration

| Path | Page | Permission | API |
|---|---|---|---|
| `/admin/users` | Users | `user:manage` | `GET/POST /users`, `PATCH /users/:id` |
| `/admin/connectors` | Source connectors | `connector:manage` | `/connectors/*` |

### Platform (platform staff only)

| Path | Page | Permission | API |
|---|---|---|---|
| `/platform` | Overview — provider balance, spend by model, revenue, margin, alerts | `PLATFORM_ADMIN` | `GET /platform/overview` |
| `/platform/accounts` | Accounts, wallets, discovery plans, allocate credit | `PLATFORM_ADMIN` | `GET /platform/accounts`, `POST /platform/accounts/:id/credits` |
| `/platform/wallet` | Main wallet ledger, provider funding | `PLATFORM_ADMIN` | `/platform/ledger` |
| `/platform/providers` | Provider accounts, masked keys, key health, caps | `PLATFORM_ADMIN` | `/platform/provider-accounts`, `/platform/limits` |
| `/platform/routing` | Plan → model mapping, switch thresholds | `PLATFORM_ADMIN` | `/platform/routing` |
| `/platform/price-books` | Price book versions, provider cost vs price | `PLATFORM_ADMIN` | `/platform/price-books` |
| `/platform/reconciliation` | Daily and monthly provider reconciliation | `PLATFORM_ADMIN` | `/platform/reconciliations` |

### Account and errors

| Path | Page | Permission | API |
|---|---|---|---|
| `/account` | Profile, language, password | signed in | `GET/PATCH /auth/me`, `POST /auth/change-password` |
| `/404`, `*` | Not found | — | — |

## Navigation

```
Overview        Dashboard
Grow            Campaigns · Target groups · Leads · Follow-ups
Company         Company Brain · Services · Learning
Billing         Billing                         (admin)
Administration  Users · Connectors              (admin)
Platform        Overview · Accounts · Main wallet · Providers · Routing · Price books · Reconciliation   (platform staff)
───────────────
App bar: wallet status · language (EN / العربية) · theme · profile (Account · Sign out)
```

A new account with no brain lands on `/setup` after sign-in; the dashboard shows a *Finish
setup* card until setup is applied.

## Removed from the Aurora template

| Aurora page / feature | Why |
|---|---|
| `/auth/sign-up` | Accounts are created by an admin |
| `/users` demo, `/starter` | Replaced by the product pages |
| Notifications menu · search box | No backend for them |
| Settings panel, colour presets, font picker | Brand is fixed; language picks the font |
| Pro CTA, documentation link, multi-level demo menu | Template marketing and demo content |

## Deep links across screens

- Dashboard follow-up → `/leads/:campaignLeadId` · learning ladder → `/learning` · accuracy → `/target-groups`
- Campaign Manager row → group, campaign or run detail · *View leads* → `/campaigns/:id/leads`
- Target group card → `/target-groups/:id`; accuracy history bar → the campaign it came from
- Lead detail → its campaign, target group and other campaigns (AC-08)
- `BUDGET_EXCEEDED` → `/billing/limits` (admin) or *ask your admin* (sales); wallet empty → `/billing`
