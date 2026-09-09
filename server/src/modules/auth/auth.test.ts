import assert from 'node:assert/strict';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../../app.js';
import { env } from '../../config/env.js';
import { getPrisma, disconnectDatabase } from '../../db/prisma.js';
import { hashPassword } from '../../core/password.js';
import { startTestServer, type TestClient } from '../../testing/http-client.js';

/**
 * Authentication, authorisation and — most importantly — tenant isolation.
 *
 * AC-18 requires automated proof that a user cannot reach another tenant's
 * data, so these tests create two real companies and try to cross between them.
 *
 * Requires a database. Run `npm run db:deploy` first; the suite creates and
 * removes its own fixtures and never touches seeded rows.
 */

const api = (path: string) => `${env.API_PREFIX}${path}`;

const PASSWORD = 'correct-horse-battery';
const OTHER_PASSWORD = 'another-valid-passphrase';

interface Fixture {
  companyAId: string;
  companyBId: string;
  adminAId: string;
  salesAId: string;
  adminBId: string;
  suffix: string;
}

let client: TestClient;
let fixture: Fixture;

const emailFor = (local: string) => `${local}.${fixture.suffix}@isolation.test`;

async function seedFixture(): Promise<Fixture> {
  const prisma = getPrisma();
  const suffix = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  const companyA = await prisma.company.create({ data: { name: `Isolation A ${suffix}`, language: 'EN' } });
  const companyB = await prisma.company.create({ data: { name: `Isolation B ${suffix}`, language: 'EN' } });

  const passwordHash = await hashPassword(PASSWORD);
  const otherHash = await hashPassword(OTHER_PASSWORD);

  const adminA = await prisma.user.create({
    data: { companyId: companyA.id, name: 'Admin A', email: `admin-a.${suffix}@isolation.test`, passwordHash, role: 'ADMIN' },
  });
  const salesA = await prisma.user.create({
    data: { companyId: companyA.id, name: 'Sales A', email: `sales-a.${suffix}@isolation.test`, passwordHash, role: 'SALES' },
  });
  const adminB = await prisma.user.create({
    data: { companyId: companyB.id, name: 'Admin B', email: `admin-b.${suffix}@isolation.test`, passwordHash: otherHash, role: 'ADMIN' },
  });

  return {
    companyAId: companyA.id,
    companyBId: companyB.id,
    adminAId: adminA.id,
    salesAId: salesA.id,
    adminBId: adminB.id,
    suffix,
  };
}

async function removeFixture(): Promise<void> {
  const prisma = getPrisma();
  // Cascades remove the users and their refresh tokens.
  await prisma.company.deleteMany({ where: { id: { in: [fixture.companyAId, fixture.companyBId] } } });
}

