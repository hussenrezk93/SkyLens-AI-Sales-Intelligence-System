# Model Routing — warm-up first, quality when the data is ready

Which AI models search for leads is decided by the platform, per target group, automatically.
New accounts and new target groups start in **Warm-up** with the two models that find the most
leads; once a group has a solid dataset and a good score, it moves to **Quality** with the model
that verifies best. Customers never choose or pay for a model directly — they see a plan name.

## Why these models (500-lead tests, `scripts/TEST-FINDINGS.md`)

| Model | Verified leads | Qualified | Invented domains (of rejections) | $ / verified lead | $ / qualified |
|---|---|---|---|---|---|
| **kimi-k3** | **129** | **26** | 64 % | $0.039 | $0.20 |
| **deepseek-v4-pro** | 100 | 14 | 63 % | **$0.029** | $0.21 |
| **qwen3.8-max** | 58 | 13 | **44 %** | $0.039 | **$0.17** |

- **kimi-k3 + deepseek-v4-pro** find the most companies and barely overlap (together they
  cover far more than either alone) — the fastest way to build a first dataset.
- **qwen3.8-max** wastes the least on invented domains and costs least per qualified lead —
  the better engine once the search is well aimed.

> [!IMPORTANT]
> **User Review Required — confirm the Quality model.** This plan reads the brief as: *warm up
> with kimi-k3 + deepseek-v4-pro, then switch automatically — for some campaigns, not all — to
> qwen3.8-max for higher-quality leads.* If the intent is instead that qwen3.8-max is **never**
> used, the Quality plan below changes to kimi-k3 alone (the highest qualified count) and
> nothing else in this document changes.

> [!IMPORTANT]
> **Re-test qwen3.8-max first.** Its 58 leads came from the first test, which ran **before** the
> round 5–9 driver fixes (empty-answer retries, city-by-city search, failed-call recovery). kimi
> and deepseek ran after most of them. Re-run the 500-lead test on qwen3.8-max in Phase 0 before
> relying on these Quality numbers.

## The two plans

| Plan | Sources in each run | Used for |
|---|---|---|
| **Warm-up** | Web search · kimi-k3 **and** Web search · deepseek-v4-pro (+ Maps) | Every new account and every new target group; *Market coverage* campaigns always |
| **Quality** | Web search · qwen3.8-max (+ Maps) | Mature groups: *High-value accounts* and *Find new clients* campaigns |
| **Quality + breadth** | Web search · qwen3.8-max **and** Web search · kimi-k3 (+ Maps) | Mature groups whose last runs came up short of the requested lead count |

Both models in a run are separate sources of the same job: the pipeline already runs every
source, merges duplicates by canonical key and interleaves results (FR-DD-05) — no new engine.

**"Not every campaign":** *Market coverage* campaigns stay on Warm-up even in a mature group,
because their goal is breadth; a campaign an admin pinned keeps its pin.

## When a group switches — automatically

A group moves **Warm-up → Quality** at the next run start once **all** of these hold:

| Signal | Default threshold | Why |
|---|---|---|
| Verified leads found for the group | ≥ 150 | Enough discovery memory (known and rejected companies) to steer a narrower model |
| Leads reviewed by sales | ≥ 30 | Accuracy is *Reliable*, not noise ([target_groups_accuracy.md](target_groups_accuracy.md)) |
| Sales-validated accuracy | ≥ 75 % (the AC-14 target) | The group's targeting is proven right |
| Average lead score (last 100 leads) | ≥ 65 | Leads are consistently well-matched, not just verified |

And moves **Quality → Warm-up** automatically when either holds:

| Signal | Default threshold |
|---|---|
| Accuracy over the last 30 reviewed leads | < 65 % |
| Two consecutive Quality runs each deliver | < 40 % of the leads requested |

The gap between 75 % up and 65 % down stops a group flipping back and forth.

Rules that always hold:

- A switch applies **at the next run start**, never mid-run — the same way accepted learning
  rules are resolved when a job starts.
- Every switch is recorded with the numbers that caused it and is shown on the group page.
- An admin can **pin** a group or campaign to a plan; platform staff can **force** a plan for
  an account. A pin disables automatic switching for that group until removed.
