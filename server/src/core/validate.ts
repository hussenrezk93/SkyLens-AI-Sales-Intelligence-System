import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodType } from 'zod';
import { badRequest } from './errors.js';

/**
 * Request validation built on Zod.
 *
 * Handlers receive already-parsed values, so no controller ever has to touch a
 * raw string from the wire. Validation failures become a 400 with a flat list of
 * `{ path, message }` entries the UI can map straight onto form fields.
 */

type Source = 'body' | 'query' | 'params';

const formatIssues = (error: ZodError) =>
  error.issues.map(issue => ({
    path: issue.path.join('.'),
    message: issue.message,
    code: issue.code,
  }));

function parse<T>(schema: ZodType<T>, value: unknown, source: Source): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw badRequest(`Invalid request ${source}`, {
      details: formatIssues(result.error),
      messageAr: 'البيانات المرسلة غير صحيحة',
    });
  }
  return result.data;
}

/** Validates and replaces `req.body`. */
export const validateBody =
  <T>(schema: ZodType<T>): RequestHandler =>
  (request: Request, _response: Response, next: NextFunction) => {
    request.body = parse(schema, request.body, 'body');
    next();
  };

/**
 * Validates `req.query`. Express 5 exposes `req.query` as a getter-only
 * property, so the parsed result is stashed on `req.validatedQuery` instead.
 */
export const validateQuery =
  <T>(schema: ZodType<T>): RequestHandler =>
  (request: Request, _response: Response, next: NextFunction) => {
    request.validatedQuery = parse(schema, request.query, 'query') as Record<string, unknown>;
    next();
  };

/** Validates and replaces `req.params`. */
export const validateParams =
  <T>(schema: ZodType<T>): RequestHandler =>
  (request: Request, _response: Response, next: NextFunction) => {
    Object.assign(request.params, parse(schema, request.params, 'params'));
    next();
  };

/** Reads the query validated by `validateQuery`, typed. */
export const validatedQuery = <T>(request: Request): T => request.validatedQuery as T;
