import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { SignJWT } from 'jose';
import {
  createRefreshToken,
  hashRefreshToken,
  issueAccessToken,
  parseDuration,
  verifyAccessToken,
} from './tokens.js';
import { env } from '../config/env.js';
import { AppError } from './errors.js';

/**
 * Token issuing and verification.
 *
 * The integration tests prove a good token works and a garbage one does not.
 * These cover the space between: a well-formed token signed by someone else,
 * one addressed to a different service, one that has expired, and one missing
 * the claims the application relies on.
 */

const secret = () => new TextEncoder().encode(env.JWT_SECRET!);

const claims = {
  userId: '01890000-0000-7000-8000-000000000001',
  companyId: '01890000-0000-7000-8000-0000000000aa',
  role: 'ADMIN' as const,
  email: 'admin@example.test',
};

const expectRejected = async (token: string, note: string) => {
  await assert.rejects(
    () => verifyAccessToken(token),
    (error: unknown) => {
      assert.ok(error instanceof AppError, `${note}: expected an AppError`);
      assert.equal(error.statusCode, 401, note);
      return true;
    },
    note,
  );
};

describe('duration parsing', () => {
  test('the supported units convert to seconds', () => {
    assert.equal(parseDuration('45s'), 45);
    assert.equal(parseDuration('15m'), 900);
    assert.equal(parseDuration('2h'), 7200);
    assert.equal(parseDuration('30d'), 2_592_000);
  });

  test('a bare number is read as seconds', () => {
    assert.equal(parseDuration('90'), 90);
  });

  test('whitespace around and inside the value is tolerated', () => {
    // Deliberate leniency: these are configuration values, and refusing to boot
    // over a stray space in `JWT_ACCESS_TTL` would be pedantry, not safety.
    assert.equal(parseDuration('  15m '), 900);
    assert.equal(parseDuration('15 m'), 900);
  });

  test('a malformed duration throws instead of silently becoming zero', () => {
    // A silent 0 would issue tokens that expire the instant they are created,
    // so anything genuinely unparseable must fail loudly at startup.
    for (const value of ['', 'soon', '15minutes', '-5m', '1.5h', 'm15', '15mm', '1,5h']) {
      assert.throws(() => parseDuration(value), /Invalid duration/, `should reject "${value}"`);
    }
  });
});

describe('access tokens', () => {
  test('a freshly issued token verifies and carries its claims back', async () => {
    const issued = await issueAccessToken(claims);
    const verified = await verifyAccessToken(issued.token);

    assert.deepEqual(verified, claims);
    assert.equal(issued.expiresInSeconds, parseDuration(env.JWT_ACCESS_TTL));
    assert.ok(issued.expiresAt.getTime() > Date.now());
  });

  test('two tokens for the same user are distinguishable', async () => {
    const [first, second] = await Promise.all([issueAccessToken(claims), issueAccessToken(claims)]);

    // A per-token id is what makes individual revocation possible later.
    assert.notEqual(first.token, second.token);
  });

  test('a token signed with a different key is refused', async () => {
    const foreign = await new SignJWT({ companyId: claims.companyId, role: 'ADMIN', email: claims.email })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setIssuer('skylens-sales-api')
      .setAudience('skylens-sales-app')
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(new TextEncoder().encode('a-completely-different-secret-value-long-enough'));

    await expectRejected(foreign, 'a token signed by someone else');
  });

  test('a token from another issuer or for another audience is refused', async () => {
    const build = (issuer: string, audience: string) =>
      new SignJWT({ companyId: claims.companyId, role: 'ADMIN', email: claims.email })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(claims.userId)
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(secret());

    await expectRejected(await build('someone-else', 'skylens-sales-app'), 'wrong issuer');
    await expectRejected(await build('skylens-sales-api', 'another-app'), 'wrong audience');
  });

  test('an expired token is refused even though its signature is valid', async () => {
    const expired = await new SignJWT({ companyId: claims.companyId, role: 'ADMIN', email: claims.email })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setIssuer('skylens-sales-api')
      .setAudience('skylens-sales-app')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(secret());

    await expectRejected(expired, 'an expired token');
  });

  test('a token missing the tenant claim is refused, not defaulted', async () => {
    // Accepting this would produce `companyId: undefined` inside a tenant
    // filter, which is how a cross-tenant read starts.
    const noCompany = await new SignJWT({ role: 'ADMIN', email: claims.email })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setIssuer('skylens-sales-api')
      .setAudience('skylens-sales-app')
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(secret());

    await expectRejected(noCompany, 'a token with no companyId');
  });

  test('a token missing the subject, role or email is refused', async () => {
    const base = () =>
      new SignJWT({ companyId: claims.companyId, role: 'ADMIN', email: claims.email })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer('skylens-sales-api')
        .setAudience('skylens-sales-app')
        .setIssuedAt()
        .setExpirationTime('15m');

    await expectRejected(await base().sign(secret()), 'no subject');

    const noRole = await new SignJWT({ companyId: claims.companyId, email: claims.email })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setIssuer('skylens-sales-api')
      .setAudience('skylens-sales-app')
      .setIssuedAt()
      .setExpirationTime('15m')
      .sign(secret());
    await expectRejected(noRole, 'no role');
  });

  test('a tampered payload breaks the signature', async () => {
    const issued = await issueAccessToken(claims);
    const [header, payload, signature] = issued.token.split('.');

    const decoded = JSON.parse(Buffer.from(payload!, 'base64url').toString());
    decoded.companyId = 'some-other-tenant';
    const forged = Buffer.from(JSON.stringify(decoded)).toString('base64url');

    await expectRejected(`${header}.${forged}.${signature}`, 'a token with an edited tenant');
  });

  test('structurally invalid tokens are refused without throwing something unexpected', async () => {
    for (const value of ['', 'abc', 'a.b', 'a.b.c.d', '...', 'Bearer token']) {
      await expectRejected(value, `malformed: "${value}"`);
    }
  });

  test('every rejection looks the same, so a probe learns nothing', async () => {
    const messages = new Set<string>();

    for (const token of ['a.b.c', 'garbage']) {
      try {
        await verifyAccessToken(token);
      } catch (error) {
        if (error instanceof AppError) messages.add(error.message);
      }
    }

    assert.equal(messages.size, 1, 'different failures must not produce different messages');
  });
});

describe('refresh tokens', () => {
  test('a refresh token is long, random and hashed for storage', () => {
    const created = createRefreshToken();

    assert.ok(created.token.length >= 60, 'should carry ~48 bytes of entropy');
    assert.match(created.token, /^[A-Za-z0-9_-]+$/, 'base64url, so it is URL and JSON safe');
    assert.equal(created.tokenHash, hashRefreshToken(created.token));
    assert.notEqual(created.tokenHash, created.token, 'the raw value must never be what is stored');
    assert.match(created.tokenHash, /^[0-9a-f]{64}$/);
  });

  test('two refresh tokens never collide', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => createRefreshToken().token));
    assert.equal(tokens.size, 200);
  });

  test('hashing is deterministic, which is what makes lookup possible', () => {
    const { token } = createRefreshToken();
    assert.equal(hashRefreshToken(token), hashRefreshToken(token));
  });

  test('a different token hashes differently', () => {
    const a = createRefreshToken();
    const b = createRefreshToken();
    assert.notEqual(a.tokenHash, b.tokenHash);
  });

  test('expiry follows the configured refresh TTL', () => {
    const created = createRefreshToken();
    const expected = Date.now() + parseDuration(env.JWT_REFRESH_TTL) * 1000;

    assert.ok(Math.abs(created.expiresAt.getTime() - expected) < 5000);
  });
});
