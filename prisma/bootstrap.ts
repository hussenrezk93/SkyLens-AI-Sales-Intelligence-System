import { randomBytes, scryptSync } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../server/src/generated/prisma/client.js';

/**
 * Production bootstrap.
 *
 * Creates one tenant and one admin, and nothing else. No sample services, no
 * demo campaigns, no leads — a production database should contain only what the
 * business actually put there, and seeded fiction is exactly the kind of thing
 * that survives into a report six months later.
 *
 * Everything comes from the environment so no credential is ever committed:
 *
 *   BOOTSTRAP_COMPANY_NAME   the tenant to create
 *   BOOTSTRAP_ADMIN_NAME     the first administrator
 *   BOOTSTRAP_ADMIN_EMAIL
 *   BOOTSTRAP_ADMIN_PASSWORD at least 12 characters
 *   BOOTSTRAP_LANGUAGE       AR or EN, default AR
 *
 * Re-runnable: if the tenant or the admin already exists, nothing is changed.
 */

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is not set.');
}

const required = (name: string): string => {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`${name} is required. See the comment at the top of prisma/bootstrap.ts.`);
  }
  return value.trim();
};

const companyName = required('BOOTSTRAP_COMPANY_NAME');
const adminName = required('BOOTSTRAP_ADMIN_NAME');
const adminEmail = required('BOOTSTRAP_ADMIN_EMAIL').toLowerCase();
const adminPassword = required('BOOTSTRAP_ADMIN_PASSWORD');
const language = (process.env.BOOTSTRAP_LANGUAGE ?? 'AR').toUpperCase() === 'EN' ? 'EN' : 'AR';

if (adminPassword.length < 12) {
  throw new Error('BOOTSTRAP_ADMIN_PASSWORD must be at least 12 characters.');
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

/** Matches `server/src/core/password.ts` exactly. */
function hashPassword(plain: string): string {
  const N = 16384;
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const derived = scryptSync(plain, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

async function main(): Promise<void> {
  const existingAdmin = await prisma.user.findUnique({ where: { email: adminEmail }, select: { id: true } });

  if (existingAdmin) {
    console.log(`${adminEmail} already exists. Nothing to do.`);
    return;
  }

  const company =
    (await prisma.company.findFirst({ where: { name: companyName }, select: { id: true, name: true } })) ??
    (await prisma.company.create({
      data: { name: companyName, language },
      select: { id: true, name: true },
    }));

  await prisma.user.create({
    data: {
      companyId: company.id,
      name: adminName,
      email: adminEmail,
      passwordHash: hashPassword(adminPassword),
      role: 'ADMIN',
      language,
    },
  });

  console.log(`Tenant "${company.name}" is ready with admin ${adminEmail}.`);
  console.log('');
  console.log('Next, signed in as that admin:');
  console.log('  1. PUT  /api/v1/company/brain   — the profile, ICP and fit rules (BRD 7.1)');
  console.log('  2. POST /api/v1/services        — at least one service (FR-CB-02)');
  console.log('  3. PUT  /api/v1/budget          — the monthly limit and hard cap (BRD 7.15)');
  console.log('  4. POST /api/v1/connectors      — the sources this tenant may search');
  console.log('');
  console.log('Change the bootstrap password after the first sign-in.');
}

main()
  .catch(error => {
    console.error('Bootstrap failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
