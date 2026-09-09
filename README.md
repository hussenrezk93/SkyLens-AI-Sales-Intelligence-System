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

## Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/health` | Liveness — process is up (never touches the database) |
| `GET` | `/api/v1/ready` | Readiness — verifies the database is reachable |
| `GET` | `/api/status` | Unversioned alias kept for the scaffold UI |

## Build progress

- [x] **Part 1 — Foundation**: TypeScript, config, errors, logging, validation, health, tests
- [x] **Part 2 — Database**: 22 tables, 24 enums, migration and seed
- [ ] Part 3 — Auth & tenant isolation
- [ ] Part 4 — Company Brain & services
- [ ] Part 5 — Campaigns, budget & cost estimation
- [ ] Part 6 — Lead generation pipeline
- [ ] Part 7 — Lead list, details & sales copilot
- [ ] Part 8 — Outcomes & adaptive feedback
- [ ] Part 9 — Learning engine
- [ ] Part 10 — Dashboard & KPIs
- [ ] Part 11 — API documentation & handoff
