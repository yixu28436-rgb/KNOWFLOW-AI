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
  endpoint,
  parseJsonMode,
  readNumberParam,
  resolveProviderSettings,
} from './common.ts';

type OpenAICompatibleKind = 'deepseek' | 'openai-compatible';

type OpenAiChatPayload = {
  model?: unknown;
  choices?: Array<{
    message?: { content?: unknown };
    text?: unknown;
    finish_reason?: unknown;
  }>;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
  };
};

type OpenAiEmbeddingPayload = {
  model?: unknown;
  data?: Array<{ embedding?: unknown; index?: unknown }>;
  usage?: {
    prompt_tokens?: unknown;
    total_tokens?: unknown;
  };
};

function readUsage(usage: unknown): TokenUsage | null {
  if (!usage || typeof usage !== 'object') return null;
  const record = usage as Record<string, unknown>;
  const pick = (key: string): number | undefined =>
    typeof record[key] === 'number' && Number.isFinite(record[key]) ? (record[key] as number) : undefined;
  const promptTokens = pick('prompt_tokens');
  const completionTokens = pick('completion_tokens');
  const totalTokens = pick('total_tokens');
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) return null;
  return {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

function contentToText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const pieces: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') pieces.push(part);
      else if (part && typeof part === 'object') {
        const text = (part as { text?: unknown }).text;
        if (typeof text === 'string') pieces.push(text);
      }
    }
    return pieces.join('');
  }
  return null;
}

/**
 * OpenAI-compatible Chat provider. Used for provider 'deepseek' (DeepSeek's
 * OpenAI-compatible API, default base URL https://api.deepseek.com/v1) and for
 * 'openai-compatible' (OpenAI, vLLM, LM Studio, LocalAI, mock servers, ...).
 *
 * Request: POST {baseUrl}/chat/completions
 *   { model, messages, stream: false, temperature?, max_tokens?, response_format? }
 * Response: choices[0].message.content (+ optional usage / model / finish_reason).
 * JSON mode (responseFormat 'json') sends `response_format: {type:"json_object"}`;
 * with params.jsonMode='auto' (default) a 400/422 is retried once without it
 * for servers that don't support the field. Set params.jsonMode='off' to never
 * send it, or 'on' to always send it.
 */
export function createOpenAiChatProvider(kind: OpenAICompatibleKind, config: ProviderConfig): ChatProvider {
  const settings = resolveProviderSettings(kind, 'chat', config);
  const baseUrl = settings.baseUrl as string;
  const url = endpoint(baseUrl, '/chat/completions');
  const headers = {
    ...authHeaders(settings.apiKey, true),
  };
  const jsonMode = parseJsonMode(settings.params);
  const label = providerLabel(kind);
  const provider = kind;

  return {
    kind: 'chat',
    provider,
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
      const temperature = request.temperature ?? readNumberParam(settings.params, 'temperature');
      if (temperature !== undefined) body.temperature = temperature;
      const maxTokens = request.maxTokens ?? readNumberParam(settings.params, 'maxTokens');
      if (maxTokens !== undefined) body.max_tokens = Math.max(1, Math.floor(maxTokens));
      const wantsJson = (request.responseFormat ?? 'text') === 'json';
      if (wantsJson && jsonMode !== 'off') body.response_format = { type: 'json_object' };

      const send = (payload: Record<string, unknown>): Promise<OpenAiChatPayload> =>
        requestJson<OpenAiChatPayload>({
          url,
          headers,
          body: payload,
          timeoutMs: request.timeoutMs ?? settings.timeoutMs,
          maxRetries: request.maxRetries ?? settings.maxRetries,
          retryBaseDelayMs: settings.retryBaseDelayMs,
          signal: request.signal,
          provider: kind,
        });

      let payload: OpenAiChatPayload;
      try {
        payload = await send(body);
      } catch (error) {
        const canFallback =
          wantsJson &&
          jsonMode === 'auto' &&
          'response_format' in body &&
          error instanceof AiProviderError &&
          (error.status === 400 || error.status === 422);
        if (!canFallback) throw error;
        const fallback = { ...body };
        delete fallback.response_format;
        payload = await send(fallback);
      }

      const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined;
      let text = contentToText(choice?.message?.content);
      if (text === null) {
        if (typeof choice?.text === 'string') text = choice.text;
      }
      if (typeof text !== 'string') {
        throw new AiProviderError('invalid_response', `${label} 返回内容为空或格式无法识别。`, {
          provider: kind,
          retryable: true,
        });
      }
      return {
        text,
        model: typeof payload.model === 'string' && payload.model ? payload.model : settings.model,
        provider: kind,
        usage: readUsage(payload.usage),
        finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
      };
    },
  };
}

