import { conflict, notFound, unprocessable } from '../../core/errors.js';
import { childLogger } from '../../core/logger.js';
import { getPrisma } from '../../db/prisma.js';
import { asJson, asJsonObject } from '../../db/json.js';
import { runAi } from '../../ai/run.js';
import { isSimulated } from '../../ai/provider.js';
import {
  structuredBrainSchema,
  type CreateServiceInput,
  type PatchBrainInput,
  type StructuredBrain,
  type UpdateCompanyInput,
  type UpdateServiceInput,
  type UpsertBrainInput,
} from './brain.schemas.js';

/**
 * Company Brain and Service catalogue (BRD 7.1).
 *
 * The Brain is the context every later stage reads: Discovery builds its search
 * strategy from it (FR-DD-01), Scoring measures Customer Fit against it
 * (BRD 7.6), and the Sales Copilot writes from it (BRD 7.10).
 */

const log = childLogger('brain');

/**
 * The stored shape of `profile_json` and `icp_json`.
 *
 * FR-CB-05 is the reason this is a wrapper rather than a flat object: the AI
 * writes to `structured` and may never touch `raw`.
 */
interface Sectioned<T> {
  raw: T;
  structured: unknown;
  structuredAt: string | null;
  model?: string | null;
  simulated?: boolean;
}

const wrap = <T>(raw: T, previous?: Partial<Sectioned<unknown>>): Sectioned<T> => ({
  raw,
  structured: previous?.structured ?? null,
  structuredAt: previous?.structuredAt ?? null,
  model: previous?.model ?? null,
  simulated: previous?.simulated ?? false,
});

const asSectioned = (value: unknown): Partial<Sectioned<unknown>> =>
  asJsonObject(value) as Partial<Sectioned<unknown>>;

// ---------------------------------------------------------------------------
// Company profile
// ---------------------------------------------------------------------------

export async function getCompany(companyId: string) {
  const company = await getPrisma().company.findUnique({
    where: { id: companyId },
    select: {
      id: true,
      name: true,
      industry: true,
      website: true,
      language: true,
      createdAt: true,
      _count: { select: { users: true, services: true, campaigns: true } },
    },
  });

  if (!company) throw notFound('Company not found');
  return company;
}

export async function updateCompany(companyId: string, input: UpdateCompanyInput) {
  return getPrisma().company.update({
    where: { id: companyId },
    data: input,
    select: { id: true, name: true, industry: true, website: true, language: true },
  });
}

// ---------------------------------------------------------------------------
// Company Brain
// ---------------------------------------------------------------------------

export async function getBrain(companyId: string) {
  const brain = await getPrisma().companyBrain.findUnique({ where: { companyId } });

  if (!brain) {
    throw notFound('This company has no brain yet. Create one with PUT /company/brain.', {
      messageAr: 'لم يتم إعداد بيانات الشركة بعد',
    });
  }

  return present(brain);
}

/** Returns the brain, or null when it has not been set up yet. */
export async function findBrain(companyId: string) {
  const brain = await getPrisma().companyBrain.findUnique({ where: { companyId } });
  return brain ? present(brain) : null;
}

function present(brain: {
  id: string;
  companyId: string;
  profileJson: unknown;
  icpJson: unknown;
  inScopeRules: unknown;
  outScopeRules: unknown;
  salesKnowledge: unknown;
  updatedAt: Date;
}) {
  const profile = asSectioned(brain.profileJson);
  const icp = asSectioned(brain.icpJson);

  return {
    id: brain.id,
    companyId: brain.companyId,
    profile: profile.raw ?? null,
    icp: icp.raw ?? null,
    inScopeRules: brain.inScopeRules,
    outScopeRules: brain.outScopeRules,
    salesKnowledge: brain.salesKnowledge,
    /** The AI's derived view, kept separate from what the user typed. */
    structured: {
      profile: profile.structured ?? null,
      icp: icp.structured ?? null,
      generatedAt: profile.structuredAt ?? null,
      model: profile.model ?? null,
      simulated: profile.simulated ?? false,
    },
    isStructured: profile.structured !== null && profile.structured !== undefined,
    updatedAt: brain.updatedAt,
  };
}

