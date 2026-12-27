/**
 * Typed AI errors. Backends should map by `.code`:
 * - `AI_PROVIDER_ERROR`  → HTTP 502 AI_PROVIDER_ERROR (network/config/provider failure)
 * - `AI_RESPONSE_INVALID`→ HTTP 502 AI_RESPONSE_INVALID (model output failed validation
 *   after the one allowed correction retry; do not persist a bogus answer)
 * - `AI_CONFIG_ERROR`    → configuration problem detected before/at call time
 *
 * Error messages are Chinese, user-presentable and never contain API keys,
 * prompts or document contents. `retryable` is a hint for job retry decisions
 * (transient provider failures are retryable; invalid model output is not).
 */

import type { TokenUsage } from '@knowflow/rag';

export type AiErrorCode = 'AI_PROVIDER_ERROR' | 'AI_RESPONSE_INVALID' | 'AI_CONFIG_ERROR';

export type AiProviderErrorReason =
  | 'timeout'
  | 'network'
  | 'http'
  | 'auth'
  | 'rate_limit'
  | 'invalid_response'
  | 'config'
  | 'unsupported'
  | 'aborted'
  | 'local_model';

export class AiProviderError extends Error {
  readonly code: 'AI_PROVIDER_ERROR' = 'AI_PROVIDER_ERROR';
  readonly reason: AiProviderErrorReason;
  readonly provider: string;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(
    reason: AiProviderErrorReason,
    message: string,
    options: { provider: string; retryable?: boolean; status?: number; cause?: unknown },
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AiProviderError';
    this.reason = reason;
    this.provider = options.provider;
    this.retryable = options.retryable ?? false;
    this.status = options.status;
  }
}

export class AiResponseInvalidError extends Error {
  readonly code: 'AI_RESPONSE_INVALID' = 'AI_RESPONSE_INVALID';
  readonly retryable = false;
  readonly errors: string[];
  readonly attempts: number;
  /** Truncated raw model output, for diagnostics; never log full private content. */
  readonly raw?: string;
  /** Token usage across the failed attempts (so callers can still account for cost). */
  readonly usage: TokenUsage | null;
  /** Model reported by the provider for the last attempt, when available. */
  readonly model?: string;

  constructor(
    message: string,
    options: {
      errors: string[];
      attempts: number;
      raw?: string;
      cause?: unknown;
      usage?: TokenUsage | null;
      model?: string;
    },
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AiResponseInvalidError';
    this.errors = options.errors;
    this.attempts = options.attempts;
    this.raw = options.raw;
    this.usage = options.usage ?? null;
    this.model = options.model;
  }
}

export class AiConfigError extends Error {
  readonly code: 'AI_CONFIG_ERROR' = 'AI_CONFIG_ERROR';
  readonly retryable = false;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AiConfigError';
  }
}

/** Short, safe description of an AI error (never includes secrets). */
export function describeAiError(error: unknown): string {
  if (error instanceof AiProviderError || error instanceof AiResponseInvalidError || error instanceof AiConfigError) {
    return error.message;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}
