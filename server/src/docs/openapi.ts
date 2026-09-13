import { z, type ZodType } from 'zod';
import { env } from '../config/env.js';
import { Permission, type PermissionValue } from '../core/permissions.js';
import { ErrorCode } from '../core/errors.js';

/**
 * The OpenAPI 3.1 document.
 *
 * Built from the Zod schemas the routes already validate against, so the
 * contract and the enforcement cannot disagree — a change to a schema changes
 * the docs in the same commit. `docs.test.ts` then checks the document against
 * the live router, so an endpoint added without a docs entry fails the suite
 * rather than quietly going undocumented.
 */

type JsonSchema = Record<string, unknown>;

/**
 * Zod 4 converts natively, so no separate schema-definition library is needed.
 *
 * Dates need help. JSON Schema has no date type, so Zod refuses to guess and
 * throws rather than emitting something wrong. `unrepresentable: 'any'` would
 * silence it by emitting an empty schema, which tells a client nothing — the
 * override says what these fields actually are instead: an ISO date-time string.
 */
function toSchema(schema: ZodType, io: 'input' | 'output' = 'input'): JsonSchema {
  const converted = z.toJSONSchema(schema, {
    io,
    target: 'draft-2020-12',
    unrepresentable: 'any',
    override: context => {
      if (context.zodSchema._zod.def.type === 'date') {
        context.jsonSchema.type = 'string';
        context.jsonSchema.format = 'date-time';
      }
    },
  }) as JsonSchema;

  // OpenAPI carries its own dialect declaration; a per-schema $schema is noise.
  delete converted.$schema;
  return converted;
}

interface OperationInput {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  tag: string;
  summary: string;
  description?: string;
  /** Omitted for the public endpoints; a permission implies a bearer token. */
  permission?: PermissionValue | 'authenticated';
  params?: ZodType;
  query?: ZodType;
  body?: ZodType;
  /** The success shape, when it is worth spelling out. */
  responseExample?: unknown;
  status?: number;
  /** Extra failure modes worth calling out beyond the standard set. */
  errors?: Array<{ status: number; code: string; when: string }>;
}

const operations: OperationInput[] = [];
const register = (operation: OperationInput): void => {
  operations.push(operation);
};

// ---------------------------------------------------------------------------
// Shared schemas
// ---------------------------------------------------------------------------

const errorResponse: JsonSchema = {
  type: 'object',
  required: ['error', 'requestId'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string', enum: Object.values(ErrorCode) },
        message: { type: 'string' },
        messageAr: { type: 'string', description: 'Shown when the UI locale is Arabic (BRD 7.16).' },
        details: { description: 'Field-level issues for a validation failure, or context for the rest.' },
      },
    },
    requestId: { type: 'string', description: 'Matches the x-request-id response header.' },
  },
};

const pageMeta: JsonSchema = {
  type: 'object',
  required: ['page', 'pageSize', 'total', 'totalPages', 'hasNext'],
  properties: {
    page: { type: 'integer' },
    pageSize: { type: 'integer' },
    total: { type: 'integer' },
    totalPages: { type: 'integer' },
    hasNext: { type: 'boolean' },
  },
};

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

