# Smart Setup — guided business discovery

A new account goes from nothing to a complete Company Brain, its first target groups and a
written business brief in about five to ten minutes — by answering one clear question at a
time instead of facing the full Brain form. The same engine, shortened, creates each new
target group later.

## Flow

```mermaid
flowchart LR
  A[1 · Base form<br/>static, no AI] --> B[2 · Adaptive questions<br/>one at a time, simple model]
  B --> C[3 · Review<br/>brief + editable profile]
  C --> D[4 · Save<br/>brain · services · target groups]
  B -. finish early once required answers exist .-> C
```

## 1 · Base form

Short and fixed, so the model starts from facts rather than guesses.

| Field | Required | Notes |
|---|---|---|
| Company name | ✓ | |
| Website | | Its home page can be read to pre-fill answers (see decision below) |
| Country and cities you serve | ✓ | Country → city chips (Egypt / Saudi Arabia first) |
| What you sell | ✓ | 1–3 services: name + one sentence |
| Who buys from you today | | Free text |
| Typical deal size | | Range chips |
| Team size | | Range chips |
| Language for your brief | ✓ | Arabic / English (defaults to the account language) |

> [!IMPORTANT]
> **User Review Required — reading the website.** **Recommendation: yes, with a visible
> checkbox** ("Read my website to suggest answers"). The verifier's safe page fetcher already
> exists (public hosts only, redirects checked). It shortens setup noticeably and every
> pre-filled value is still shown for confirmation.

## 2 · Adaptive questions

### The knowledge map

The engine tracks what it knows as slots, each with a confidence from 0 to 1. Every slot maps
to a field the product already uses.

| Slot | Fills | Required |
|---|---|---|
| Offer & problem solved | `services.problemSolved`, `keyBenefit` | ✓ |
| Target industries | `icp.industries`, target group | ✓ |
| Geography depth (cities, districts) | `icp.locations`, target group | ✓ |
| Good-fit traits | `inScopeRules`, target group | ✓ |
| Company size | `icp.companySizes` | |
| Buyer roles / decision makers | `icp.buyerRoles` | |
| Buying triggers & need signals | `structured.needIndicators`, target group | |
| Bad fit & exclusions | `outScopeRules`, target group exclusions | |
| Differentiators | `salesKnowledge.sellingPoints` | |
| Past winning clients | `salesKnowledge.pastWinnerPatterns` | |
| Competitors | `salesKnowledge.competitors` | |
| Common objections | `salesKnowledge.commonObjections` | |
| Deal size & sales cycle | target group priority | |

### One step

```mermaid
sequenceDiagram
  participant U as User
  participant W as Web
  participant A as API
  participant M as Simple model
  U->>W: answers question n
  W->>A: POST /setup/sessions/:id/answer
  A->>M: base form + answers so far + knowledge map + questions left
  M-->>A: JSON — slot updates from the answer + question n+1
  A->>A: validate (schema), merge updates, refuse questions for full slots
  A-->>W: next question, or "ready to review"
```

**The rule that makes it "drill deeper":** after each answer the model first judges whether that
answer left its slot below 0.7 confidence. If so, the next question **follows up on the same
answer** (e.g. *"You said hospitals — private only, or public as well? Which districts?"*).
Only when the slot is clear does it move to the next most important empty slot.

**Model output** (validated with zod; anything invalid is rejected, never shown):

```json
{
  "updates": [{ "slot": "industries", "value": ["private hospitals", "dental clinics"], "confidence": 0.8 }],
  "next": {
    "slot": "geography",
    "type": "MULTI_CHOICE",
    "question": { "en": "Which areas of Alexandria matter most?", "ar": "ما المناطق الأهم لك في الإسكندرية؟" },
    "whyWeAsk": { "en": "Leads are only found and verified in the places you choose.", "ar": "نبحث ونتحقق فقط في الأماكن التي تختارها." },
    "options": [
      { "value": "smouha", "en": "Smouha", "ar": "سموحة" },
      { "value": "sidi-gaber", "en": "Sidi Gaber", "ar": "سيدي جابر" }
    ],
    "allowOther": true
  }
}
```

Question types reuse the feedback engine's: single choice, multi choice (chips + *Other*),
free text, yes/no, scale.

**Stop rule:** all required slots ≥ 0.7 and at least 6 questions asked → *Review* becomes
available; hard maximum 15 questions. The user can finish as soon as required slots are
filled, and can go **Back** to change an earlier answer (later questions are discarded and
re-asked).

**Never blocks:** if the model fails or returns invalid JSON twice, the next question comes from
a built-in bilingual question bank for the lowest-confidence slot.

## 3 · Review

- **Business brief** (left) — generated once by a stronger model: positioning, what you sell,
  ideal customer, where, buying signals, exclusions, suggested first target groups, suggested
  first campaign. Written in the chosen language, with a toggle to the other.
- **Editable profile** (right) — every section of the brain and each suggested target group,
  with AI suggestions marked *Suggested* until the user accepts or edits them.
