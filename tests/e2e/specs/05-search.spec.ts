import { test, expect } from '../helpers/test';
import { KnowFlowApi } from '../helpers/api';

/**
 * Search: keyword hits with locators, semantic 409 / hybrid fallback when no
 * embedding model is configured, result → preview deep link, filters, and
 * search history (stored without results, clearable).
 *
 * The E2E instance is seeded with LOCAL_EMBEDDING_ENABLED=false and has no
 * embedding model, so semantic must fail honestly and hybrid must fall back to
 * lexical results with matchedBy reflecting what actually matched.
 */
test.describe.configure({ mode: 'serial' });

test.describe('智能搜索', () => {
  test('关键词检索命中正文并显示定位/命中方式；点击结果打开预览定位', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const md = await api.documentByFilename('investment-notes.md');

    // API contract: semantic → 409 NO_EMBEDDING_MODEL; hybrid degrades to
    // keyword and never labels results as semantic.
    const semantic = await api.expectFailure('GET', '/api/search?q=KnowFlowE2EVersionTwo&mode=semantic', 409);
    expect(semantic.code).toBe('NO_EMBEDDING_MODEL');
    const hybrid = await api.getOk<{ mode: string; results: { matchedBy: string; documentId: string }[] }>(
      '/api/search?q=KnowFlowE2EVersionTwo&mode=hybrid',
    );
    expect(hybrid.results.length).toBeGreaterThanOrEqual(1);
    expect(hybrid.results.every((r) => ['keyword', 'title'].includes(r.matchedBy))).toBe(true);
    expect(hybrid.results.some((r) => r.documentId === md.id)).toBe(true);

    await page.goto('/search');
    const root = page.locator('.kf-search-page');
    await expect(root).toBeVisible();
    await expect(root.getByText('当前未配置 Embedding 模型').first()).toBeVisible();

    // Empty query is rejected client-side with a readable message.
    await page.getByTestId('search-submit').click();
    await expect(page.getByText('请输入关键词或问题后再搜索。')).toBeVisible();

    // Keyword search from the UI.
    await page.getByText('关键词检索', { exact: true }).click();
    await page.getByTestId('search-input').fill('KnowFlowE2EVersionTwo');
    await page.getByTestId('search-submit').click();
    await expect(page).toHaveURL(/[?&]q=KnowFlowE2EVersionTwo/);
    await expect(page).toHaveURL(/mode=keyword/);

    const results = page.getByRole('list', { name: '搜索结果' });
    await expect(results).toBeVisible({ timeout: 20_000 });
    const card = results.locator('article').filter({ hasText: 'KnowFlowE2EVersionTwo' }).first();
    await expect(card).toBeVisible();
    await expect(card).toContainText('investment-notes.md');
    await expect(card).toContainText(/关键词命中|标题命中/);
    // Source locator is shown (line range for markdown).
    await expect(card.locator('.kf-result-locator')).toBeVisible();
    await expect(card.locator('.kf-result-locator')).not.toBeEmpty();
    await expect(card.locator('[aria-label^="相关度"]')).toBeVisible();

    // Clicking the result opens the document preview at the matched chunk.
    await card.locator('.kf-result-title').click();
    await expect(page).toHaveURL(new RegExp(`/documents/${md.id}`));
    await expect(page).toHaveURL(/tab=preview/);
    const detail = page.getByTestId('doc-detail');
    await expect(detail).toBeVisible();
    const preview = page.getByTestId('doc-preview');
    await expect(preview).toBeVisible();
    await expect(preview.getByText('KnowFlowE2EVersionTwo').first()).toBeVisible();
    await expect(preview.getByLabel('当前引用的位置').first()).toBeVisible();

    // History is persisted server-side; results are not.
    const history = await api.getOk<{ items: { query: string; mode: string }[] }>('/api/search/history', { limit: 20 });
    expect(history.items.some((item) => item.query === 'KnowFlowE2EVersionTwo')).toBe(true);
    expect(JSON.stringify(history)).not.toContain('第二版调整');
  });

  test('未配置 Embedding：语义检索给出明确错误，可一键回退到混合检索（如实标注关键词命中）', async ({ page }) => {
    await page.goto('/search?q=KnowFlowE2EVersionTwo&mode=semantic');
    await expect(page.getByText('未配置 Embedding 模型，无法执行语义检索')).toBeVisible({ timeout: 20_000 });
    const fallback = page.getByRole('button', { name: '改用混合检索' });
    await expect(fallback).toBeVisible();
    await fallback.click();

    await expect(page).toHaveURL(/mode=hybrid/);
    await expect(page).not.toHaveURL(/mode=semantic/);
    const results = page.getByRole('list', { name: '搜索结果' });
    await expect(results).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.kf-search-results-head')).toContainText('混合');
    const first = results.locator('article').first();
    await expect(first).toContainText(/关键词命中|标题命中/);
    await expect(first).not.toContainText('语义命中');

    // No semantic error remains after the fallback.
    await expect(page.getByText('未配置 Embedding 模型，无法执行语义检索')).toHaveCount(0);
  });

  test('类型筛选、搜索历史（仅查询词/模式/时间）、重新搜索与清除历史', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    await page.goto('/search');
    await page.getByTestId('search-input').fill('KnowFlowE2E');
    await page.getByRole('combobox', { name: '资料类型' }).click();
    await page.getByRole('option', { name: 'PDF', exact: true }).click();
    await page.getByTestId('search-submit').click();

    await expect(page).toHaveURL(/type=pdf/);
    const results = page.getByRole('list', { name: '搜索结果' });
    await expect(results).toBeVisible({ timeout: 20_000 });
    const cards = results.locator('article');
    const count = await cards.count();
    expect(count).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < count; i += 1) {
      await expect(cards.nth(i)).toContainText('quarterly-report.pdf');
    }
    await expect(page.locator('.kf-search-results-head')).toContainText(/已应用筛选/);

    // History entry appears and re-runs the search with filters cleared.
    const historyList = page.locator('.kf-history-list');
    await expect(historyList.getByText('KnowFlowE2E', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: /重新搜索：KnowFlowE2E（/ }).first().click();
    await expect(page).not.toHaveURL(/type=pdf/);
    await expect(results).toBeVisible({ timeout: 20_000 });
    await expect(cards.first()).toBeVisible();

    // History stores only query/mode/time — never result content.
    const history = await api.getOk<{ items: { query: string; mode: string; createdAt: string }[] }>(
      '/api/search/history',
      { limit: 20 },
    );
    expect(history.items.some((item) => item.query === 'KnowFlowE2E')).toBe(true);
    for (const item of history.items) {
      expect(Object.keys(item).every((key) => ['id', 'query', 'mode', 'createdAt'].includes(key))).toBe(true);
    }
    expect(JSON.stringify(history)).not.toContain('目标股票仓位');

    // Clear history through the confirmation dialog.
    await page.getByTestId('clear-search-history').click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expect(modal.getByText('清除搜索历史').first()).toBeVisible();
    await modal.getByTestId('confirm-submit').click();
    await expect(modal).toBeHidden();
    await expect(page.locator('.kf-search-aside').getByText(/还没有搜索记录/)).toBeVisible();
    const cleared = await api.getOk<{ items: unknown[] }>('/api/search/history');
    expect(cleared.items).toHaveLength(0);
  });
});
