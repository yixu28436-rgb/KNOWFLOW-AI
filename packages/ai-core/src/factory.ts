import { AiConfigError } from './errors.ts';
import { normalizeProviderKind } from './providers/common.ts';
import { createLocalEmbeddingProvider } from './providers/local.ts';
import { createOllamaChatProvider, createOllamaEmbeddingProvider } from './providers/ollama.ts';
import { createOpenAiChatProvider, createOpenAiEmbeddingProvider } from './providers/openai.ts';
import type { ChatProvider, EmbeddingProvider, ProviderConfig } from './types.ts';

/**
 * Create a chat provider from a model_configs-style config:
 * `{ provider, baseUrl, model, apiKey, isExternal, params }`.
 * - deepseek → OpenAI-compatible chat, default baseUrl https://api.deepseek.com/v1
 * - openai-compatible → /chat/completions (apiKey optional; omitted → no auth header)
 * - ollama → native /api/chat (default baseUrl http://127.0.0.1:11434)
 * - local → not supported for chat (built-in local model is embedding-only)
 */
export function createChatProvider(config: ProviderConfig): ChatProvider {
  const kind = normalizeProviderKind(config.provider);
  switch (kind) {
    case 'deepseek':
    case 'openai-compatible':
      return createOpenAiChatProvider(kind, config);
    case 'ollama':
      return createOllamaChatProvider(config);
    case 'local':
      throw new AiConfigError(
        'provider=local 目前只支持本地 Embedding，不能用于对话；请配置 deepseek / openai-compatible / ollama 对话模型。',
      );
    default:
      throw new AiConfigError(`不支持的 AI 服务类型：${String(config.provider)}`);
  }
}

/**
 * Create an embedding provider from a model_configs-style config.
 * - local → built-in BGE-small-zh-v1.5 via transformers.js (lazy; cache in params.cacheDir)
 * - ollama → native /api/embed with /api/embeddings fallback
 * - openai-compatible → /embeddings
 * - deepseek → rejected (DeepSeek's API has no embeddings endpoint)
 */
export function createEmbeddingProvider(config: ProviderConfig): EmbeddingProvider {
  const kind = normalizeProviderKind(config.provider);
  switch (kind) {
    case 'local':
      return createLocalEmbeddingProvider(config);
    case 'ollama':
      return createOllamaEmbeddingProvider(config);
    case 'openai-compatible':
      return createOpenAiEmbeddingProvider(kind, config);
    case 'deepseek':
      throw new AiConfigError(
        'DeepSeek 官方接口不提供 Embedding；请配置 openai-compatible、ollama 或 local Embedding 模型。',
      );
    default:
      throw new AiConfigError(`不支持的 AI 服务类型：${String(config.provider)}`);
  }
}

/** Dispatch by role; explicit factories are preferred when the type matters. */
export function createProvider(
  role: 'chat' | 'embedding',
  config: ProviderConfig,
): ChatProvider | EmbeddingProvider {
  if (role === 'chat') return createChatProvider(config);
  if (role === 'embedding') return createEmbeddingProvider(config);
  throw new AiConfigError(`不支持的模型角色：${String(role)}（支持 chat、embedding）`);
}
