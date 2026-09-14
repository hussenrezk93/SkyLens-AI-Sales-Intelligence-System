# AI Sales Intelligence *(working name)*

Multi-tenant, pay-as-you-go B2B sales-intelligence platform **for any business**: lead
discovery, enrichment, evidence-backed verification, explainable scoring, a sales copilot,
adaptive feedback and a governed learning loop.

> **Name:** the product name is not decided yet — *AI Sales Intelligence* is a working name.
> Some code and configuration still say *SkyLens*, the first pilot account; renaming them is
> planned in [Neutral naming](planning/ai-sales-dashboard/implementation_plan.md#neutral-naming-in-the-existing-code).

Built to the `SkyLens_AI_Sales_BRD_AR_v1.0` business requirements and the
`SkyLens_AI_Sales_ERD` data model. Section references in the code and in this file
(FR-CB-05, BR-02, AC-18, …) point at those documents.

**Contents** — [Getting started](#getting-started) · [Scripts](#scripts) ·
[API conventions](#api-conventions) · [Endpoints](#endpoints) ·
[Permissions](#permissions) · [Architecture](#architecture) · [Security](#security) ·
[Build progress](#build-progress) · [Roadmap](#roadmap--whats-planned) ·
[Discovery test findings](scripts/TEST-FINDINGS.md)

---

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node.js ≥ 22.12 (developed on 26.x) |
| Language | TypeScript, strict |
| HTTP | Express 5 |
| Database | PostgreSQL 18 |
| ORM | Prisma 7 with the `pg` driver adapter |
| Validation | Zod 4 |
| Logging | Pino |
| AI | Pluggable — Anthropic, OpenAI or Gemini; lead discovery on Alibaba Cloud Model Studio (kimi-k3, deepseek-v4-pro, qwen3.8-max) through one platform key; mock for tests |
| Frontend | Preview UI in `src/` (React 19 + Vite + Tailwind); the new app in `web/` (Aurora template: React 19 + TypeScript + MUI 7), being adapted |

---

## Getting started

### 1. Install

```powershell
npm.cmd install
```

### 2. Create the database

The API connects as a dedicated, non-superuser role rather than as `postgres`, so a
leaked application credential cannot administer the cluster.

```powershell
$bin = "$env:ProgramFiles\PostgreSQL\18\bin"

& "$bin\psql.exe" -U postgres -c "CREATE ROLE skylens LOGIN PASSWORD 'choose-a-strong-one'"
& "$bin\psql.exe" -U postgres -c "CREATE DATABASE skylens_sales OWNER skylens ENCODING 'UTF8'"
```

### 3. Configure

```powershell
Copy-Item .env.example .env
```

Two values must be filled in before the API will start doing useful work:

| Variable | How to get it |
|---|---|
| `DATABASE_URL` | `postgresql://skylens:PASSWORD@127.0.0.1:5432/skylens_sales?schema=public` |
| `JWT_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |

Running the app needs an AI key for brain structuring, the copilot and feedback: set
`AI_PROVIDER` and its key (see [AI provider](#ai-provider)). Live lead discovery uses
**Alibaba Cloud Model Studio** when `QWEN_API_KEY` is set (`DISCOVERY_PROVIDER=qwen`), or
Gemini with Google Search grounding otherwise — Gemini search **needs billing enabled on the
Google account**; on a free key it answers 429. See [Discovery](#discovery). The mock provider
is test-only.

### 4. Migrate and seed

```powershell
npm.cmd run db:deploy
npm.cmd run db:seed
```

Seeded sign-ins for the demo tenant:

| Email | Password | Role |
|---|---|---|
| `admin@skylens.local` | `Admin!2345` | Admin |
| `sales@skylens.local` | `Sales!2345` | Sales |

### 5. Run

```powershell
npm.cmd run dev
```

- API — `http://127.0.0.1:3001/api/v1`
- Web — `http://127.0.0.1:5173` (Vite proxies `/api` to the API)

Run the API alone with `npm.cmd run dev:server`. Confirm it is wired to the database by
opening `http://127.0.0.1:3001/api/v1/ready`: it reports database latency, or 503 if the
connection is down.

The new app in `web/` — the Aurora Free template (MIT), being adapted per the
[plan](planning/ai-sales-dashboard/implementation_plan.md) — has its own dependencies:

```powershell
cd web
Copy-Item .env.example .env
npm.cmd ci
npm.cmd run dev    # http://localhost:5005
```

---

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | API and web dev servers together |
| `npm run dev:server` | API only, with watch-reload |
| `npm run dev:client` | Vite dev server only |
| `npm run typecheck` | TypeScript across the server, the tests, the seed and the Prisma config |
| `npm test` | Full test suite (`node:test`) — needs a live database |
| `npm run test:unit` | Pure unit tests only — no database, runs in about a second |
| `npm run test:watch` | The full suite, re-running on change |
| `npm run test:coverage` | The full suite with a line, branch and function report |
| `npm run build` | `build:server` then `build:client` |
| `npm run build:server` | Regenerate the Prisma client and compile the API to `server/dist` |
| `npm run build:client` | Build the web bundle into `dist` |
| `npm start` | Run the compiled API (also serves `dist/` when present) |
| `npm run db:migrate` | Create and apply a migration during development |
| `npm run db:deploy` | Apply pending migrations (CI / production) |
| `npm run db:push` | Push the schema without a migration (throwaway databases only) |
| `npm run db:seed` | Load the **demo** tenant (refused in production) |
| `npm run db:bootstrap` | Create the first real tenant and admin from `BOOTSTRAP_*` |
| `npm run deploy` | Apply migrations, then compile the API |
| `npm run db:studio` | Browse the data in Prisma Studio |
| `npm run db:reset` | Drop, re-migrate and re-seed |
| `npm run prisma:generate` | Regenerate the client after a schema change |

`tsconfig.json` covers everything for type checking and the editor;
`tsconfig.build.json` is the same minus the test files, so no test code is emitted into
the deployable output.

The generated Prisma client lands in `server/src/generated/prisma` and is **not**
committed. `npm install` regenerates it through a `postinstall` hook, so a fresh clone
works with no extra step; run `npm run prisma:generate` by hand after changing the schema.

---

## API conventions

Every endpoint answers with one of two shapes.

**Success**

```json
{ "data": { "...": "payload" } }
{ "data": [ "...items" ], "meta": { "page": 1, "pageSize": 25, "total": 120, "totalPages": 5, "hasNext": true } }
```

**Failure**

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Invalid request body",
    "messageAr": "البيانات المرسلة غير صحيحة",
    "details": [{ "path": "icp.industries", "message": "At least one target industry is required" }]
  },
  "requestId": "62eef943-aed7-4c2c-88fe-5085e84bcdd6"
}
```

`code` is a stable string — branch on it, never on message text:

| Code | Status | Meaning |
|---|---|---|
| `VALIDATION_FAILED` | 400 | Body, query or params failed validation; `details` carries field paths |
| `UNAUTHENTICATED` | 401 | Missing, malformed or expired access token — refresh and retry |
| `INVALID_CREDENTIALS` | 401 / 400 | Wrong email or password, or wrong current password |
| `FORBIDDEN` | 403 | The role lacks the permission; `details.requiredPermissions` says which |
| `NOT_FOUND` | 404 | Absent — **or** owned by another tenant (deliberately indistinguishable) |
| `CONFLICT` | 409 | Would break a uniqueness or business rule |
| `UNPROCESSABLE` | 422 | Well-formed but not currently possible |
| `RATE_LIMITED` | 429 | Too many attempts |
| `BUDGET_EXCEEDED` | 402 | The tenant's AI budget cap would be passed |
| `UPSTREAM_UNAVAILABLE` | 503 | Database or AI provider unreachable |
| `INTERNAL_ERROR` | 500 | Unexpected failure |

`messageAr` is present on errors a user should read, for the Arabic RTL interface
(BRD 7.16). Every response carries an `x-request-id` header — quote it in bug reports to
find the matching server logs.

### Using a session

`POST /auth/login` returns:

```json
{
  "data": {
    "user": {
      "id": "...", "name": "...", "email": "...", "role": "ADMIN",
      "companyId": "...", "company": { "id": "...", "name": "...", "language": "AR" },
      "permissions": ["campaign:create", "user:manage", "..."]
    },
    "tokens": {
      "accessToken": "<jwt>", "expiresIn": 900, "expiresAt": "...",
      "refreshToken": "<opaque>", "refreshExpiresAt": "...", "tokenType": "Bearer"
    }
  }
}
```

Send the access token as `Authorization: Bearer <accessToken>`. It lives 15 minutes; on a
401 with `UNAUTHENTICATED`, call `/auth/refresh` with the refresh token and retry.

Refresh tokens rotate on every use — **store the new one and discard the old**.
Presenting a spent token is treated as evidence of a leak and revokes every session for
that user.

---

## Endpoints

> **Start here instead:** with the server running, open
> **http://127.0.0.1:3001/api/v1/docs** — every endpoint, its schemas and a working
> "Try it" button, generated from the same Zod schemas the routes validate against. The
> raw contract is at `/api/v1/openapi.json`.
>
> Both are public and need no token: a readiness probe has no credentials, and the person
> who most needs the contract is the frontend developer who has not written the sign-in
> screen yet.

The tables below summarise the same surface. All paths are relative to `API_PREFIX`,
which defaults to `/api/v1` — so `/health` is served at `/api/v1/health`.

### Health

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/health` | — | Liveness: the process is up (never touches the database) |
| `GET` | `/ready` | — | Readiness: verifies the database is reachable |

`GET /api/status` (unversioned, outside the prefix) is an alias kept for the scaffold UI.

### Authentication

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/auth/login` | — | Sign in; returns the user and a token pair |
| `POST` | `/auth/refresh` | — | Rotate the token pair |
| `POST` | `/auth/logout` | Bearer | Revoke the presented token, or all with `allDevices: true` |
| `GET` | `/auth/me` | Bearer | Current user, company and permissions |
| `PATCH` | `/auth/me` | Bearer | Update own name or language |
| `POST` | `/auth/change-password` | Bearer | Change password; ends every other session |

### Users

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/users` | `user:manage` | List users in the caller's tenant |
| `POST` | `/users` | `user:manage` | Create a user |
| `PATCH` | `/users/:userId` | `user:manage` | Change name, role, language or active state |

A tenant can never be left without an active admin: demoting or deactivating the last one
returns `CONFLICT`.

### Company

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/company` | `company:view` | Company profile and counts |
| `PATCH` | `/company` | `company:edit` | Update name, industry, website, language |
| `GET` | `/company/readiness` | `company:view` | Whether a campaign can be started yet (AC-01) |

### Company Brain

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/company/brain` | `brain:view` | The Company Brain |
| `PUT` | `/company/brain` | `brain:edit` | Create or fully replace it |
| `PATCH` | `/company/brain` | `brain:edit` | Replace only the named sections |
| `POST` | `/company/brain/structure` | `brain:edit` | Derive the structured profile, ICP and search context |

The response keeps what the user typed apart from what the AI derived:

```json
{
  "data": {
    "profile": { "name": "...", "description": "..." },
    "icp": { "industries": ["..."], "locations": ["..."] },
    "inScopeRules": [], "outScopeRules": [], "salesKnowledge": {},
    "structured": {
      "profile": {}, "icp": {},
      "generatedAt": "2026-09-09T…", "model": "mock-reasoning", "simulated": true
    },
    "isStructured": true
  }
}
```

FR-CB-05 is the reason for the split: structuring writes only to `structured`, so
re-running it can never overwrite the user's own input.

### Campaigns

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/campaigns` | `campaign:view` | Paginated list; filter by `status`, `serviceId`, `qualityMode`, `search`, `includeArchived` |
| `POST` | `/campaigns` | `campaign:create` | Create a campaign |
| `GET` | `/campaigns/:campaignId` | `campaign:view` | One campaign with its enabled sources |
| `PATCH` | `/campaigns/:campaignId` | `campaign:edit` | Edit — only before any lead has been generated |
| `DELETE` | `/campaigns/:campaignId` | `campaign:edit` | Archive (never deletes) |
| `GET` | `/campaigns/:campaignId/estimate` | `campaign:view` | Pre-Generate estimate and budget decision |
| `PUT` | `/campaigns/:campaignId/sources` | `campaign:edit` | Replace the connectors this campaign searches |

Nothing here starts generation — BR-12 and FR-CA-05 require an explicit Generate Leads
press, which arrives in Part 6.

A campaign becomes uneditable once it has generated its first lead: changing the
targeting under leads that were found with different filters would make the campaign's
own history a lie. Archiving rather than deleting keeps the previous-contact context that
BR-03 and FR-CA-06 depend on when the same business reappears in a later campaign.

`GET /campaigns/:id/estimate` is what the UI must call before showing the Generate button
(FR-CA-04, AC-03). `?requestedLeads=` and `?qualityMode=` try a different shape without
saving:

```json
{
  "data": {
    "requestedLeads": 100, "qualityMode": "BALANCED",
    "estimatedCost": 7, "estimatedCostRange": { "low": 4.2, "high": 9.8 },
    "estimatedSeconds": 300, "estimatedSecondsRange": { "low": 180, "high": 420 },
    "rate": { "costPerLead": 0.07, "basis": "initial", "sampleSize": 0, "approximate": true },
    "budget": { "allowed": true, "reason": "within-budget", "projectedSpend": 7, "remaining": 300 }
  }
}
```

`rate.basis` is `initial` while the figure is a configured assumption and `learned` once
it is a rolling average of what this tenant's completed leads actually cost. AC-03
requires that distinction to be visible, so show `approximate` in the UI rather than
presenting a seeded guess as a measurement.

### Lead generation

| Method | Path | Permission | Description |
|---|---|---|---|
| `POST` | `/campaigns/:campaignId/generate` | `leads:generate` | Start a run. Returns **202** with the job |
| `GET` | `/campaigns/:campaignId/jobs` | `campaign:view` | This campaign's recent jobs |
| `GET` | `/jobs/:jobId` | `campaign:view` | Live progress: stage, X/Y ready, ETA |
| `POST` | `/jobs/:jobId/retry` | `leads:generate` | Retry Remaining — continues the same job |
| `POST` | `/jobs/:jobId/stop` | `leads:generate` | Stop a run; finished leads are kept |
| `GET` | `/jobs/:jobId/source-runs` | `campaign:view` | What each connector was asked and returned |

`POST /generate` returns immediately (202) and the work runs detached, because FR-GN-04
requires finished leads to be visible while the rest are still processing. Poll
`GET /jobs/:jobId`:

```json
{
  "data": {
    "status": "RUNNING", "stage": "ENRICHMENT",
    "stageOrder": ["QUEUED","DISCOVERY","ENRICHMENT","VERIFICATION","SCORING","FINALIZING","DONE"],
    "progress": { "ready": 7, "total": 20, "discovered": 24, "qualified": 3, "failed": 0, "percent": 35 },
    "estimatedSecondsRemaining": 41,
    "firstLeadReadyAt": "2026-09-10T10:46:50.593Z",
    "simulated": true,
    "canRetryRemaining": false
  }
}
```

`estimatedSecondsRemaining` is **null** until the job's own pace can be measured — an
estimate made before the run started says nothing about how the sources are responding
today, so no number is offered rather than a misleading one.

Pass `idempotencyKey` in the body so a double-clicked Generate returns the original job
instead of starting — and paying for — a second run. A second press while one is running
is refused with `CONFLICT`.

**Interruptions (FR-GN-06, AC-16).** Stopping a job, or losing the process mid-run, leaves
it `PARTIAL` with `canRetryRemaining: true`. Retry continues *the same job* rather than
starting a new one, so finished leads are never generated or paid for twice. On startup
the server marks jobs that were still `RUNNING` as `PARTIAL`, since their completed leads
are already durable.

### Leads and the sales workspace

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/leads` | `lead:view` | Leads across every campaign |
| `GET` | `/campaigns/:campaignId/leads` | `lead:view` | Leads in one campaign |
| `GET` | `/campaigns/:campaignId/leads/print` | `lead:print` | Printable list — every match, not one page |
| `GET` | `/leads/:campaignLeadId` | `lead:view` | Full detail (AC-09) |
| `PATCH` | `/leads/:campaignLeadId` | `lead:view` | Move the sales state, or add a timeline note |
| `POST` | `/leads/:campaignLeadId/copilot` | `lead:view` | Sales Copilot; `?refresh=true` regenerates |

Default sort is **score descending** (BRD 7.9). Filters, all combinable:

| Filter | Values |
|---|---|
| `minScore`, `maxScore` | 0-100 |
| `qualificationStatus` | `QUALIFIED`, `REVIEW`, `LOW_PRIORITY` (comma-separated) |
| `verificationStatus` | `VERIFIED`, `PARTIALLY_VERIFIED`, `NEEDS_REVIEW` |
| `industry`, `location` | comma-separated, case-insensitive |
| `hasContact`, `hasDecisionMaker` | `true` / `false` |
| `salesState`, `salesOutcome` | comma-separated |
| `previouslyContacted` | `true` / `false` |
| `search` | matches part of the company name |
| `excludeSimulated` | `true` hides simulated leads |
| `sortBy`, `sortOrder` | `score` \| `generatedAt` \| `companyName`, `asc` \| `desc` |

Missing information is stated, never filled in: a lead with no contact returns
`contactFound: false` and `decisionMakerLabel: "Not Found"` (BR-05, BR-04).

A business already spoken to carries `previousContact` — `"Previously contacted -
interested - 3 months ago"` — and the detail view lists every other campaign it has
appeared in (AC-08).

`PATCH /leads/:id` accepts only `currentSalesState` and `note`. There is no score field:
BR-02 forbids manual score changes, so sending one is a 400 rather than a silent no-op.

#### Sales Copilot

`POST /leads/:id/copilot` returns a suggested opening, about three discovery questions,
possible pain points and likely objections — each with the reason it is suspected, because
BRD 12 requires inferences to read as inferences and not as facts about the prospect. The
response carries `disclaimer` and `disclaimerAr`; show them.

The answer is cached on the lead for a week, because every regeneration is a paid AI call.
`cached: true` says no call was made. It is a `POST` for that reason — a cache miss costs
money.

### Outcomes and adaptive feedback

| Method | Path | Permission | Description |
|---|---|---|---|
| `POST` | `/leads/:campaignLeadId/outcomes` | `outcome:record` | Record what happened |
| `GET` | `/leads/:campaignLeadId/outcomes` | `lead:view` | Outcomes for one lead |
| `GET` | `/outcomes/:outcomeId` | `lead:view` | One outcome with its session |
| `PATCH` | `/outcomes/:outcomeId` | `outcome:record` | Amend the reason or note |
| `GET` | `/follow-ups` | `lead:view` | Follow-ups coming due (`?withinDays=`) |
| `GET` | `/outcomes/:outcomeId/feedback` | `feedback:answer` | The session for an outcome |
| `POST` | `/feedback/:sessionId/start` | `feedback:answer` | Plan the questions |
| `GET` | `/feedback/:sessionId` | `feedback:answer` | Current state and next question |
| `POST` | `/feedback/:sessionId/answer` | `feedback:answer` | Answer; returns the next question or the result |
| `POST` | `/feedback/:sessionId/skip` | `feedback:answer` | Abandon the feedback |

**BR-08 is the rule to know.** `NO_ANSWER` and `COULD_NOT_REACH` move the lead to
`CONTACT_ATTEMPTED`, never to `CLOSED_LOST`. Nobody said no; the phone rang out. Treating
silence as a loss would poison every metric and teach the learning engine that a business
which never picked up was a bad fit.

| Outcome | Sales state |
|---|---|
| `WON` | `CLOSED_WON` |
| `LOST`, `NOT_INTERESTED`, `WRONG_FIT` | `CLOSED_LOST` |
| `INTERESTED` | `NEGOTIATING` |
| `FOLLOW_UP`, `EXISTING_PROVIDER` | `FOLLOW_UP_NEEDED` |
| `NO_ANSWER`, `COULD_NOT_REACH` | `CONTACT_ATTEMPTED` |

`FOLLOW_UP` requires `followUpAt`, and it cannot be in the past (AC-10).

#### The feedback loop

Recording an outcome creates a `PENDING` session; nothing is asked until the user opens
it. Then: `start` → answer → answer → done. The response after each answer carries either
the next question or the finished classification.

The questions depend on what happened (BRD 7.12). An unanswered call is asked about the
contact channel and the attempts made — **never about price, objections or competitors**,
because nobody spoke to anyone and any answer would be invented. That is enforced by
filtering the generated plan, not only by asking the model nicely.

Two or three questions is normal and five is the hard ceiling (BR-09). A user who already
wrote a reason gets asked less.

When a required reason is genuinely ambiguous, the agent asks **one** clarification rather
than guessing, still inside the ceiling (BRD 10). If it is still vague, the result is
stored with `lowConfidence: true` instead of a plausible-sounding certainty.

The user's own words are stored on the outcome and never rewritten; the AI's reading lives
on the session (BR-07, BRD 12). A reason the user picked is never overwritten — the AI
only fills in one they left blank.

Skipping keeps the outcome and emits no signal (BRD 10): a signal with no reason behind it
is exactly the noise BR-10 keeps out of the learning engine.

Completing a session emits **learning signals, never rules** (BR-10). Turning repeated
signals into patterns an Admin can accept is Part 9.

### Dashboard and KPIs

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/dashboard` | `dashboard:view` | All five BRD 7.14 domains |
| `GET` | `/dashboard/accuracy` | `dashboard:view` | The headline KPI with the counts behind it |

Both accept `?from=`, `?to=`, `?campaignId=` and `?includeSimulated=`.

> **Deliberately minimal.** The metric *definitions* come from the BRD and do not depend
> on presentation, so they are computed here. Anything shaped by a design — time buckets
> for charts, drill-downs, per-card grouping — is left until that design exists.

Domains: `generation`, `sales`, `quality`, `learning` and `aiUsage`. BRD 5 gives Sales a
limited budget view, so `aiUsage` is `null` for a sales user and populated for an Admin.

Simulated leads are **excluded by default** (BR-05): fabricated data must not move a KPI.
`range.includesSimulated` always states which way it was computed.

#### The headline KPI (AC-14)

```
Sales-Validated Lead Accuracy
  = AI-qualified leads sales confirmed were a suitable fit
  ÷ AI-qualified leads that were actually reviewed for fit          target ≥ 75%
```

The denominator is the whole metric. Three consequences worth knowing:

- **A generated lead nobody called is not a failure.** It is excluded, and reported
  separately as `notYetReviewed`.
- **A lead nobody could reach is not counted at all.** `NO_ANSWER` and `COULD_NOT_REACH`
  are not fit reviews — nobody judged whether it was the right company (BR-08).
- **Only `WRONG_FIT` counts against accuracy.** Losing on price or timing means the
  targeting was right and the deal failed for another reason.

With nothing reviewed yet the value is **`null`, not `0`** — a fresh pilot showing 0%
would read as failure rather than absence. Every rate carries its `numerator` and
`denominator` so the arithmetic is checkable, and the response carries the definition.

### Learning engine

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/learning/summary` | `learning:view` | Signal counts, the pattern ladder, pending decisions |
| `GET` | `/learning/insights` | `learning:view` | Patterns (`?reviewableOnly=true` for what an Admin can act on) |
| `GET` | `/learning/insights/:insightId` | `learning:view` | One pattern with the signals behind it |
| `GET` | `/learning/signals` | `learning:view` | Raw signals |
| `POST` | `/learning/insights/:insightId/decision` | `learning:decide` | Accept or ignore |
| `POST` | `/learning/insights/:insightId/revert` | `learning:decide` | Reverse a decision |
| `POST` | `/learning/recompute` | `learning:decide` | Re-aggregate every cluster |

Everyone reads; only an Admin decides (BRD 5).

#### The ladder

Feedback becomes a **signal**. Signals about the same subject accumulate into a
**pattern**, which climbs as evidence arrives:

| Stage | Default bar | Meaning |
|---|---|---|
| `NEW_SIGNAL` | — | Recorded. Proposes nothing. |
| `EMERGING_PATTERN` | 3 signals, 0.4 confidence | The same observation is starting to repeat |
| `STRONG_PATTERN` | 5 signals, 0.6 confidence | Enough for a confident recommendation |
| `CONFIRMED_INSIGHT` | 8 signals, 0.7 confidence | Ready for an Admin to decide |

Both repetition **and** confidence are required — twenty low-confidence signals stay at
`NEW_SIGNAL`. Thresholds are configurable through `LEARNING_THRESHOLDS_JSON`; BRD 16
leaves the numbers to technical design, so treat the defaults as a starting calibration.

#### Governance (BR-10, BR-11, AC-13)

**Only a `CONFIRMED_INSIGHT` can be accepted.** Anything earlier returns `CONFLICT` with
what is still missing. An Admin can *ignore* at any stage — refusing advice needs no
evidence — and can accept while overriding what the rule does, since the evidence can be
sound while the proposed weight is too aggressive.

**Only an accepted rule affects anything.** Nothing else influences search or scoring,
however confident the engine is. Once decided, more signals keep accumulating on the
pattern but never resurrect it for a second decision. A decision can be reverted, because
governance that is a one-way door is not governance.

#### What an accepted rule does

Rules are resolved **when a generation job starts**, never stored on the campaign — so a
rule accepted today applies to the next run, and a rule revoked stops applying at once.

| Action | Effect |
|---|---|
| `EXCLUDE` | Added to the discovery exclusion terms, and drops matching candidates |
| `DEPRIORITISE` / `PRIORITISE` | Moves Customer Fit by `weightDelta`, and the reason is recorded in the lead's weak signals |
| `ADD_SEARCH_TERM` | Widens the discovery query only |

Two limits hold by design (BRD 7.13):

- **Historical scores are never recomputed.** A rule shapes a score as it is first
  computed and never afterwards, because the original prediction is the whole basis for
  measuring accuracy later.
- **The Company Brain is never rewritten.** The tenant's own description of itself
  is theirs; learning proposes rules beside it, not edits to it.

A rule never fires on a field no source established — an exclusion on `industry: retail`
does not match a candidate whose industry is unknown (BR-05). And a contact-quality
cluster never proposes excluding a segment: nobody answering the phone says something
about the data, not about whether the segment is worth selling to.

### Budget

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/budget` | `budget:view-summary` | Full view for Admin, limited summary for Sales |
| `PUT` | `/budget` | `budget:manage` | Set the monthly limit, optional hard cap and currency |
| `GET` | `/budget/usage` | `budget:view-full` | Spend per operation, with cost components separated |
| `GET` | `/budget/calculator` | `budget:view-summary` | Budget-to-Leads: `?monthlyBudget=&qualityMode=` |

BRD 5 gives Admin the full picture and Sales "a limited summary", so `GET /budget`
returns different shapes: Sales sees `utilisationPercent`, `status` and
`hasRemainingBudget` but no absolute amounts.

Two ceilings, because the BRD describes two things. `monthlyLimit` is the planned spend —
BRD 7.3 says a job known to exceed the remaining monthly budget must not start.
`hardLimit` is an optional absolute ceiling above it. A tenant with no budget row is
unlimited and says so (`configured: false`); the product must not refuse to work because
nobody has typed a number yet.

Enforcement (BR-15) happens **before** any spend reaches the provider — a check that runs
afterwards is an audit, not a cap. `BUDGET_EXCEEDED` (402) carries the reason,
the estimate, what has been spent and both ceilings.

### Source connectors

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/connectors` | `campaign:view` | Connectors available to this tenant |
| `POST` | `/connectors` | `connector:manage` | Create a private connector |
| `PATCH` | `/connectors/:connectorId` | `connector:manage` | Rename, reconfigure or change status |

Each connector reports `scope`: `shared` for a platform-level source every tenant may
enable (and none may edit), `private` for the tenant's own. A campaign created without an
explicit `connectorIds` list searches every active connector available to it — FR-DD-02
wants breadth by default.

### Services

| Method | Path | Permission | Description |
|---|---|---|---|
| `GET` | `/services` | `service:view` | List services (`?includeInactive=true` for retired ones) |
| `GET` | `/services/:serviceId` | `service:view` | One service |
| `POST` | `/services` | `service:manage` | Create a service |
| `PATCH` | `/services/:serviceId` | `service:manage` | Update a service |
| `DELETE` | `/services/:serviceId` | `service:manage` | Retire a service |

`DELETE` **deactivates rather than deletes**: a campaign holds a required reference to
the service it targeted, and BR-03 depends on that history staying readable. Retired
services are hidden from the default list so new campaigns cannot select them.

---

## Permissions

`user.permissions` from `/auth/login` and `/auth/me` is the authoritative list for
enabling or hiding actions in the UI. Check the permission string; do not infer
capability from `role`.

| Permission | Admin | Sales |
|---|---|---|
| `company:view`, `brain:view`, `service:view` | yes | yes |
| `campaign:view`, `campaign:create`, `campaign:edit` | yes | yes |
| `leads:generate`, `lead:view`, `lead:print` | yes | yes |
| `outcome:record`, `feedback:answer` | yes | yes |
| `learning:view`, `dashboard:view` | yes | yes |
| `budget:view-summary` | yes | yes |
| `company:edit`, `brain:edit`, `service:manage` | yes | no |
| `budget:view-full`, `budget:manage` | yes | no |
| `learning:decide` | yes | no |
| `user:manage`, `connector:manage` | yes | no |

No role holds a score-editing permission. BR-02 forbids manual score changes for
everyone, so the capability does not exist rather than being granted and then blocked.

This table mirrors `server/src/core/permissions.ts`, which encodes the BRD section 5
matrix directly — that file is the source of truth.

---

## Architecture

```
server/src/
  app.ts                 Express application factory
  index.ts               Process entry point, graceful shutdown
  routes.ts              Versioned API router
  config/env.ts          Validated environment configuration
  core/                  Errors, logger, response envelope, validation,
                         passwords, tokens, permissions, tenant scoping
  middleware/            Request correlation, logging, auth, error handling
  db/                    Prisma client and the JSON-column bridge
  ai/                    Provider-neutral AI layer
    providers/           mock, anthropic, openai, gemini
  modules/<feature>/     Feature routers, services, schemas and tests
  generated/prisma/      Generated client (git-ignored)
  testing/               Test helpers
  types/                 Express request augmentations
prisma/                  Schema, migrations and seed
src/                     React frontend (owned by the frontend developer)
```

### Database

`prisma/schema.prisma` implements the SkyLens ERD one-for-one: table and column names are
the ERD's snake_case, mapped to camelCase in application code.

| Group | Models |
|---|---|
| Company & access | `Company`, `User`, `RefreshToken`, `CompanyBrain`, `Service` |
| Campaign setup | `Campaign`, `Budget`, `SourceConnector`, `CampaignSource` |
| Lead data | `Lead`, `CampaignLead`, `LeadEvidence`, `LeadContact`, `LeadHistory` |
| Generation | `GenerationJob`, `SourceRun` |
| Sales & learning | `SalesOutcome`, `FeedbackSession`, `FeedbackAnswer`, `LearningSignal`, `LearningInsight` |
| Telemetry | `AiUsageLog` |

Five additions go beyond the drawn ERD because the BRD requires them:

- `GenerationJob` and `SourceRun` — asynchronous progressive generation (FR-GN-01..06)
  and the auditable "Source Run" of BRD 17.
- `RefreshToken` and `User.passwordHash` — the ERD has no way to authenticate anyone.
- The explainability columns on `CampaignLead` (`score_components_json`,
  `why_this_lead`, strong/weak signals) — AC-07.

### Tenant isolation

Every business row reaches a `companies` row directly through `company_id` or through a
parent that owns one, so no query can cross a tenant boundary (BRD 7.17). The one
deliberate exception is `source_connectors.company_id = NULL`, which marks a
platform-wide connector any tenant may enable.

### Deletion behaviour — read before adding a delete endpoint

Nothing in this product hard-deletes a service or a user. Services are **retired**
(`isActive = false`) and users are **deactivated**, because campaigns, outcomes and lead
history all point back at them and that history has to stay readable (BR-03, BRD 11).

Four foreign keys were originally `ON DELETE RESTRICT` and made a tenant that had
recorded a single sales outcome impossible to delete at all. They now read:

| Column | Behaviour | Why |
|---|---|---|
| `sales_outcomes.user_id` | nullable, `SET NULL` | The outcome is the business fact; it outlives the account that recorded it, as `lead_history.user_id` already did |
| `feedback_sessions.user_id` | nullable, `SET NULL` | Same |
| `campaigns.created_by_user_id` | nullable, `SET NULL` | A campaign survives the removal of its creator |
| `campaigns.service_id` | `CASCADE` | **Only safe because services are never deleted.** A campaign is meaningless without its service (FR-CB-02), so the column stays `NOT NULL` and cascade is the only option that lets a tenant be deleted |

That last row is the one to be careful with: **adding a hard-delete for services would
silently destroy the campaigns that used them.** If service deletion is ever needed, block
it while campaigns reference the service, rather than relying on the cascade.

In code, tenant-owned queries take their filter from `tenantScope(request)`, and rows
fetched by id are re-checked with `assertTenantOwned`. A cross-tenant reference answers
**404, not 403** — confirming that an id exists but belongs to someone else is itself a
leak. `server/src/modules/auth/auth.test.ts` proves this with two real tenants (AC-18).

### Lead generation pipeline

`POST /campaigns/:id/generate` is the only way generation starts (BR-12, FR-CA-05).
Nothing runs on a schedule.

```
Discovery  →  merge duplicates  →  Enrichment  →  Verification  →  Scoring  →  Finalizing
 (per connector)   (BR-13)          (assess)      (evidence)      (BRD 7.6)
```

The runner is in-process with bounded concurrency (3, 5 or 8 candidates at a time
depending on quality mode). That is the right size for the MVP — internal use, one node,
jobs measured in minutes — and the boundary is deliberately narrow so moving to a durable
queue later replaces the scheduler, not the pipeline. What it does not survive is a
process restart mid-job, which is why progress is written per lead and why interrupted
jobs are recovered as `PARTIAL` on startup.

**Scoring** applies the BRD 7.6 weights exactly — Customer Fit 30%, Evidence of Need 25%,
Campaign/Location Fit 15%, Verification Quality 15%, Contactability 10%, Information
Freshness 5% — and every lead carries the full per-factor breakdown, strong and weak
signals, and a "Why this Lead" sentence (AC-07). No role can edit a score (BR-02).

FR-VF-06 is a **gate**, not a weight: without a verified core identity and at least one
piece of campaign-linked evidence, a lead stays in Review however high it scores.

**Identity and history.** A business is one `leads` row per tenant, keyed by registrable
domain where one exists and by normalised name plus location otherwise. Duplicates inside
a job merge into one candidate pooling what each source knew (BR-13); the same business
found by a later campaign reuses its identity, which is what makes "previously contacted"
context possible (BR-03, AC-08).

**Source failure never fabricates.** A connector that fails is recorded as a failed Source
Run, its error is stored on the connector, and the job continues with the remaining
sources (FR-DD-06, BRD 10).

### Discovery

Two live sources are registered in `drivers/registry.ts`:

- **`WEB_SEARCH`** — `drivers/qwen-search.ts` when `QWEN_API_KEY` is set (or
  `DISCOVERY_PROVIDER=qwen`): a Model Studio model with web search proposes companies, and
  **every proposal is checked by fetching its website** (`pipeline/page-verifier.ts`) — the
  site must load, name the company and show the target place, or the company is dropped.
  Without a Qwen key, `drivers/gemini-search.ts` uses Gemini with Google Search grounding,
  described below.
- **`MAPS_BUSINESS_DATABASE`** — `drivers/osm-places.ts`: real mapped businesses from
  OpenStreetMap, free and keyless.

Any other connector fails rather than returning something invented.

**Measured on live 500-lead searches across Egypt** ([findings](scripts/TEST-FINDINGS.md)):
kimi-k3 found 129 verified leads, deepseek-v4-pro 100, deepseek-v4-flash 63 and qwen3.8-max 58
(the last before later driver fixes); all four combined gave 248 unique leads, at
$0.029–0.039 per verified lead. The planned routing warms up on kimi-k3 + deepseek-v4-pro and
moves mature target groups to qwen3.8-max — see the
[model routing plan](planning/ai-sales-dashboard/model_routing.md).

The Gemini driver, for reference:

Search being enabled does not stop a model writing a plausible URL it never visited, and
FR-VF-06 treats a sourced claim as verification. So every evidence item must cite a page
on a domain that **Google Search actually returned for that call**, read from the
response's grounding metadata. A claim that cannot be traced there is dropped, a company
left with no such claim is dropped with it, and a call that never searched grounds
nothing (BR-05). The source run records how many results were discarded this way.

Discovery spend — tokens, the search results fed back to the model, and each search query
it ran — is recorded in `ai_usage_logs` as a `DISCOVERY` row and counts toward the budget
cap (BR-15). Set `AI_SEARCH_CALL_COST` to the current per-query price.

The simulation driver still exists, but only under `NODE_ENV=test`, where it keeps the
pipeline tests deterministic. Development and production have no path to it.

### API contract

`server/src/docs/openapi.ts` builds an OpenAPI 3.1 document from the **same Zod schemas
the routes validate against**, so the contract and the enforcement cannot disagree — a
change to a schema changes the docs in the same commit.

That still leaves the gap every hand-maintained spec falls into: an endpoint added and
the docs forgotten. So `docs.test.ts` compares the document against the router Express
actually has mounted, **in both directions** — an undocumented endpoint and a documented
endpoint that does not exist both fail the suite. Documentation that can go stale
silently is worse than none, because it is trusted.

Generating types for the frontend:

```powershell
npx.cmd openapi-typescript http://127.0.0.1:3001/api/v1/openapi.json -o src/api-types.ts
```

### One ordering constraint to know

Feature routers are mounted without a path and most call `router.use(requireAuth)`, so
every request walks through their middleware until one matches a route. **Public
endpoints must therefore be mounted first**, which is why `routes.ts` puts health and
docs at the top. A test asserts they stay reachable, so the ordering cannot be broken
silently.

One consequence is deliberate: an unauthenticated request to a path that does not exist
gets 401 rather than 404, because it is refused before anything decides the path is
unknown. That is the safer way round — it tells an anonymous caller nothing about which
paths are real.

## AI provider

BRD section 12 requires the provider and model to stay configurable, so nothing above
`server/src/ai/providers/` knows which vendor is in play. `AI_PROVIDER` selects one:

| Value | Behaviour |
|---|---|
| `mock` | **Test only** — refused outside `NODE_ENV=test`. Deterministic answers derived from the request's own input, so the suite runs with no key, no network and no cost. |
| `anthropic` | Official Anthropic SDK. Defaults to `claude-opus-5` (reasoning) and `claude-haiku-4-5` (fast). |
| `openai` | Official OpenAI SDK. Defaults to `gpt-4.1` and `gpt-4.1-mini`. |
| `gemini` | Google AI Studio through `@google/genai`. Both tiers default to `gemini-3.5-flash-lite`, picked by running every text model on a live key: the 2.5 family returns 404 (retired for new accounts), every Pro model returns 429 until billing is enabled, and the full flash models (3.8 / 3.7 / 3.6 / 3.5) returned 503 "high demand" across a whole sweep. Lite answered every time in under a second. With billing, raise reasoning to `gemini-3.1-pro-preview`. Needs `GEMINI_API_KEY` — create one at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) and put it in `.env`, which is gitignored. Studio keys start with `AIza`; a key that does not is refused at startup, because an OAuth access token would work while you test it and expire an hour later. |

Override the models with `AI_MODEL_REASONING` and `AI_MODEL_FAST`. Leave them blank to
take the provider's default — a blank variable is parsed as unset, not as an empty model
name.

Avoid the `-latest` aliases (`gemini-flash-latest` and friends). They point at a
different model over time, so they ship unpriced — a live run recorded their spend as
**$0.00**, which means the budget cap cannot see them. Name a version, or set
`AI_PRICING_JSON`.

On Gemini, budget for thinking tokens. A live smoke test that asked one short question
and got a three-field answer back billed 27 input tokens and **1,530 output tokens**,
because the model reasons before it answers and Google bills that reasoning as output.
`runAi()` records it as output for exactly that reason, so BR-15 sees the real spend.
`AI_MAX_OUTPUT_TOKENS` caps it.

The mock is not a stub — each operation has a handler that produces a plausible,
schema-valid answer, which is what lets the pipeline be built and tested before a key
exists. It still obeys BR-05: it never invents a company, a contact or a piece of
evidence.

Every AI call goes through `runAi()`, which writes an `ai_usage_logs` row with input
tokens, output tokens, search calls and cost as separate components, and increments the
tenant's monthly spend (BRD 7.15).

**Pricing.** Anthropic list prices ship in `server/src/ai/pricing.ts`. OpenAI prices
deliberately do not: a guessed rate would silently corrupt spend tracking and budget
enforcement, so a model with no known rate records **zero** cost and logs a warning. Set
real rates with `AI_PRICING_JSON` before running OpenAI in production.

---

## Security

- Passwords are hashed with scrypt (memory-hard, from Node's own `crypto`), never stored
  or logged in the clear.
- Access tokens are 15-minute HS256 JWTs carrying the tenant and role, so an ordinary
  request needs no database round-trip to be authorised.
- Refresh tokens are 48 random bytes stored only as a SHA-256 digest, and they rotate on
  every use. Presenting a spent token revokes every session for that user.
- Unknown email and wrong password return the identical error after the identical amount
  of CPU work, so login cannot be used to enumerate accounts.
- Login and password change are rate limited per IP and email.
- Deactivating or demoting a user revokes their sessions immediately.
- A tenant can never be left without an active admin.
- Secrets are redacted from logs, and internal error details never reach a client in
  production.

### Known issues

- `npm audit` reports two high-severity advisories, in `mysql2` and in
  `@prisma/config` → `deepmerge-ts`. Both reach the **production** tree, because
  `@prisma/client` depends on the `prisma` CLI package — so `--omit=dev` does not hide
  them, and it would be wrong to call them dev-only.

  Neither is loaded at runtime. Booting the app and inspecting the module cache shows
  `pg` loaded and `mysql2`, `@prisma/config` and `deepmerge-ts` absent: the app passes
  the Postgres driver adapter explicitly, so the MySQL client is never reached, and
  `@prisma/config` only runs when the CLI reads `prisma.config.ts`.

  The published fix is a downgrade to Prisma 6, a larger regression than an exposure
  that cannot be executed. Re-check when Prisma releases a patched 7.x.
- Prisma is pinned to `7.10.0`. npm's `latest` tag currently resolves to an `8.0.0`
  release candidate; do not let a lockfile refresh drag the project onto it.

---

## Testing

```powershell
npm.cmd test              # everything (needs a database)
npm.cmd run test:unit     # pure logic only, no database, ~1s
npm.cmd run test:coverage # with a line/branch/function report
```

**333 tests pass**, at roughly 95% line and 82% branch coverage.

The suite is in two layers. **Unit tests** cover pure logic with no database or network —
password hashing, tokens, the permission matrix, tenant scoping, scoring, candidate
assessment, canonical identity, pagination and pricing. **Integration tests** drive the
real HTTP surface against a real database; they create their own tenants and fixtures and
remove them afterwards, so they never touch seeded rows. AI-dependent paths run against
the mock provider, so no test makes a network call or costs money.

Branch coverage matters more than line coverage here, because the lines are easy to reach
through a happy path and the branches are where the rules live. The security- and
rules-critical modules are covered close to completely:

| Module | Branches | What it decides |
|---|---|---|
| `core/permissions.ts` | 100% | The BRD 5 role matrix |
| `core/tenant.ts` | 100% | Whether one tenant can reach another's data |
| `core/http.ts`, `core/errors.ts` | 100% | Pagination arithmetic, the error contract |
| `pipeline/assess.ts` | 97% | Customer Fit — 30% of every score |
| `core/password.ts` | 95% | Including every malformed-hash rejection path |
| `core/tokens.ts` | 92% | Forged, expired and claim-less tokens |
| `pipeline/scoring.ts` | 93% | The BRD 7.6 weights and the FR-VF-06 gate |

What remains lightly covered is deliberate: infrastructure wiring (logger transports,
the Prisma client, SPA mounting) and provider-error paths that need a real network
failure to reach honestly. Service-layer error branches sit at 63-77% and are the next
place worth attention.



---

## Going to production

The server **refuses to start** in production on development settings. Every check exists
because the failure it prevents is silent: a server on the mock provider answers every
request successfully and invents the answer. Refusals, not warnings.

### Two things block a real deployment today

1. **An AI key.** `AI_PROVIDER=mock` is refused. Set `anthropic`, `openai` or `gemini`
   with the matching key.
2. **Billing on the Gemini key.** Discovery uses Google Search grounding, which a free key
   refuses with 429 — and it is the only discovery source, so without billing every
   generation job fails. It never falls back to invented results (BR-05).

Everything else — auth, campaigns, leads, outcomes, feedback, learning, budget, dashboard
— runs without either.

### Deploy

```bash
cp .env.production.example .env     # then fill it in
npm ci
npm run deploy                      # migrate, then compile
npm run db:bootstrap                # once: one tenant, one admin, no demo data
npm start
```

`npm run db:seed` loads the **demo** tenant and refuses to run with `NODE_ENV=production`.
Use `db:bootstrap`, which reads `BOOTSTRAP_*` from the environment and creates nothing but
the first tenant and administrator — a production database should hold only what the
business put there.

### What the startup gate refuses

| Setting | Refused when | Why it matters |
|---|---|---|
| `AI_PROVIDER` | it is `mock` | Every AI answer would be fabricated, reported as success |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | missing for the selected provider | The first AI call fails at runtime instead of at boot |
| `GEMINI_API_KEY` | set but not starting with `AIza` | An OAuth token passes a test run and expires an hour later |
| `JWT_SECRET` | missing, or under 48 characters | Forgeable sessions |
| `DATABASE_URL` | missing, or connecting as `postgres` | The API would hold cluster-admin rights |
| `CORS_ORIGINS` | empty, or containing localhost | Empty allows every origin |
| `AI_PRICING_JSON` | missing while on OpenAI | Spend records as zero, so the budget cap never fires (BR-15) |

Run `NODE_ENV=production npm start` locally to see exactly what a deploy would reject.

### Still open

| | |
|---|---|
| **Data retention** (BRD 16) | No retention or deletion policy exists for evidence, sales notes or AI usage logs. BRD section 11 (Privacy) expects one. |
| **Durable job queue** | Generation runs in-process. Interrupted jobs are recovered as `PARTIAL` at startup and can be retried, which is adequate for a single node — a multi-node deployment needs a real queue. |
| **`/docs`** | Loads its renderer from a CDN, so it needs network access. The API itself does not. |

---

## BRD acceptance criteria

Where each of the BRD's eighteen acceptance criteria lives, and what is honestly not
verifiable yet.

| # | Criterion | Where | Status |
|---|---|---|---|
| AC-01 | Company Brain saved and consumed by a campaign | `modules/brain`, `/company/readiness` | ✅ |
| AC-02 | Campaign with service, target, mode, lead count, goal | `modules/campaigns` | ✅ |
| AC-03 | Estimate before Generate, marked approximate | `/campaigns/:id/estimate` | ✅ |
| AC-04 | Async job, visible stages, X/Y ready, progressive results | `modules/generation` | ✅ |
| AC-05 | ~100 balanced leads in 3-7 minutes under normal conditions | measured by `dashboard.generation.generationTime` | ⚠️ **measurable, not yet provable** |
| AC-06 | A Qualified lead has verified identity and at least one evidence | `pipeline/scoring.ts` (FR-VF-06 gate) | ✅ |
| AC-07 | Every lead has a score, status and explainable reasons | `scoreComponents`, `whyThisLead`, strong/weak signals | ✅ |
| AC-08 | A repeat lead shows previous generation, contact and outcome | `previousContact`, `otherCampaigns` | ✅ |
| AC-09 | Overview, Why this Lead, evidence, contacts, copilot, history | `GET /leads/:id` | ✅ |
| AC-10 | Every outcome can be saved; follow-up stores a date | `modules/outcomes` | ✅ |
| AC-11 | Questions vary by context, stop early, never exceed five | `feedback.service.ts` | ✅ |
| AC-12 | Wrong Fit needs a reason; free text saved and classified | `feedback.service.ts`, BR-07 | ✅ |
| AC-13 | Signals become patterns; Admin accepts or ignores; only accepted rules apply | `modules/learning` | ✅ |
| AC-14 | The dashboard computes Sales-Validated Lead Accuracy against 75% | `/dashboard/accuracy` | ✅ |
| AC-15 | Real usage recorded, overspend prevented, calculator uses history | `modules/budget` | ✅ |
| AC-16 | Partial failure keeps leads and offers Retry Remaining | `job-runner.ts`, `/jobs/:id/retry` | ✅ |
| AC-17 | Core flows work in Arabic and English; the Arabic UI is RTL | 90 `messageAr` strings; AI replies in the input language | ⚠️ **backend done, RTL is frontend** |
| AC-18 | Automated tests prove a user cannot reach another tenant's data | every module's test file | ✅ |

### The two that are not closed, and why

**AC-05 — the timing target.** The measurement exists: the dashboard reports
`averageSecondsPer100Leads` against the BRD 7.8 window and says whether it fits. But the
number can only be trusted from a billed key running real grounded discovery, because it
is a statement about how real sources respond — it has not been measured that way yet. Nothing more can honestly be done here from
the backend side.

**AC-17 — localisation.** Every user-facing error carries `messageAr`, users and companies
carry a language, and the AI prompts reply in the language of their input. **RTL layout is
a frontend concern** and cannot be delivered from here.

Everything else is implemented and covered by a test that names the criterion.

---

## Build progress

- [x] **Part 1 — Foundation**: TypeScript, config, errors, logging, validation, health
- [x] **Part 2 — Database**: 22 tables, 24 enums, migration and seed
- [x] **Part 3 — Auth & tenant isolation**: JWT sessions, refresh rotation, permissions
- [x] **Part 4 — Company Brain & services**: AI provider layer, brain CRUD, AI structuring
- [x] **Part 5 — Campaigns, budget and cost estimation**: campaign setup, connectors, Budget-to-Leads, cap enforcement
- [x] **Part 6 — Lead generation pipeline**: async jobs, progressive results, scoring, retry
- [x] **Part 7 — Lead list, details and sales copilot**: filters, printing, explainability, copilot
- [x] **Part 8 — Outcomes and adaptive feedback**: outcome lifecycle, adaptive agent, learning signals
- [x] **Part 9 — Learning engine**: pattern aggregation, Admin governance, accepted rules applied
- [x] **Part 10 — Dashboard and KPIs**: the five BRD 7.14 domains and the headline accuracy KPI (metrics only; presentation awaits the frontend design)
- [x] **Part 11 — API documentation**: OpenAPI 3.1 generated from the schemas, checked against the router
- [x] **Part 12 — Discovery hardening**: Model Studio driver, OpenStreetMap source, website verification, per-model parameter handling, staged and 500-lead live tests ([findings](scripts/TEST-FINDINGS.md))

**The MVP backend is complete.** What remains is the new app and the product modules below.

---

## Roadmap — what's planned

Planned in [`planning/ai-sales-dashboard/`](planning/ai-sales-dashboard/implementation_plan.md)
on branch `dev`. Open decisions are marked *User Review Required* in each document.

| Area | What it adds | Plan |
|---|---|---|
| **New app** | Aurora-based customer app in `web/` — Arabic RTL and English, light and dark, the template's look kept | [implementation plan](planning/ai-sales-dashboard/implementation_plan.md) · [UI/UX](planning/ai-sales-dashboard/ui_ux_design.md) · [sitemap](planning/ai-sales-dashboard/sitemap.md) · [system flow](planning/ai-sales-dashboard/system_flow.md) |
| **Smart Setup** | A base form, then one adaptive question at a time from a small model, producing the Company Brain JSON, first target groups and a business brief | [smart_setup.md](planning/ai-sales-dashboard/smart_setup.md) |
| **Target groups & accuracy** | Saved, versioned customer groups; an accuracy bar per group that moves with each campaign's sales outcomes; evidence-based refinements | [target_groups_accuracy.md](planning/ai-sales-dashboard/target_groups_accuracy.md) |
| **Campaign manager** | Meta-Ads-Manager-style campaign groups → campaigns → runs, performance table, bulk actions, budget caps | [campaign_manager.md](planning/ai-sales-dashboard/campaign_manager.md) |
| **Model routing** | Warm-up on kimi-k3 + deepseek-v4-pro until a group has data and a good score, then an automatic switch to qwen3.8-max for quality campaigns | [model_routing.md](planning/ai-sales-dashboard/model_routing.md) |
| **Platform account** | One provider key for every account; a main wallet that pays the provider and allocates credit; shared-key protection; reconciliation | [platform_account.md](planning/ai-sales-dashboard/platform_account.md) |
| **Billing** | Pay-as-you-go account wallets priced on real provider cost plus margin — test mode first, real payments after testing | [billing.md](planning/ai-sales-dashboard/billing.md) |
| **Test environment** | The real system locally with spend guards and a twelve-scenario acceptance walk-through | [test_environment.md](planning/ai-sales-dashboard/test_environment.md) |
