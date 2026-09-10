import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { Permission, hasPermission, permissionsForRole, type PermissionValue } from './permissions.js';
import type { UserRole } from '../generated/prisma/enums.js';

/**
 * The role matrix from BRD section 5.
 *
 * This file is where the product's authorisation policy actually lives, so the
 * table below is written out longhand rather than derived from the source. A
 * test that recomputes the thing it is testing would pass no matter what the
 * policy said.
 */

/** BRD 5, transcribed. Anything not listed for a role is denied. */
const EXPECTED: Record<UserRole, PermissionValue[]> = {
  SALES: [
    'company:view',
    'brain:view',
    'service:view',
    'campaign:view',
    'campaign:create',
    'campaign:edit',
    'leads:generate',
    'lead:view',
    'lead:print',
    'budget:view-summary',
    'outcome:record',
    'feedback:answer',
    'learning:view',
    'dashboard:view',
  ],
  ADMIN: [
    'company:view',
    'brain:view',
    'service:view',
    'campaign:view',
    'campaign:create',
    'campaign:edit',
    'leads:generate',
    'lead:view',
    'lead:print',
    'budget:view-summary',
    'outcome:record',
    'feedback:answer',
    'learning:view',
    'dashboard:view',
    'company:edit',
    'brain:edit',
    'service:manage',
    'budget:view-full',
    'budget:manage',
    'learning:decide',
    'user:manage',
    'connector:manage',
  ],
};

describe('role permissions (BRD 5)', () => {
  for (const role of Object.keys(EXPECTED) as UserRole[]) {
    test(`${role} holds exactly the permissions the BRD grants it`, () => {
      const actual = [...permissionsForRole(role)].sort();
      assert.deepEqual(actual, [...EXPECTED[role]].sort());
    });

    test(`${role} is denied everything not granted to it`, () => {
      const granted = new Set(EXPECTED[role]);
      const denied = Object.values(Permission).filter(permission => !granted.has(permission));

      for (const permission of denied) {
        assert.equal(hasPermission(role, permission), false, `${role} must not hold ${permission}`);
      }
    });
  }

  test('every permission an admin has, a sales user either has or is denied', () => {
    // Sales must never hold something Admin does not — that would be an
    // escalation path in the other direction.
    for (const permission of permissionsForRole('SALES')) {
      assert.ok(hasPermission('ADMIN', permission), `ADMIN should also hold ${permission}`);
    }
  });

  test('the four admin-only capabilities of BRD 5 are admin-only', () => {
    const adminOnly: PermissionValue[] = [
      Permission.BRAIN_EDIT,
      Permission.SERVICE_MANAGE,
      Permission.LEARNING_DECIDE,
      Permission.USER_MANAGE,
    ];

    for (const permission of adminOnly) {
      assert.equal(hasPermission('ADMIN', permission), true);
      assert.equal(hasPermission('SALES', permission), false);
    }
  });

  test('both roles can create campaigns and generate leads (FR-CA-01)', () => {
    for (const role of ['ADMIN', 'SALES'] as UserRole[]) {
      assert.equal(hasPermission(role, Permission.CAMPAIGN_CREATE), true);
      assert.equal(hasPermission(role, Permission.LEADS_GENERATE), true);
      assert.equal(hasPermission(role, Permission.LEAD_PRINT), true);
    }
  });

  test('budget visibility is split, not shared (BRD 5)', () => {
    // Sales sees a limited summary; only Admin sees the full picture.
    assert.equal(hasPermission('SALES', Permission.BUDGET_VIEW_SUMMARY), true);
    assert.equal(hasPermission('SALES', Permission.BUDGET_VIEW_FULL), false);
    assert.equal(hasPermission('SALES', Permission.BUDGET_MANAGE), false);
    assert.equal(hasPermission('ADMIN', Permission.BUDGET_VIEW_FULL), true);
  });

  test('no role can edit a score, because BR-02 forbids it for everyone', () => {
    const scoreLike = Object.values(Permission).filter(permission => /score/i.test(permission));

    // The capability must not exist at all — granting it and then blocking it
    // elsewhere is one refactor away from being an accident.
    assert.deepEqual(scoreLike, [], 'no score-editing permission should be defined');
  });

  test('an unknown role is denied everything rather than defaulting open', () => {
    const unknown = 'SUPERUSER' as UserRole;

    for (const permission of Object.values(Permission)) {
      assert.equal(hasPermission(unknown, permission), false);
    }
    assert.deepEqual(permissionsForRole(unknown), []);
  });

  test('the permission catalogue has no duplicate values', () => {
    const values = Object.values(Permission);
    assert.equal(new Set(values).size, values.length);
  });

  test('the returned list is a copy, so a caller cannot edit the policy', () => {
    const list = permissionsForRole('SALES');
    list.push('user:manage' as PermissionValue);

    assert.equal(hasPermission('SALES', Permission.USER_MANAGE), false, 'the matrix must be unaffected');
  });
});
