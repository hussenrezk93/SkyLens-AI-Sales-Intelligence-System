# SkyLens AI Sales Intelligence

Multi-tenant B2B sales-intelligence platform: lead discovery, enrichment, evidence-backed
verification, explainable scoring, a sales copilot, adaptive feedback and a governed
learning loop.

Built to the `SkyLens_AI_Sales_BRD_AR_v1.0` business requirements and the
`SkyLens_AI_Sales_ERD` data model.

## Stack

| Layer | Choice |
|---|---|
| Runtime | Node.js ≥ 22.12 (developed on 26.x) |
| Language | TypeScript (strict) |
| HTTP | Express 5 |
| Database | PostgreSQL 18 |
| ORM | Prisma |
| Validation | Zod |
| Logging | Pino |
| Frontend | React 19 + Vite + Tailwind (built separately) |

## Getting started

```powershell
npm.cmd install
Copy-Item .env.example .env    # then fill in DATABASE_URL and JWT_SECRET
npm.cmd run dev
```

- API: `http://127.0.0.1:3001/api/v1`
- Web: `http://127.0.0.1:5173` (Vite proxies `/api` to the API)

Run the API on its own with `npm.cmd run dev:server`.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | API + web dev servers together |
| `npm run dev:server` | API only, with watch-reload |
| `npm run typecheck` | TypeScript, no emit |
| `npm test` | Backend test suite (`node:test`) |
| `npm run build` | Compile the API and build the web bundle |
| `npm start` | Run the compiled API (also serves `dist/` if present) |

## Layout

```
server/src/
  app.ts                 Express application factory
  index.ts               Process entry point, graceful shutdown
  routes.ts              Versioned API router
  config/env.ts          Validated environment configuration
  core/                  Errors, logger, response envelope, validation
  middleware/            Request correlation, logging, error handling
  modules/<feature>/     Feature routers, services and schemas
  testing/               Test helpers
src/                     React frontend (owned by the frontend developer)
prisma/                  Database schema, migrations and seed
```

## Database

PostgreSQL 18, accessed through Prisma 7 with the `pg` driver adapter. The schema
in `prisma/schema.prisma` implements the SkyLens ERD one-for-one: table and column
names are the ERD's snake_case, mapped to camelCase in application code.

### First-time setup

The application connects as a dedicated, non-superuser role rather than as `postgres`,
so a compromised API key cannot administer the cluster.

```powershell
$bin = "$env:ProgramFiles\PostgreSQL\18\bin"

# 1. Create the role and its database (once, as a superuser)
& "$bin\psql.exe" -U postgres -c "CREATE ROLE skylens LOGIN PASSWORD 'choose-a-strong-one'"
& "$bin\psql.exe" -U postgres -c "CREATE DATABASE skylens_sales OWNER skylens ENCODING 'UTF8'"

# 2. Point .env at it
#    DATABASE_URL=postgresql://skylens:PASSWORD@127.0.0.1:5432/skylens_sales?schema=public

# 3. Apply the schema and load demo data
npm.cmd run db:deploy
npm.cmd run db:seed
```

Verify with `curl http://127.0.0.1:3001/api/v1/ready` — it reports database latency and
returns 503 if the connection is down.

Seeded sign-ins: `admin@skylens.local` / `Admin!2345` and `sales@skylens.local` / `Sales!2345`.

| Script | Purpose |
|---|---|
| `npm run db:migrate` | Create and apply a migration during development |
| `npm run db:deploy` | Apply pending migrations (CI / production) |
| `npm run db:seed` | Load the demo tenant |
| `npm run db:studio` | Browse the data in Prisma Studio |
| `npm run db:reset` | Drop, re-migrate and re-seed |
| `npm run prisma:generate` | Regenerate the client after a schema change |

The generated client lands in `server/src/generated/prisma` and is **not** committed —
run `npm run prisma:generate` after cloning (`npm run build:server` does it for you).

### Model groups

| Group | Models |
|---|---|
| Company & access | `Company`, `User`, `RefreshToken`, `CompanyBrain`, `Service` |
| Campaign setup | `Campaign`, `Budget`, `SourceConnector`, `CampaignSource` |
| Lead data | `Lead`, `CampaignLead`, `LeadEvidence`, `LeadContact`, `LeadHistory` |
| Generation | `GenerationJob`, `SourceRun` |
| Sales & learning | `SalesOutcome`, `FeedbackSession`, `FeedbackAnswer`, `LearningSignal`, `LearningInsight` |
| Telemetry | `AiUsageLog` |

