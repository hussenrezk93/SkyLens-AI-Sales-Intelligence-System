import type { Prisma } from '../generated/prisma/client.js';

/**
 * Bridge between application objects and Prisma's JSON columns.
 *
 * `Prisma.InputJsonValue` is defined with an index signature, and TypeScript
 * will not accept a named interface or a Zod-inferred type as satisfying it
 * even when the value is plainly JSON-serialisable. Everything that reaches a
 * JSON column here has already been validated by Zod, so it is JSON by
 * construction — this module is the single, documented place where that is
 * asserted, instead of a cast scattered through every service.
 */

export const asJson = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

/** Narrows an unknown JSON column to an object, or `{}` for null/array/scalar. */
export const asJsonObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Narrows an unknown JSON column to an array, or `[]`. */
export const asJsonArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