async function registerAll(): Promise<void> {
  const auth = await import('../modules/auth/auth.schemas.js');
  const brain = await import('../modules/brain/brain.schemas.js');
  const budget = await import('../modules/budget/budget.schemas.js');
  const campaign = await import('../modules/campaigns/campaign.schemas.js');
  const lead = await import('../modules/leads/lead.schemas.js');
  const outcome = await import('../modules/outcomes/outcome.schemas.js');
  const learning = await import('../modules/learning/learning.schemas.js');
  const dashboard = await import('../modules/dashboard/dashboard.schemas.js');

  // --- Health -------------------------------------------------------------

  register({ method: 'get', path: '/health', tag: 'Health', summary: 'Liveness probe',
    description: 'Reports that the process is up. Never touches the database, so a slow database does not make an orchestrator kill a healthy container.' });

  register({ method: 'get', path: '/ready', tag: 'Health', summary: 'Readiness probe',
    description: 'Verifies the database is reachable and reports its latency.',
    errors: [{ status: 503, code: 'UPSTREAM_UNAVAILABLE', when: 'The database cannot be reached.' }] });

  // --- Authentication -----------------------------------------------------

  register({ method: 'post', path: '/auth/login', tag: 'Authentication', summary: 'Sign in',
    description:
      'Returns the user, their permissions and a token pair. Unknown email and wrong password return the identical error after the identical amount of work, so this endpoint cannot be used to enumerate accounts.',
    body: auth.loginSchema,
    errors: [
      { status: 401, code: 'INVALID_CREDENTIALS', when: 'Wrong email or password.' },
      { status: 403, code: 'FORBIDDEN', when: 'The account or its company is deactivated.' },
      { status: 429, code: 'RATE_LIMITED', when: 'Too many attempts from this IP and email.' },
    ] });

  register({ method: 'post', path: '/auth/refresh', tag: 'Authentication', summary: 'Rotate the token pair',
    description:
      'Refresh tokens rotate on every use. Store the new one and discard the old: presenting a spent token is treated as evidence of a leak and revokes every session for that user.',
    body: auth.refreshSchema });

  register({ method: 'post', path: '/auth/logout', tag: 'Authentication', summary: 'End a session',
    permission: 'authenticated', body: auth.logoutSchema });

  register({ method: 'get', path: '/auth/me', tag: 'Authentication', summary: 'Current user',
    description: 'Includes `permissions` — the authoritative list for enabling or hiding actions in the UI. Do not infer capability from `role`.',
    permission: 'authenticated' });

  register({ method: 'patch', path: '/auth/me', tag: 'Authentication', summary: 'Update own profile',
    permission: 'authenticated', body: auth.updateMeSchema });

  register({ method: 'post', path: '/auth/change-password', tag: 'Authentication', summary: 'Change password',
    description: 'Ends every other session, since a password change usually follows a suspected compromise.',
    permission: 'authenticated', body: auth.changePasswordSchema });

  // --- Users --------------------------------------------------------------

  register({ method: 'get', path: '/users', tag: 'Users', summary: 'List users in this tenant',
    permission: Permission.USER_MANAGE });

  register({ method: 'post', path: '/users', tag: 'Users', summary: 'Create a user',
    permission: Permission.USER_MANAGE, body: auth.createUserSchema, status: 201 });

  register({ method: 'patch', path: '/users/{userId}', tag: 'Users', summary: 'Update a user',
    description: 'A tenant can never be left without an active admin; demoting or deactivating the last one is refused.',
    permission: Permission.USER_MANAGE, params: auth.userIdParams, body: auth.updateUserSchema,
    errors: [{ status: 409, code: 'CONFLICT', when: 'This is the last active admin.' }] });

  // --- Company and brain ---------------------------------------------------

  register({ method: 'get', path: '/company', tag: 'Company', summary: 'Company profile', permission: Permission.COMPANY_VIEW });
  register({ method: 'patch', path: '/company', tag: 'Company', summary: 'Update the company', permission: Permission.COMPANY_EDIT, body: brain.updateCompanySchema });
  register({ method: 'get', path: '/company/readiness', tag: 'Company', summary: 'Can a campaign be started yet?',
    description: 'AC-01 — whether the brain, its fit rules and at least one active service are in place.',
    permission: Permission.COMPANY_VIEW });

  register({ method: 'get', path: '/company/brain', tag: 'Company Brain', summary: 'Read the Company Brain',
    description:
      'The response separates what the user typed (`profile`, `icp`) from what the AI derived (`structured`). FR-CB-05 forbids the AI from overwriting the original input.',
    permission: Permission.BRAIN_VIEW });

  register({ method: 'put', path: '/company/brain', tag: 'Company Brain', summary: 'Create or replace the brain',
    permission: Permission.BRAIN_EDIT, body: brain.upsertBrainSchema });

  register({ method: 'patch', path: '/company/brain', tag: 'Company Brain', summary: 'Replace named sections',
    permission: Permission.BRAIN_EDIT, body: brain.patchBrainSchema });

  register({ method: 'post', path: '/company/brain/structure', tag: 'Company Brain', summary: 'Derive the structured profile and search context',
    description: 'FR-CB-05 — writes only to the `structured` slot, so re-running can never lose what the user wrote.',
    permission: Permission.BRAIN_EDIT });

  // --- Services -----------------------------------------------------------

  register({ method: 'get', path: '/services', tag: 'Services', summary: 'List services', permission: Permission.SERVICE_VIEW, query: brain.serviceListQuery });
  register({ method: 'get', path: '/services/{serviceId}', tag: 'Services', summary: 'One service', permission: Permission.SERVICE_VIEW, params: brain.serviceIdParams });
  register({ method: 'post', path: '/services', tag: 'Services', summary: 'Create a service', permission: Permission.SERVICE_MANAGE, body: brain.createServiceSchema, status: 201 });
  register({ method: 'patch', path: '/services/{serviceId}', tag: 'Services', summary: 'Update a service', permission: Permission.SERVICE_MANAGE, params: brain.serviceIdParams, body: brain.updateServiceSchema });
  register({ method: 'delete', path: '/services/{serviceId}', tag: 'Services', summary: 'Retire a service',
    description: 'Deactivates rather than deletes: a campaign holds a required reference to its service and BR-03 depends on that history staying readable.',
    permission: Permission.SERVICE_MANAGE, params: brain.serviceIdParams });

  // --- Connectors ---------------------------------------------------------

  register({ method: 'get', path: '/connectors', tag: 'Source connectors', summary: 'Connectors available to this tenant',
    description: 'Each reports `scope`: `shared` for a platform connector every tenant may enable and none may edit, `private` for the tenant\'s own.',
    permission: Permission.CAMPAIGN_VIEW });
  register({ method: 'post', path: '/connectors', tag: 'Source connectors', summary: 'Create a private connector', permission: Permission.CONNECTOR_MANAGE, body: campaign.createConnectorSchema, status: 201 });
  register({ method: 'patch', path: '/connectors/{connectorId}', tag: 'Source connectors', summary: 'Update a connector', permission: Permission.CONNECTOR_MANAGE, params: campaign.connectorIdParams, body: campaign.updateConnectorSchema });

  // --- Campaigns ----------------------------------------------------------

  register({ method: 'get', path: '/campaigns', tag: 'Campaigns', summary: 'List campaigns', permission: Permission.CAMPAIGN_VIEW, query: campaign.campaignListQuery });
  register({ method: 'post', path: '/campaigns', tag: 'Campaigns', summary: 'Create a campaign',
    description: 'FR-CA-02. Creating a campaign never starts generation — BR-12 reserves that for an explicit Generate Leads press.',
    permission: Permission.CAMPAIGN_CREATE, body: campaign.createCampaignSchema, status: 201 });
  register({ method: 'get', path: '/campaigns/{campaignId}', tag: 'Campaigns', summary: 'One campaign with its sources', permission: Permission.CAMPAIGN_VIEW, params: campaign.campaignIdParams });
  register({ method: 'patch', path: '/campaigns/{campaignId}', tag: 'Campaigns', summary: 'Edit a campaign',
    description: 'Refused once the campaign has generated its first lead: changing the targeting under leads found with different filters would make its own history misleading.',
    permission: Permission.CAMPAIGN_EDIT, params: campaign.campaignIdParams, body: campaign.updateCampaignSchema,
    errors: [{ status: 409, code: 'CONFLICT', when: 'The campaign has already generated leads.' }] });
  register({ method: 'delete', path: '/campaigns/{campaignId}', tag: 'Campaigns', summary: 'Archive a campaign',
    description: 'Archives, never deletes — BR-03 needs the previous-contact context to survive.',
    permission: Permission.CAMPAIGN_EDIT, params: campaign.campaignIdParams });
  register({ method: 'get', path: '/campaigns/{campaignId}/estimate', tag: 'Campaigns', summary: 'Pre-Generate estimate',
    description:
      'FR-CA-04 / AC-03 — what the run would cost, how long it would take, and whether the budget allows it. `rate.basis` is `initial` while the figure is a configured assumption and `learned` once it is a rolling average of real cost; show `approximate` rather than presenting a seeded guess as a measurement.',
    permission: Permission.CAMPAIGN_VIEW, params: campaign.campaignIdParams, query: campaign.estimateQuery });
  register({ method: 'put', path: '/campaigns/{campaignId}/sources', tag: 'Campaigns', summary: 'Set which connectors this campaign searches', permission: Permission.CAMPAIGN_EDIT, params: campaign.campaignIdParams, body: campaign.setCampaignSourcesSchema });

  // --- Generation ---------------------------------------------------------

  const campaignIdParam = z.object({ campaignId: z.string().uuid() });
  const jobIdParam = z.object({ jobId: z.string().uuid() });

  register({ method: 'post', path: '/campaigns/{campaignId}/generate', tag: 'Generation', summary: 'Generate Leads',
    description:
      'BR-12 — the only way generation starts. Returns 202 immediately; the work runs detached so finished leads appear while the rest are still processing (FR-GN-04). Pass `idempotencyKey` so a double-clicked button returns the original job instead of paying twice.',
    permission: Permission.LEADS_GENERATE, params: campaignIdParam, status: 202,
    body: z.object({ idempotencyKey: z.string().min(8).max(120).optional() }),
    errors: [
      { status: 402, code: 'BUDGET_EXCEEDED', when: 'The run would pass the monthly limit or hard cap (BR-15).' },
      { status: 409, code: 'CONFLICT', when: 'A job is already running for this campaign.' },
    ] });

  register({ method: 'get', path: '/campaigns/{campaignId}/jobs', tag: 'Generation', summary: 'Recent jobs for a campaign', permission: Permission.CAMPAIGN_VIEW, params: campaignIdParam });
  register({ method: 'get', path: '/jobs/{jobId}', tag: 'Generation', summary: 'Job progress',
    description:
      'Poll this while a job runs. `progress` is the X/Y Leads Ready indicator (FR-GN-03). `estimatedSecondsRemaining` is null until the job\'s own pace can be measured — an estimate made before it started says nothing about how the sources are responding today.',
    permission: Permission.CAMPAIGN_VIEW, params: jobIdParam });
  register({ method: 'post', path: '/jobs/{jobId}/retry', tag: 'Generation', summary: 'Retry Remaining',
    description: 'FR-GN-06 / AC-16 — continues the same job, so finished leads are never generated or paid for twice.',
    permission: Permission.LEADS_GENERATE, params: jobIdParam, status: 202 });
  register({ method: 'post', path: '/jobs/{jobId}/stop', tag: 'Generation', summary: 'Stop a running job',
    description: 'Completed leads are kept and the job becomes PARTIAL, ready for Retry Remaining.',
    permission: Permission.LEADS_GENERATE, params: jobIdParam });
  register({ method: 'get', path: '/jobs/{jobId}/source-runs', tag: 'Generation', summary: 'What each connector was asked and returned',
    description: 'BRD 17 — the auditable Source Run trail, including failures.',
    permission: Permission.CAMPAIGN_VIEW, params: jobIdParam });

  // --- Leads --------------------------------------------------------------

  register({ method: 'get', path: '/leads', tag: 'Leads', summary: 'Leads across every campaign', permission: Permission.LEAD_VIEW, query: lead.leadListQuery });
  register({ method: 'get', path: '/campaigns/{campaignId}/leads', tag: 'Leads', summary: 'Leads in one campaign',
    description: 'Sorted by score descending by default (BRD 7.9). A lead with no contact returns `contactFound: false` and `decisionMakerLabel: "Not Found"` — absence is stated, never filled in (BR-05).',
    permission: Permission.LEAD_VIEW, params: lead.campaignIdParams, query: lead.leadListQuery });
  register({ method: 'get', path: '/campaigns/{campaignId}/leads/print', tag: 'Leads', summary: 'Printable list',
    description: 'Every match rather than one page, capped at 500, and says so when it truncates.',
    permission: Permission.LEAD_PRINT, params: lead.campaignIdParams, query: lead.leadListQuery });
  register({ method: 'get', path: '/leads/{campaignLeadId}', tag: 'Leads', summary: 'Full lead detail',
    description: 'AC-09 — overview, Why this Lead with the per-factor breakdown, sourced evidence, contacts, copilot, timeline, and every other campaign this business has appeared in (AC-08).',
    permission: Permission.LEAD_VIEW, params: lead.leadIdParams });
  register({ method: 'patch', path: '/leads/{campaignLeadId}', tag: 'Leads', summary: 'Move the sales state, or add a note',
    description: 'Accepts only the state and a note. There is no score field: BR-02 forbids manual score changes, so sending one is a 400 rather than a silent no-op.',
    permission: Permission.LEAD_VIEW, params: lead.leadIdParams, body: lead.updateLeadSchema });
  register({ method: 'post', path: '/leads/{campaignLeadId}/copilot', tag: 'Leads', summary: 'Sales Copilot',
    description:
      'BRD 7.10 — a suggested opening, discovery questions, possible pain points and likely objections. BRD 12 requires these to read as inferences, so every pain point carries the reason it is suspected and the response carries `disclaimer`/`disclaimerAr`; show them. Cached for a week because regeneration is a paid call — it is a POST for that reason.',
    permission: Permission.LEAD_VIEW, params: lead.leadIdParams, query: lead.copilotQuery });

  // --- Outcomes and feedback ----------------------------------------------

  register({ method: 'post', path: '/leads/{campaignLeadId}/outcomes', tag: 'Outcomes', summary: 'Record an outcome',
    description:
      'BRD 7.11. BR-08 is the rule to know: NO_ANSWER and COULD_NOT_REACH move the lead to CONTACT_ATTEMPTED, never CLOSED_LOST. Nobody said no — the phone rang out. FOLLOW_UP requires a future `followUpAt` (AC-10).',
    permission: Permission.OUTCOME_RECORD, params: outcome.leadIdParams, body: outcome.recordOutcomeSchema, status: 201 });
  register({ method: 'get', path: '/leads/{campaignLeadId}/outcomes', tag: 'Outcomes', summary: 'Outcomes for one lead', permission: Permission.LEAD_VIEW, params: outcome.leadIdParams });
  register({ method: 'get', path: '/outcomes/{outcomeId}', tag: 'Outcomes', summary: 'One outcome with its session', permission: Permission.LEAD_VIEW, params: outcome.outcomeIdParams });
  register({ method: 'patch', path: '/outcomes/{outcomeId}', tag: 'Outcomes', summary: 'Amend the reason or note',
    description: 'The outcome type is not editable — changing Won to Lost would rewrite history the learning engine has already read. Record a new outcome instead.',
    permission: Permission.OUTCOME_RECORD, params: outcome.outcomeIdParams,
    body: z.object({ reasonCode: outcome.reasonCode.optional(), freeTextNote: z.string().max(4000).optional() }) });
  register({ method: 'get', path: '/follow-ups', tag: 'Outcomes', summary: 'Follow-ups coming due',
    permission: Permission.LEAD_VIEW, query: z.object({ withinDays: z.coerce.number().int().min(0).max(365).default(7) }) });

  register({ method: 'get', path: '/outcomes/{outcomeId}/feedback', tag: 'Adaptive feedback', summary: 'The session for an outcome', permission: Permission.FEEDBACK_ANSWER, params: outcome.outcomeIdParams });
  register({ method: 'post', path: '/feedback/{sessionId}/start', tag: 'Adaptive feedback', summary: 'Plan the questions',
    description:
      'BRD 7.12 — the questions depend on what happened. An unanswered call is asked about the contact channel and never about price or objections, because nobody spoke to anyone. Two or three questions is normal, five is the ceiling (BR-09). Idempotent: a started session is returned as is.',
    permission: Permission.FEEDBACK_ANSWER, params: outcome.sessionIdParams });
  register({ method: 'get', path: '/feedback/{sessionId}', tag: 'Adaptive feedback', summary: 'Current state and next question', permission: Permission.FEEDBACK_ANSWER, params: outcome.sessionIdParams });
  register({ method: 'post', path: '/feedback/{sessionId}/answer', tag: 'Adaptive feedback', summary: 'Answer the current question',
    description: 'The response carries the next question, or the finished classification. When a required reason is genuinely ambiguous the agent asks one clarification rather than guessing (BRD 10).',
    permission: Permission.FEEDBACK_ANSWER, params: outcome.sessionIdParams, body: outcome.answerSchema });
  register({ method: 'post', path: '/feedback/{sessionId}/skip', tag: 'Adaptive feedback', summary: 'Abandon the feedback',
    description: 'BRD 10 — the outcome is kept and no learning signal is emitted. A signal with no reason behind it is the noise BR-10 exists to keep out.',
    permission: Permission.FEEDBACK_ANSWER, params: outcome.sessionIdParams });

  // --- Budget -------------------------------------------------------------

  register({ method: 'get', path: '/budget', tag: 'Budget', summary: 'This month\'s budget',
    description: 'BRD 5 — Admin sees the full picture; Sales sees `utilisationPercent`, `status` and `hasRemainingBudget` without absolute amounts.',
    permission: Permission.BUDGET_VIEW_SUMMARY });
  register({ method: 'put', path: '/budget', tag: 'Budget', summary: 'Set the monthly limit and hard cap', permission: Permission.BUDGET_MANAGE, body: budget.upsertBudgetSchema });
  register({ method: 'get', path: '/budget/usage', tag: 'Budget', summary: 'Spend per operation',
    description: 'BRD 7.15 — tokens, search calls and cost kept as separate components.',
    permission: Permission.BUDGET_VIEW_FULL });
  register({ method: 'get', path: '/budget/calculator', tag: 'Budget', summary: 'Budget-to-Leads calculator',
    description: 'BRD 7.3 — how many leads a monthly budget buys, per day, week and month.',
    permission: Permission.BUDGET_VIEW_SUMMARY, query: budget.calculatorQuery });

  // --- Learning -----------------------------------------------------------

  register({ method: 'get', path: '/learning/summary', tag: 'Learning', summary: 'Signal counts and the pattern ladder', permission: Permission.LEARNING_VIEW });
  register({ method: 'get', path: '/learning/insights', tag: 'Learning', summary: 'Patterns',
    description: '`?reviewableOnly=true` returns only what an Admin can act on. Each carries `canAccept` and, when it cannot be accepted, `blockedReason` saying what is still missing.',
    permission: Permission.LEARNING_VIEW, query: learning.insightListQuery });
  register({ method: 'get', path: '/learning/insights/{insightId}', tag: 'Learning', summary: 'One pattern with its evidence', permission: Permission.LEARNING_VIEW, params: learning.insightIdParams });
  register({ method: 'get', path: '/learning/signals', tag: 'Learning', summary: 'Raw signals', permission: Permission.LEARNING_VIEW, query: learning.signalListQuery });
  register({ method: 'post', path: '/learning/insights/{insightId}/decision', tag: 'Learning', summary: 'Accept or ignore a pattern',
    description:
      'BR-11 / AC-13 — accepting is the only thing that lets the engine change how the product searches or scores, and only a CONFIRMED_INSIGHT can be accepted. Ignoring works at any stage. `ruleOverride` accepts the evidence while softening what the rule does.',
    permission: Permission.LEARNING_DECIDE, params: learning.insightIdParams, body: learning.decideSchema,
    errors: [{ status: 409, code: 'CONFLICT', when: 'Already decided, or not enough evidence to accept.' }] });
  register({ method: 'post', path: '/learning/insights/{insightId}/revert', tag: 'Learning', summary: 'Reverse a decision',
    description: 'An accepted rule that turns out to be wrong has to be revocable, or the governance is a one-way door.',
    permission: Permission.LEARNING_DECIDE, params: learning.insightIdParams });
  register({ method: 'post', path: '/learning/recompute', tag: 'Learning', summary: 'Re-aggregate every cluster', permission: Permission.LEARNING_DECIDE });

  // --- Dashboard ----------------------------------------------------------

  register({ method: 'get', path: '/dashboard', tag: 'Dashboard', summary: 'All five BRD 7.14 domains',
    description: 'Simulated leads are excluded by default (BR-05); `range.includesSimulated` always states which way it was computed. `aiUsage` is null for a sales user (BRD 5).',
    permission: Permission.DASHBOARD_VIEW, query: dashboard.dashboardQuery });
  register({ method: 'get', path: '/dashboard/accuracy', tag: 'Dashboard', summary: 'Sales-Validated Lead Accuracy',
    description:
      'AC-14 — the headline KPI. Unreviewed leads are excluded from the denominator, and a lead nobody could reach was never reviewed (BR-08). With nothing reviewed the value is null rather than 0, because a fresh pilot showing 0% would read as failure rather than absence.',
    permission: Permission.DASHBOARD_VIEW, query: dashboard.dashboardQuery });
}

