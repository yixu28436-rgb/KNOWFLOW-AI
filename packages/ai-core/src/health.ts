import { describeAiError } from './errors.ts';
import type { ChatProvider, EmbeddingProvider, ModelTestResult } from './types.ts';

/**
 * Model health test: a tiny real call through the same adapter used for normal
 * traffic (chat → /chat/completions or /api/chat; embedding → /embeddings,
 * /api/embed or the local model). Never uses a separate "test endpoint".
 *
 * Returns `{ ok, message, latencyMs }`. The message is Chinese and safe to show
 * to the user (no API keys, prompts or document content). Uses a short timeout
 * and no retries so the settings page responds quickly; local embedding may
 * load/download the model on its first test call.
 */
export async function testModel(provider: ChatProvider | EmbeddingProvider): Promise<ModelTestResult> {
  const startedAt = Date.now();
  try {
    if (provider.kind === 'chat') {
      const response = await provider.chat({
        messages: [
          { role: 'system', content: '你是连接测试助手，只需按要求回复。' },
          { role: 'user', content: '请只回复 OK' },
        ],
        maxTokens: 8,
        temperature: 0,
        responseFormat: 'text',
        timeoutMs: 10_000,
        maxRetries: 0,
      });
      const latencyMs = Date.now() - startedAt;
      if (typeof response.text !== 'string' || response.text.trim() === '') {
        return { ok: false, message: '连接测试失败：模型返回了空内容。', latencyMs };
      }
      return {
        ok: true,
        message: `对话模型连接成功（${provider.provider}/${response.model || provider.model}）`,
        latencyMs,
      };
    }

    const response = await provider.embed({
      input: ['KnowFlow AI 连接测试'],
      purpose: 'query',
      timeoutMs: 20_000,
      maxRetries: 0,
    });
    const latencyMs = Date.now() - startedAt;
    const vector = response.embeddings[0];
    if (!Array.isArray(vector) || vector.length === 0) {
      return { ok: false, message: '连接测试失败：Embedding 模型返回了空向量。', latencyMs };
    }
    return {
      ok: true,
      message: `Embedding 模型连接成功（${provider.provider}/${provider.model}，${vector.length} 维）`,
      latencyMs,
    };
  } catch (error) {
    return {
      ok: false,
      message: `连接测试失败：${describeAiError(error)}`,
      latencyMs: Date.now() - startedAt,
    };
  }
}
