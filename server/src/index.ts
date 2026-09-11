import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './core/logger.js';
import { disconnectDatabase } from './db/prisma.js';
import { recoverOrphanedJobs } from './modules/generation/job-runner.js';
import { assertProductionReadiness } from './config/production-readiness.js';

/**
 * Process entry point: boots the HTTP server and shuts it down cleanly so that
 * in-flight requests finish before the process exits.
 */

// Refuses to start a production process on development settings. Runs before
// the port is bound, so a misconfigured deploy fails immediately and loudly
// rather than serving fabricated answers successfully.
assertProductionReadiness();

const app = createApp();
const server = app.listen(env.PORT, env.HOST, () => {
  logger.info(
    { host: env.HOST, port: env.PORT, apiPrefix: env.API_PREFIX },
    `SkyLens AI Sales API listening on http://${env.HOST}:${env.PORT}${env.API_PREFIX}`,
  );

  // AC-16 - a job that was mid-run when the process died would otherwise sit at
  // RUNNING forever and could never be retried. Its completed leads are already
  // durable, so it becomes PARTIAL and Retry Remaining can pick it up.
  void recoverOrphanedJobs().catch(error => {
    logger.error({ err: error }, 'Failed to recover interrupted generation jobs');
  });
});

server.on('error', error => {
  logger.fatal({ err: error }, 'HTTP server failed to start');
  process.exit(1);
});

const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');

  const force = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  force.unref();

  server.close(async error => {
    if (error) {
      logger.error({ err: error }, 'Error while closing HTTP server');
      process.exit(1);
    }

    try {
      await disconnectDatabase();
    } catch (disconnectError) {
      logger.error({ err: disconnectError }, 'Error while closing the database pool');
    }

    logger.info('Shutdown complete');
    process.exit(0);
  });
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => shutdown(signal));
}

process.on('unhandledRejection', reason => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  shutdown('unhandledRejection');
});

process.on('uncaughtException', error => {
  logger.fatal({ err: error }, 'Uncaught exception');
  shutdown('uncaughtException');
});
