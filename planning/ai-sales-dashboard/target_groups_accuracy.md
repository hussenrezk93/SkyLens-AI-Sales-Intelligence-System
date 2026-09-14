# Target Groups & Accuracy

## What a target group is

A saved, versioned description of one kind of customer — Meta's *saved audience*, for B2B
prospecting. An account has as many as it needs; campaigns use them.

Examples for a creative-agency account (the first pilot): *Alexandria private hospitals & clinics* · *North Coast real estate
developers* · *Cairo F&B brands*.

| Field | Used by |
|---|---|
| Name, description, priority | People |
| Industries · company sizes | Discovery query, Campaign Fit |
| Places (country → city → district) | Discovery prompt, location verification |
| Buyer roles | Decision-maker detection |
| Good-fit traits and rules | Customer Fit score |
| Bad-fit rules · exclude keywords | Exclusion, discovery filter |
| Keywords · need signals | Discovery query, Evidence of Need |

The Company Brain stays the company-level truth (profile, services, sales knowledge, global
exclusions). A run scores leads with **the group version's rules plus the brain's global
exclusions**.

## Versions

Every accepted change creates version *n + 1*; versions are never edited. A campaign records
the group **and version** it used.

Why: accuracy is measured per version, so "did this change help?" has an honest answer — the
same principle the backend already follows (a campaign freezes after its first lead; historical
scores are never recomputed).

## Accuracy per group

The same **Sales-Validated Lead Accuracy** the dashboard already computes (AC-14), scoped to
leads from the group's campaigns:

```
qualified leads sales confirmed were a suitable fit
÷ qualified leads actually reviewed for fit            target ≥ 75 %
```

Unreviewed leads and unreachable leads (no answer, could not reach) stay out of the
denominator (BR-08). Shown for the whole group and per version.

**Confidence by sample size** — shown beside every value so a jump from 2 reviewed leads isn't
mistaken for a trend:

| Reviewed leads | Label |
|---|---|
| 0 | *No reviewed leads yet* (never "0 %") |
| 1–9 | Early |
| 10–29 | Building |
| 30+ | Reliable |

## The accuracy bar — how each campaign moves it

```
Alexandria private hospitals · v3                         68 %  ▲ +4.2 pts   Building (24 reviewed)
0 ──────────────────────────────█████████████████████████░░░░│░░░░░░░░░░░░░░░░ 100
                                                   previous 63.8 ┘   └ target 75
```

- **Track** 0–100 with a **target marker** at 75 %.
- **Fill** = current accuracy, coloured by band: below 60 % error · 60–75 % warning · 75 %+ success.
- **Ghost marker** = the value before the latest change; **delta chip** = *▲ +4.2 pts* or *▼ −1.5 pts*.
- **Tooltip / tap:** what moved it — *"Campaign 'Smouha clinics' — 9 reviewed, 8 suitable"*.
- The mini version appears in Campaign Manager rows, target group cards and the dashboard.

**Accuracy history** (expanded view): one bar per campaign showing that campaign's own accuracy
and sample, a cumulative line for the group, vertical markers where a new version started, and
notes for each accepted refinement.

**When it recalculates:** whenever an outcome is recorded or amended on a lead from the group —
the events that actually change accuracy — not at generation time.

## Improving a group

Suggestions come from evidence the system already collects:

| Source | Example suggestion |
|---|---|
| Learning insights, scoped to the group | *Deprioritise national hotel chains* |
| Wrong-fit outcome reasons | *6 of 8 wrong-fit leads were public hospitals — exclude "public"* |
| Discovery rejections on the group's runs | *Most "wrong location" rejects were Cairo branches — require an Alexandria address* |

A suggestion card shows the change, the evidence count, and what it will affect.

- **Accept** → a new version; new and duplicated campaigns use it.
- **Dismiss** → recorded, not proposed again for the same evidence.
- **Revert** → makes an earlier version current again.
- **Compare versions** → side-by-side accuracy once both have a *Building* sample or better.

> [!IMPORTANT]
> **User Review Required — auto-accept.** The backend currently runs with
> `LEARNING_AUTO_ACCEPT=true` (confirmed insights become rules without an admin).
> **Recommendation: off for target groups** — a group change alters who every future campaign
> searches for, so a person should accept it. Suggestions still appear automatically.

## Other actions

- **Duplicate** a group (starts at v1, no accuracy carried over).
- **Split** by place or industry — e.g. *North Coast developers* → per compound area. New groups
  start fresh; the parent's history stays readable for reference.
- **Archive** — hidden from pickers; campaigns and history unchanged.
- **Create** — from scratch, from the brain, or through Smart Setup's target-group mode
  ([smart_setup.md](smart_setup.md)).

## Data model

```prisma
enum TargetGroupStatus { ACTIVE  ARCHIVED }

model TargetGroup {
  id              String            @id @default(uuid(7)) @map("target_group_id")
  companyId       String            @map("company_id")
  name            String            @db.VarChar(200)
  description     String?           @db.Text
  status          TargetGroupStatus @default(ACTIVE)
  currentVersion  Int               @default(1) @map("current_version")
  parentGroupId   String?           @map("parent_group_id")     // set when split
  createdByUserId String?           @map("created_by_user_id")
  createdAt       DateTime          @default(now()) @map("created_at")
  updatedAt       DateTime          @updatedAt @map("updated_at")
  versions        TargetGroupVersion[]
  @@unique([companyId, name])
  @@map("target_groups")
}

model TargetGroupVersion {
  id                 String   @id @default(uuid(7)) @map("target_group_version_id")
  targetGroupId      String   @map("target_group_id")
  version            Int
  definition         Json     @map("definition_json")          // validated schema, fields above
  changeSummary      String?  @map("change_summary") @db.Text
  sourceSuggestionId String?  @map("source_suggestion_id")
  createdByUserId    String?  @map("created_by_user_id")
  createdAt          DateTime @default(now()) @map("created_at")
  @@unique([targetGroupId, version])
  @@map("target_group_versions")
}

model TargetGroupAccuracyEvent {                                 // the history behind the bar
  id             String   @id @default(uuid(7)) @map("accuracy_event_id")
  targetGroupId  String   @map("target_group_id")
  version        Int
  campaignId     String   @map("campaign_id")
  outcomeId      String?  @map("outcome_id")
  reviewed       Int
  suitable       Int
  accuracyBefore Float?   @map("accuracy_before")
  accuracyAfter  Float?   @map("accuracy_after")
  createdAt      DateTime @default(now()) @map("created_at")
  @@index([targetGroupId, createdAt])
  @@map("target_group_accuracy_events")
}

// LearningSignal and LearningInsight gain an optional targetGroupId, so
// suggestions are scoped to the group whose leads produced the evidence.
```

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` / `POST` | `/target-groups` | List (with current accuracy) / create v1 |
| `GET` / `PATCH` | `/target-groups/:id` | Detail / change → creates the next version |
| `GET` | `/target-groups/:id/versions` | All versions with their accuracy |
| `POST` | `/target-groups/:id/revert` | `{ version }` becomes current |
| `POST` | `/target-groups/:id/duplicate` · `/split` · `/archive` | Actions |
| `GET` | `/target-groups/:id/accuracy` | Current value, confidence, per-campaign history, events |
| `GET` | `/target-groups/:id/suggestions` | Open suggestions with evidence |
| `POST` | `/target-groups/:id/suggestions/:suggestionId/accept` · `/dismiss` | Decide |

Permissions: view `campaign:view`; create/edit `campaign:create`; accept suggestions
`learning:decide` (admin).
