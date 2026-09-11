import { randomBytes, scryptSync } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../server/src/generated/prisma/client.js';

/**
 * Development seed.
 *
 * Creates SkyLens as the first tenant (BRD 1: the product runs internally
 * before it is opened to other companies), one admin and one sales user, a
 * company brain, two services, the current month's budget and the shared source
 * connectors listed in FR-DD-03.
 *
 * Re-runnable: every write is an upsert keyed on natural identifiers.
 */

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env before seeding.');
}

/**
 * This seed writes demo data — a fictional tenant, sample services, a budget.
 * That is useful in development and actively harmful in production, where
 * invented rows survive into reports and nobody remembers they were seeded.
 *
 * Use `npm run db:bootstrap` for a real deployment: it creates one tenant and
 * one admin from environment variables, and nothing else.
 */
if (process.env.NODE_ENV === 'production') {
  throw new Error(
    'Refusing to seed demo data into a production database. Use `npm run db:bootstrap` instead.',
  );
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

/**
 * Password hashing (scrypt, from Node's own crypto) — no native build step and
 * no third-party dependency for a security-critical primitive.
 * Format: scrypt$N$r$p$<salt-b64>$<hash-b64>
 */
function hashPassword(plain: string): string {
  const N = 16384;
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const derived = scryptSync(plain, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

/** First day of the current month, at UTC midnight — the budget period key. */
function currentMonth(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

async function main(): Promise<void> {
  console.log('Seeding SkyLens AI Sales Intelligence...');

  // --- Tenant --------------------------------------------------------------
  const company = await prisma.company.upsert({
    where: { id: '01890000-0000-7000-8000-000000000001' },
    update: {},
    create: {
      id: '01890000-0000-7000-8000-000000000001',
      name: 'SkyLens Media Agency',
      industry: 'Marketing & Media',
      website: 'https://skylens.agency',
      language: 'AR',
    },
  });
  console.log(`  tenant: ${company.name}`);

  // --- Users ---------------------------------------------------------------
  const admin = await prisma.user.upsert({
    where: { email: 'admin@skylens.local' },
    update: { companyId: company.id, role: 'ADMIN', isActive: true },
    create: {
      companyId: company.id,
      name: 'SkyLens Admin',
      email: 'admin@skylens.local',
      passwordHash: hashPassword('Admin!2345'),
      role: 'ADMIN',
      language: 'AR',
    },
  });

  await prisma.user.upsert({
    where: { email: 'sales@skylens.local' },
    update: { companyId: company.id, role: 'SALES', isActive: true },
    create: {
      companyId: company.id,
      name: 'SkyLens Sales',
      email: 'sales@skylens.local',
      passwordHash: hashPassword('Sales!2345'),
      role: 'SALES',
      language: 'AR',
    },
  });
  console.log('  users: admin@skylens.local / sales@skylens.local');

  // --- Company Brain (BRD 7.1) --------------------------------------------
  // `raw` is what a human typed; `structured` is what the AI derived from it.
  // FR-CB-05 requires both to survive — the AI never overwrites the original.
  await prisma.companyBrain.upsert({
    where: { companyId: company.id },
    update: {},
    create: {
      companyId: company.id,
      profileJson: {
        raw: {
          name: 'SkyLens Media Agency',
          industry: 'Marketing & Media',
          description:
            'Full-service media agency delivering brand campaigns, content production and performance marketing for B2B and B2C clients across the MENA region.',
          websites: ['https://skylens.agency'],
          businessModel: 'B2B',
          targetSummary:
            'Growing companies that already invest in marketing but lack in-house creative and media-buying capacity.',
        },
        structured: null,
        structuredAt: null,
      },
      icpJson: {
        raw: {
          customerType: 'B2B',
          industries: ['Retail', 'Real Estate', 'Healthcare', 'Education', 'Hospitality'],
          companySizes: ['11-50', '51-200', '201-500'],
          locations: ['Egypt', 'Saudi Arabia', 'United Arab Emirates'],
          importantTraits: [
            'Has an active website or social presence',
            'Runs paid campaigns or has recently launched a product',
            'Has a marketing budget but no in-house creative team',
          ],
        },
        structured: null,
      },
      inScopeRules: [
        { dimension: 'industry', operator: 'in', values: ['Retail', 'Real Estate', 'Healthcare', 'Education', 'Hospitality'], weight: 1 },
        { dimension: 'companySize', operator: 'in', values: ['11-50', '51-200', '201-500'], weight: 0.8 },
        { dimension: 'location', operator: 'in', values: ['Egypt', 'Saudi Arabia', 'United Arab Emirates'], weight: 0.9 },
      ],
      outScopeRules: [
        { dimension: 'industry', operator: 'in', values: ['Government', 'Defense'], reason: 'Procurement cycles are outside the agency model' },
        { dimension: 'companySize', operator: 'in', values: ['1-10'], reason: 'Budget rarely supports a retained engagement' },
        { dimension: 'hasInHouseAgency', operator: 'equals', values: [true], reason: 'Already served internally' },
      ],
      salesKnowledge: {
        sellingPoints: [
          'One team covers strategy, creative production and media buying',
          'Arabic-first creative built for MENA audiences',
          'Performance reporting tied to pipeline, not impressions',
        ],
        commonObjections: [
          { objection: 'We already work with an agency', guidance: 'Ask what is not being covered today, and offer a scoped pilot on that gap.' },
          { objection: 'Too expensive', guidance: 'Reframe on cost per qualified lead rather than monthly retainer.' },
          { objection: 'We handle it in-house', guidance: 'Position as overflow capacity for production peaks.' },
        ],
        pastWinnerPatterns: [
          'Recently launched a new branch or product line',
          'Actively hiring marketing roles',
          'Running ads with weak creative quality',
        ],
        competitors: ['Local boutique agencies', 'Freelance media buyers'],
      },
    },
  });
  console.log('  company brain: profile, ICP, fit rules and sales knowledge');

  // --- Services (BRD 7.1, FR-CB-02) ---------------------------------------
  const services = [
    {
      name: 'Performance Marketing Retainer',
      description: 'Monthly paid-media management across Meta, Google and TikTok with creative production included.',
      priceRange: '$2,000 - $8,000 / month',
      problemSolved: 'Marketing spend that produces impressions but no measurable pipeline.',
      keyBenefit: 'A single team owns creative and media buying, so testing cycles are days rather than weeks.',
    },
    {
      name: 'Brand Identity & Content Production',
      description: 'Brand system, key visuals and a quarterly content library for social and web.',
      priceRange: '$5,000 - $25,000 / project',
      problemSolved: 'Inconsistent brand presentation that undermines trust with enterprise buyers.',
      keyBenefit: 'A reusable content system instead of one-off deliverables.',
    },
  ];

  for (const service of services) {
    await prisma.service.upsert({
      where: { companyId_name: { companyId: company.id, name: service.name } },
      update: {},
      create: { companyId: company.id, ...service },
    });
  }
  console.log(`  services: ${services.length}`);

  // --- Budget for the current month (BRD 7.15) ----------------------------
  await prisma.budget.upsert({
    where: { companyId_month: { companyId: company.id, month: currentMonth() } },
    update: {},
    create: {
      companyId: company.id,
      month: currentMonth(),
      monthlyLimit: 300,
      hardLimit: 350,
      currency: 'USD',
    },
  });
  console.log('  budget: 300 USD/month, hard cap 350 USD');

  // --- Shared source connectors (FR-DD-02, FR-DD-03) ----------------------
  // company_id is NULL: these are platform-level connectors any tenant may
  // enable on a campaign. Credentials live in configuration, never inline.
  const connectors = [
    { name: 'Web Search', provider: 'WEB_SEARCH' as const, config: { rateLimitPerMinute: 60, maxResultsPerQuery: 20 } },
    { name: 'Company Website Reader', provider: 'COMPANY_WEBSITE' as const, config: { rateLimitPerMinute: 30, respectRobotsTxt: true } },
    { name: 'Business Directories', provider: 'BUSINESS_DIRECTORY' as const, config: { rateLimitPerMinute: 20 } },
    { name: 'Maps & Business Database', provider: 'MAPS_BUSINESS_DATABASE' as const, config: { rateLimitPerMinute: 30 } },
    { name: 'Public Business API', provider: 'PUBLIC_BUSINESS_API' as const, config: { rateLimitPerMinute: 20 } },
  ];

  for (const connector of connectors) {
    const existing = await prisma.sourceConnector.findFirst({
      where: { companyId: null, name: connector.name },
    });

    if (existing) continue;

    await prisma.sourceConnector.create({
      data: {
        companyId: null,
        name: connector.name,
        provider: connector.provider,
        status: 'ACTIVE',
        config: connector.config,
      },
    });
  }
  console.log(`  source connectors: ${connectors.length} shared`);

  console.log(`\nDone. Sign in as ${admin.email} with the password from prisma/seed.ts.`);
}

main()
  .catch(error => {
    console.error('Seeding failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