/** Creates or fully replaces the brain. Any prior AI structuring is kept. */
export async function upsertBrain(companyId: string, input: UpsertBrainInput) {
  const prisma = getPrisma();
  const existing = await prisma.companyBrain.findUnique({
    where: { companyId },
    select: { profileJson: true, icpJson: true },
  });

  const data = {
    profileJson: asJson(wrap(input.profile, asSectioned(existing?.profileJson))),
    icpJson: asJson(wrap(input.icp, asSectioned(existing?.icpJson))),
    inScopeRules: asJson(input.inScopeRules),
    outScopeRules: asJson(input.outScopeRules),
    salesKnowledge: asJson(input.salesKnowledge ?? {}),
  };

  const brain = await prisma.companyBrain.upsert({
    where: { companyId },
    update: data,
    create: { companyId, ...data },
  });

  log.info({ companyId }, 'Company brain saved');
  return present(brain);
}

/** Replaces only the supplied sections. */
export async function patchBrain(companyId: string, input: PatchBrainInput) {
  const prisma = getPrisma();
  const existing = await prisma.companyBrain.findUnique({ where: { companyId } });

  if (!existing) {
    throw notFound('This company has no brain yet. Create one with PUT /company/brain first.', {
      messageAr: 'لم يتم إعداد بيانات الشركة بعد',
    });
  }

  const data: Record<string, unknown> = {};
  if (input.profile) data.profileJson = asJson(wrap(input.profile, asSectioned(existing.profileJson)));
  if (input.icp) data.icpJson = asJson(wrap(input.icp, asSectioned(existing.icpJson)));
  if (input.inScopeRules) data.inScopeRules = asJson(input.inScopeRules);
  if (input.outScopeRules) data.outScopeRules = asJson(input.outScopeRules);
  if (input.salesKnowledge) data.salesKnowledge = asJson(input.salesKnowledge);

  const brain = await prisma.companyBrain.update({ where: { companyId }, data });
  return present(brain);
}

/**
 * FR-CB-05 — asks the model to turn the form into a structured profile, ICP and
 * search context.
 *
 * The result is written to the `structured` slot only. `raw` is untouched, so
 * re-running this can never lose what the user wrote.
 */
export async function structureBrain(companyId: string) {
  const prisma = getPrisma();

  const [brain, services] = await Promise.all([
    prisma.companyBrain.findUnique({ where: { companyId } }),
    prisma.service.findMany({
      where: { companyId, isActive: true },
      select: { name: true, description: true, problemSolved: true, keyBenefit: true, priceRange: true },
    }),
  ]);

  if (!brain) {
    throw notFound('This company has no brain yet. Create one with PUT /company/brain first.', {
      messageAr: 'لم يتم إعداد بيانات الشركة بعد',
    });
  }

  if (services.length === 0) {
    // BRD 7.1: the form requires at least one service, and structuring without
    // one would produce a search context with nothing to sell.
    throw unprocessable('Add at least one service before structuring the brain', {
      messageAr: 'أضف خدمة واحدة على الأقل قبل تحليل بيانات الشركة',
    });
  }

  const profile = asSectioned(brain.profileJson);
  const icp = asSectioned(brain.icpJson);

  const input = {
    profile: profile.raw ?? {},
    icp: icp.raw ?? {},
    inScope: brain.inScopeRules,
    outScope: brain.outScopeRules,
    salesKnowledge: brain.salesKnowledge,
    services,
  };

  const result = await runAi<StructuredBrain>(
    { companyId },
    {
      operation: 'BRAIN_STRUCTURING',
      tier: 'reasoning',
      schema: structuredBrainSchema,
      schemaName: 'structured_company_brain',
      input,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: `Structure this company's sales context.\n\n${JSON.stringify(input, null, 2)}`,
        },
      ],
    },
  );

  if (!result.data) {
    throw unprocessable('The AI did not return a usable structure. Try again.', {
      messageAr: 'تعذر تحليل بيانات الشركة، حاول مرة أخرى',
      details: { provider: result.provider, model: result.model },
    });
  }

  const structuredAt = new Date().toISOString();
  const meta = { structuredAt, model: result.model, simulated: result.simulated };

  const updated = await prisma.companyBrain.update({
    where: { companyId },
    data: {
      profileJson: asJson({ ...profile, raw: profile.raw ?? {}, structured: result.data, ...meta }),
      icpJson: asJson({ ...icp, raw: icp.raw ?? {}, structured: result.data.idealCustomerProfile, ...meta }),
    },
  });

  log.info(
    { companyId, model: result.model, simulated: result.simulated, cost: result.totalCost },
    'Company brain structured',
  );

  return {
    brain: present(updated),
    meta: {
      provider: result.provider,
      model: result.model,
      simulated: result.simulated,
      costUsd: result.totalCost,
      durationMs: result.durationMs,
    },
  };
}

