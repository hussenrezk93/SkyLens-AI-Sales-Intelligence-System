/**
 * Application error taxonomy.
 *
 * Every failure that reaches the client is an `AppError`, which guarantees a
 * stable machine-readable `code` alongside the human message. Unknown errors
 * are normalised into `INTERNAL_ERROR` by the error handler so that internal
 * details never leak to API consumers.
 */

export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  FORBIDDEN: 'FORBIDDEN',
  TENANT_MISMATCH: 'TENANT_MISMATCH',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  UNPROCESSABLE: 'UNPROCESSABLE',
  RATE_LIMITED: 'RATE_LIMITED',
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED',
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface AppErrorOptions {
  code?: ErrorCodeValue;
  details?: unknown;
  cause?: unknown;
  /** Arabic message shown to end users when the UI locale is `ar`. */
  messageAr?: string;
}

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCodeValue;
  readonly details?: unknown;
  readonly messageAr?: string;
  /** Distinguishes deliberate application errors from unexpected crashes. */
  readonly expected = true;

  constructor(statusCode: number, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = options.code ?? ErrorCode.INTERNAL_ERROR;
    this.details = options.details;
    this.messageAr = options.messageAr;
    Error.captureStackTrace?.(this, AppError);
  }
}

export const badRequest = (message: string, options: AppErrorOptions = {}) =>
  new AppError(400, message, { code: ErrorCode.VALIDATION_FAILED, ...options });

export const unauthenticated = (message = 'Authentication required', options: AppErrorOptions = {}) =>
  new AppError(401, message, { code: ErrorCode.UNAUTHENTICATED, ...options });

export const forbidden = (message = 'You do not have access to this resource', options: AppErrorOptions = {}) =>
  new AppError(403, message, { code: ErrorCode.FORBIDDEN, ...options });

export const notFound = (message = 'Resource not found', options: AppErrorOptions = {}) =>
  new AppError(404, message, { code: ErrorCode.NOT_FOUND, ...options });

export const conflict = (message: string, options: AppErrorOptions = {}) =>
  new AppError(409, message, { code: ErrorCode.CONFLICT, ...options });

export const unprocessable = (message: string, options: AppErrorOptions = {}) =>
  new AppError(422, message, { code: ErrorCode.UNPROCESSABLE, ...options });

export const rateLimited = (message = 'Too many requests', options: AppErrorOptions = {}) =>
  new AppError(429, message, { code: ErrorCode.RATE_LIMITED, ...options });

/**
 * BR-15 — the tenant's monthly AI budget or hard cap would be passed.
 *
 * 402 rather than 403: the request is well-formed and the caller is entitled to
 * make it; what blocks it is spend, which the UI must surface differently from
 * a permission failure.
 */
export const budgetExceeded = (message: string, options: AppErrorOptions = {}) =>
  new AppError(402, message, { code: ErrorCode.BUDGET_EXCEEDED, ...options });

export const internal = (message = 'Internal server error', options: AppErrorOptions = {}) =>
  new AppError(500, message, { code: ErrorCode.INTERNAL_ERROR, ...options });

export const upstreamUnavailable = (message: string, options: AppErrorOptions = {}) =>
  new AppError(503, message, { code: ErrorCode.UPSTREAM_UNAVAILABLE, ...options });

export const isAppError = (value: unknown): value is AppError => value instanceof AppError;
