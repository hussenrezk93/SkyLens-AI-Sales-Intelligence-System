import { z } from 'zod';

/** Budget configuration and calculator inputs (BRD 7.3, 7.15). */

export const qualityMode = z.enum(['HIGH_QUALITY', 'BALANCED', 'MORE_LEADS']);

export const upsertBudgetSchema = z
  .object({
    /** `YYYY-MM`. Defaults to the current month. */
    month: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be in YYYY-MM form')
      .optional(),
    monthlyLimit: z.number().nonnegative().max(1_000_000),
    /** Optional absolute ceiling above the monthly plan. */
    hardLimit: z.number().nonnegative().max(1_000_000).nullable().optional(),
    currency: z.string().length(3).toUpperCase().default('USD'),
  })
  .refine(value => value.hardLimit === null || value.hardLimit === undefined || value.hardLimit >= value.monthlyLimit, {
    message: 'The hard cap cannot be below the monthly limit',
    path: ['hardLimit'],
  });
export type UpsertBudgetInput = z.infer<typeof upsertBudgetSchema>;

export const calculatorQuery = z.object({
  qualityMode: qualityMode.default('BALANCED'),
  /** Defaults to the tenant's configured monthly limit. */
  monthlyBudget: z.coerce.number().nonnegative().max(1_000_000).optional(),
});
export type CalculatorQuery = z.infer<typeof calculatorQuery>;