- User input always wins (FR-CB-05): the user's answers are stored verbatim on the setup
  session; the brain stores what the user confirmed; AI-derived text stays in `structured`.

## 4 · Output

`POST /setup/sessions/:id/apply` writes, in one transaction:

- Company Brain — validated against the existing `upsertBrainSchema`.
- Services — the existing service shape.
- Target groups — version 1 of each accepted group ([target_groups_accuracy.md](target_groups_accuracy.md)).
- The brief — stored on the session and viewable from Company Brain.

```json
{
  "brain": { "profile": {}, "icp": {}, "inScopeRules": [], "outScopeRules": [], "salesKnowledge": {} },
  "services": [{ "name": "Website creation", "problemSolved": "…", "keyBenefit": "…" }],
  "targetGroups": [{ "name": "Alexandria private hospitals", "definition": {} }],
  "brief": { "language": "AR", "sections": [] }
}
```

## Target-group mode

`kind: TARGET_GROUP` runs the same engine seeded with the existing brain, asking only about the
group (industries, places, fit traits, exclusions, signals) — about 5–8 questions — and saves a
new target group.

## Models and cost

| Use | Recommendation | Why |
|---|---|---|
| Question engine (no web search) | `deepseek-v4-flash` ($0.20 / $0.40 per M tokens) or `qwen3.8-flash` ($0.15 / $0.47) | Cheap and fast; the questions need structure, not search |
| Business brief | `qwen3.8-max` | Same model the brain structuring uses today |

Estimated cost per full setup: **under $0.05** (about 12 questions at ~1.5k input / 0.4k output
tokens on a flash model ≈ $0.005, plus one brief ≈ $0.03).

> [!IMPORTANT]
> **User Review Required — which question model, and who pays.** Neither flash model has been
> tested *without* web search yet (`qwen3.8-flash` returned empty answers *with* search).
> **Recommendation:** run a 20-question live check on both before choosing. And **make setup
> free** for the customer — it is onboarding, and costs cents.

## Data model

```prisma
enum SetupKind { COMPANY  TARGET_GROUP }
enum SetupStatus { IN_PROGRESS  READY_FOR_REVIEW  COMPLETED  ABANDONED }

model SetupSession {
  id            String      @id @default(uuid(7)) @map("setup_session_id")
  companyId     String      @map("company_id")
  userId        String?     @map("user_id")
  kind          SetupKind
  status        SetupStatus @default(IN_PROGRESS)
  baseForm      Json        @map("base_form_json")
  knowledgeMap  Json        @default("{}") @map("knowledge_map_json")
  brief         Json?       @map("brief_json")
  output        Json?       @map("output_json")
  questionCount Int         @default(0) @map("question_count")
  model         String?     @db.VarChar(120)
  createdAt     DateTime    @default(now()) @map("created_at")
  completedAt   DateTime?   @map("completed_at")
  questions     SetupQuestion[]
  @@map("setup_sessions")
}

model SetupQuestion {
  id          String    @id @default(uuid(7)) @map("setup_question_id")
  sessionId   String    @map("setup_session_id")
  sequenceNo  Int       @map("sequence_no")
  slot        String    @db.VarChar(60)
  question    Json      @map("question_json")
  answer      Json?     @map("answer_json")
  source      String    @db.VarChar(20)   // AI | FALLBACK
  createdAt   DateTime  @default(now()) @map("created_at")
  answeredAt  DateTime? @map("answered_at")
  @@unique([sessionId, sequenceNo])
  @@map("setup_questions")
}
```

`AiOperationType` gains `SETUP_QUESTIONS` and `SETUP_BRIEF` so the cost stays visible in usage.

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/setup/sessions` | Start (`kind`, base form) → first question |
| `GET` | `/setup/sessions/:id` | Resume: state, knowledge map, current question |
| `POST` | `/setup/sessions/:id/answer` | Answer → next question or *ready for review* |
| `POST` | `/setup/sessions/:id/back` | Change an earlier answer |
| `POST` | `/setup/sessions/:id/finish` | Generate brief + output JSON |
| `POST` | `/setup/sessions/:id/apply` | Save the (edited) output |
| `POST` | `/setup/sessions/:id/abandon` | Stop |

Permission: `brain:edit` for `COMPANY`; `campaign:create` for `TARGET_GROUP`.

## Screen

Full-screen and focused — no sidebar — using Aurora's auth-layout split:

- **Left:** the question card — question, *why we ask*, answer chips or input, Back · Skip ·
  Continue. Cards slide horizontally (mirrored in Arabic).
- **Right:** *Your business profile*, filling in live as answers land — industries, places,
  fit rules appearing as chips with a soft highlight. This is what makes it feel premium: the
  user sees the product understanding them.
- **Top:** a progress bar measuring *profile completeness* (required slots), not question count.
- Autosaves after every answer; *Continue later* resumes at the same question.
