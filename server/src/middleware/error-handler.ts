import type { NextFunction, Request, Response } from 'express';
import { AppError, ErrorCode, isAppError, notFound } from '../core/errors.js';
import { logger } from '../core/logger.js';
import { isProduction } from '../config/env.js';

/** Terminal handler for any `/api/**` path that matched no route. */
export function apiNotFound(request: Request, _response: Response, next: NextFunction): void {
  next(notFound(`No API route matches ${request.method} ${request.path}`, {
    messageAr: 'المسار المطلوب غير موجود',
  }));
}

/** Normalises malformed-JSON errors raised by `express.json()`. */
const isBodyParserError = (error: unknown): error is SyntaxError & { status?: number; body?: unknown } =>
  error instanceof SyntaxError && 'body' in error;

function normalise(error: unknown): AppError {
  if (isAppError(error)) return error;

  if (isBodyParserError(error)) {
    return new AppError(400, 'Request body is not valid JSON', {
      code: ErrorCode.VALIDATION_FAILED,
      messageAr: 'محتوى الطلب ليس JSON صالحًا',
      cause: error,
    });
  }

  return new AppError(500, 'Internal server error', {
    code: ErrorCode.INTERNAL_ERROR,
    messageAr: 'حدث خطأ غير متوقع',
    cause: error,
  });
}

/**
 * Single exit point for failures.
 *
 * Unexpected errors are logged with their stack but reported to the client as a
 * bare `INTERNAL_ERROR`; only deliberate `AppError`s expose their message and
 * details.
 */
export function errorHandler(
  error: unknown,
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  if (response.headersSent) {
    next(error);
    return;
  }

  const appError = normalise(error);
  const unexpected = appError.statusCode >= 500;

  const logPayload = {
    requestId: request.id,
    method: request.method,
    path: request.path,
    statusCode: appError.statusCode,
    code: appError.code,
    err: unexpected ? (appError.cause ?? appError) : undefined,
  };

  if (unexpected) logger.error(logPayload, appError.message);
  else logger.warn(logPayload, appError.message);

  const body: Record<string, unknown> = {
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.messageAr ? { messageAr: appError.messageAr } : {}),
      ...(appError.details === undefined ? {} : { details: appError.details }),
    },
    requestId: request.id,
  };

  if (!isProduction && unexpected) {
    const cause = appError.cause;
    (body.error as Record<string, unknown>).debug =
      cause instanceof Error ? { name: cause.name, message: cause.message, stack: cause.stack } : cause;
  }

  response.status(appError.statusCode).json(body);
}
