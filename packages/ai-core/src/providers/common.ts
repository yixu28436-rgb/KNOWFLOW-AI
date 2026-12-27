import { AiConfigError } from '../errors.ts';
import {
  DEFAULT_CHAT_TIMEOUT_MS,
  DEFAULT_EMBEDDING_TIMEOUT_MS,
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_BASE_DELAY_MS,
} from '../http.ts';
import type { ProviderConfig, ProviderKind } from '../types.ts';

export type ResolvedSettings = {
  provider: ProviderKind;
  role: 'chat' | 'embedding';
  model: string;
  baseUrl: string | null;
  apiKey: string | null;
  isExternal: boolean;
  params: Record<string, unknown>;
  timeoutMs: number;
  maxRetries: number;
  retryBaseDelayMs: number;
};

export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com/v1';
export const OLLAMA_DEFAULT_BASE_URL = 'http://127.0.0.1:11434';

const DEFAULT_BASE_URLS: Partial<Record<ProviderKind, string>> = {
  deepseek: DEEPSEEK_DEFAULT_BASE_URL,
  ollama: OLLAMA_DEFAULT_BASE_URL,
};

const DEFAULT_EXTERNAL: Record<ProviderKind, boolean> = {
  deepseek: true,
  'openai-compatible': true,
  ollama: false,
  local: false,
};

const BASE_URL_REQUIRED: Record<ProviderKind, boolean> = {
  deepseek: false,
  'openai-compatible': true,
  ollama: false,
  local: false,
};

export function normalizeProviderKind(value: unknown): ProviderKind {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'deepseek') return 'deepseek';
  if (
    raw === 'openai-compatible' ||
    raw === 'openai' ||
    raw === 'openai_compatible' ||
    raw === 'openai-compatible-chat'
  ) {
    return 'openai-compatible';
  }
  if (raw === 'ollama') return 'ollama';
  if (raw === 'local') return 'local';
  throw new AiConfigError(
    `不支持的 AI 服务类型：${String(value ?? '')}（支持 deepseek、openai-compatible、ollama、local）`,
  );
}

export function readNumberParam(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function readStringParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return undefined;
}

/**
 * Validate and normalize a base URL: http/https only, no embedded credentials,
 * no query/hash, trailing slashes removed.
 */
export function normalizeBaseUrl(
  raw: string | null | undefined,
  options: { required: boolean; defaultValue?: string; label: string },
): string | null {
  const candidate = (raw ?? '').trim() || options.defaultValue || '';
  if (!candidate) {
    if (options.required) {
      throw new AiConfigError(`${options.label} 缺少 baseUrl，请在模型配置中填写服务地址（如 http://127.0.0.1:8000/v1）。`);
    }
    return null;
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new AiConfigError(`${options.label} 的 baseUrl 不是合法 URL：${candidate}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AiConfigError(`${options.label} 的 baseUrl 只支持 http/https 协议。`);
  }
  if (url.username || url.password) {
    throw new AiConfigError(`${options.label} 的 baseUrl 不能包含用户名或密码，请把凭据填在 API Key 中。`);
  }
  if (url.search || url.hash) {
    throw new AiConfigError(`${options.label} 的 baseUrl 不能包含查询参数或片段。`);
  }
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path === '/' ? '' : path}`;
}

/** Resolve provider settings from a DB-style config object. */
export function resolveProviderSettings(
  kind: ProviderKind,
  role: 'chat' | 'embedding',
  config: ProviderConfig,
): ResolvedSettings {
  const label = kind === 'deepseek' ? 'DeepSeek' : kind === 'ollama' ? 'Ollama' : kind === 'local' ? '本地模型' : 'OpenAI 兼容服务';
  const model = typeof config.model === 'string' ? config.model.trim() : '';
  if (!model) throw new AiConfigError(`${label} 模型配置缺少 model（模型名称）。`);
  const params =
    config.params && typeof config.params === 'object' && !Array.isArray(config.params)
      ? (config.params as Record<string, unknown>)
      : {};
  const apiKey = typeof config.apiKey === 'string' && config.apiKey.trim() ? config.apiKey.trim() : null;
  const baseUrl =
    kind === 'local'
      ? null
      : normalizeBaseUrl(config.baseUrl, {
          required: BASE_URL_REQUIRED[kind],
          defaultValue: DEFAULT_BASE_URLS[kind],
          label,
        });
  const isExternal =
    typeof config.isExternal === 'boolean' ? config.isExternal : DEFAULT_EXTERNAL[kind];
  const defaultTimeout = role === 'chat' ? DEFAULT_CHAT_TIMEOUT_MS : DEFAULT_EMBEDDING_TIMEOUT_MS;
  const timeoutMs = Math.max(50, Math.floor(readNumberParam(params, 'timeoutMs') ?? defaultTimeout));
  const maxRetries = Math.min(10, Math.max(0, Math.floor(readNumberParam(params, 'maxRetries') ?? DEFAULT_MAX_RETRIES)));
  const retryBaseDelayMs = Math.max(
    0,
    Math.floor(readNumberParam(params, 'retryBaseDelayMs') ?? DEFAULT_RETRY_BASE_DELAY_MS),
  );
  return {
    provider: kind,
    role,
    model,
    baseUrl,
    apiKey,
    isExternal,
    params,
    timeoutMs,
    maxRetries,
    retryBaseDelayMs,
  };
}

/** Append an API suffix without duplicating it when the base URL already includes it. */
export function endpoint(baseUrl: string, suffix: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  if (base.endsWith(suffix)) return base;
  return `${base}${suffix}`;
}

/** Authorization header only when an API key is present (local compatible servers may omit it). */
export function authHeaders(apiKey: string | null, include: boolean): Record<string, string> {
  if (!include || !apiKey) return {};
  return { authorization: `Bearer ${apiKey}` };
}

export function parseJsonMode(params: Record<string, unknown>): 'auto' | 'on' | 'off' {
  const value = params.jsonMode;
  return value === 'on' || value === 'off' ? value : 'auto';
}
