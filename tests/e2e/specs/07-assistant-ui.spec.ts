import { test, expect } from '../helpers/test';
import { KnowFlowApi } from '../helpers/api';
import { mockAi, mockAiConfig } from '../helpers/mock';

/**
 * AI 知识助手 UI against the test-only local mock provider:
 *  - valid answer: "原文事实" / "模型推断" blocks, clickable [S1] source,
 *    citation list, click → document preview at the cited chunk;
 *  - fabricated source / tampered quote / non-JSON response: 502 is surfaced
 *    as a readable error, nothing bogus is stored or rendered;
 *  - provider failure and insufficient-evidence states;
 *  - external model without consent: the page blocks input and links to settings.
 *
 * The local mock chat model (isExternal=false) was configured in 06-ai-api and
 * is the default chat model here. External consent stays false.
 */
test.describe.configure({ mode: 'serial' });

const RAG_QUESTION = 'KnowFlow E2E 再平衡规则的触发阈值是多少？';

test.describe('AI 知识助手（mock 提供方）', () => {
  test('有效引用：事实/推断分区、[S1] 来源按钮，点击引用回溯原文预览', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    await mockAi.reset();
    await mockAi.setMode('valid');

    await page.goto('/assistant');
    await expect(page.getByRole('heading', { name: 'AI 知识助手' })).toBeVisible();
    await expect(page.getByText('对话模型：E2E Mock 对话模型')).toBeVisible();
    await expect(page.getByText('未配置 Embedding').first()).toBeVisible();
    await expect(page.getByText('外部 AI 未授权').first()).toBeVisible();

    await page.getByTestId('new-conversation').click();
    await page.getByTestId('chat-input').fill(RAG_QUESTION);
    await page.getByTestId('chat-send').click();

    await expect(page.getByTestId('chat-message')).toHaveCount(2, { timeout: 60_000 });
    const assistant = page.locator('.kf-msg--assistant');
    await expect(assistant).toHaveCount(1);

    // Structured answer: facts and inferences are clearly separated.
    await expect(assistant.getByLabel('原文事实')).toBeVisible();
    await expect(assistant.getByLabel('模型推断')).toBeVisible();
    await expect(assistant.getByLabel('原文事实')).toContainText('再平衡规则');
    await expect(assistant.getByLabel('模型推断')).toContainText('推论');

    // Source marker [S1] is a real button; the citation list exposes the quote.
    const inlineSource = assistant.getByRole('button', { name: /^查看来源 S1：/ }).first();
    await expect(inlineSource).toBeVisible();
    await expect(inlineSource).toHaveText('[S1]');
    const citations = assistant.getByLabel('引用来源');
    await expect(citations).toBeVisible();
    const citationButton = citations.getByRole('button', { name: /^打开来源 S1：/ }).first();
    await expect(citationButton).toBeVisible();
    await expect(citationButton).toContainText('5 个百分点');

    // Conversation id is reflected in the URL; the server has the citation.
    await expect.poll(() => new URL(page.url()).searchParams.get('c')).toBeTruthy();
    const conversationId = new URL(page.url()).searchParams.get('c')!;
    const detail = await api.conversation(conversationId);
    expect(detail.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    const citation = detail.messages[1]!.citations[0]!;
    expect(citation.marker).toBe('S1');
    expect(citation.quote.length).toBeGreaterThan(0);
    expect(detail.messages[1]!.metadata?.insufficient).toBe(false);

    // Clicking the citation opens the document preview at the cited chunk.
    await citationButton.click();
    await expect(page).toHaveURL(new RegExp(`/documents/${citation.documentId}`));
    await expect(page).toHaveURL(/tab=preview/);
    await expect(page).toHaveURL(new RegExp(`chunk=${citation.chunkId}`));
    const preview = page.getByTestId('doc-preview');
    await expect(preview).toBeVisible();
    await expect(preview.getByText(/再平衡/).first()).toBeVisible();
    await expect(preview.getByLabel('当前引用的位置').first()).toBeVisible();

    const stats = await mockAi.stats();
    expect(stats.rag).toBeGreaterThanOrEqual(1);
    expect(stats.rag).toBe(stats.byMode.valid ?? stats.rag);
  });

  for (const scenario of [
    { mode: 'fabricated' as const, label: '伪造来源 S99' },
    { mode: 'bad-quote' as const, label: '篡改引文' },
    { mode: 'invalid-json' as const, label: '非 JSON 输出' },
  ]) {
    test(`${scenario.label}：界面显示可读错误且不渲染/保存虚假回答（重试一次）`, async ({ page }) => {
      const api = new KnowFlowApi(page.request);
      await mockAi.reset();
      await mockAi.setMode(scenario.mode);

      await page.goto('/assistant');
      await page.getByTestId('new-conversation').click();
      await page.getByTestId('chat-input').fill(RAG_QUESTION);
      await page.getByTestId('chat-send').click();

      const errorAlert = page.getByRole('alert').filter({ hasText: '无法完成请求' });
      await expect(errorAlert).toBeVisible({ timeout: 60_000 });
      await expect(errorAlert).toContainText(/未通过校验|未能保存回答|AI 返回内容/);

      // Nothing bogus is rendered: no assistant answer and no citation for this turn.
      const failedConvId = new URL(page.url()).searchParams.get('c');
      await expect(page.locator('.kf-msg--assistant')).toHaveCount(0);
      await expect(page.getByLabel('引用来源')).toHaveCount(0);

      // One initial attempt + exactly one correction retry.
      const stats = await mockAi.stats();
      expect(stats.rag, `${scenario.mode} request count`).toBe(2);
      expect(stats.byMode[scenario.mode]).toBe(2);

      // Server-side: the failed conversation has no bogus assistant message stored.
      if (failedConvId) {
        const detail = await api.conversation(failedConvId);
        expect(detail.messages.filter((m) => m.role === 'assistant')).toHaveLength(0);
        for (const message of detail.messages) {
          expect(message.citations ?? []).toHaveLength(0);
          expect(message.content).not.toContain('S99');
        }
      }
      await page.getByTestId('new-conversation').click();
      await mockAi.setMode('valid');
    });
  }

  test('提供方错误 → 可读的 AI 服务调用失败；资料不足 → 明确标注且不伪造引用', async ({ page }) => {
    await mockAi.reset();
    await mockAi.setMode('provider-error');

    await page.goto('/assistant');
    await page.getByTestId('new-conversation').click();
    await page.getByTestId('chat-input').fill(RAG_QUESTION);
    await page.getByTestId('chat-send').click();
    const errorAlert = page.getByRole('alert').filter({ hasText: '无法完成请求' });
    await expect(errorAlert).toBeVisible({ timeout: 60_000 });
    await expect(errorAlert).toContainText(/AI 问答失败|服务返回错误|调用失败|未通过校验/);
    await expect(page.locator('.kf-msg--assistant')).toHaveCount(0);

    // Insufficient evidence: an explicit "资料不足" answer with no citations.
    await mockAi.reset();
    await mockAi.setMode('insufficient');
    await page.getByTestId('new-conversation').click();
    await page.getByTestId('chat-input').fill(RAG_QUESTION);
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-message')).toHaveCount(2, { timeout: 60_000 });
    const assistant = page.locator('.kf-msg--assistant');
    const insufficient = assistant.locator('.kf-answer-insufficient');
    await expect(insufficient).toBeVisible();
    await expect(insufficient).toContainText('资料不足');
    await expect(assistant.getByLabel('引用来源')).toHaveCount(0);
    await expect(assistant.getByRole('button', { name: /来源 S\d+：/ })).toHaveCount(0);
    await expect(errorAlert).toHaveCount(0);
    await mockAi.setMode('valid');
  });

  test('外部模型未授权：助手页拦截输入并引导到设置；不会发出外部调用', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const local = (await api.models()).find((m) => m.label === 'E2E Mock 对话模型');
    expect(local, 'default local mock chat model').toBeTruthy();
    const external = await api.createModel({
      role: 'chat',
      provider: 'openai-compatible',
      label: 'E2E UI 外部（模拟）模型',
      baseUrl: mockAiConfig.baseUrl,
      model: 'e2e-mock-external',
      apiKey: 'e2e-dummy-key-not-real',
      isExternal: true,
      isDefault: false,
    });
    try {
      await mockAi.reset();
      await api.patchOk(`/api/models/${external.id}`, { isDefault: true });

      await page.goto('/assistant');
      await expect(page.getByText('外部 AI 调用尚未授权')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole('link', { name: '查看授权设置' })).toBeVisible();
      const input = page.getByTestId('chat-input');
      await expect(input).toBeDisabled();
      await expect(input).toHaveAttribute('placeholder', /请先开启外部 AI 授权/);
      await expect(page.getByTestId('chat-send')).toBeDisabled();
      // No model call happened while consent was absent.
      expect((await mockAi.stats()).rag).toBe(0);
    } finally {
      await api.patchOk(`/api/models/${local!.id}`, { isDefault: true });
      await api.send('DELETE', `/api/models/${external.id}`);
    }
    // Local model restored: the page becomes usable again.
    await page.reload();
    await expect(page.getByText('对话模型：E2E Mock 对话模型')).toBeVisible();
    await expect(page.getByText('外部 AI 调用尚未授权')).toHaveCount(0);
    await expect(page.getByTestId('chat-input')).toBeEnabled();
  });
});
