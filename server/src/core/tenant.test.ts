import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import type { Request } from 'express';
import {
  assertOwnedCompanyId,
  assertPermission,
  assertTenantOwned,
  auth,
  isAdmin,
  tenantId,
  tenantMismatch,
  type AuthContext,
} from './tenant.js';
import { AppError, ErrorCode } from './errors.js';
import { Permission } from './permissions.js';

/**
 * Tenant scoping helpers.
 *
 * These four functions are what stands between one company's data and another's
 * (BRD 7.17, AC-18). The integration tests prove the HTTP surface holds; these
 * pin the behaviour of the helpers themselves, including the cases a route
 * would have to get wrong on purpose to reach.
 */

const context = (overrides: Partial<AuthContext> = {}): AuthContext => ({
  userId: 'user-1',
  companyId: 'company-a',
  role: 'SALES',
  email: 'sales@a.test',
  ...overrides,
});

/** A request carrying only what these helpers read. */
const requestWith = (authContext?: AuthContext): Request =>
  ({ auth: authContext } as unknown as Request);

const expectAppError = (fn: () => unknown, status: number, code: string): AppError => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof AppError, `expected an AppError, got ${String(error)}`);
    assert.equal(error.statusCode, status);
    assert.equal(error.code, code);
    return error;
  }
  throw new assert.AssertionError({ message: 'expected the call to throw, but it returned' });
};

describe('tenant scoping', () => {
  // --- auth() --------------------------------------------------------------

  test('auth returns the principal when the route authenticated', () => {
    const principal = context();
    assert.deepEqual(auth(requestWith(principal)), principal);
  });

  test('auth fails loudly when a route forgot requireAuth', () => {
    // A silent undefined here would become `companyId: undefined` in a query,
    // which Prisma would happily run across every tenant.
    expectAppError(() => auth(requestWith()), 401, ErrorCode.UNAUTHENTICATED);
  });

  test('tenantId fails the same way rather than returning undefined', () => {
    expectAppError(() => tenantId(requestWith()), 401, ErrorCode.UNAUTHENTICATED);
    assert.equal(tenantId(requestWith(context())), 'company-a');
  });

  // --- assertTenantOwned() -------------------------------------------------

  test('a row owned by the caller passes through unchanged', () => {
    const row = { companyId: 'company-a', name: 'Mine' };
    assert.equal(assertTenantOwned(row, requestWith(context())), row);
  });

  test('a row owned by another tenant reads as 404, never 403', () => {
    const error = expectAppError(
      () => assertTenantOwned({ companyId: 'company-b' }, requestWith(context()), 'Campaign'),
      404,
      ErrorCode.NOT_FOUND,
    );

    // 403 would confirm the id exists somewhere, which is itself a leak.
    assert.match(error.message, /Campaign not found/);
    assert.ok(error.messageAr, 'the Arabic UI needs a message too');
  });

  test('null and undefined are treated exactly like a foreign row', () => {
    for (const value of [null, undefined]) {
      expectAppError(() => assertTenantOwned(value, requestWith(context())), 404, ErrorCode.NOT_FOUND);
    }
  });

  test('the resource name reaches the message, so errors stay readable', () => {
    const error = expectAppError(
      () => assertTenantOwned(null, requestWith(context()), 'Service'),
      404,
      ErrorCode.NOT_FOUND,
    );
    assert.match(error.message, /^Service not found/);
  });

  test('ownership is compared exactly, not loosely', () => {
    // A prefix, a suffix or a case difference is a different tenant.
    for (const foreign of ['company-a ', ' company-a', 'Company-A', 'company-a1', '']) {
      expectAppError(
        () => assertTenantOwned({ companyId: foreign }, requestWith(context())),
        404,
        ErrorCode.NOT_FOUND,
      );
    }
  });

  // --- assertOwnedCompanyId() ----------------------------------------------

  test('rows reaching their tenant through a parent are checked the same way', () => {
    assert.doesNotThrow(() => assertOwnedCompanyId('company-a', requestWith(context())));

    expectAppError(
      () => assertOwnedCompanyId('company-b', requestWith(context()), 'Lead'),
      404,
      ErrorCode.NOT_FOUND,
    );
  });

  test('a null parent company is refused rather than passing as unowned', () => {
    // `null` is what a shared, tenant-less row looks like; it must not be
    // mistaken for "belongs to the caller".
    expectAppError(() => assertOwnedCompanyId(null, requestWith(context())), 404, ErrorCode.NOT_FOUND);
    expectAppError(() => assertOwnedCompanyId(undefined, requestWith(context())), 404, ErrorCode.NOT_FOUND);
  });

  // --- assertPermission() --------------------------------------------------

  test('a permission the role holds passes', () => {
    assert.doesNotThrow(() => assertPermission(requestWith(context()), Permission.CAMPAIGN_CREATE));
    assert.doesNotThrow(() =>
      assertPermission(requestWith(context({ role: 'ADMIN' })), Permission.USER_MANAGE),
    );
  });

  test('a permission the role lacks is a 403 naming what was required', () => {
    const error = expectAppError(
      () => assertPermission(requestWith(context()), Permission.USER_MANAGE),
      403,
      ErrorCode.FORBIDDEN,
    );

    assert.deepEqual(error.details, { requiredPermission: 'user:manage', role: 'SALES' });
  });

  test('an unauthenticated request fails as unauthenticated, not forbidden', () => {
    // The distinction matters to the client: one is "sign in", the other is
    // "you cannot do this at all".
    expectAppError(
      () => assertPermission(requestWith(), Permission.CAMPAIGN_VIEW),
      401,
      ErrorCode.UNAUTHENTICATED,
    );
  });

  // --- isAdmin() -----------------------------------------------------------

  test('isAdmin reflects the role and nothing else', () => {
    assert.equal(isAdmin(requestWith(context({ role: 'ADMIN' }))), true);
    assert.equal(isAdmin(requestWith(context({ role: 'SALES' }))), false);
  });

  // --- tenantMismatch() ----------------------------------------------------

  test('a deep cross-tenant reference still surfaces as 404 to the client', () => {
    const error = tenantMismatch();

    // The code is distinct for the logs; the status is not, so the client
    // cannot tell a blocked reference from a missing one.
    assert.equal(error.statusCode, 404);
    assert.equal(error.code, ErrorCode.TENANT_MISMATCH);
    assert.equal(error.message, 'Resource not found');
  });
});