Five models go beyond the drawn ERD because the BRD requires them: `GenerationJob`
and `SourceRun` (asynchronous progressive generation, FR-GN-01..06 and the auditable
"Source Run" of BRD 17), `RefreshToken` plus `User.passwordHash` (authentication), and
the explainability columns on `CampaignLead` (`score_components_json`, `why_this_lead`,
strong/weak signals — AC-07).

### Tenant isolation

Every business row reaches a `companies` row directly through `company_id` or through a
parent that owns one, so no query can cross a tenant boundary (BRD 7.17, AC-18). The
one deliberate exception is `source_connectors.company_id = NULL`, which marks a
platform-wide connector any tenant may enable.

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
  "error": { "code": "VALIDATION_FAILED", "message": "Invalid request body", "messageAr": "البيانات المرسلة غير صحيحة", "details": [] },
  "requestId": "62eef943-aed7-4c2c-88fe-5085e84bcdd6"
}
```

Error codes are stable strings (`VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`,
`NOT_FOUND`, `CONFLICT`, `UNPROCESSABLE`, `RATE_LIMITED`, `BUDGET_EXCEEDED`,
`UPSTREAM_UNAVAILABLE`, `INTERNAL_ERROR`), so the UI can branch on `code` rather than
on message text. Every response carries an `x-request-id` header; send it back in bug
reports to find the matching server logs.

## AI provider

BRD section 12 requires the provider and model to stay configurable, so nothing above
`server/src/ai/providers/` knows which vendor is in play. `AI_PROVIDER` selects one:

| Value | Behaviour |
|---|---|
| `mock` (default) | Deterministic simulated answers derived from the request's own input. No key, no network, no cost. Every result is flagged `simulated: true`. |
| `anthropic` | Official Anthropic SDK. Defaults to `claude-opus-5` (reasoning) and `claude-haiku-4-5` (fast). |
| `openai` | Official OpenAI SDK. Defaults to `gpt-4.1` and `gpt-4.1-mini`. |

The mock is not a stub — each operation has a handler that produces a plausible,
schema-valid answer, which is what lets the pipeline be built and tested before a key
exists. It still obeys BR-05: it never invents a company, contact or piece of evidence.

Every AI call goes through `runAi()`, which writes an `ai_usage_logs` row with input
tokens, output tokens, search calls and cost as separate components, and increments the
tenant's monthly spend (BRD 7.15).

**Pricing.** Anthropic list prices ship in `server/src/ai/pricing.ts`. OpenAI prices do
not: a guessed rate would silently corrupt spend tracking and budget enforcement, so a
model with no known rate records **zero** cost and logs a warning. Set real rates with
`AI_PRICING_JSON` before running OpenAI in production.

## Security

- Passwords are hashed with scrypt (memory-hard, from Node's `crypto`), never stored
  or logged in the clear.
- Access tokens are 15-minute HS256 JWTs carrying the tenant and role, so an ordinary
  request needs no database round-trip to be authorised.
- Refresh tokens are 48 random bytes stored only as a SHA-256 digest, and they rotate
  on every use. Presenting a spent token revokes every session for that user.
- Unknown email and wrong password return the identical error after the identical
  amount of CPU work, so login cannot be used to enumerate accounts.
- Login and password-change are rate limited per IP and email.
- Deactivating or demoting a user revokes their sessions immediately.
- A tenant can never be left without an active admin.

### Tenant isolation

Tenant-owned queries take their filter from `tenantScope(request)`, and rows fetched by
id are checked with `assertTenantOwned`. A cross-tenant reference answers **404, not
403** — confirming that an id exists but belongs to someone else is itself a leak.
`server/src/modules/auth/auth.test.ts` proves this with two real tenants (AC-18).

## Endpoints

### Health

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/health` | - | Liveness: process is up (never touches the database) |
| `GET` | `/api/v1/ready` | - | Readiness: verifies the database is reachable |
| `GET` | `/api/status` | - | Unversioned alias kept for the scaffold UI |

