import type { ZodType } from 'zod';
import type { AiOperationType } from '../generated/prisma/enums.js';

/**
 * The provider-neutral AI contract.
 *
 * BRD 12 and the Maintainability requirement in BRD 11: the model and the
 * provider must stay configurable so the product is never welded to one vendor.
 * Everything above this file talks to `AiProvider`; only `ai/providers/*`
 * knows which SDK is in play.
 */

export interface AiMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Which of the two configured models a call wants. */
export type AiModelTier = 'fast' | 'reasoning';

export interface AiRequest<T = unknown> {
  /** Attributes cost and latency in `ai_usage_logs` (BRD 7.15). */
  operation: AiOperationType;
  system: string;
  messages: AiMessage[];
  tier?: AiModelTier;
  maxTokens?: number;
  /** When set, the provider is asked to return JSON matching this schema. */
  schema?: ZodType<T>;
  /** A short name for the schema; some providers require one. */
  schemaName?: string;
  /**
   * The same input the prompt was built from, in object form.
   *
   * Real providers ignore this — it is already serialised into `messages`. The
   * mock provider reads it to produce a deterministic, plausible answer, which
   * is what lets the whole pipeline be exercised without an API key.
   */
  input?: unknown;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  /** Search or tool calls billed separately from tokens (BRD 7.15). */
  searchCalls: number;
}

export interface AiResult<T = unknown> {
  /** Present when the request carried a schema and parsing succeeded. */
  data: T | null;
  text: string;
  usage: AiUsage;
  provider: string;
  model: string;
  durationMs: number;
  /** True when the answer came from the mock provider, not a real model. */
  simulated: boolean;
}

export interface AiProvider {
  readonly name: string;
  /** Resolves the concrete model id used for a tier, for logging and pricing. */
  modelFor(tier: AiModelTier): string;
  complete<T>(request: AiRequest<T>): Promise<AiResult<T>>;
}
