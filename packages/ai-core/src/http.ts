import { AiProviderError } from './errors.ts';
import type { ProviderKind } from './types.ts';

export const DEFAULT_CHAT_TIMEOUT_MS = 60_000;
export const DEFAULT_EMBEDDING_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_RETRIES = 2;
export const DEFAULT_RETRY_BASE_DELAY_MS = 250;

const PROVIDER_LABELS: Record<ProviderKind, string> = {
  deepseek: 'DeepSeek',
  'openai-compatible': 'OpenAI 兼容服务',
  ollama: 'Ollama',
  local: '本地模型',
};

export function providerLabel(kind: ProviderKind): string {
  return PROVIDER_LABELS[kind] ?? kind;
}

/**
 * Extract a short, safe provider error message from an HTTP error body.
 * Truncated to 200 chars; never includes request prompts or credentials.
 */
export function extractProviderErrorMessage(bodyText: string): string {
  if (!bodyText) return '';
  const trimmed = bodyText.trim();
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      const errorField = record.error;
      if (typeof errorField === 'string') return sanitizeSnippet(errorField);
      if (errorField && typeof errorField === 'object') {
        const message = (errorField as Record<string, unknown>).message;
        if (typeof message === 'string') return sanitizeSnippet(message);
      }
      if (typeof record.message === 'string') return sanitizeSnippet(record.message);
      if (typeof record.detail === 'string') return sanitizeSnippet(record.detail);
    }
  } catch {
    // Non-JSON body (HTML error page, plain text); fall through.
  }
  return sanitizeSnippet(trimmed);
}

function sanitizeSnippet(value: string): string {
  const singleLine = value.replace(/\s+/g, ' ').trim();
  const redacted = singleLine
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***');
  return redacted.length > 200 ? `${redacted.slice(0, 199)}…` : redacted;
}

/** Parse Retry-After (seconds or HTTP date) into milliseconds, capped at 5s. */
export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(5000, Math.round(seconds * 1000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) {
    return Math.min(5000, Math.max(0, date - Date.now()));
  }
  return null;
}

function abortError(signal: AbortSignal | undefined, kind: ProviderKind, timedOut: boolean): AiProviderError {
  if (signal?.aborted) {
    return new AiProviderError('aborted', 'AI 请求已取消。', { provider: kind, retryable: false });
  }
  return new AiProviderError(
    'timeout',
    `${providerLabel(kind)} 请求超时，请检查网络或调大超时时间后重试。`,
    { provider: kind, retryable: true },
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export type JsonRequestOptions = {
  url: string;
  method?: 'POST' | 'GET';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  /** Extra attempts after the first (0 = no retry). */
  maxRetries: number;
  retryBaseDelayMs?: number;
  signal?: AbortSignal;
  provider: ProviderKind;
};

/**
 * JSON-over-HTTP with timeouts and retries.
 *
 * Retries (with exponential backoff, honouring Retry-After) happen on network
 * errors, timeouts, HTTP 408/409/425/429/5xx and unparseable 2xx bodies.
 * Auth errors (401/403), other 4xx and caller aborts are not retried. Errors are
 * `AiProviderError` (`code='AI_PROVIDER_ERROR'`) and never include credentials,
 * request bodies, prompts or document content.
 */
export async function requestJson<T>(options: JsonRequestOptions): Promise<T> {
  const provider = options.provider;
  const label = providerLabel(provider);
  const maxRetries = Math.max(0, Math.floor(options.maxRetries));
  const baseDelay = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
  const method = options.method ?? 'POST';

  let lastError: AiProviderError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (options.signal?.aborted) {
      throw new AiProviderError('aborted', 'AI 请求已取消。', { provider, retryable: false });
    }
    const timeoutSignal = AbortSignal.timeout(Math.max(1, options.timeoutMs));
    const combined = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

    let response: Response;
    try {
      response = await fetch(options.url, {
        method,
        headers: {
          accept: 'application/json',
          ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(options.headers ?? {}),
        },
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        signal: combined,
      });
    } catch (error) {
      const aborted = options.signal?.aborted ?? false;
      const timedOut = timeoutSignal.aborted && !aborted;
      const wrapped = aborted || timedOut
        ? abortError(options.signal, provider, timedOut)
        : new AiProviderError(
            'network',
            `无法连接${label}：${error instanceof Error ? error.message : String(error)}`,
            { provider, retryable: true, cause: error },
          );
      lastError = wrapped;
      if (!wrapped.retryable || attempt >= maxRetries) throw wrapped;
      try {
        await sleep(baseDelay * 2 ** attempt, options.signal);
      } catch {
        throw new AiProviderError('aborted', 'AI 请求已取消。', { provider, retryable: false });
      }
      continue;
    }

    let bodyText = '';
    try {
      bodyText = await response.text();
    } catch (error) {
      // Body read interrupted by timeout/abort.
      const aborted = options.signal?.aborted ?? false;
      const wrapped = aborted || timeoutSignal.aborted
        ? abortError(options.signal, provider, !aborted)
        : new AiProviderError('network', `读取${label}响应失败：${error instanceof Error ? error.message : String(error)}`, {
            provider,
            retryable: true,
            cause: error,
          });
      lastError = wrapped;
      if (!wrapped.retryable || attempt >= maxRetries) throw wrapped;
      try {
        await sleep(baseDelay * 2 ** attempt, options.signal);
      } catch {
        throw new AiProviderError('aborted', 'AI 请求已取消。', { provider, retryable: false });
      }
      continue;
    }

    if (!response.ok) {
      const status = response.status;
      const snippet = extractProviderErrorMessage(bodyText);
      const retryable = status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
      const reason = status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limit' : 'http';
      const message =
        status === 401 || status === 403
          ? `${label} 认证失败（HTTP ${status}）：请检查 API Key 是否正确、是否有权限。${snippet ? `服务返回：${snippet}` : ''}`
          : status === 429
            ? `${label} 请求过于频繁或额度不足（HTTP 429）：${snippet || '请稍后重试'}`
            : `${label} 请求失败（HTTP ${status}）${snippet ? `：${snippet}` : ''}`;
      const error = new AiProviderError(reason, message, { provider, retryable, status });
      lastError = error;
      if (!retryable || attempt >= maxRetries) throw error;
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      try {
        await sleep(retryAfter ?? baseDelay * 2 ** attempt, options.signal);
      } catch {
        throw new AiProviderError('aborted', 'AI 请求已取消。', { provider, retryable: false });
      }
      continue;
    }

    try {
      return JSON.parse(bodyText) as T;
    } catch (error) {
      const wrapped = new AiProviderError('invalid_response', `${label} 返回了无法解析的 JSON 响应。`, {
        provider,
        retryable: true,
        cause: error,
      });
      lastError = wrapped;
      if (attempt >= maxRetries) throw wrapped;
      try {
        await sleep(baseDelay * 2 ** attempt, options.signal);
      } catch {
        throw new AiProviderError('aborted', 'AI 请求已取消。', { provider, retryable: false });
      }
    }
  }

  throw (
    lastError ??
    new AiProviderError('network', `${label} 请求失败。`, { provider, retryable: true })
  );
}
