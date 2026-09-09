import { z } from 'zod';

/**
 * Request shapes for the authentication endpoints.
 *
 * The password policy is deliberately about length rather than character
 * classes: a long passphrase beats a short string with a symbol bolted on, and
 * composition rules mostly teach users to write `Password1!`.
 */

const email = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(255)
  .email('Must be a valid email address');

const password = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .max(200, 'Password must be at most 200 characters');

export const loginSchema = z.object({
  email,
  // Not length-validated: an existing password must be accepted as it is, and
  // rejecting it on length would leak the policy in force when it was set.
  password: z.string().min(1, 'Password is required').max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const refreshSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required').max(500),
});
export type RefreshInput = z.infer<typeof refreshSchema>;

export const logoutSchema = z.object({
  refreshToken: z.string().max(500).optional(),
  /** Ends every session for this user, not just the presented one. */
  allDevices: z.boolean().default(false),
});
export type LogoutInput = z.infer<typeof logoutSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(200),
    newPassword: password,
  })
  .refine(value => value.currentPassword !== value.newPassword, {
    message: 'The new password must differ from the current one',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

/** BRD 5 / 7.16 — Admin-only user administration, with a language preference. */
export const createUserSchema = z.object({
  name: z.string().trim().min(2).max(150),
  email,
  password,
  role: z.enum(['ADMIN', 'SALES']).default('SALES'),
  language: z.enum(['AR', 'EN']).default('AR'),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z
  .object({
    name: z.string().trim().min(2).max(150).optional(),
    role: z.enum(['ADMIN', 'SALES']).optional(),
    language: z.enum(['AR', 'EN']).optional(),
    isActive: z.boolean().optional(),
  })
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const userIdParams = z.object({ userId: z.string().uuid('Invalid user id') });

export const updateMeSchema = z
  .object({
    name: z.string().trim().min(2).max(150).optional(),
    language: z.enum(['AR', 'EN']).optional(),
  })
  .refine(value => Object.keys(value).length > 0, { message: 'No fields to update' });
export type UpdateMeInput = z.infer<typeof updateMeSchema>;
