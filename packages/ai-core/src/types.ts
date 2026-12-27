import type { TokenUsage } from '@knowflow/rag';

export type { TokenUsage };

export const PROVIDER_KINDS = ['deepseek', 'openai-compatible', 'ollama', 'local'] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export type ChatRole = 'system' | 'user' | 'assistant';

export type ChatMessage = { role: ChatRole; content: string };

export type ChatRequest = {
  messages: readonly ChatMessage[];
  /** Overrides params.temperature. */
  temperature?: number;
  /** Overrides params.maxTokens. */
  maxTokens?: number;
  /** 'json' asks the provider for JSON output where supported (response_format / format). */
  responseFormat?: 'text' | 'json';
  signal?: AbortSignal;
  /** Per-request timeout override (ms). */
  timeoutMs?: number;
  /** Per-request retry override (extra attempts after the first). */
  maxRetries?: number;
};

export type ChatResponse = {
  text: string;
  model: string;
  provider: ProviderKind;
  usage: TokenUsage | null;
  finishReason: string | null;
};

export type EmbeddingPurpose = 'query' | 'document';

export type EmbeddingRequest = {
  input: readonly string[];
  /**
   * Optional hint. The local BGE provider applies params.queryInstruction only
   * when purpose === 'query' (no instruction by default); HTTP providers ignore it.
   */
  purpose?: EmbeddingPurpose;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
};

export type EmbeddingResponse = {
  embeddings: number[][];
  model: string;
  provider: ProviderKind;
  dimensions: number;
  usage: TokenUsage | null;
};

/**
 * Provider configuration as stored by the backend model_configs row, with the
 * decrypted API key passed in by the caller (never logged, never persisted here).
 */
export type ProviderConfig = {
  provider: string;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  isExternal?: boolean;
  params?: Record<string, unknown> | null;
};

export interface ChatProvider {
  readonly kind: 'chat';
  readonly provider: ProviderKind;
  readonly model: string;
  readonly isExternal: boolean;
  readonly baseUrl: string | null;
  chat(request: ChatRequest): Promise<ChatResponse>;
}

export interface EmbeddingProvider {
  readonly kind: 'embedding';
  readonly provider: ProviderKind;
  readonly model: string;
  readonly isExternal: boolean;
  readonly baseUrl: string | null;
  /** Known embedding dimension (local BGE = 512; HTTP providers discover it on first call). */
  readonly dimensions?: number;
  embed(request: EmbeddingRequest): Promise<EmbeddingResponse>;
}

export type ModelTestResult = {
  ok: boolean;
  message: string;
  latencyMs: number;
};
