import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { env, isProduction, isTest } from '../config/env.js';
import { logger } from '../core/logger.js';

/**
 * Database access.
 *
 * Prisma 7 connects through a driver adapter, so the pool lives in `pg` and the
 * connection string comes from validated configuration rather than the schema.
 * A single client is shared process-wide; opening more would multiply pools.
 */

let client: PrismaClient | null = null;

function build(): PrismaClient {
  if (!env.DATABASE_URL) {
    throw new Error(
      'DATABASE_URL is not configured. Copy .env.example to .env and point it at your PostgreSQL instance.',
    );
  }

  const adapter = new PrismaPg({
    connectionString: env.DATABASE_URL,
    max: isTest ? 5 : 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  const instance = new PrismaClient({
    adapter,
    log: isProduction
      ? [{ emit: 'event', level: 'warn' }, { emit: 'event', level: 'error' }]
      : [{ emit: 'event', level: 'warn' }, { emit: 'event', level: 'error' }, { emit: 'event', level: 'query' }],
  });

  instance.$on('error', event => logger.error({ scope: 'prisma', target: event.target }, event.message));
  instance.$on('warn', event => logger.warn({ scope: 'prisma', target: event.target }, event.message));

  if (!isProduction && !isTest) {
    instance.$on('query', event => {
      logger.debug({ scope: 'prisma', durationMs: event.duration }, event.query);
    });
  }

  return instance;
}

/** The shared Prisma client, created on first use. */
export function getPrisma(): PrismaClient {
  client ??= build();
  return client;
}

/** Verifies the database is reachable; used by the readiness probe. */
export async function pingDatabase(): Promise<{ ok: true; latencyMs: number }> {
  const startedAt = performance.now();
  await getPrisma().$queryRaw`SELECT 1`;
  return { ok: true, latencyMs: Math.round(performance.now() - startedAt) };
}

/** Closes the pool during graceful shutdown. */
export async function disconnectDatabase(): Promise<void> {
  if (!client) return;
  await client.$disconnect();
  client = null;
}
