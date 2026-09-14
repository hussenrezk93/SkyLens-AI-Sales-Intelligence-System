# Campaign Manager

A campaign workspace modelled on Meta Ads Manager: a hierarchy of groups and campaigns, a
dense performance table you can filter and act on in bulk, a side editor, and spend control at
every level — built on the generation pipeline the backend already has.

## Concept — mapping to Meta Ads Manager

| Meta Ads Manager | This platform | What it holds |
|---|---|---|
| Ad account | **Account** (company / tenant) | Wallet, billing, users, account spending limit |
| Saved audience | **Target group** ([target_groups_accuracy.md](target_groups_accuracy.md)) | Who we look for — versioned, with its own accuracy |
| Campaign | **Campaign group** | Objective, service, group budget cap, date window, on/off |
| Ad set | **Campaign** | Target group (and version), places, quality mode, lead count, sources, optional budget cap |
| Ad / delivery | **Run** (generation job) | Stages, leads produced, actual cost |
| Results | **Leads & outcomes** | Score, status, sales outcome → accuracy |

```
Account ── wallet · spending limit
 └─ Campaign group "Alexandria — Q4"          objective · service · budget cap · date window
     ├─ Campaign "Private hospitals"          target group v3 · Alexandria · Balanced · 50 leads
     │   ├─ Run #1  COMPLETED  48/50  $1.84
     │   └─ Run #2  PARTIAL    12/20  $0.61   ← retry remaining
     └─ Campaign "Real estate developers"     target group v1 · Alexandria + Borg El Arab · 30 leads
```

Today's `Campaign` model already is the ad-set level (target filters, quality mode, lead count,
sources); `GenerationJob` already is the run. The new level is the **campaign group** above it,
plus the link from a campaign to a **target group version**.

## Objectives

An objective sets sensible defaults for the campaigns inside a group; it does not change the
engine.

| Objective | Defaults | Use when |
|---|---|---|
| **Find new clients** (default) | Balanced, 50 leads | Steady prospecting |
| **High-value accounts** | High quality, 20 leads | Few, carefully verified leads |
| **Market coverage** | More leads, 100 leads, all group cities | Mapping a new city or sector |

## Status and delivery

| Level | Statuses |
|---|---|
| Campaign group | Active · Paused · Completed · Archived |
| Campaign | Draft · Ready · Generating · Partial · Completed · Failed · **Paused** (new) · Archived |
| Run | Queued · Running · Partial · Completed · Failed (existing) |

The table's **Delivery** column explains why something is or isn't producing, in plain words:
*Running · 42/100 ready* · *Ready to generate* · *Group paused* · *Group budget reached* ·
*Wallet balance too low* · *Outside date window* · *Needs a target group*.

Pausing a group or campaign stops a running job through the existing stop endpoint; finished
leads are kept and the job becomes Partial (FR-GN-06).

> [!IMPORTANT]
> **User Review Required — scheduled runs.** Meta delivers automatically inside a schedule;
> The platform today never generates without an explicit press (BR-12, FR-CA-05 — a deliberate
> cost-control rule). **Recommendation: keep generation manual.** The date window only
> controls *when Generate is allowed*, and a group gets a **Run all ready campaigns** button
> (still one explicit press, each campaign its own job and idempotency key). Automatic
> scheduling would need BR-12 changed and daily spend caps enforced by a scheduler.

## Budgets and spend control

Checked before every run; the most restrictive layer wins, and the message names which one.

| # | Layer | Existing? | Set by |
|---|---|---|---|
| 1 | Wallet available balance (balance − active holds) | new — [billing.md](billing.md) | Top-ups / credits |
| 2 | Account spending limit — monthly limit and hard cap | yes (`Budget`, `checkBudget`) | Admin |
| 3 | Group budget cap — lifetime total, optional daily cap | new | Admin |
| 4 | Campaign budget cap | new, optional | Admin |
| 5 | Run hold — the estimate reserved before the job starts | new | automatic |

`GET /campaigns/:id/estimate` is extended to return the headroom at every layer, so the Generate
button can say exactly why it is disabled. Refusals keep the existing `BUDGET_EXCEEDED` (402)
error with a `reason` per layer.

## The manager screen

Aurora's Data Grid page pattern (from its user table), shaped like Ads Manager:

- **Account bar:** wallet balance · spend this month · date range · **Create** button.
- **Level tabs:** *Campaign groups* | *Campaigns* | *Runs*. Selecting rows in one tab filters
  the next, as in Ads Manager.
- **Column presets:** Performance · Delivery · Spend · Accuracy (user can show/hide columns).

