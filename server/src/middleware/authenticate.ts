import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { forbidden, unauthenticated } from '../core/errors.js';
import { verifyAccessToken } from '../core/tokens.js';
import { hasPermission, type PermissionValue } from '../core/permissions.js';
import type { UserRole } from '../generated/prisma/enums.js';

/**
 * Authentication and authorisation middleware.
 *
 * `requireAuth` verifies the bearer token and attaches the principal; the token
 * carries the tenant, so no database round-trip is needed on the hot path. A
 * user deactivated mid-session keeps access until their short-lived access
 * token expires and the refresh is refused — an acceptable window at 15 minutes,
 * and the reason refresh tokens are re-validated against the database.
 */

function readBearerToken(request: Request): string | null {
  const header = request.get('authorization');
  if (!header) return null;

  const [scheme, ...rest] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer') return null;

  const token = rest.join(' ').trim();
  return token.length > 0 ? token : null;
}

/** Rejects the request unless it carries a valid access token. */
export async function requireAuth(
  request: Request,
  _response: Response,
  next: NextFunction,
): Promise<void> {
  const token = readBearerToken(request);

  if (!token) {
    next(
      unauthenticated('Missing bearer token', {
        messageAr: 'يجب تسجيل الدخول للوصول لهذه الخدمة',
      }),
    );
    return;
  }

  try {
    request.auth = await verifyAccessToken(token);
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Attaches the principal when a token is present but never rejects.
 * For endpoints whose response varies for signed-in users without requiring it.
 */
export async function optionalAuth(
  request: Request,
  _response: Response,
  next: NextFunction,
): Promise<void> {
  const token = readBearerToken(request);
  if (!token) return next();

  try {
    request.auth = await verifyAccessToken(token);
  } catch {
    /* An invalid token on an optional route is simply treated as anonymous. */
  }
  next();
}

/** Requires every listed permission. Use this rather than checking roles. */
export const requirePermission =
  (...permissions: PermissionValue[]): RequestHandler =>
  (request, _response, next) => {
    if (!request.auth) {
      return next(unauthenticated('This endpoint requires authentication'));
    }

    const missing = permissions.filter(permission => !hasPermission(request.auth!.role, permission));

    if (missing.length > 0) {
      return next(
        forbidden(`Your role (${request.auth.role}) is not allowed to perform this action`, {
          messageAr: 'صلاحياتك لا تسمح بهذا الإجراء',
          details: { requiredPermissions: missing, role: request.auth.role },
        }),
      );
    }

    next();
  };

/**
 * Requires one of the listed roles.
 * Prefer `requirePermission` — it survives the arrival of a third role.
 */
export const requireRole =
  (...roles: UserRole[]): RequestHandler =>
  (request, _response, next) => {
    if (!request.auth) {
      return next(unauthenticated('This endpoint requires authentication'));
    }

    if (!roles.includes(request.auth.role)) {
      return next(
        forbidden(`This action requires one of: ${roles.join(', ')}`, {
          messageAr: 'صلاحياتك لا تسمح بهذا الإجراء',
        }),
      );
    }

    next();
  };