### Authentication

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/v1/auth/login` | - | Sign in; returns the user and a token pair |
| `POST` | `/api/v1/auth/refresh` | - | Rotate the token pair |
| `POST` | `/api/v1/auth/logout` | Bearer | Revoke the presented token, or all with `allDevices` |
| `GET` | `/api/v1/auth/me` | Bearer | Current user, company and permissions |
| `PATCH` | `/api/v1/auth/me` | Bearer | Update own name or language |
| `POST` | `/api/v1/auth/change-password` | Bearer | Change password; ends all other sessions |

### Company, Brain and services

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/company` | `company:view` | Company profile and counts |
| `PATCH` | `/api/v1/company` | `company:edit` | Update name, industry, website, language |
| `GET` | `/api/v1/company/readiness` | `company:view` | Whether a campaign can be started yet (AC-01) |
| `GET` | `/api/v1/company/brain` | `brain:view` | The Company Brain |
| `PUT` | `/api/v1/company/brain` | `brain:edit` | Create or fully replace it |
| `PATCH` | `/api/v1/company/brain` | `brain:edit` | Replace only the named sections |
| `POST` | `/api/v1/company/brain/structure` | `brain:edit` | Derive the structured profile, ICP and search context |
| `GET` | `/api/v1/services` | `service:view` | List services (`?includeInactive=true` for retired ones) |
| `GET` | `/api/v1/services/:serviceId` | `service:view` | One service |
| `POST` | `/api/v1/services` | `service:manage` | Create a service |
| `PATCH` | `/api/v1/services/:serviceId` | `service:manage` | Update a service |
| `DELETE` | `/api/v1/services/:serviceId` | `service:manage` | Retire a service (deactivates, never deletes) |

The Brain response separates what the user typed from what the AI derived:

```json
{
  "data": {
    "profile": { "name": "...", "description": "..." },
    "icp": { "industries": ["..."], "locations": ["..."] },
    "inScopeRules": [...], "outScopeRules": [...], "salesKnowledge": {...},
    "structured": { "profile": {...}, "icp": {...}, "generatedAt": "...", "model": "...", "simulated": true },
    "isStructured": true
  }
}
```

FR-CB-05 is the reason for the split: structuring writes only to `structured`, so
re-running it can never lose the user's own input. Services are **retired, not deleted** —
campaigns hold a required reference to the service they targeted, and BR-03 relies on
that history staying readable.

### Users (Admin only)

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/users` | `user:manage` | List users in the caller's tenant |
| `POST` | `/api/v1/users` | `user:manage` | Create a user |
| `PATCH` | `/api/v1/users/:userId` | `user:manage` | Change name, role, language or active state |

#### Using a session

`POST /auth/login` returns:

```json
{
  "data": {
    "user": { "id": "...", "name": "...", "email": "...", "role": "ADMIN",
              "companyId": "...", "company": { "id": "...", "name": "..." },
              "permissions": ["campaign:create", "user:manage", "..."] },
    "tokens": { "accessToken": "<jwt>", "expiresIn": 900, "expiresAt": "...",
                "refreshToken": "<opaque>", "refreshExpiresAt": "...", "tokenType": "Bearer" }
  }
}
```

Send the access token as `Authorization: Bearer <accessToken>`. It lives 15 minutes;
when a call returns 401 with `UNAUTHENTICATED`, call `/auth/refresh` with the refresh
token and retry. Refresh tokens rotate on every use — **store the new one and discard
the old**, because presenting a spent token is treated as a leak and revokes every
session for that user.

`user.permissions` is the authoritative list for hiding actions in the UI. Do not infer
capability from `role`; check the permission string. Note that no role holds a
score-editing permission — BR-02 forbids manual score changes for everyone.

| Permission | Admin | Sales |
|---|---|---|
| `company:view`, `brain:view`, `service:view` | yes | yes |
| `campaign:view/create/edit`, `leads:generate`, `lead:view/print` | yes | yes |
| `outcome:record`, `feedback:answer`, `learning:view`, `dashboard:view` | yes | yes |
| `budget:view-summary` | yes | yes |
| `company:edit`, `brain:edit`, `service:manage` | yes | no |
| `budget:view-full`, `budget:manage` | yes | no |
| `learning:decide`, `user:manage`, `connector:manage` | yes | no |

## Build progress

- [x] **Part 1 — Foundation**: TypeScript, config, errors, logging, validation, health, tests
- [x] **Part 2 — Database**: 22 tables, 24 enums, migration and seed
- [x] **Part 3 — Auth & tenant isolation**: JWT sessions, refresh rotation, permissions
- [x] **Part 4 — Company Brain & services**: AI provider layer, brain CRUD, AI structuring
- [ ] Part 5 — Campaigns, budget & cost estimation
- [ ] Part 6 — Lead generation pipeline
- [ ] Part 7 — Lead list, details & sales copilot
- [ ] Part 8 — Outcomes & adaptive feedback
- [ ] Part 9 — Learning engine
- [ ] Part 10 — Dashboard & KPIs
- [ ] Part 11 — API documentation & handoff