// ---------------------------------------------------------------------------
// Document assembly
// ---------------------------------------------------------------------------

function buildOperation(operation: OperationInput): JsonSchema {
  const parameters: JsonSchema[] = [];

  if (operation.params) {
    const schema = toSchema(operation.params);
    for (const [name, property] of Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>)) {
      parameters.push({ name, in: 'path', required: true, schema: property });
    }
  }

  if (operation.query) {
    const schema = toSchema(operation.query);
    const required = new Set((schema.required ?? []) as string[]);
    for (const [name, property] of Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>)) {
      parameters.push({
        name,
        in: 'query',
        // A field with a default is not something the caller must supply.
        required: required.has(name) && property.default === undefined,
        schema: property,
        ...(property.description ? { description: property.description } : {}),
      });
    }
  }

  const responses: JsonSchema = {
    [String(operation.status ?? 200)]: {
      description: 'Success',
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              data: { description: 'The payload.' },
              meta: { ...pageMeta, description: 'Present on list endpoints.' },
            },
            required: ['data'],
          },
        },
      },
    },
    400: { description: 'Validation failed', content: { 'application/json': { schema: errorResponse } } },
  };

  if (operation.permission) {
    responses['401'] = { description: 'Missing or expired access token', content: { 'application/json': { schema: errorResponse } } };
  }
  if (operation.permission && operation.permission !== 'authenticated') {
    responses['403'] = { description: `Requires the \`${operation.permission}\` permission`, content: { 'application/json': { schema: errorResponse } } };
  }
  if (operation.params) {
    responses['404'] = {
      description: 'Not found — or owned by another tenant, which is deliberately indistinguishable',
      content: { 'application/json': { schema: errorResponse } },
    };
  }

  for (const error of operation.errors ?? []) {
    responses[String(error.status)] = {
      description: `${error.code} — ${error.when}`,
      content: { 'application/json': { schema: errorResponse } },
    };
  }

  const permissionNote =
    operation.permission && operation.permission !== 'authenticated'
      ? `\n\n**Permission:** \`${operation.permission}\``
      : '';

  return {
    tags: [operation.tag],
    summary: operation.summary,
    ...(operation.description || permissionNote
      ? { description: `${operation.description ?? ''}${permissionNote}`.trim() }
      : {}),
    ...(operation.permission ? { security: [{ bearerAuth: [] }] } : { security: [] }),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...(operation.body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: toSchema(operation.body) } },
          },
        }
      : {}),
    responses,
  };
}