const login = async (email: string, password: string) => {
  const response = await client.post(api('/auth/login'), { email, password });
  assert.equal(response.status, 200, `login failed for ${email}: ${JSON.stringify(response.body)}`);
  return response.body.data as { user: any; tokens: any };
};

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('Authentication and tenant isolation', () => {
  before(async () => {
    client = await startTestServer(createApp());
    fixture = await seedFixture();
  });

  after(async () => {
    await removeFixture();
    await client.close();
    await disconnectDatabase();
  });

  // --- Login ---------------------------------------------------------------

  test('valid credentials return a session with the user, company and permissions', async () => {
    const { user, tokens } = await login(emailFor('admin-a'), PASSWORD);

    assert.equal(user.email, emailFor('admin-a'));
    assert.equal(user.role, 'ADMIN');
    assert.equal(user.companyId, fixture.companyAId);
    assert.equal(user.company.name, `Isolation A ${fixture.suffix}`);
    assert.ok(user.permissions.includes('user:manage'), 'admin should hold user:manage');
    assert.equal(tokens.tokenType, 'Bearer');
    assert.ok(tokens.accessToken.split('.').length === 3, 'access token should be a JWT');
    assert.ok(tokens.refreshToken.length > 40);
  });

  test('no role is granted the ability to edit a score (BR-02)', async () => {
    const admin = await login(emailFor('admin-a'), PASSWORD);
    const sales = await login(emailFor('sales-a'), PASSWORD);

    for (const permissions of [admin.user.permissions, sales.user.permissions]) {
      assert.ok(
        !permissions.some((permission: string) => permission.includes('score')),
        'scores must never be manually editable',
      );
    }
  });

  test('a wrong password is rejected without revealing which field was wrong', async () => {
    const response = await client.post(api('/auth/login'), {
      email: emailFor('admin-a'),
      password: 'not-the-right-password',
    });

    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, 'INVALID_CREDENTIALS');
  });

  test('an unknown email fails with exactly the same error as a wrong password', async () => {
    const response = await client.post(api('/auth/login'), {
      email: `ghost.${fixture.suffix}@isolation.test`,
      password: PASSWORD,
    });

    assert.equal(response.status, 401);
    assert.equal(response.body.error.code, 'INVALID_CREDENTIALS');
  });

  test('a deactivated account cannot sign in', async () => {
    const prisma = getPrisma();
    await prisma.user.update({ where: { id: fixture.salesAId }, data: { isActive: false } });

    try {
      const response = await client.post(api('/auth/login'), { email: emailFor('sales-a'), password: PASSWORD });
      assert.equal(response.status, 403);
      assert.equal(response.body.error.code, 'FORBIDDEN');
    } finally {
      await prisma.user.update({ where: { id: fixture.salesAId }, data: { isActive: true } });
    }
  });

  test('malformed login payloads are rejected with field-level details', async () => {
    const response = await client.post(api('/auth/login'), { email: 'not-an-email', password: '' });

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_FAILED');
    assert.ok(response.body.error.details.some((issue: any) => issue.path === 'email'));
  });

  // --- Protected routes ----------------------------------------------------

  test('protected routes reject a missing, malformed or forged token', async () => {
    const cases: Array<[string, Record<string, string>]> = [
      ['no header', {}],
      ['wrong scheme', { authorization: 'Basic abc' }],
      ['garbage token', { authorization: 'Bearer not.a.jwt' }],
      [
        'token signed with the wrong key',
        {
          authorization:
            'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ4IiwiY29tcGFueUlkIjoieSJ9.wrong-signature',
        },
      ],
    ];

    for (const [label, headers] of cases) {
      const response = await client.get(api('/auth/me'), headers);
      assert.equal(response.status, 401, `expected 401 for: ${label}`);
    }
  });

  test('a valid token resolves the current user', async () => {
    const { tokens } = await login(emailFor('admin-a'), PASSWORD);
    const response = await client.get(api('/auth/me'), bearer(tokens.accessToken));

    assert.equal(response.status, 200);
    assert.equal(response.body.data.id, fixture.adminAId);
    assert.equal(response.body.data.companyId, fixture.companyAId);
  });

  // --- Role-based authorisation (BRD 5) ------------------------------------

  test('sales users are refused admin-only user administration', async () => {
    const { tokens } = await login(emailFor('sales-a'), PASSWORD);

    const list = await client.get(api('/users'), bearer(tokens.accessToken));
    assert.equal(list.status, 403);
    assert.equal(list.body.error.code, 'FORBIDDEN');
    assert.deepEqual(list.body.error.details.requiredPermissions, ['user:manage']);

    const create = await client.post(
      api('/users'),
      { name: 'Nope', email: `nope.${fixture.suffix}@isolation.test`, password: 'a-long-enough-password' },
      bearer(tokens.accessToken),
    );
    assert.equal(create.status, 403);
  });

  test('admins can administer users inside their own tenant', async () => {
    const { tokens } = await login(emailFor('admin-a'), PASSWORD);
    const response = await client.get(api('/users'), bearer(tokens.accessToken));

    assert.equal(response.status, 200);
    const emails = response.body.data.map((user: any) => user.email);
    assert.ok(emails.includes(emailFor('admin-a')));
    assert.ok(emails.includes(emailFor('sales-a')));
  });

  // --- Tenant isolation (BRD 7.17, AC-18) ----------------------------------

  test('the user list never contains a member of another tenant', async () => {
    const { tokens } = await login(emailFor('admin-a'), PASSWORD);
    const response = await client.get(api('/users'), bearer(tokens.accessToken));

    assert.equal(response.status, 200);
    const ids = response.body.data.map((user: any) => user.id);
    assert.ok(!ids.includes(fixture.adminBId), 'company A must not see company B users');
    assert.equal(response.body.data.length, 2);
  });

  test('an admin cannot modify a user belonging to another tenant', async () => {
    const { tokens } = await login(emailFor('admin-a'), PASSWORD);

    const response = await client.request(
      'PATCH',
      api(`/users/${fixture.adminBId}`),
      { name: 'Hijacked' },
      bearer(tokens.accessToken),
    );

    // 404, not 403: confirming the id exists elsewhere would itself leak.
    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'NOT_FOUND');

    const untouched = await getPrisma().user.findUnique({ where: { id: fixture.adminBId }, select: { name: true } });
    assert.equal(untouched?.name, 'Admin B', 'the cross-tenant user must be unchanged');
  });

  test('a token issued for one tenant carries that tenant and no other', async () => {
    const a = await login(emailFor('admin-a'), PASSWORD);
    const b = await login(emailFor('admin-b'), OTHER_PASSWORD);

    assert.equal(a.user.companyId, fixture.companyAId);
    assert.equal(b.user.companyId, fixture.companyBId);
    assert.notEqual(a.user.companyId, b.user.companyId);

    const meB = await client.get(api('/auth/me'), bearer(b.tokens.accessToken));
    assert.equal(meB.body.data.companyId, fixture.companyBId);
  });

  // --- Refresh rotation ----------------------------------------------------

  test('refreshing rotates the token pair', async () => {
    const { tokens } = await login(emailFor('admin-a'), PASSWORD);

    const refreshed = await client.post(api('/auth/refresh'), { refreshToken: tokens.refreshToken });
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.body.data.tokens.refreshToken, tokens.refreshToken);

    const me = await client.get(api('/auth/me'), bearer(refreshed.body.data.tokens.accessToken));
    assert.equal(me.status, 200);
  });

  test('reusing a spent refresh token kills every session for that user', async () => {
    const { tokens } = await login(emailFor('admin-a'), PASSWORD);
    const secondSession = await login(emailFor('admin-a'), PASSWORD);

    const first = await client.post(api('/auth/refresh'), { refreshToken: tokens.refreshToken });
    assert.equal(first.status, 200);

    // Presenting the already-rotated token means it leaked.
    const replay = await client.post(api('/auth/refresh'), { refreshToken: tokens.refreshToken });
    assert.equal(replay.status, 401);

    // ...so the other live session is terminated too.
    const otherSession = await client.post(api('/auth/refresh'), { refreshToken: secondSession.tokens.refreshToken });
    assert.equal(otherSession.status, 401, 'a detected leak must revoke sibling sessions');
  });

  test('an unknown refresh token is rejected', async () => {
    const response = await client.post(api('/auth/refresh'), { refreshToken: 'a'.repeat(64) });
    assert.equal(response.status, 401);
  });

  // --- Logout --------------------------------------------------------------

  test('logout revokes the presented refresh token', async () => {
    const { tokens } = await login(emailFor('admin-a'), PASSWORD);

    const loggedOut = await client.post(
      api('/auth/logout'),
      { refreshToken: tokens.refreshToken },
      bearer(tokens.accessToken),
    );
    assert.equal(loggedOut.status, 200);
    assert.equal(loggedOut.body.data.revoked, 1);

    const reuse = await client.post(api('/auth/refresh'), { refreshToken: tokens.refreshToken });
    assert.equal(reuse.status, 401);
  });

  test('logout with allDevices revokes every session at once', async () => {
    const one = await login(emailFor('admin-b'), OTHER_PASSWORD);
    await login(emailFor('admin-b'), OTHER_PASSWORD);
    await login(emailFor('admin-b'), OTHER_PASSWORD);

    const response = await client.post(
      api('/auth/logout'),
      { allDevices: true },
      bearer(one.tokens.accessToken),
    );

    assert.equal(response.status, 200);
    assert.ok(response.body.data.revoked >= 3, `expected at least 3 revocations, got ${response.body.data.revoked}`);
  });

  // --- Password change -----------------------------------------------------

  test('changing a password requires the current one and ends other sessions', async () => {
    const prisma = getPrisma();
    const suffix = fixture.suffix;
    const email = `rotate.${suffix}@isolation.test`;

    await prisma.user.create({
      data: {
        companyId: fixture.companyAId,
        name: 'Rotate Me',
        email,
        passwordHash: await hashPassword(PASSWORD),
        role: 'SALES',
      },
    });

    const session = await login(email, PASSWORD);

    const wrongCurrent = await client.post(
      api('/auth/change-password'),
      { currentPassword: 'wrong-one-entirely', newPassword: 'brand-new-passphrase' },
      bearer(session.tokens.accessToken),
    );
    assert.equal(wrongCurrent.status, 400);
    assert.equal(wrongCurrent.body.error.code, 'INVALID_CREDENTIALS');

    const changed = await client.post(
      api('/auth/change-password'),
      { currentPassword: PASSWORD, newPassword: 'brand-new-passphrase' },
      bearer(session.tokens.accessToken),
    );
    assert.equal(changed.status, 200);

    // The old refresh token no longer works...
    const oldRefresh = await client.post(api('/auth/refresh'), { refreshToken: session.tokens.refreshToken });
    assert.equal(oldRefresh.status, 401);

    // ...and the new password does.
    const relogin = await client.post(api('/auth/login'), { email, password: 'brand-new-passphrase' });
    assert.equal(relogin.status, 200);
  });

  // --- Last-admin guard ----------------------------------------------------

  test('the last active admin of a tenant cannot be demoted or deactivated', async () => {
    const b = await login(emailFor('admin-b'), OTHER_PASSWORD);

    const demote = await client.request(
      'PATCH',
      api(`/users/${fixture.adminBId}`),
      { role: 'SALES' },
      bearer(b.tokens.accessToken),
    );

    assert.equal(demote.status, 409);
    assert.equal(demote.body.error.code, 'CONFLICT');
  });
});
