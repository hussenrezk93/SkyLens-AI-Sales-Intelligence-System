/**
 * Express request augmentations shared across the application.
 * The authenticated principal is attached in Part 3 (Auth & Tenancy).
 */
declare global {
  namespace Express {
    interface Request {
      /** Correlation id echoed back as the `x-request-id` response header. */
      id: string;
      /** Result of `validateQuery` — Express 5 makes `req.query` read-only. */
      validatedQuery?: Record<string, unknown>;
    }
  }
}

export {};
