import { test, expect } from '../helpers/test';
import { KnowFlowApi } from '../helpers/api';

/**
 * Statistics & dashboard data: real SQL aggregates only (no demo numbers).
 * After 00–10 the knowledge base contains parsed documents, AI/manual cards,
 * tags/collections, an AI model and a review history entry.
 */
test.describe('知识统计与首页数据', () => {
  test('统计 API 与知识统计页展示真实聚合（含资料、卡片、标签、处理状态）', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    const overview = await api.getOk<{
      documents: { total: number; ready: number; processing: number; failed: number; pendingOrganize: number; trash: number };
      collections: { id: string; name: string; count: number }[];
      recentDocuments: { id: string; title: string }[];
      recentlyUpdated: { id: string; title: string }[];
      recentSearches: { query: string; mode: string }[];
      cards: { total: number; dueToday: number; reviewedToday: number };
      tasks: { queued: number; running: number; failed: number };
      ai: { chatConfigured: boolean; embeddingConfigured: boolean; embeddingModel: string | null; externalAiConsent: boolean };
      storage: { driver: string; usedBytes: number };
    }>('/api/stats/overview');

    expect(overview.documents.total).toBeGreaterThanOrEqual(10);
    expect(overview.documents.ready).toBeGreaterThanOrEqual(8);
    expect(overview.documents.trash).toBe(0);
    expect(overview.cards.total).toBeGreaterThanOrEqual(3);
    expect(overview.cards.reviewedToday).toBeGreaterThanOrEqual(1);
    expect(overview.ai.chatConfigured).toBe(true);
    expect(overview.ai.embeddingConfigured).toBe(false);
    expect(overview.ai.externalAiConsent).toBe(false);
    expect(overview.storage.usedBytes).toBeGreaterThan(0);
    expect(overview.recentDocuments.length).toBeGreaterThan(0);
    expect(overview.recentlyUpdated.length).toBeGreaterThan(0);

    const knowledge = await api.getOk<{
      byType: { type: string; count: number }[];
      byCollection: { id: string; name: string; count: number }[];
      importsByMonth: { month: string; count: number }[];
      cards: { total: number; due: number; reviewedThisWeek: number };
      topTags: { id: string; name: string; count: number }[];
      totalSizeBytes: number;
    }>('/api/stats/knowledge');

    const typeCount = knowledge.byType.reduce((sum, item) => sum + item.count, 0);
    expect(typeCount).toBeGreaterThanOrEqual(10);
    expect(knowledge.byType.some((item) => item.type === 'pdf' && item.count >= 1)).toBe(true);
    expect(knowledge.byType.some((item) => item.type === 'md' && item.count >= 1)).toBe(true);
    expect(knowledge.byCollection.length).toBeGreaterThanOrEqual(1);
    expect(knowledge.importsByMonth.reduce((sum, item) => sum + item.count, 0)).toBeGreaterThanOrEqual(10);
    expect(knowledge.cards.total).toBe(overview.cards.total);
    expect(knowledge.topTags.some((t) => t.name.length > 0 && t.count >= 1)).toBe(true);
    expect(knowledge.totalSizeBytes).toBeGreaterThan(0);

    // ---- /stats page ---------------------------------------------------------
    await page.goto('/stats');
    await expect(page.getByRole('heading', { name: '知识统计' })).toBeVisible();
    await expect(page.getByText('所有数字都来自数据库实时聚合')).toBeVisible();
    await expect(page.getByLabel('知识库关键指标')).toBeVisible();
    await expect(page.getByLabel('知识库关键指标')).toContainText('资料总数');
    await expect(page.getByLabel('知识库关键指标')).toContainText(String(overview.documents.total));
    await expect(page.getByText('资料处理状态').first()).toBeVisible();
    await expect(page.getByText('知识分类分布').first()).toBeVisible();
    await expect(page.getByText('高频标签').first()).toBeVisible();
    await expect(page.getByLabel(/资料处理状态：/)).toBeVisible();
    await expect(page.getByText('还没有导入记录')).toHaveCount(0);

    // ---- dashboard (/) uses the same real overview ---------------------------
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /把读过的/ })).toBeVisible();
    await expect(page.locator('.kf-home')).toBeVisible();
    await expect
      .poll(async () => page.locator('.kf-home').innerText(), { timeout: 20_000 })
      .toContain(String(overview.documents.total));
    const homeText = await page.locator('.kf-home').innerText();
    // Every KPI on the home page comes from the API; no fake/demo content.
    expect(homeText).not.toContain('演示数据');
    expect(homeText).not.toContain('示例数据');
  });
});