/**
 * OpenAI-compatible Embedding provider: POST {baseUrl}/embeddings
 *   { model, input: string[] } → data[].embedding (sorted by index).
 */
export function createOpenAiEmbeddingProvider(
  kind: OpenAICompatibleKind,
  config: ProviderConfig,
): EmbeddingProvider {
  const settings = resolveProviderSettings(kind, 'embedding', config);
  const baseUrl = settings.baseUrl as string;
  const url = endpoint(baseUrl, '/embeddings');
  const headers = { ...authHeaders(settings.apiKey, true) };
  const label = providerLabel(kind);
  let dimensions: number | undefined;

  return {
    kind: 'embedding',
    provider: kind,
    model: settings.model,
    isExternal: settings.isExternal,
    baseUrl,
    get dimensions(): number | undefined {
      return dimensions;
    },
    async embed(request: EmbeddingRequest): Promise<EmbeddingResponse> {
      const input = (request.input ?? []).map((text) => String(text ?? ''));
      if (input.length === 0) {
        return {
          embeddings: [],
          model: settings.model,
          provider: kind,
          dimensions: dimensions ?? 0,
          usage: null,
        };
      }
      const payload = await requestJson<OpenAiEmbeddingPayload>({
        url,
        headers,
        body: { model: settings.model, input },
        timeoutMs: request.timeoutMs ?? settings.timeoutMs,
        maxRetries: request.maxRetries ?? settings.maxRetries,
        retryBaseDelayMs: settings.retryBaseDelayMs,
        signal: request.signal,
        provider: kind,
      });
      const data = Array.isArray(payload.data) ? [...payload.data] : [];
      if (data.length !== input.length) {
        throw new AiProviderError(
          'invalid_response',
          `${label} Embedding 返回数量不匹配（期望 ${input.length} 条，实际 ${data.length} 条）。`,
          { provider: kind, retryable: true },
        );
      }
      if (data.every((entry) => typeof entry.index === 'number')) {
        data.sort((a, b) => (a.index as number) - (b.index as number));
      }
      const embeddings: number[][] = [];
      let dims = 0;
      for (const entry of data) {
        if (!Array.isArray(entry.embedding) || entry.embedding.length === 0) {
          throw new AiProviderError('invalid_response', `${label} Embedding 返回了空向量或格式错误。`, {
            provider: kind,
            retryable: true,
          });
        }
        if (!entry.embedding.every((value) => typeof value === 'number' && Number.isFinite(value))) {
          throw new AiProviderError('invalid_response', `${label} Embedding 向量包含非数值。`, {
            provider: kind,
            retryable: true,
          });
        }
        if (dims === 0) dims = entry.embedding.length;
        else if (entry.embedding.length !== dims) {
          throw new AiProviderError('invalid_response', `${label} Embedding 返回的向量维度不一致。`, {
            provider: kind,
            retryable: true,
          });
        }
        embeddings.push(entry.embedding as number[]);
      }
      dimensions = dims;
      return {
        embeddings,
        model: typeof payload.model === 'string' && payload.model ? payload.model : settings.model,
        provider: kind,
        dimensions: dims,
        usage: readUsage(payload.usage),
      };
    },
  };
}
