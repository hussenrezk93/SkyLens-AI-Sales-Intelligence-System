import { pino, type LoggerOptions } from 'pino';
import { env, isProduction, isTest } from '../config/env.js';

/**
 * Structured application logger.
 *
 * BRD 11 (Observability): job timings, connector/provider errors, spend and
 * usage all need to be traceable, so logs are JSON in production and
 * human-readable during local development.
 */

const redactPaths = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body.password',
  'req.body.currentPassword',
  'req.body.newPassword',
  'config_json.apiKey',
  '*.apiKey',
  '*.api_key',
  '*.secret',
  '*.token',
];

const options: LoggerOptions = {
  level: isTest ? 'silent' : env.LOG_LEVEL,
  redact: { paths: redactPaths, censor: '[redacted]' },
  base: { service: 'skylens-sales-api', env: env.NODE_ENV },
  formatters: { level: label => ({ level: label }) },
  timestamp: pino.stdTimeFunctions.isoTime,
};

const usePretty = env.LOG_PRETTY && !isProduction && !isTest;

export const logger = usePretty
  ? pino({
      ...options,
      transport: {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname,service,env' },
      },
    })
  : pino(options);

/** Creates a child logger scoped to one subsystem (e.g. `generation-job`). */
export const childLogger = (scope: string, bindings: Record<string, unknown> = {}) =>
  logger.child({ scope, ...bindings });