- Campaigns without a target group (legacy) use the account's overall numbers.

> [!IMPORTANT]
> **User Review Required — thresholds and visibility.** The four thresholds above are
> starting values, not measurements; they should be tuned from the pilot accounts.
> **Recommendation:** customers see plan names (*Warm-up*, *Quality*) and the progress
> checklist, not vendor model names — model names stay visible to platform staff only, so the
> platform can change providers without changing the product.

## What the customer sees

On each target group:

```
Discovery plan   Warm-up   ●●●○  3 of 4 goals reached for Quality
  ✓ Verified leads found    182 / 150
  ✓ Leads reviewed           41 / 30
  ✓ Accuracy                 78 % / 75 %
  ○ Average lead score       61 / 65
```

A small plan badge also appears on campaign rows and in the run view. When a switch happens,
the group's history shows *"Moved to Quality — accuracy 78 %, 41 reviewed"*.

## Cost effect

- Warm-up runs two search models, so about twice the search calls per requested lead —
  measured at $0.029–0.039 per verified lead each, before the price book.
- Quality runs one model; cost per qualified lead was the lowest measured ($0.17).
- Estimates use the plan the run will actually use; the price book charges the real usage
  either way ([billing.md](billing.md)).

## Implementation

- **Connectors per model.** Three platform-level `WEB_SEARCH` connectors (`companyId = null`,
  shared by all accounts, editable by platform staff only): *Web search · kimi-k3*, *· deepseek-v4-pro*,
  *· qwen3.8-max*, each with `config.model`.
- **Driver reads the model from the connector.** `QwenSearchDriver` uses `config.model`, falling
  back to `QWEN_SEARCH_MODEL`. Per-model parameter learning (text endpoint, thinking mode,
  JSON mode) already exists in the driver.
- **Router.** `modules/generation/model-router.ts` → `resolveDiscoveryPlan(companyId, campaign)`
  returns `{ plan, connectorIds, reason, metrics }`, called in `runJob` before discovery. It
  replaces the campaign's own `WEB_SEARCH` sources for that run; Maps stays as configured.
- **Recorded on the job** (`modelPlan`), so the run view, usage, billing and audits all know which
  plan and models were used.
- **Evaluated** after each run completes and each outcome is recorded; a changed plan is written
  to the group with a routing event.

```prisma
enum DiscoveryPlan { WARM_UP  QUALITY  QUALITY_BREADTH }

// TargetGroup gains:
//   discoveryPlan     DiscoveryPlan @default(WARM_UP)
//   discoveryPinned   Boolean       @default(false)
//   planChangedAt     DateTime?
// Campaign gains:  pinnedPlan   DiscoveryPlan?
// GenerationJob gains: modelPlan Json   // { plan, models, connectorIds, reason }

model ModelRoutingEvent {
  id            String        @id @default(uuid(7)) @map("routing_event_id")
  companyId     String        @map("company_id")
  targetGroupId String?       @map("target_group_id")
  fromPlan      DiscoveryPlan @map("from_plan")
  toPlan        DiscoveryPlan @map("to_plan")
  trigger       String        @db.VarChar(40)    // AUTO_UP | AUTO_DOWN | ADMIN_PIN | PLATFORM_FORCE
  metrics       Json                              // the numbers at the moment of the switch
  createdByUserId String?     @map("created_by_user_id")
  createdAt     DateTime      @default(now()) @map("created_at")
  @@index([companyId, createdAt])
  @@map("model_routing_events")
}
```

Thresholds live in configuration (`MODEL_ROUTING_JSON`), like the existing
`LEARNING_THRESHOLDS_JSON`, so tuning needs no code change.

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/target-groups/:id/discovery-plan` | Current plan, checklist progress, history |
| `POST` | `/target-groups/:id/discovery-plan/pin` · `/unpin` | Admin pin |
| `PUT` | `/platform/accounts/:companyId/discovery-plan` | Platform staff force |
| `GET` / `PATCH` | `/platform/routing` | Platform staff: thresholds and plan → model mapping |
