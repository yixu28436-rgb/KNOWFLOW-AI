import { AiConfigError, AiProviderError } from '../errors.ts';
import { providerLabel, requestJson } from '../http.ts';
import type {
  ChatProvider,
  ChatRequest,
  ChatResponse,
  EmbeddingProvider,
  EmbeddingRequest,
  EmbeddingResponse,
  ProviderConfig,
  TokenUsage,
} from '../types.ts';
import {
  authHeaders,
  parseJsonMode,
  readNumberParam,
  resolveProviderSettings,
  type ResolvedSettings,
} from './common.ts';

type OllamaChatPayload = {
  model?: unknown;
  message?: { content?: unknown };
  done?: unknown;
  done_reason?: unknown;
  prompt_eval_count?: unknown;
  eval_count?: unknown;
};

type OllamaEmbedPayload = {
  model?: unknown;
  embeddings?: unknown;
  prompt_eval_count?: unknown;
};

type OllamaLegacyEmbeddingPayload = { embedding?: unknown };

function ollamaEndpoint(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  let normalized = path.replace(/^\/+/, '');
  if (normalized.startsWith('api/')) normalized = normalized.slice(4);
  if (base.endsWith('/api')) return `${base}/${normalized}`;
  return `${base}/api/${normalized}`;
}

/** Build Ollama `options` from params.ollamaOptions plus request temperature/maxTokens (num_predict). */
function buildOllamaOptions(
  settings: ResolvedSettings,
  request: { temperature?: number; maxTokens?: number },
): Record<string, unknown> {
  const raw = settings.params.ollamaOptions;
  const options: Record<string, unknown> =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? { ...(raw as Record<string, unknown>) }
      : {};
  const temperature = request.temperature ?? readNumberParam(settings.params, 'temperature');
  if (temperature !== undefined) options.temperature = temperature;
  const maxTokens = request.maxTokens ?? readNumberParam(settings.params, 'maxTokens');
  if (maxTokens !== undefined) options.num_predict = Math.max(1, Math.floor(maxTokens));
  return options;
}

function ollamaUsage(promptCount: unknown, completionCount: unknown): TokenUsage | null {
  const prompt = typeof promptCount === 'number' && Number.isFinite(promptCount) ? promptCount : undefined;
  const completion =
    typeof completionCount === 'number' && Number.isFinite(completionCount) ? completionCount : undefined;
  if (prompt === undefined && completion === undefined) return null;
  return {
    ...(prompt !== undefined ? { promptTokens: prompt } : {}),
    ...(completion !== undefined ? { completionTokens: completion } : {}),
    ...(prompt !== undefined || completion !== undefined
      ? { totalTokens: (prompt ?? 0) + (completion ?? 0) }
      : {}),
  };
}

function validateVectors(vectors: unknown, expectedCount: number, label: string, kind: 'ollama'): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new AiProviderError(
      'invalid_response',
      `${label} Embedding 返回数量不匹配（期望 ${expectedCount} 条）。`,
      { provider: kind, retryable: true },
    );
  }
  let dims = 0;
  const result: number[][] = [];
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length === 0) {
      throw new AiProviderError('invalid_response', `${label} Embedding 返回了空向量或格式错误。`, {
        provider: kind,
        retryable: true,
      });
    }
    if (!vector.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      throw new AiProviderError('invalid_response', `${label} Embedding 向量包含非数值。`, {
        provider: kind,
        retryable: true,
      });
    }
    if (dims === 0) dims = vector.length;
    else if (vector.length !== dims) {
      throw new AiProviderError('invalid_response', `${label} Embedding 返回的向量维度不一致。`, {
        provider: kind,
        retryable: true,
      });
    }
    result.push(vector as number[]);
  }
  return result;
}

/**
 * Native Ollama Chat provider: POST {baseUrl}/api/chat
 *   { model, messages, stream: false, format?: "json", options? }
 * → message.content. JSON mode sends `format: "json"`; params.jsonMode='auto'
 * retries once without it on 400/422. Ollama runs locally by default
 * (isExternal=false) and needs no API key.
 */