/**
 * The structuring instruction.
 *
 * The anti-fabrication clause is not decoration: BR-05 forbids inventing data
 * anywhere in the product, and the brain is the seed for every later search — a
 * hallucinated industry here would propagate into real lead generation.
 */
const SYSTEM_PROMPT = [
  'You organise a company\'s own description of itself into a structured sales context.',
  '',
  'Rules:',
  '- Use ONLY what the input contains. Never invent industries, locations, customer',
  '  types, competitors or claims that are not present.',
  '- If something is missing, leave the field empty rather than guessing.',
  '- Reorganise and summarise; do not contradict the input.',
  '- searchContext terms must be usable as literal search queries.',
  '- needIndicators are observable public signals that a company might need this',
  '  service - not assertions that any specific company does.',
  '- Reply in the language of the input.',
].join('\n');

// ---------------------------------------------------------------------------
// Services (FR-CB-02)
// ---------------------------------------------------------------------------

const serviceSelect = {
  id: true,
  name: true,
  description: true,
  priceRange: true,
  problemSolved: true,
  keyBenefit: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { campaigns: true } },
} as const;

export async function listServices(companyId: string, includeInactive: boolean) {
  return getPrisma().service.findMany({
    where: { companyId, ...(includeInactive ? {} : { isActive: true }) },
    select: serviceSelect,
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
  });
}

export async function getService(companyId: string, serviceId: string) {
  const service = await getPrisma().service.findUnique({ where: { id: serviceId }, select: { ...serviceSelect, companyId: true } });

  // A service from another tenant reads as absent, never as forbidden.
  if (!service || service.companyId !== companyId) {
    throw notFound('Service not found', { messageAr: 'الخدمة غير موجودة' });
  }

  const { companyId: _ignored, ...rest } = service;
  return rest;
}

export async function createService(companyId: string, input: CreateServiceInput) {
  const prisma = getPrisma();

  const duplicate = await prisma.service.findFirst({
    where: { companyId, name: input.name },
    select: { id: true },
  });

  if (duplicate) {
    throw conflict('A service with this name already exists', {
      messageAr: 'يوجد خدمة بنفس الاسم',
      details: [{ path: 'name', message: 'Name is already used' }],
    });
  }

  return prisma.service.create({ data: { companyId, ...input }, select: serviceSelect });
}

export async function updateService(companyId: string, serviceId: string, input: UpdateServiceInput) {
  const prisma = getPrisma();
  await getService(companyId, serviceId);

  if (input.name) {
    const duplicate = await prisma.service.findFirst({
      where: { companyId, name: input.name, id: { not: serviceId } },
      select: { id: true },
    });

    if (duplicate) {
      throw conflict('A service with this name already exists', {
        messageAr: 'يوجد خدمة بنفس الاسم',
        details: [{ path: 'name', message: 'Name is already used' }],
      });
    }
  }

  return prisma.service.update({ where: { id: serviceId }, data: input, select: serviceSelect });
}

/**
 * Retires a service.
 *
 * Deactivation rather than deletion: FR-CA-06 and BR-03 rely on a campaign's
 * history staying readable, and a campaign holds a required reference to the
 * service it targeted.
 */
export async function deactivateService(companyId: string, serviceId: string) {
  await getService(companyId, serviceId);

  return getPrisma().service.update({
    where: { id: serviceId },
    data: { isActive: false },
    select: serviceSelect,
  });
}

/** True when the tenant has everything a campaign needs (AC-01). */
export async function getReadiness(companyId: string) {
  const prisma = getPrisma();

  const [brain, activeServices] = await Promise.all([
    prisma.companyBrain.findUnique({ where: { companyId }, select: { profileJson: true, inScopeRules: true } }),
    prisma.service.count({ where: { companyId, isActive: true } }),
  ]);

  const profile = asSectioned(brain?.profileJson);
  const inScopeRules = Array.isArray(brain?.inScopeRules) ? brain.inScopeRules.length : 0;

  const checks = {
    hasBrain: brain !== null && brain !== undefined,
    hasFitRules: inScopeRules > 0,
    hasActiveService: activeServices > 0,
    isStructured: profile.structured !== null && profile.structured !== undefined,
  };

  return {
    ...checks,
    activeServices,
    /** Structuring is recommended, not required, to start a campaign. */
    readyForCampaign: checks.hasBrain && checks.hasFitRules && checks.hasActiveService,
    aiSimulated: isSimulated(),
  };
}
