import { AppError, ErrorCode, conflict, forbidden, notFound, unauthenticated } from '../../core/errors.js';
import { fakeVerifyPassword, hashPassword, verifyPassword } from '../../core/password.js';
import { permissionsForRole, type PermissionValue } from '../../core/permissions.js';
import { createRefreshToken, hashRefreshToken, issueAccessToken } from '../../core/tokens.js';
import { childLogger } from '../../core/logger.js';
import { getPrisma } from '../../db/prisma.js';
import type { AuthContext } from '../../core/tenant.js';
import type { Language, UserRole } from '../../generated/prisma/enums.js';
import type { CreateUserInput, UpdateUserInput } from './auth.schemas.js';

/**
 * Authentication and user administration.
 *
 * Every function here is tenant-aware: user administration only ever touches
 * rows whose `companyId` matches the caller's (BRD 7.17, AC-18).
 */

const log = childLogger('auth');

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  language: Language;
  companyId: string;
  company: { id: string; name: string; language: Language };
  permissions: PermissionValue[];
}

export interface SessionTokens {
  accessToken: string;
  expiresIn: number;
  expiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
  tokenType: 'Bearer';
}

export interface LoginResult {
  user: SessionUser;
  tokens: SessionTokens;
}

interface DeviceInfo {
  userAgent?: string | undefined;
  ipAddress?: string | undefined;
}

const invalidCredentials = () =>
  new AppError(401, 'Email or password is incorrect', {
    code: ErrorCode.INVALID_CREDENTIALS,
    messageAr: 'البريد الإلكتروني أو كلمة المرور غير صحيحة',
  });

/** Shapes a user row plus its company into the payload the UI consumes. */
function toSessionUser(user: {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  language: Language;
  companyId: string;
  company: { id: string; name: string; language: Language };
}): SessionUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    language: user.language,
    companyId: user.companyId,
    company: user.company,
    permissions: permissionsForRole(user.role),
  };
}

async function issueSession(
  user: { id: string; companyId: string; role: UserRole; email: string },
  device: DeviceInfo,
): Promise<SessionTokens> {
  const prisma = getPrisma();

  const access = await issueAccessToken({
    userId: user.id,
    companyId: user.companyId,
    role: user.role,
    email: user.email,
  });
  const refresh = createRefreshToken();

  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: refresh.tokenHash,
      expiresAt: refresh.expiresAt,
      userAgent: device.userAgent?.slice(0, 400) ?? null,
      ipAddress: device.ipAddress?.slice(0, 64) ?? null,
    },
  });

  return {
    accessToken: access.token,
    expiresIn: access.expiresInSeconds,
    expiresAt: access.expiresAt.toISOString(),
    refreshToken: refresh.token,
    refreshExpiresAt: refresh.expiresAt.toISOString(),
    tokenType: 'Bearer',
  };
}

const sessionUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  language: true,
  companyId: true,
  company: { select: { id: true, name: true, language: true } },
} as const;

export async function login(
  email: string,
  password: string,
  device: DeviceInfo,
): Promise<LoginResult> {
  const prisma = getPrisma();

  const user = await prisma.user.findUnique({
    where: { email },
    select: { ...sessionUserSelect, passwordHash: true, isActive: true, company: { select: { id: true, name: true, language: true, isActive: true } } },
  });

  if (!user) {
    // Spend the same CPU time as a real check so response timing cannot be
    // used to enumerate which email addresses exist.
    await fakeVerifyPassword();
    throw invalidCredentials();
  }

  const passwordMatches = await verifyPassword(password, user.passwordHash);
  if (!passwordMatches) {
    log.warn({ userId: user.id }, 'Failed login attempt');
    throw invalidCredentials();
  }

  if (!user.isActive) {
    throw forbidden('This account has been deactivated', {
      messageAr: 'تم إيقاف هذا الحساب',
    });
  }

  if (!user.company.isActive) {
    throw forbidden('This company account has been deactivated', {
      messageAr: 'تم إيقاف حساب الشركة',
    });
  }

  const tokens = await issueSession(user, device);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

  log.info({ userId: user.id, companyId: user.companyId }, 'Login succeeded');

  return { user: toSessionUser(user), tokens };
}

/**
 * Rotates a refresh token: the presented one is revoked and a new pair issued.
 *
 * Re-use of an already-revoked token means the value leaked, so every session
 * for that user is terminated rather than just refusing the one request.
 */