export function createOllamaChatProvider(config: ProviderConfig): ChatProvider {
  const settings = resolveProviderSettings('ollama', 'chat', config);
  const baseUrl = settings.baseUrl as string;
  const url = ollamaEndpoint(baseUrl, 'chat');
  const headers = { ...authHeaders(settings.apiKey, true) };
  const jsonMode = parseJsonMode(settings.params);
  const label = providerLabel('ollama');

  return {
    kind: 'chat',
    provider: 'ollama',
    model: settings.model,
    isExternal: settings.isExternal,
    baseUrl,
    async chat(request: ChatRequest): Promise<ChatResponse> {
      if (!Array.isArray(request.messages) || request.messages.length === 0) {
        throw new AiConfigError('chat 请求缺少 messages。');
      }
      const body: Record<string, unknown> = {
        model: settings.model,
        messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
        stream: false,
      };
      const options = buildOllamaOptions(settings, request);
      if (Object.keys(options).length > 0) body.options = options;
      const wantsJson = (request.responseFormat ?? 'text') === 'json';
      if (wantsJson && jsonMode !== 'off') body.format = 'json';

      const send = (payload: Record<string, unknown>): Promise<OllamaChatPayload> =>
        requestJson<OllamaChatPayload>({
          url,
          headers,
          body: payload,
          timeoutMs: request.timeoutMs ?? settings.timeoutMs,
          maxRetries: request.maxRetries ?? settings.maxRetries,
          retryBaseDelayMs: settings.retryBaseDelayMs,
          signal: request.signal,
          provider: 'ollama',
        });

      let payload: OllamaChatPayload;
      try {
        payload = await send(body);
      } catch (error) {
        const canFallback =
          wantsJson &&
          jsonMode === 'auto' &&
          'format' in body &&
          error instanceof AiProviderError &&
          (error.status === 400 || error.status === 422);
        if (!canFallback) throw error;
        const fallback = { ...body };
        delete fallback.format;
        payload = await send(fallback);
      }

      const content = payload.message?.content;
      if (typeof content !== 'string') {
        throw new AiProviderError('invalid_response', `${label} 返回内容为空或格式无法识别。`, {
          provider: 'ollama',
          retryable: true,
        });
      }
      const done = payload.done === true;
      return {
        text: content,
        model: typeof payload.model === 'string' && payload.model ? payload.model : settings.model,
        provider: 'ollama',
        usage: ollamaUsage(payload.prompt_eval_count, payload.eval_count),
        finishReason:
          typeof payload.done_reason === 'string'
            ? payload.done_reason
            : done
              ? 'stop'
              : null,
      };
    },
  };
}

/**
 * Native Ollama Embedding provider.
 * Primary: POST {baseUrl}/api/embed { model, input: string[] } → embeddings[][].
 * If the server is too old for /api/embed (404/405), falls back to the legacy
 * POST {baseUrl}/api/embeddings { model, prompt } per input.
 */
export function createOllamaEmbeddingProvider(config: ProviderConfig): EmbeddingProvider {
  const settings = resolveProviderSettings('ollama', 'embedding', config);
  const baseUrl = settings.baseUrl as string;
  const url = ollamaEndpoint(baseUrl, 'embed');
  const legacyUrl = ollamaEndpoint(baseUrl, 'embeddings');
  const headers = { ...authHeaders(settings.apiKey, true) };
  const label = providerLabel('ollama');
  let dimensions: number | undefined;

  return {
    kind: 'embedding',
    provider: 'ollama',
    model: settings.model,
    isExternal: settings.isExternal,
    baseUrl,
    get dimensions(): number | undefined {
      return dimensions;
    },
    async embed(request: EmbeddingRequest): Promise<EmbeddingResponse> {
      const input = (request.input ?? []).map((text) => String(text ?? ''));
      if (input.length === 0) {
        return { embeddings: [], model: settings.model, provider: 'ollama', dimensions: dimensions ?? 0, usage: null };
      }
      const timeoutMs = request.timeoutMs ?? settings.timeoutMs;
      const maxRetries = request.maxRetries ?? settings.maxRetries;

      let payload: OllamaEmbedPayload;
      try {
        payload = await requestJson<OllamaEmbedPayload>({
          url,
          headers,
          body: { model: settings.model, input },
          timeoutMs,
          maxRetries,
          retryBaseDelayMs: settings.retryBaseDelayMs,
          signal: request.signal,
          provider: 'ollama',
        });
      } catch (error) {
        if (error instanceof AiProviderError && (error.status === 404 || error.status === 405)) {
          // Legacy /api/embeddings fallback (one request per input).
          const vectors: number[][] = [];
          for (const text of input) {
            const legacy = await requestJson<OllamaLegacyEmbeddingPayload>({
              url: legacyUrl,
              headers,
              body: { model: settings.model, prompt: text },
              timeoutMs,
              maxRetries,
              retryBaseDelayMs: settings.retryBaseDelayMs,
              signal: request.signal,
              provider: 'ollama',
            });
            if (!Array.isArray(legacy.embedding)) {
              throw new AiProviderError('invalid_response', `${label}（旧版 /api/embeddings）返回格式错误。`, {
                provider: 'ollama',
                retryable: true,
              });
            }
            vectors.push(legacy.embedding as number[]);
          }
          const validated = validateVectors(vectors, input.length, label, 'ollama');
          dimensions = validated[0]?.length ?? 0;
          return {
            embeddings: validated,
            model: settings.model,
            provider: 'ollama',
            dimensions,
            usage: null,
          };
        }
        throw error;
      }

      const embeddings = validateVectors(payload.embeddings, input.length, label, 'ollama');
      dimensions = embeddings[0]?.length ?? 0;
      return {
        embeddings,
        model: typeof payload.model === 'string' && payload.model ? payload.model : settings.model,
        provider: 'ollama',
        dimensions,
        usage: ollamaUsage(payload.prompt_eval_count, undefined),
      };
    },
  };
}
