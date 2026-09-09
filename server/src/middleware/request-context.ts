import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { pinoHttp } from 'pino-http';
import { logger } from '../core/logger.js';
import { isTest } from '../config/env.js';

/**
 * Assigns a correlation id to every request and echoes it back so a client
 * error report can be traced to the exact server-side log lines.
 */
export function requestId(request: Request, response: Response, next: NextFunction): void {
  const incoming = request.get('x-request-id');
  request.id = incoming && incoming.length <= 128 ? incoming : randomUUID();
  response.setHeader('x-request-id', request.id);
  next();
}

/** HTTP access logging. Health checks are dropped to keep the log readable. */
export const httpLogger = pinoHttp({
  logger,
  genReqId: request => (request as Request).id,
  autoLogging: {
    ignore: request => isTest || request.url === '/api/health' || request.url === '/api/status',
  },
  customLogLevel: (_request, response, error) => {
    if (error || response.statusCode >= 500) return 'error';
    if (response.statusCode >= 400) return 'warn';
    return 'info';
  },
  customSuccessMessage: (request, response) =>
    `${request.method} ${request.url} -> ${response.statusCode}`,
  serializers: {
    req: request => ({ method: request.method, url: request.url }),
    res: response => ({ statusCode: response.statusCode }),
  },
});
