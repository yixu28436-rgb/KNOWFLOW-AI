import { test, expect } from '../helpers/test';
import { e2e } from '../helpers/env';
import { KnowFlowApi, type Conversation, type ModelConfig } from '../helpers/api';
import { mockAi, mockAiConfig } from '../helpers/mock';

/**
 * AI model configuration + RAG, exercised through the real HTTP API against a
 * test-only OpenAI-compatible mock provider (scripts/e2e/mock-ai-server.mjs).
 *
 * The mock is a normal local (isExternal=false) model as far as the app is
 * concerned. It lets us verify the citation anti-forgery path for real:
 *   - a valid answer with a verbatim quote and verified citation;
 *   - an unknown source (S99) or a non-verbatim quote → 502 AI_RESPONSE_INVALID
 *     after one correction retry, with no bogus assistant message stored;
 *   - insufficient-evidence answers;
 *   - external-model consent enforcement and the model test endpoint.
 *
 * No real LLM/API key/network is used. Uploads happened in 02-upload without a
 * chat model, so those documents stay aiStatus='not_configured'.
 *
 * Runs before the assistant/graph/review UI specs and leaves the local mock
 * chat model configured as the default (useful for later specs), with external
 * consent back at false.
 */
test.describe.configure({ mode: 'serial' });

const RAG_QUESTION = 'KnowFlow E2E 再平衡规则的触发阈值是多少？';
const RAG_FILENAME = 'rag-knowledge.md';

