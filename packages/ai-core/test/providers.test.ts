import { afterEach, describe, expect, it } from 'vitest';
import {
  AiConfigError,
  AiProviderError,
  DEEPSEEK_DEFAULT_BASE_URL,
  OLLAMA_DEFAULT_BASE_URL,
  createChatProvider,
  createEmbeddingProvider,
  createProvider,
  testModel,
  type ChatProvider,
  type EmbeddingProvider,
} from '../src/index.ts';
import { delay, sendJson, startMockServer, type MockHandler, type MockServer } from './mock-server.ts';

const servers: MockServer[] = [];

async function serve(handler: MockHandler): Promise<MockServer> {
  const server = await startMockServer(handler);
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
});

const chatPayload = (content: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  model: 'mock-model-v2',
  choices: [{ message: { content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  ...extra,
});

describe('OpenAI-compatible chat provider', () => {
  it('sends the expected request and parses choices, model, usage and finish_reason', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 200, chatPayload('{"ok":true}'));
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1/`,
      model: 'mock-model',
      apiKey: 'sk-test-secret',
      isExternal: false,
      params: { temperature: 0.2 },
    });
    expect(provider.kind).toBe('chat');
    expect(provider.provider).toBe('openai-compatible');
    expect(provider.baseUrl).toBe(`${server.origin}/v1`);
    expect(provider.isExternal).toBe(false);

    const response = await provider.chat({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
      maxTokens: 64,
      responseFormat: 'json',
    });
    expect(response).toEqual({
      text: '{"ok":true}',
      model: 'mock-model-v2',
      provider: 'openai-compatible',
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      finishReason: 'stop',
    });
    expect(server.requests).toHaveLength(1);
    const request = server.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe('/v1/chat/completions');
    expect(request?.headers.authorization).toBe('Bearer sk-test-secret');
    expect(String(request?.headers['content-type'])).toContain('application/json');
    expect(request?.body).toEqual({
      model: 'mock-model',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
      stream: false,
      temperature: 0.2,
      max_tokens: 64,
      response_format: { type: 'json_object' },
    });
  });

  it('omits Authorization when no apiKey is configured and response_format for text requests', async () => {
    const server = await serve((_req, res) => sendJson(res, 200, chatPayload('plain answer')));
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'local-model',
      apiKey: null,
      isExternal: false,
    });
    const response = await provider.chat({
      messages: [{ role: 'user', content: 'hello' }],
      responseFormat: 'text',
    });
    expect(response.text).toBe('plain answer');
    const request = server.requests[0];
    expect(request?.headers.authorization).toBeUndefined();
    const body = request?.body as Record<string, unknown>;
    expect(body.response_format).toBeUndefined();
    expect(body.stream).toBe(false);
    expect(body.max_tokens).toBeUndefined();
    expect(body.temperature).toBeUndefined();
  });

  it('falls back once without response_format when a server rejects JSON mode with 400', async () => {
    const server = await serve((req, res) => {
      const body = req.body as Record<string, unknown>;
      if (body.response_format) {
        sendJson(res, 400, { error: { message: 'response_format is not supported by this model' } });
      } else {
        sendJson(res, 200, chatPayload('{"ok":true}'));
      }
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { maxRetries: 0 },
    });
    const response = await provider.chat({
      messages: [{ role: 'user', content: 'x' }],
      responseFormat: 'json',
    });
    expect(response.text).toBe('{"ok":true}');
    expect(server.requests).toHaveLength(2);
    expect((server.requests[0]?.body as Record<string, unknown>).response_format).toEqual({
      type: 'json_object',
    });
    expect((server.requests[1]?.body as Record<string, unknown>).response_format).toBeUndefined();
  });

  it('does not fall back when jsonMode=on, and never sends response_format when jsonMode=off', async () => {
    const server = await serve((req, res) => {
      const body = req.body as Record<string, unknown>;
      if (body.response_format) sendJson(res, 400, { error: { message: 'response_format unsupported' } });
      else sendJson(res, 200, chatPayload('ok'));
    });
    const strict = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { jsonMode: 'on', maxRetries: 0 },
    });
    await expect(
      strict.chat({ messages: [{ role: 'user', content: 'x' }], responseFormat: 'json' }),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR', status: 400, retryable: false });
    expect(server.requests).toHaveLength(1);

    const off = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { jsonMode: 'off', maxRetries: 0 },
    });
    await off.chat({ messages: [{ role: 'user', content: 'x' }], responseFormat: 'json' });
    expect(server.requests).toHaveLength(2);
    expect((server.requests[1]?.body as Record<string, unknown>).response_format).toBeUndefined();
  });

  it('retries transient 5xx failures with backoff and succeeds', async () => {
    let count = 0;
    const server = await serve((_req, res) => {
      count += 1;
      if (count <= 2) sendJson(res, 500, { error: { message: 'temporary overload' } });
      else sendJson(res, 200, chatPayload('recovered'));
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { maxRetries: 2, retryBaseDelayMs: 1 },
    });
    const response = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
    expect(response.text).toBe('recovered');
    expect(server.requests).toHaveLength(3);
  });

  it('retries 429 (honouring Retry-After) and gives up after maxRetries', async () => {
    let count = 0;
    const server = await serve((_req, res) => {
      count += 1;
      if (count === 1) sendJson(res, 429, { error: { message: 'rate limited' } }, { 'retry-after': '0' });
      else sendJson(res, 200, chatPayload('after-limit'));
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { maxRetries: 1, retryBaseDelayMs: 1 },
    });
    const response = await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
    expect(response.text).toBe('after-limit');
    expect(server.requests).toHaveLength(2);

    const always = await serve((_req, res) => sendJson(res, 503, { error: { message: 'down' } }));
    const failing = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${always.origin}/v1`,
      model: 'm',
      params: { maxRetries: 1, retryBaseDelayMs: 1 },
    });
    await expect(failing.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({
      code: 'AI_PROVIDER_ERROR',
      reason: 'http',
      status: 503,
      retryable: true,
    });
    expect(always.requests).toHaveLength(2);
  });

  it('does not retry auth errors and never leaks the API key', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 401, { error: { message: 'invalid api key sk-test-secret-123456' } });
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      apiKey: 'sk-test-secret-123456',
      params: { maxRetries: 2, retryBaseDelayMs: 1 },
    });
    try {
      await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      throw new Error('expected chat to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(AiProviderError);
      const aiError = error as AiProviderError;
      expect(aiError.code).toBe('AI_PROVIDER_ERROR');
      expect(aiError.reason).toBe('auth');
      expect(aiError.retryable).toBe(false);
      expect(aiError.status).toBe(401);
      expect(aiError.message).toContain('认证失败');
      expect(aiError.message).not.toContain('sk-test-secret-123456');
    }
    expect(server.requests).toHaveLength(1);
  });

  it('does not retry other 4xx errors', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 400, { error: { message: 'bad request body' } });
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { maxRetries: 2, retryBaseDelayMs: 1 },
    });
    await expect(provider.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({
      code: 'AI_PROVIDER_ERROR',
      reason: 'http',
      status: 400,
      retryable: false,
    });
    expect(server.requests).toHaveLength(1);
  });

  it('times out requests and marks timeouts retryable', async () => {
    const server = await serve(async (_req, res) => {
      await delay(400);
      sendJson(res, 200, chatPayload('too late'));
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { timeoutMs: 80, maxRetries: 0 },
    });
    try {
      await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
      throw new Error('expected timeout');
    } catch (error) {
      const aiError = error as AiProviderError;
      expect(aiError).toBeInstanceOf(AiProviderError);
      expect(aiError.reason).toBe('timeout');
      expect(aiError.retryable).toBe(true);
      expect(aiError.message).toContain('超时');
    }
  });

  it('honours caller abort signals without retrying', async () => {
    const server = await serve(async (_req, res) => {
      await delay(500);
      sendJson(res, 200, chatPayload('late'));
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { maxRetries: 2, retryBaseDelayMs: 1 },
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    await expect(
      provider.chat({ messages: [{ role: 'user', content: 'x' }], signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR', reason: 'aborted', retryable: false });
    expect(server.requests).toHaveLength(1);
  });

  it('accepts a full chat/completions base URL without doubling the path', async () => {
    const server = await serve((_req, res) => sendJson(res, 200, chatPayload('ok')));
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1/chat/completions`,
      model: 'm',
    });
    await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
    expect(server.requests[0]?.url).toBe('/v1/chat/completions');
  });

  it('returns a typed error when the response has no recognizable content', async () => {
    const server = await serve((_req, res) => sendJson(res, 200, { choices: [] }));
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { maxRetries: 0 },
    });
    await expect(provider.chat({ messages: [{ role: 'user', content: 'x' }] })).rejects.toMatchObject({
      code: 'AI_PROVIDER_ERROR',
      reason: 'invalid_response',
    });
  });
});

describe('OpenAI-compatible embedding provider', () => {
  it('sends input batches and returns index-sorted vectors with dimensions', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 200, {
        model: 'embed-v1',
        data: [
          { index: 1, embedding: [0, 0, 1] },
          { index: 0, embedding: [1, 0, 0] },
        ],
        usage: { prompt_tokens: 4, total_tokens: 4 },
      });
    });
    const provider = createEmbeddingProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'embed-model',
      apiKey: 'sk-embed-key',
    });
    expect(provider.kind).toBe('embedding');
    expect(provider.dimensions).toBeUndefined();
    const response = await provider.embed({ input: ['a', 'b'], purpose: 'query' });
    expect(response).toMatchObject({
      embeddings: [
        [1, 0, 0],
        [0, 0, 1],
      ],
      model: 'embed-v1',
      provider: 'openai-compatible',
      dimensions: 3,
      usage: { promptTokens: 4, totalTokens: 4 },
    });
    expect(provider.dimensions).toBe(3);
    const request = server.requests[0];
    expect(request?.url).toBe('/v1/embeddings');
    expect(request?.body).toEqual({ model: 'embed-model', input: ['a', 'b'] });
    expect(request?.headers.authorization).toBe('Bearer sk-embed-key');
  });

  it('returns an empty response without calling the server for empty input', async () => {
    const server = await serve((_req, res) => sendJson(res, 500, {}));
    const provider = createEmbeddingProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
    });
    const response = await provider.embed({ input: [] });
    expect(response.embeddings).toEqual([]);
    expect(response.dimensions).toBe(0);
    expect(server.requests).toHaveLength(0);
  });

  it('rejects mismatched or malformed embedding payloads', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 200, { data: [{ index: 0, embedding: [1, 2, 3] }] });
    });
    const provider = createEmbeddingProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { maxRetries: 0 },
    });
    await expect(provider.embed({ input: ['a', 'b'] })).rejects.toMatchObject({
      code: 'AI_PROVIDER_ERROR',
      reason: 'invalid_response',
      retryable: true,
    });
  });
});

describe('Ollama native providers', () => {
  it('uses /api/chat with native options/format and maps usage fields', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 200, {
        model: 'qwen2.5',
        message: { role: 'assistant', content: '{"ok":1}' },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 7,
        eval_count: 3,
      });
    });
    const provider = createChatProvider({
      provider: 'ollama',
      baseUrl: server.origin,
      model: 'qwen2.5',
    });
    expect(provider.isExternal).toBe(false);
    const response = await provider.chat({
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.3,
      maxTokens: 32,
      responseFormat: 'json',
    });
    expect(response).toEqual({
      text: '{"ok":1}',
      model: 'qwen2.5',
      provider: 'ollama',
      usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 },
      finishReason: 'stop',
    });
    const request = server.requests[0];
    expect(request?.url).toBe('/api/chat');
    expect(request?.headers.authorization).toBeUndefined();
    expect(request?.body).toEqual({
      model: 'qwen2.5',
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      options: { temperature: 0.3, num_predict: 32 },
      format: 'json',
    });
  });

  it('accepts a baseUrl that already ends with /api', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 200, { model: 'q', message: { content: 'Ok' }, done: true });
    });
    const provider = createChatProvider({
      provider: 'ollama',
      baseUrl: `${server.origin}/api`,
      model: 'q',
    });
    await provider.chat({ messages: [{ role: 'user', content: 'x' }] });
    expect(server.requests[0]?.url).toBe('/api/chat');
  });

  it('falls back without format=json on 400 when jsonMode=auto', async () => {
    const server = await serve((req, res) => {
      const body = req.body as Record<string, unknown>;
      if (body.format) sendJson(res, 400, { error: 'format is not supported' });
      else sendJson(res, 200, { model: 'q', message: { content: '{"ok":true}' }, done: true });
    });
    const provider = createChatProvider({
      provider: 'ollama',
      baseUrl: server.origin,
      model: 'q',
      params: { maxRetries: 0 },
    });
    const response = await provider.chat({
      messages: [{ role: 'user', content: 'x' }],
      responseFormat: 'json',
    });
    expect(response.text).toBe('{"ok":true}');
    expect(server.requests).toHaveLength(2);
    expect((server.requests[0]?.body as Record<string, unknown>).format).toBe('json');
    expect((server.requests[1]?.body as Record<string, unknown>).format).toBeUndefined();
    expect(response.usage).toBeNull();
  });

  it('uses /api/embed for embeddings and maps prompt_eval_count', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 200, {
        model: 'nomic-embed-text',
        embeddings: [
          [0.1, 0.2, 0.3],
          [0.4, 0.5, 0.6],
        ],
        prompt_eval_count: 5,
      });
    });
    const provider = createEmbeddingProvider({
      provider: 'ollama',
      baseUrl: server.origin,
      model: 'nomic-embed-text',
    });
    const response = await provider.embed({ input: ['a', 'b'] });
    expect(response).toMatchObject({
      embeddings: [
        [0.1, 0.2, 0.3],
        [0.4, 0.5, 0.6],
      ],
      model: 'nomic-embed-text',
      provider: 'ollama',
      dimensions: 3,
      usage: { promptTokens: 5, totalTokens: 5 },
    });
    expect(provider.dimensions).toBe(3);
    expect(server.requests[0]?.url).toBe('/api/embed');
    expect(server.requests[0]?.body).toEqual({ model: 'nomic-embed-text', input: ['a', 'b'] });
  });

  it('falls back to legacy /api/embeddings when /api/embed is missing (404)', async () => {
    const server = await serve((req, res) => {
      if (req.url === '/api/embed') {
        sendJson(res, 404, { error: 'not found' });
      } else if (req.url === '/api/embeddings') {
        const body = req.body as { prompt?: string };
        sendJson(res, 200, { embedding: body.prompt === 'a' ? [1, 0] : [0, 1] });
      } else {
        sendJson(res, 404, {});
      }
    });
    const provider = createEmbeddingProvider({
      provider: 'ollama',
      baseUrl: server.origin,
      model: 'nomic',
    });
    const response = await provider.embed({ input: ['a', 'b'] });
    expect(response.embeddings).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(response.dimensions).toBe(2);
    expect(server.requests.map((request) => request.url)).toEqual([
      '/api/embed',
      '/api/embeddings',
      '/api/embeddings',
    ]);
    expect((server.requests[1]?.body as Record<string, unknown>).prompt).toBe('a');
    expect((server.requests[2]?.body as Record<string, unknown>).prompt).toBe('b');
  });
});

describe('testModel (health test)', () => {
  it('sends a tiny chat completion and reports success with latency', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 200, { model: 'mock-model-v2', choices: [{ message: { content: 'OK' } }] });
    });
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'mock-model',
      apiKey: 'sk-test',
    });
    const result = await testModel(provider);
    expect(result.ok).toBe(true);
    expect(result.message).toContain('对话模型连接成功');
    expect(result.message).toContain('mock-model-v2');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    const body = server.requests[0]?.body as Record<string, unknown>;
    expect(body.max_tokens).toBe(8);
    expect(body.temperature).toBe(0);
    expect(body.response_format).toBeUndefined();
    expect(server.requests).toHaveLength(1);
  });

  it('reports failure without retrying even when the provider has retries configured', async () => {
    const server = await serve((_req, res) => sendJson(res, 500, { error: { message: 'down' } }));
    const provider = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'm',
      params: { maxRetries: 3, retryBaseDelayMs: 1 },
    });
    const result = await testModel(provider);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('连接测试失败');
    expect(server.requests).toHaveLength(1);
  });

  it('tests an embedding provider with a real embedding call', async () => {
    const server = await serve((_req, res) => {
      sendJson(res, 200, {
        data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }],
        model: 'embed-v1',
      });
    });
    const provider = createEmbeddingProvider({
      provider: 'openai-compatible',
      baseUrl: `${server.origin}/v1`,
      model: 'embed-model',
    });
    const result = await testModel(provider);
    expect(result.ok).toBe(true);
    expect(result.message).toContain('Embedding 模型连接成功');
    expect(result.message).toContain('3 维');
    expect(server.requests[0]?.url).toBe('/v1/embeddings');
  });
});

describe('configuration validation', () => {
  it('defaults and role restrictions', () => {
    const deepseek = createChatProvider({ provider: 'deepseek', model: 'deepseek-chat' });
    expect(deepseek.baseUrl).toBe(DEEPSEEK_DEFAULT_BASE_URL);
    expect(deepseek.isExternal).toBe(true);

    const deepseekCustom = createChatProvider({
      provider: 'deepseek',
      baseUrl: 'https://example.test/v1',
      model: 'deepseek-chat',
    });
    expect(deepseekCustom.baseUrl).toBe('https://example.test/v1');

    const ollama = createChatProvider({ provider: 'ollama', model: 'qwen' });
    expect(ollama.baseUrl).toBe(OLLAMA_DEFAULT_BASE_URL);
    expect(ollama.isExternal).toBe(false);

    const compatible = createChatProvider({
      provider: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:8000',
      model: 'm',
    });
    expect(compatible.isExternal).toBe(true);
    expect(compatible.baseUrl).toBe('http://127.0.0.1:8000');

    expect(createProvider('chat', { provider: 'ollama', model: 'qwen' }).kind).toBe('chat');
    expect(createProvider('embedding', { provider: 'ollama', model: 'nomic' }).kind).toBe('embedding');
    expect(() => createProvider('chat', { provider: 'local', model: 'x' })).toThrow(AiConfigError);
    expect(() => createProvider('embedding', { provider: 'deepseek', model: 'x' })).toThrow(
      /不提供 Embedding/,
    );
    expect(() => createProvider('rerank' as 'chat', { provider: 'ollama', model: 'x' })).toThrow(
      AiConfigError,
    );
  });

  it('rejects invalid base URLs, missing models and unknown providers with Chinese messages', () => {
    expect(() =>
      createChatProvider({ provider: 'openai-compatible', baseUrl: null, model: 'm' }),
    ).toThrow(/缺少 baseUrl/);
    expect(() =>
      createChatProvider({ provider: 'openai-compatible', baseUrl: 'ftp://example.test', model: 'm' }),
    ).toThrow(/http\/https/);
    expect(() =>
      createChatProvider({
        provider: 'openai-compatible',
        baseUrl: 'http://user:pass@example.test/v1',
        model: 'm',
      }),
    ).toThrow(/用户名或密码/);
    expect(() =>
      createChatProvider({ provider: 'openai-compatible', baseUrl: 'not a url', model: 'm' }),
    ).toThrow(/不是合法 URL/);
    expect(() =>
      createChatProvider({ provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', model: ' ' }),
    ).toThrow(/缺少 model/);
    expect(() => createChatProvider({ provider: 'unknown', model: 'm' })).toThrow(/不支持的 AI 服务类型/);
    expect(() => createChatProvider({ provider: 'local', model: 'Xenova/bge-small-zh-v1.5' })).toThrow(
      /只支持本地 Embedding/,
    );
    expect(() =>
      createEmbeddingProvider({ provider: 'deepseek', model: 'deepseek-chat' }),
    ).toThrow(/不提供 Embedding/);
  });
});