| Column | Group | Campaign | Run |
|---|---|---|---|
| On/off toggle | ✓ | ✓ | — |
| Name · delivery | ✓ | ✓ | ✓ |
| Target group (version) | — | ✓ | ✓ |
| Leads (verified) · Qualified | ✓ | ✓ | ✓ |
| Accuracy (mini accuracy bar) | ✓ | ✓ | — |
| Spend · cost per lead · cost per qualified | ✓ | ✓ | ✓ |
| Budget used (progress) | ✓ | ✓ | — |
| Last run · date window | ✓ | ✓ | ✓ |

- **Totals row** at the bottom, recalculated for the current filter.
- **Row actions:** open · edit · duplicate · pause/activate · archive. **Bulk:** pause, activate,
  duplicate, archive, run ready campaigns.
- **Side editor** (Ads Manager's right-hand panel): opens on the row, grouped sections,
  changes saved as a draft until **Publish**.

## Create flow

A full-height drawer with a stepper — the same four steps whether starting from scratch or
duplicating.

1. **Campaign group** — name, objective, service, budget cap (optional), date window (optional).
2. **Campaigns** — one or more: target group (pick a saved one, or *Create target group*, which
   opens the short Smart Setup flow), places (from the group's target group), quality mode, lead
   count, sources.
3. **Review** — per-campaign estimate (marked *approximate* or *learned*, AC-03), total
   estimated spend against wallet and every cap, the hold that will be placed.
4. **Publish** — campaigns become *Ready*. Offer *Generate now* per campaign or *Run all ready*.

## Editing rules

- A campaign stays uneditable after its first lead (existing rule — changing targeting under
  existing leads would falsify its history). The editor offers **Duplicate & edit** instead,
  like Ads Manager's duplicate.
- A group's name, budget cap, date window and on/off can change at any time.
- A campaign pins the target group **version** it was created with; a newer version applies to
  new or duplicated campaigns only.

## Data model changes

```prisma
enum CampaignObjective { FIND_NEW_CLIENTS  HIGH_VALUE_ACCOUNTS  MARKET_COVERAGE }
enum CampaignGroupStatus { ACTIVE  PAUSED  COMPLETED  ARCHIVED }

model CampaignGroup {
  id              String              @id @default(uuid(7)) @map("campaign_group_id")
  companyId       String              @map("company_id")
  serviceId       String              @map("service_id")
  name            String              @db.VarChar(200)
  objective       CampaignObjective   @default(FIND_NEW_CLIENTS)
  status          CampaignGroupStatus @default(ACTIVE)
  budgetCap       Decimal?            @map("budget_cap") @db.Decimal(12, 2)
  dailyCap        Decimal?            @map("daily_cap") @db.Decimal(12, 2)
  startsAt        DateTime?           @map("starts_at")
  endsAt          DateTime?           @map("ends_at")
  createdByUserId String?             @map("created_by_user_id")
  archivedAt      DateTime?           @map("archived_at")
  createdAt       DateTime            @default(now()) @map("created_at")
  updatedAt       DateTime            @updatedAt @map("updated_at")
  campaigns       Campaign[]
  @@index([companyId, status])
  @@map("campaign_groups")
}

// Campaign gains:
//   groupId            String?   → CampaignGroup   (nullable only for the migration)
//   targetGroupId      String?   → TargetGroup
//   targetGroupVersion Int?
//   budgetCap          Decimal?
// CampaignStatus gains PAUSED.
```

**Migration:** every existing campaign moves into one *Imported campaigns* group per company;
its `targetFilters` stay as they are (a legacy campaign without a target group remains valid).

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` / `POST` | `/campaign-groups` | List (with performance rollup, filters, date range) / create |
| `GET` / `PATCH` | `/campaign-groups/:groupId` | Detail / edit name, caps, window, status |
| `POST` | `/campaign-groups/:groupId/pause` · `/activate` · `/archive` · `/duplicate` | Lifecycle |
| `POST` | `/campaign-groups/:groupId/run` | Run all *Ready* campaigns — one job each, with idempotency keys |
| `GET` | `/campaign-groups/:groupId/campaigns` | Campaigns in the group |
| `POST` | `/campaigns` | + `groupId`, `targetGroupId` |
| `POST` | `/campaigns/:campaignId/pause` · `/activate` · `/duplicate` | Lifecycle |
| `GET` | `/reports/performance?level=group\|campaign\|run&from&to` | The manager table's rows and totals |

All existing campaign, job and lead endpoints stay unchanged.

## Permissions

| Action | Permission |
|---|---|
| View manager, groups, campaigns, runs | `campaign:view` |
| Create / edit groups and campaigns | `campaign:create` / `campaign:edit` |
| Generate, run all, stop, retry | `leads:generate` |
| Set or change any budget cap | `budget:manage` (admin) |