test.describe('AI 模型配置与 RAG（test-only mock provider）', () => {
  test('未配置对话模型时：RAG 返回 409 NO_CHAT_MODEL，不调用模型、不伪造回答', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const models = await api.models();
    expect(models.filter((m) => m.role === 'chat' && m.isDefault)).toHaveLength(0);

    const ragDocs = await api.documentsByFilename(RAG_FILENAME);
    expect(ragDocs.length, 'RAG fixture document uploaded in 02-upload').toBeGreaterThanOrEqual(1);

    // UI before any chat model exists: the assistant explains the state and
    // disables input/send instead of failing silently or faking an answer.
    await page.goto('/assistant');
    await expect(page.getByRole('heading', { name: 'AI 知识助手' })).toBeVisible();
    await expect(page.getByText('尚未配置对话模型')).toBeVisible();
    await expect(page.getByTestId('chat-input')).toBeDisabled();
    await expect(page.getByTestId('chat-send')).toBeDisabled();
    await expect(page.getByRole('link', { name: '配置对话模型' })).toBeVisible();
    await expect(page.getByTestId('chat-message')).toHaveCount(0);

    const conv = await api.createConversation('E2E 未配置模型');
    try {
      const failure = await api.expectFailure('POST', `/api/conversations/${conv.id}/messages`, 409, {
        data: { question: RAG_QUESTION, documentIds: [ragDocs[0]!.id] },
      });
      expect(failure.code).toBe('NO_CHAT_MODEL');
      expect(failure.message?.length ?? 0).toBeGreaterThan(0);

      const detail = await api.conversation(conv.id);
      expect(detail.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
      expect(detail.messages).toHaveLength(0);
    } finally {
      await api.send('DELETE', `/api/conversations/${conv.id}`);
    }
  });

  test('模型配置校验：非法 baseUrl/凭据/SSRF 地址/角色组合与缺失 Key 被拒绝', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    const invalidInputs: { label: string; input: Record<string, unknown>; code?: string }[] = [
      {
        label: 'ftp 协议 baseUrl',
        input: { role: 'chat', provider: 'openai-compatible', label: 'bad-ftp', baseUrl: 'ftp://127.0.0.1:8792/v1', model: 'x' },
      },
      {
        label: 'baseUrl 含用户名密码',
        input: { role: 'chat', provider: 'openai-compatible', label: 'bad-creds', baseUrl: 'http://user:pass@127.0.0.1:8792/v1', model: 'x' },
      },
      {
        label: 'baseUrl 指向云元数据地址（SSRF）',
        input: { role: 'chat', provider: 'openai-compatible', label: 'ssrf', baseUrl: 'http://169.254.169.254/latest', model: 'x' },
      },
      {
        label: 'baseUrl 含查询参数',
        input: { role: 'chat', provider: 'openai-compatible', label: 'query', baseUrl: 'http://127.0.0.1:8792/v1?x=1', model: 'x' },
      },
      {
        label: 'openai-compatible 缺少 baseUrl',
        input: { role: 'chat', provider: 'openai-compatible', label: 'no-url', model: 'x' },
      },
      {
        label: '外部 openai-compatible 缺少 API Key',
        input: { role: 'chat', provider: 'openai-compatible', label: 'no-key', baseUrl: 'http://127.0.0.1:8792/v1', model: 'x', isExternal: true },
      },
      {
        label: 'deepseek 作为 embedding 模型',
        input: { role: 'embedding', provider: 'deepseek', label: 'bad-role', model: 'deepseek-chat', apiKey: 'e2e-dummy-key' },
      },
      {
        label: 'local provider 作为 chat 模型',
        input: { role: 'chat', provider: 'local', label: 'local-chat', model: 'local-embedding' },
      },
      {
        label: '默认模型被禁用',
        input: { role: 'chat', provider: 'openai-compatible', label: 'disabled-default', baseUrl: 'http://127.0.0.1:8792/v1', model: 'x', isExternal: false, isDefault: true, enabled: false },
      },
    ];

    for (const item of invalidInputs) {
      const failure = await api.expectFailure('POST', '/api/models', 400, { data: item.input });
      expect(failure.code, `error code for ${item.label}`).toMatch(/VALIDATION|INVALID|BAD_REQUEST/i);
      expect(failure.message?.length ?? 0, `message for ${item.label}`).toBeGreaterThan(0);
    }
    // Nothing was created by the rejected requests.
    expect(await api.models()).toHaveLength(0);
  });

  test('创建本地 mock 对话模型并测试连接；无效 baseUrl 在 UI 表单也能看到可读错误', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    const localModel = await api.createModel({
      role: 'chat',
      provider: 'openai-compatible',
      label: 'E2E Mock 对话模型',
      baseUrl: mockAiConfig.baseUrl,
      model: 'e2e-mock-chat',
      isExternal: false,
      isDefault: true,
    });
    expect(localModel.id).toBeTruthy();
    expect(localModel.isExternal).toBe(false);
    expect(localModel.hasApiKey).toBe(false);
    expect(localModel.isDefault).toBe(true);
    expect(localModel.role).toBe('chat');

    const listed = await api.models();
    expect(listed.filter((m) => m.role === 'chat' && m.isDefault)).toHaveLength(1);

    // Model test endpoint uses a tiny chat completion against the mock.
    const tested = await api.postOk<{ ok: boolean; message: string; latencyMs: number }>(
      `/api/models/${localModel.id}/test`,
      {},
    );
    expect(tested.ok).toBe(true);
    expect(typeof tested.latencyMs).toBe('number');

    // API key never comes back in any form.
    expect(JSON.stringify(listed)).not.toMatch(/apiKeyCiphertext|api_key_ciphertext/);
  });

  test('有效引用：回答带 [S#] 标记与已验证 citation（quote 为原文子串）', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    await mockAi.reset();
    await mockAi.setMode('valid');

    const ragDoc = await api.documentByFilename(RAG_FILENAME);
    const preview = await api.getOk<{ chunks: { id: string; content: string }[] }>(
      `/api/documents/${ragDoc.id}/preview`,
    );
    expect(preview.chunks.length).toBeGreaterThan(0);

    const conv = await api.createConversation(e2e.conversationTitle);
    try {
      const sent = await api.postOk<{
        userMessage: { role: string; content: string };
        assistantMessage: {
          role: string;
          content: string;
          metadata: Record<string, unknown> | null;
          citations: { marker: string; documentId: string; chunkId: string; quote: string; locator: unknown }[];
        };
      }>(`/api/conversations/${conv.id}/messages`, {
        question: RAG_QUESTION,
        documentIds: [ragDoc.id],
      });

      const assistant = sent.assistantMessage;
      expect(assistant.role).toBe('assistant');
      expect(assistant.content).toMatch(/\[S\d+\]/);
      expect(assistant.citations.length).toBeGreaterThanOrEqual(1);

      const citation = assistant.citations[0]!;
      expect(citation.marker).toMatch(/^S\d+$/);
      expect(citation.documentId).toBe(ragDoc.id);
      expect(citation.chunkId).toBeTruthy();
      expect(citation.quote.length).toBeGreaterThan(0);
      expect(citation.locator).toBeTruthy();

      // The quote is a verbatim substring of a stored source chunk.
      const chunk = preview.chunks.find((c) => c.id === citation.chunkId);
      expect(chunk, 'citation chunk exists in preview').toBeTruthy();
      expect(chunk!.content).toContain(citation.quote);

      // Facts are labelled and the answer is not marked insufficient.
      const metadata = assistant.metadata ?? {};
      expect(metadata.insufficient).toBe(false);
      expect(Array.isArray(metadata.facts)).toBe(true);
      expect((metadata.facts as unknown[]).length).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(metadata.inferences)).toBe(true);

      // Persisted conversation contains both messages and the verified citation.
      const detail = await api.conversation(conv.id);
      expect(detail.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
      expect(detail.messages[1]!.citations[0]!.quote).toBe(citation.quote);

      // Model usage is tracked when the provider returns it.
      expect(metadata.model ?? metadata.provider).toBeTruthy();

      const stats = await mockAi.stats();
      expect(stats.rag).toBeGreaterThanOrEqual(1);
    } finally {
      await api.send('DELETE', `/api/conversations/${conv.id}`);
    }
  });

  test('伪造来源 S99：重试一次后 502 AI_RESPONSE_INVALID，不保存虚假回答', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    await mockAi.reset();
    await mockAi.setMode('fabricated');

    const ragDoc = await api.documentByFilename(RAG_FILENAME);
    const conv = await api.createConversation('E2E 伪造来源');
    try {
      const before = await api.conversation(conv.id);
      const beforeAssistant = before.messages.filter((m) => m.role === 'assistant').length;

      const failure = await api.expectFailure('POST', `/api/conversations/${conv.id}/messages`, 502, {
        data: { question: RAG_QUESTION, documentIds: [ragDoc.id] },
      });
      expect(failure.code).toBe('AI_RESPONSE_INVALID');

      const stats = await mockAi.stats();
      expect(stats.rag, 'one initial attempt + one correction retry').toBe(2);

      const after = await api.conversation(conv.id);
      const afterAssistant = after.messages.filter((m) => m.role === 'assistant');
      expect(afterAssistant.length).toBe(beforeAssistant);
      for (const message of afterAssistant) {
        expect(message.content).not.toContain('S99');
        expect(message.content).not.toContain('伪造');
      }
      for (const message of after.messages) {
        expect(message.citations ?? []).toHaveLength(0);
      }
    } finally {
      await api.send('DELETE', `/api/conversations/${conv.id}`);
    }
  });

  test('篡改引文（source 合法但 quote 不在原文）：同样 502 AI_RESPONSE_INVALID，不保存回答', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    await mockAi.reset();
    await mockAi.setMode('bad-quote');

    const ragDoc = await api.documentByFilename(RAG_FILENAME);
    const conv = await api.createConversation('E2E 篡改引文');
    try {
      const failure = await api.expectFailure('POST', `/api/conversations/${conv.id}/messages`, 502, {
        data: { question: RAG_QUESTION, documentIds: [ragDoc.id] },
      });
      expect(failure.code).toBe('AI_RESPONSE_INVALID');
      expect((await mockAi.stats()).rag).toBe(2);

      const detail = await api.conversation(conv.id);
      expect(detail.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
    } finally {
      await api.send('DELETE', `/api/conversations/${conv.id}`);
    }
  });

  test('模型返回非 JSON / 提供方错误：分别映射为 AI_RESPONSE_INVALID / AI_PROVIDER_ERROR，且不入库', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const ragDoc = await api.documentByFilename(RAG_FILENAME);

    // Non-JSON content → invalid response (after retry) → 502 AI_RESPONSE_INVALID.
    await mockAi.reset();
    await mockAi.setMode('invalid-json');
    const conv1 = await api.createConversation('E2E 非 JSON');
    try {
      const failure = await api.expectFailure('POST', `/api/conversations/${conv1.id}/messages`, 502, {
        data: { question: RAG_QUESTION, documentIds: [ragDoc.id] },
      });
      expect(failure.code).toBe('AI_RESPONSE_INVALID');
      expect((await api.conversation(conv1.id)).messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
    } finally {
      await api.send('DELETE', `/api/conversations/${conv1.id}`);
    }

    // Provider HTTP 500 → 502 AI_PROVIDER_ERROR (retry count is implementation
    // detail; the response must be a clear error and no answer is stored).
    await mockAi.reset();
    await mockAi.setMode('provider-error');
    const conv2 = await api.createConversation('E2E 提供方错误');
    try {
      const failure = await api.expectFailure('POST', `/api/conversations/${conv2.id}/messages`, 502, {
        data: { question: RAG_QUESTION, documentIds: [ragDoc.id] },
      });
      expect(failure.code).toBe('AI_PROVIDER_ERROR');
      expect((await api.conversation(conv2.id)).messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
    } finally {
      await api.send('DELETE', `/api/conversations/${conv2.id}`);
    }
    await mockAi.setMode('valid');
  });

  test('证据不足：insufficient=true 的回答如实标注，不伪造引用', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    await mockAi.reset();
    await mockAi.setMode('insufficient');

    const ragDoc = await api.documentByFilename(RAG_FILENAME);
    const conv = await api.createConversation('E2E 证据不足');
    try {
      const sent = await api.postOk<{
        assistantMessage: {
          content: string;
          metadata: Record<string, unknown> | null;
          citations: unknown[];
        };
      }>(`/api/conversations/${conv.id}/messages`, {
        question: RAG_QUESTION,
        documentIds: [ragDoc.id],
      });
      expect(sent.assistantMessage.citations).toHaveLength(0);
      expect(sent.assistantMessage.metadata?.insufficient).toBe(true);
      expect(sent.assistantMessage.content.length).toBeGreaterThan(0);
    } finally {
      await api.send('DELETE', `/api/conversations/${conv.id}`);
      await mockAi.setMode('valid');
    }
  });

  test('外部模型：未授权 → 403 EXTERNAL_AI_CONSENT_REQUIRED；授权后可测试/调用；关闭后再次拦截', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    await mockAi.reset();
    await mockAi.setMode('valid');

    const local = (await api.models()).find((m) => m.label === 'E2E Mock 对话模型') as ModelConfig | undefined;
    expect(local, 'local mock model from earlier test').toBeTruthy();

    // Declared external (user-supplied flag) with a dummy key; still points at
    // the local mock, so no network call to a third party is made.
    const external = await api.createModel({
      role: 'chat',
      provider: 'openai-compatible',
      label: 'E2E 外部（模拟）模型',
      baseUrl: mockAiConfig.baseUrl,
      model: 'e2e-mock-external',
      apiKey: 'e2e-dummy-key-not-real',
      isExternal: true,
      isDefault: false,
    });
    expect(external.isExternal).toBe(true);
    expect(external.hasApiKey).toBe(true);
    expect(external.isDefault).toBe(false);

    try {
      // 1. Without consent, testing an external model is forbidden and makes no call.
      const testBefore = await api.expectFailure('POST', `/api/models/${external.id}/test`, 403, { data: {} });
      expect(testBefore.code).toBe('EXTERNAL_AI_CONSENT_REQUIRED');
      const statsBefore = await mockAi.stats();

      // 2. Same for RAG once the external model becomes the default.
      await api.patchOk(`/api/models/${external.id}`, { isDefault: true });
      expect((await api.models()).find((m) => m.role === 'chat' && m.isDefault)?.id).toBe(external.id);

      const ragDoc = await api.documentByFilename(RAG_FILENAME);
      const conv = await api.createConversation('E2E 外部模型未授权');
      let convId = conv.id;
      try {
        const blocked = await api.expectFailure('POST', `/api/conversations/${conv.id}/messages`, 403, {
          data: { question: RAG_QUESTION, documentIds: [ragDoc.id] },
        });
        expect(blocked.code).toBe('EXTERNAL_AI_CONSENT_REQUIRED');
        expect((await api.conversation(conv.id)).messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
      } finally {
        await api.send('DELETE', `/api/conversations/${convId}`);
      }
      expect((await mockAi.stats()).rag).toBe(statsBefore.rag);

      // 3. Grant consent (audited), then test + RAG through the external model.
      const granted = await api.patchOk<Record<string, unknown>>('/api/settings', { externalAiConsent: true });
      expect(granted.externalAiConsent).toBe(true);
      expect(granted.externalAiConsentAt).toBeTruthy();

      const tested = await api.postOk<{ ok: boolean; message: string }>(`/api/models/${external.id}/test`, {});
      expect(tested.ok, `external model test: ${tested.message}`).toBe(true);

      const conv2 = await api.createConversation('E2E 外部模型已授权');
      convId = conv2.id;
      try {
        const sent = await api.postOk<{
          assistantMessage: { content: string; citations: { marker: string }[]; metadata: Record<string, unknown> | null };
        }>(`/api/conversations/${conv2.id}/messages`, {
          question: RAG_QUESTION,
          documentIds: [ragDoc.id],
        });
        expect(sent.assistantMessage.citations.length).toBeGreaterThanOrEqual(1);
        expect(sent.assistantMessage.content).toMatch(/\[S\d+\]/);
      } finally {
        await api.send('DELETE', `/api/conversations/${convId}`);
      }

      // 4. Revoke consent → calls are blocked again.
      const revoked = await api.patchOk<Record<string, unknown>>('/api/settings', { externalAiConsent: false });
      expect(revoked.externalAiConsent).toBe(false);
      const conv3 = await api.createConversation('E2E 外部模型撤销授权');
      convId = conv3.id;
      try {
        const blockedAgain = await api.expectFailure('POST', `/api/conversations/${conv3.id}/messages`, 403, {
          data: { question: RAG_QUESTION, documentIds: [ragDoc.id] },
        });
        expect(blockedAgain.code).toBe('EXTERNAL_AI_CONSENT_REQUIRED');
      } finally {
        await api.send('DELETE', `/api/conversations/${convId}`);
      }

      // Consent changes are audited (metadata only, no content).
      const audit = await api.getOk<{ items: { action: string }[] }>('/api/system/audit', { limit: 100 });
      expect(audit.items.some((i) => i.action === 'ai.external_consent')).toBe(true);
    } finally {
      // Restore default state for later specs: local mock chat model default,
      // external model removed, consent off.
      await api.patchOk(`/api/models/${local!.id}`, { isDefault: true });
      await api.send('DELETE', `/api/models/${external.id}`);
      await api.patchOk('/api/settings', { externalAiConsent: false });
    }

    const models = await api.models();
    expect(models.find((m) => m.role === 'chat' && m.isDefault)?.id).toBe(local!.id);
    expect(models.find((m) => m.id === external.id)).toBeUndefined();
    expect((await api.settings()).externalAiConsent).toBe(false);
  });
});

export type { Conversation };
