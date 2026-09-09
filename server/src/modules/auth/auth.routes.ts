import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { sendCreated, sendData } from '../../core/http.js';
import { validateBody, validateParams } from '../../core/validate.js';
import { auth, tenantId } from '../../core/tenant.js';
import { Permission } from '../../core/permissions.js';
import { requireAuth, requirePermission } from '../../middleware/authenticate.js';
import { isTest } from '../../config/env.js';
import * as authService from './auth.service.js';
import {
  changePasswordSchema,
  createUserSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  updateMeSchema,
  updateUserSchema,
  userIdParams,
} from './auth.schemas.js';

/**
 * Authentication and user administration endpoints.
 *
 * Sessions are a short-lived JWT plus a rotating opaque refresh token, both
 * returned in the response body so the SPA can store them as it sees fit.
 */
export const authRouter: Router = Router();

/**
 * Credential endpoints are rate limited per IP and email so a stolen password
 * list cannot be sprayed against the login form (BRD 11, Security).
 * Disabled under test, where the suite deliberately fails logins in a loop.
 */
const credentialsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => isTest,
  keyGenerator: (request): string => {
    const email = typeof request.body?.email === 'string' ? request.body.email.toLowerCase() : '';
    // ipKeyGenerator normalises IPv6 to a /64 prefix so a single client cannot
    // walk through addresses in its own subnet to reset the counter.
    return `${ipKeyGenerator(request.ip ?? '')}:${email}`;
  },
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many attempts. Try again in a few minutes.',
      messageAr: 'محاولات كثيرة، برجاء المحاولة بعد قليل',
    },
  },
});

const device = (request: import('express').Request) => ({
  userAgent: request.get('user-agent'),
  ipAddress: request.ip,
});

// --- Public ---------------------------------------------------------------

authRouter.post('/auth/login', credentialsLimiter, validateBody(loginSchema), async (request, response) => {
  const { email, password } = request.body;
  const result = await authService.login(email, password, device(request));
  sendData(response, result);
});

authRouter.post('/auth/refresh', validateBody(refreshSchema), async (request, response) => {
  const result = await authService.refreshSession(request.body.refreshToken, device(request));
  sendData(response, result);
});

// --- Authenticated --------------------------------------------------------

authRouter.post('/auth/logout', requireAuth, validateBody(logoutSchema), async (request, response) => {
  const result = await authService.logout(auth(request).userId, request.body.refreshToken, request.body.allDevices);
  sendData(response, result);
});

authRouter.get('/auth/me', requireAuth, async (request, response) => {
  sendData(response, await authService.getSessionUser(auth(request).userId));
});

authRouter.patch('/auth/me', requireAuth, validateBody(updateMeSchema), async (request, response) => {
  sendData(response, await authService.updateOwnProfile(auth(request).userId, request.body));
});

authRouter.post(
  '/auth/change-password',
  requireAuth,
  credentialsLimiter,
  validateBody(changePasswordSchema),
  async (request, response) => {
    const { currentPassword, newPassword } = request.body;
    await authService.changePassword(auth(request).userId, currentPassword, newPassword);
    sendData(response, { changed: true, message: 'Password changed. Sign in again on your other devices.' });
  },
);

// --- User administration (Admin only, BRD 5) ------------------------------

authRouter.get(
  '/users',
  requireAuth,
  requirePermission(Permission.USER_MANAGE),
  async (request, response) => {
    sendData(response, await authService.listUsers(tenantId(request)));
  },
);

authRouter.post(
  '/users',
  requireAuth,
  requirePermission(Permission.USER_MANAGE),
  validateBody(createUserSchema),
  async (request, response) => {
    sendCreated(response, await authService.createUser(tenantId(request), request.body));
  },
);

authRouter.patch(
  '/users/:userId',
  requireAuth,
  requirePermission(Permission.USER_MANAGE),
  validateParams(userIdParams),
  validateBody(updateUserSchema),
  async (request, response) => {
    const updated = await authService.updateUser(
      tenantId(request),
      request.params.userId as string,
      auth(request).userId,
      request.body,
    );
    sendData(response, updated);
  },
);