export async function refreshSession(refreshToken: string, device: DeviceInfo): Promise<LoginResult> {
  const prisma = getPrisma();
  const tokenHash = hashRefreshToken(refreshToken);

  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      userId: true,
      expiresAt: true,
      revokedAt: true,
      user: { select: { ...sessionUserSelect, isActive: true, company: { select: { id: true, name: true, language: true, isActive: true } } } },
    },
  });

  if (!stored) {
    throw unauthenticated('Refresh token is invalid', { messageAr: 'الجلسة غير صالحة' });
  }

  if (stored.revokedAt) {
    log.error({ userId: stored.userId }, 'Reuse of a revoked refresh token — revoking every session for this user');
    await prisma.refreshToken.updateMany({
      where: { userId: stored.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw unauthenticated('Refresh token has been revoked', { messageAr: 'انتهت صلاحية الجلسة' });
  }

  if (stored.expiresAt.getTime() <= Date.now()) {
    throw unauthenticated('Refresh token has expired', { messageAr: 'انتهت صلاحية الجلسة' });
  }

  if (!stored.user.isActive || !stored.user.company.isActive) {
    throw forbidden('This account has been deactivated', { messageAr: 'تم إيقاف هذا الحساب' });
  }

  // Revoke first: if issuing the replacement fails, the old token is already
  // dead rather than left usable.
  await prisma.refreshToken.update({ where: { id: stored.id }, data: { revokedAt: new Date() } });
  const tokens = await issueSession(stored.user, device);

  return { user: toSessionUser(stored.user), tokens };
}

export async function logout(
  userId: string,
  refreshToken: string | undefined,
  allDevices: boolean,
): Promise<{ revoked: number }> {
  const prisma = getPrisma();
  const now = new Date();

  if (allDevices || !refreshToken) {
    const result = await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    });
    return { revoked: result.count };
  }

  const result = await prisma.refreshToken.updateMany({
    where: { userId, tokenHash: hashRefreshToken(refreshToken), revokedAt: null },
    data: { revokedAt: now },
  });

  return { revoked: result.count };
}

export async function getSessionUser(userId: string): Promise<SessionUser> {
  const prisma = getPrisma();

  const user = await prisma.user.findUnique({ where: { id: userId }, select: sessionUserSelect });
  if (!user) throw unauthenticated('This account no longer exists');

  return toSessionUser(user);
}

export async function updateOwnProfile(
  userId: string,
  data: { name?: string; language?: Language },
): Promise<SessionUser> {
  const prisma = getPrisma();
  const user = await prisma.user.update({ where: { id: userId }, data, select: sessionUserSelect });
  return toSessionUser(user);
}

/** Changing a password ends every other session, since it usually follows a
 *  suspected compromise. */
export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const prisma = getPrisma();

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (!user) throw unauthenticated('This account no longer exists');

  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    throw new AppError(400, 'Current password is incorrect', {
      code: ErrorCode.INVALID_CREDENTIALS,
      messageAr: 'كلمة المرور الحالية غير صحيحة',
      details: [{ path: 'currentPassword', message: 'Current password is incorrect' }],
    });
  }

  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(newPassword) } }),
    prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);

  log.info({ userId }, 'Password changed; all sessions revoked');
}

// ---------------------------------------------------------------------------
// User administration (Admin only, BRD 5) — every query is tenant-scoped.
// ---------------------------------------------------------------------------

const managedUserSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  language: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
} as const;

export async function listUsers(companyId: string) {
  return getPrisma().user.findMany({
    where: { companyId },
    select: managedUserSelect,
    orderBy: [{ isActive: 'desc' }, { createdAt: 'asc' }],
  });
}

export async function createUser(companyId: string, input: CreateUserInput) {
  const prisma = getPrisma();

  const existing = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } });
  if (existing) {
    throw conflict('A user with this email already exists', {
      messageAr: 'يوجد مستخدم بنفس البريد الإلكتروني',
      details: [{ path: 'email', message: 'Email is already registered' }],
    });
  }

  return prisma.user.create({
    data: {
      companyId,
      name: input.name,
      email: input.email,
      passwordHash: await hashPassword(input.password),
      role: input.role,
      language: input.language,
    },
    select: managedUserSelect,
  });
}

export async function updateUser(
  companyId: string,
  userId: string,
  actingUserId: string,
  input: UpdateUserInput,
) {
  const prisma = getPrisma();

  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, companyId: true, role: true } });

  // A user from another tenant reads as "not found": confirming that the id
  // exists elsewhere would itself leak information across the boundary.
  if (!target || target.companyId !== companyId) {
    throw notFound('User not found', { messageAr: 'المستخدم غير موجود' });
  }

  // Guard against an admin locking the tenant out of its own administration.
  const losingAdmin =
    target.role === 'ADMIN' && (input.role === 'SALES' || input.isActive === false);

  if (losingAdmin) {
    const otherAdmins = await prisma.user.count({
      where: { companyId, role: 'ADMIN', isActive: true, id: { not: userId } },
    });

    if (otherAdmins === 0) {
      throw conflict('This is the last active admin; promote another user first', {
        messageAr: 'هذا آخر مسؤول نشط، عيّن مسؤولًا آخر أولًا',
      });
    }
  }

  const updated = await prisma.user.update({ where: { id: userId }, data: input, select: managedUserSelect });

  // Deactivation or demotion must not leave live sessions behind.
  if (input.isActive === false || (input.role && input.role !== target.role)) {
    await prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    log.info({ userId, actingUserId }, 'User role or status changed; sessions revoked');
  }

  return updated;
}
