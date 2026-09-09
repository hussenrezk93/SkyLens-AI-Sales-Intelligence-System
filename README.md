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
| `GET` | `/api/v1/health` | Liveness probe with runtime details |
| `GET` | `/api/status` | Unversioned alias kept for the scaffold UI |

## Build progress

- [x] **Part 1 — Foundation**: TypeScript, config, errors, logging, validation, health, tests
- [ ] Part 2 — Database (Prisma schema, migrations, seed)
- [ ] Part 3 — Auth & tenant isolation
- [ ] Part 4 — Company Brain & services
- [ ] Part 5 — Campaigns, budget & cost estimation
- [ ] Part 6 — Lead generation pipeline
- [ ] Part 7 — Lead list, details & sales copilot
- [ ] Part 8 — Outcomes & adaptive feedback
- [ ] Part 9 — Learning engine
- [ ] Part 10 — Dashboard & KPIs
- [ ] Part 11 — API documentation & handoff
