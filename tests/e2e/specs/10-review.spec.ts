import { test, expect } from '../helpers/test';
import { e2e } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';

/**
 * Learning & review:
 *  - study queue (due cards from AI extraction + manual cards), reveal answer,
 *    SM-2 rating (良好), card leaves the due queue and repetitions increase;
 *  - card library shows AI/manual origin badges; create + delete a manual card
 *    through the UI; AI cards remain untouched;
 *  - plan create + "按此计划复习"; progress stats and deterministic weekly
 *    summary render from real data.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

test.describe('学习与复习', () => {
  test('到期队列 → 显示答案 → 良好评分：SM-2 更新，卡片离开到期队列', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    const dueBefore = await api.getOk<{ items: { id: string; front: string }[]; totals: { due: number } }>(
      '/api/review/due?limit=100',
    );
    expect(dueBefore.items.length, 'cards due (AI + manual)').toBeGreaterThanOrEqual(2);
    const first = dueBefore.items[0]!;
    const statsBefore = await api.getOk<{ reviewedToday: number; totalCards: number; dueToday: number }>(
      '/api/review/stats',
    );
    expect(statsBefore.totalCards).toBeGreaterThanOrEqual(2);

    await page.goto('/review');
    await expect(page.getByRole('heading', { name: '学习与复习' })).toBeVisible();
    await expect(page.getByTestId('review-card')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('review-card')).toContainText(first.front.slice(0, 12));

    // Rating controls only appear after revealing the answer.
    await expect(page.getByTestId('rating-3')).toHaveCount(0);
    await page.getByTestId('review-reveal').click();
    await expect(page.getByTestId('rating-1')).toBeVisible();
    await expect(page.getByTestId('rating-2')).toBeVisible();
    await expect(page.getByTestId('rating-3')).toBeVisible();
    await expect(page.getByTestId('rating-4')).toBeVisible();
    await expect(page.getByRole('group', { name: '评分' })).toBeVisible();

    await page.getByTestId('rating-3').click();

    // Rating is persisted server-side: the card leaves the due queue and its
    // SM-2 counters are updated; today's reviewed count increases.
    await expect
      .poll(
        async () => {
          const due = await api.getOk<{ items: { id: string }[] }>('/api/review/due?limit=100');
          return due.items.some((c) => c.id === first.id);
        },
        { timeout: 20_000, message: 'rated card leaves due queue' },
      )
      .toBe(false);
    const cards = await api.getOk<{
      items: { id: string; repetitions: number; intervalDays: number; lastReviewedAt: string | null; dueAt: string | null }[];
    }>('/api/review/cards?pageSize=100');
    const rated = cards.items.find((c) => c.id === first.id);
    expect(rated, 'rated card still exists').toBeTruthy();
    expect(rated!.repetitions).toBeGreaterThanOrEqual(1);
    expect(rated!.lastReviewedAt).toBeTruthy();

    const statsAfter = await api.getOk<{ reviewedToday: number }>('/api/review/stats');
    expect(statsAfter.reviewedToday).toBeGreaterThanOrEqual(statsBefore.reviewedToday + 1);

    // Next due card (or the "本轮完成" state if the queue is empty) is shown.
    await expect(page.getByTestId('review-card').or(page.getByText(/现在没有到期的卡片|本轮复习完成/).first())).toBeVisible({
      timeout: 20_000,
    });
  });

  test('卡片库：显示 AI/手动来源；手动新建卡片并删除（含确认），AI 卡片保留', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const aiCardsBefore = await api.getOk<{ items: { origin: string }[] }>('/api/review/cards?pageSize=100');
    const aiCountBefore = aiCardsBefore.items.filter((c) => c.origin === 'ai').length;
    expect(aiCountBefore).toBeGreaterThanOrEqual(2);

    await page.goto('/review?tab=cards');
    await expect(page.getByRole('heading', { name: '学习与复习' })).toBeVisible();
    const library = page.getByRole('list', { name: '复习卡片列表' });
    await expect(library).toBeVisible({ timeout: 20_000 });
    await expect(library.getByText('AI 生成').first()).toBeVisible();
    await expect(library.getByText('手动创建').first()).toBeVisible();

    // Create a manual card through the modal (document required).
    const front = '手动复习卡片（E2E）：再平衡阈值是多少？';
    const back = '5 个百分点。';
    await page.getByTestId('new-card').click();
    const nameInput = page.getByLabel(/^正面/);
    await expect(nameInput).toBeVisible();
    await page.getByRole('combobox', { name: /^所属资料/ }).click();
    await page.getByRole('option', { name: 'meeting-notes', exact: true }).click();
    await nameInput.fill(front);
    await page.getByLabel(/^背面/).fill(back);
    await page.getByTestId('card-submit').click();

    const created = await (async () => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const res = await api.getOk<{
          items: { id: string; front: string; back: string; origin: string; documentId: string }[];
        }>('/api/review/cards?pageSize=100');
        const found = res.items.find((c) => c.front === front);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error('manual card was not created');
    })();
    expect(created.origin).toBe('user');
    expect(created.back).toBe(back);
    await expect(library.getByText(front).first()).toBeVisible({ timeout: 15_000 });

    // Delete it through the UI confirmation.
    const row = library.locator('li').filter({ hasText: front });
    await row.getByRole('button', { name: '删除', exact: true }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expect(modal.getByText('删除卡片').first()).toBeVisible();
    await modal.getByTestId('confirm-submit').click();
    await expect(modal).toBeHidden();
    await expect
      .poll(
        async () => {
          const res = await api.getOk<{ items: { id: string }[] }>('/api/review/cards?pageSize=100');
          return res.items.some((c) => c.id === created.id);
        },
        { timeout: 20_000 },
      )
      .toBe(false);

    // AI cards were not affected by manual CRUD.
    const aiCardsAfter = await api.getOk<{ items: { origin: string }[] }>('/api/review/cards?pageSize=100');
    expect(aiCardsAfter.items.filter((c) => c.origin === 'ai').length).toBe(aiCountBefore);
  });

  test('复习计划：创建 → 按计划复习；统计与周报来自真实数据', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    await page.goto('/review?tab=plans');
    await expect(page.getByRole('heading', { name: '学习与复习' })).toBeVisible();
    await page.getByTestId('new-plan').click();
    const planName = page.getByLabel(/^计划名称/);
    await expect(planName).toBeVisible();
    await planName.fill(e2e.reviewPlanName);
    await page.getByTestId('plan-submit').click();

    const plan = await (async () => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const res = await api.getOk<{ items: { id: string; name: string; dailyLimit: number }[] }>('/api/review/plans');
        const found = res.items.find((p) => p.name === e2e.reviewPlanName);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error('review plan was not created');
    })();
    expect(plan.dailyLimit).toBeGreaterThanOrEqual(1);
    const plansList = page.getByRole('list', { name: '复习计划列表' });
    await expect(plansList.getByText(e2e.reviewPlanName)).toBeVisible();
    await expect(plansList.getByText(/每次最多 \d+ 张/).first()).toBeVisible();

    // Start studying under this plan.
    await plansList.locator('li').filter({ hasText: e2e.reviewPlanName }).getByRole('button', { name: '按此计划复习' }).click();
    await expect(page).toHaveURL(/tab=study/);
    await expect(page.getByRole('combobox', { name: /^复习计划/ })).toBeVisible();
    await expect(
      page.getByTestId('review-card').or(page.getByText(/现在没有到期的卡片|本轮复习完成/).first()),
    ).toBeVisible({ timeout: 20_000 });

    // Progress & weekly summary tab uses real data.
    await page.getByRole('tab', { name: '进度与周报' }).click();
    await expect(page.getByText('未来到期分布')).toBeVisible();
    await expect(page.getByText('掌握程度')).toBeVisible();
    const weeklyApi = await api.getOk<{
      weekStart: string;
      weekEnd: string;
      newDocuments: number;
      cardsReviewed: number;
      cardsCreated: number;
      dueRemaining: number;
      summaryText: string;
      byCollection: { id: string; name: string; reviewed: number }[];
    }>('/api/review/weekly-summary');
    expect(weeklyApi.weekStart).toBeTruthy();
    expect(weeklyApi.weekEnd).toBeTruthy();
    expect(weeklyApi.cardsReviewed).toBeGreaterThanOrEqual(1);
    expect(weeklyApi.cardsCreated).toBeGreaterThanOrEqual(1);
    expect(weeklyApi.summaryText.length).toBeGreaterThan(0);
    await expect(page.getByText('本周学习小结')).toBeVisible();
    // Summary text is rendered (Markdown) and reflects the real counts.
    await expect(page.locator('.kf-page').getByText(new RegExp(`复习.*${weeklyApi.cardsReviewed}|${weeklyApi.cardsReviewed}.*复习`)).first()).toBeVisible();

    const stats = await api.getOk<{
      totalCards: number;
      dueToday: number;
      reviewedToday: number;
      reviewedThisWeek: number;
      dueByDay: { date: string; count: number }[];
    }>('/api/review/stats');
    expect(stats.totalCards).toBeGreaterThanOrEqual(2);
    expect(stats.reviewedToday).toBeGreaterThanOrEqual(1);
    expect(stats.reviewedThisWeek).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(stats.dueByDay)).toBe(true);
    await expect(page.getByLabel('复习概况')).toBeVisible();

    // Cleanup: delete the plan through the API (keeps later specs deterministic).
    const del = await api.send('DELETE', `/api/review/plans/${plan.id}`);
    expect(del.status).toBe(200);
  });
});
