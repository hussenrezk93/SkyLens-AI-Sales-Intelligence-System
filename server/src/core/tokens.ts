import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { env } from '../config/env.js';
import { unauthenticated } from './errors.js';
import type { UserRole } from '../generated/prisma/enums.js';

/**
 * Token issuing and verification.
 *
 * Access tokens are short-lived JWTs carrying the tenant and role, so an
 * ordinary request needs no database round-trip to be authorised. Refresh
 * tokens are opaque random strings; only their SHA-256 digest is stored, so a
 * leaked database dump cannot be replayed as a session.
 */

const ISSUER = 'skylens-sales-api';
const AUDIENCE = 'skylens-sales-app';

let secretKey: Uint8Array | null = null;

function getSecret(): Uint8Array {
  if (secretKey) return secretKey;

  if (!env.JWT_SECRET) {
    throw new Error(
      'JWT_SECRET is not configured. Generate one with:\n' +
        '  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"',
    );
  }

  secretKey = new TextEncoder().encode(env.JWT_SECRET);
  return secretKey;
}

/** The authenticated principal carried by an access token. */
export interface AccessTokenClaims {
  userId: string;
  companyId: string;
  role: UserRole;
  email: string;
}

export interface IssuedAccessToken {
  token: string;
  expiresAt: Date;
  expiresInSeconds: number;
}

/** Parses `15m`, `2h`, `30d`, `45s` or a bare number of seconds. */
export function parseDuration(value: string): number {
  const match = /^(\d+)\s*([smhd]?)$/.exec(value.trim());
  if (!match) throw new Error(`Invalid duration: ${value}`);

  const amount = Number(match[1]);
  const unit = match[2] || 's';
  const multipliers: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };

  return amount * (multipliers[unit] ?? 1);
}

export async function issueAccessToken(claims: AccessTokenClaims): Promise<IssuedAccessToken> {
  const expiresInSeconds = parseDuration(env.JWT_ACCESS_TTL);
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

  const token = await new SignJWT({
    companyId: claims.companyId,
    role: claims.role,
    email: claims.email,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(claims.userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .setJti(randomBytes(12).toString('base64url'))
    .sign(getSecret());

  return { token, expiresAt, expiresInSeconds };
}

/** Verifies signature, issuer, audience and expiry, then shapes the claims. */
export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  let payload: JWTPayload;

  try {
    ({ payload } = await jwtVerify(token, getSecret(), { issuer: ISSUER, audience: AUDIENCE }));
  } catch {
    // Every failure mode — bad signature, expired, wrong audience — returns the
    // same error, so a probe learns nothing about why a token was rejected.
    throw unauthenticated('Access token is invalid or has expired', {
      messageAr: 'انتهت صلاحية الجلسة، سجّل الدخول من جديد',
    });
  }

  const { sub, companyId, role, email } = payload as JWTPayload & Partial<Omit<AccessTokenClaims, 'userId'>>;

  if (!sub || typeof companyId !== 'string' || typeof role !== 'string' || typeof email !== 'string') {
    throw unauthenticated('Access token is missing required claims');
  }

  return { userId: sub, companyId, role: role as UserRole, email };
}

/**
 * Creates an opaque refresh token and the digest to persist.
 * The raw value is returned once and never stored.
 */
export function createRefreshToken(): { token: string; tokenHash: string; expiresAt: Date } {
  const token = randomBytes(48).toString('base64url');

  return {
    token,
    tokenHash: hashRefreshToken(token),
    expiresAt: new Date(Date.now() + parseDuration(env.JWT_REFRESH_TTL) * 1000),
  };
}

/**
 * SHA-256 is the right choice here, unlike for passwords: a refresh token is
 * 48 random bytes, so there is no low-entropy guess space for an attacker to
 * search and no need for a slow, memory-hard function.
 */
export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