let cached: JsonSchema | null = null;

export async function getOpenApiDocument(): Promise<JsonSchema> {
  if (cached) return cached;

  operations.length = 0;
  await registerAll();

  const paths: JsonSchema = {};
  for (const operation of operations) {
    const entry = (paths[operation.path] ??= {}) as JsonSchema;
    entry[operation.method] = buildOperation(operation);
  }

  cached = {
    openapi: '3.1.0',
    info: {
      title: 'SkyLens AI Sales Intelligence API',
      version: '0.1.0',
      description: [
        'Multi-tenant B2B sales intelligence: lead discovery, evidence-backed verification,',
        'explainable scoring, a sales copilot, adaptive feedback and a governed learning loop.',
        '',
        '## Response envelope',
        '',
        'Success: `{ "data": ... }`, with `meta` on list endpoints.',
        'Failure: `{ "error": { "code", "message", "messageAr?", "details?" }, "requestId" }`.',
        '',
        'Branch on `error.code`, never on the message text. Every response carries an',
        '`x-request-id` header — quote it in bug reports.',
        '',
        '## Sessions',
        '',
        'Sign in at `POST /auth/login`, then send `Authorization: Bearer <accessToken>`.',
        'Access tokens live 15 minutes; on a 401 call `/auth/refresh` and retry.',
        'Refresh tokens rotate on every use — **store the new one and discard the old**,',
        'because presenting a spent token is treated as a leak and revokes every session.',
        '',
        '## Permissions',
        '',
        '`user.permissions` from `/auth/me` is the authoritative list for enabling or hiding',
        'actions. Do not infer capability from `role`. No role can edit a score: BR-02 forbids',
        'manual score changes for everyone, so the capability does not exist.',
        '',
        '## Tenant isolation',
        '',
        "A resource belonging to another tenant answers **404, not 403** — confirming that an",
        'id exists but belongs to someone else would itself be a leak.',
      ].join('\n'),
    },
    servers: [{ url: env.API_PREFIX, description: 'This server' }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
      schemas: { Error: errorResponse, PageMeta: pageMeta },
    },
    security: [{ bearerAuth: [] }],
    tags: [
      { name: 'Health', description: 'Liveness and readiness.' },
      { name: 'Authentication', description: 'Sessions and the current user.' },
      { name: 'Users', description: 'User administration (Admin only).' },
      { name: 'Company', description: 'The tenant profile and its readiness.' },
      { name: 'Company Brain', description: 'BRD 7.1 — who the tenant is, what it sells, who fits.' },
      { name: 'Services', description: 'The service catalogue. One service per campaign (FR-CB-02).' },
      { name: 'Source connectors', description: 'BRD 7.4 — pluggable search sources.' },
      { name: 'Campaigns', description: 'BRD 7.2 — targeting, quality mode and the pre-Generate estimate.' },
      { name: 'Generation', description: 'BRD 7.8 — asynchronous generation with progressive results.' },
      { name: 'Leads', description: 'BRD 7.9 and 7.10 — the sales workspace.' },
      { name: 'Outcomes', description: 'BRD 7.11 — what happened after contact.' },
      { name: 'Adaptive feedback', description: 'BRD 7.12 — questions that depend on the outcome.' },
      { name: 'Budget', description: 'BRD 7.3 and 7.15 — spend, caps and the leads calculator.' },
      { name: 'Learning', description: 'BRD 7.13 — patterns, Admin governance and accepted rules.' },
      { name: 'Dashboard', description: 'BRD 7.14 — KPIs, including the headline accuracy metric.' },
    ],
    paths,
  };

  return cached;
}

/** Test seam: drops the memoised document so a change is picked up. */
export function resetOpenApiDocument(): void {
  cached = null;
}

/** The paths the document claims to describe, for the drift check. */
export async function documentedOperations(): Promise<Array<{ method: string; path: string }>> {
  await getOpenApiDocument();
  return operations.map(operation => ({ method: operation.method.toUpperCase(), path: operation.path }));
}
