import type { AuthContext } from '../core/tenant.js';

/**
 * Express request augmentations shared across the application.
 */
declare global {
  namespace Express {
    interface Request {
      /** Correlation id echoed back as the `x-request-id` response header. */
      id: string;
      /** Result of `validateQuery` - Express 5 makes `req.query` read-only. */
      validatedQuery?: Record<string, unknown>;
      /** The authenticated principal, set by `requireAuth` / `optionalAuth`. */
      auth?: AuthContext;
    }
  }
}

export {};
