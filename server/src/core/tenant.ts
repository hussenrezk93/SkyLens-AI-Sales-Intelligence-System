import type { Request } from 'express';
import { AppError, ErrorCode, forbidden, notFound, unauthenticated } from './errors.js';
import type { PermissionValue } from './permissions.js';
import { hasPermission } from './permissions.js';
import type { UserRole } from '../generated/prisma/enums.js';

/**
 * Tenant scoping — the single most important invariant in this codebase.
 *
 * BRD 7.17 and AC-18: company A must never read, query or learn from company
 * B's leads, feedback, budget or brain. Rather than trusting every handler to
 * remember a `companyId` filter, all tenant-owned reads go through
 * `tenantScope(req)` and every fetched row is checked with `assertTenantOwned`.
 */

export interface AuthContext {
  userId: string;
  companyId: string;
  role: UserRole;
  email: string;
}

/** Reads the authenticated principal, or fails if the route forgot `requireAuth`. */
export function auth(request: Request): AuthContext {
  if (!request.auth) {
    throw unauthenticated('This endpoint requires authentication');
  }
  return request.auth;
}

/**
 * The mandatory `where` fragment for any tenant-owned Prisma query.
 *
 * ```ts
 * prisma.campaign.findMany({ where: { ...tenantScope(request), status: 'READY' } })
 * ```
 */
export function tenantScope(request: Request): { companyId: string } {
  return { companyId: auth(request).companyId };
}

/** The current tenant's id. */
export function tenantId(request: Request): string {
  return auth(request).companyId;
}

/**
 * Confirms a row that was fetched by primary key belongs to the caller's tenant.
 *
 * Reports 404 rather than 403 on a mismatch: telling an attacker that a record
 * exists but belongs to someone else is itself a leak, so a foreign id is
 * indistinguishable from one that was never there.
 */
export function assertTenantOwned<T extends { companyId: string } | null | undefined>(
  resource: T,
  request: Request,
  resourceName = 'Resource',
): NonNullable<T> {
  if (!resource || resource.companyId !== auth(request).companyId) {
    throw notFound(`${resourceName} not found`, { messageAr: 'العنصر المطلوب غير موجود' });
  }
  return resource as NonNullable<T>;
}

/** Same check for rows that reach their tenant through a parent relation. */
export function assertOwnedCompanyId(
  companyId: string | null | undefined,
  request: Request,
  resourceName = 'Resource',
): void {
  if (companyId !== auth(request).companyId) {
    throw notFound(`${resourceName} not found`, { messageAr: 'العنصر المطلوب غير موجود' });
  }
}

/** Throws unless the caller's role grants `permission`. */
export function assertPermission(request: Request, permission: PermissionValue): void {
  const { role } = auth(request);

  if (!hasPermission(role, permission)) {
    throw forbidden(`Your role (${role}) is not allowed to perform this action`, {
      messageAr: 'صلاحياتك لا تسمح بهذا الإجراء',
      details: { requiredPermission: permission, role },
    });
  }
}

/** True when the caller is an Admin of their tenant. */
export const isAdmin = (request: Request): boolean => auth(request).role === 'ADMIN';

/** Raised when a cross-tenant access attempt is detected deeper in a service. */
export const tenantMismatch = (): AppError =>
  new AppError(404, 'Resource not found', {
    code: ErrorCode.TENANT_MISMATCH,
    messageAr: 'العنصر المطلوب غير موجود',
  });
