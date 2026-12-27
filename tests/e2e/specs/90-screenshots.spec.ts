import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '../helpers/test';
import { artifactsDir, authStatePath, baseURL } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';
import { mockAi } from '../helpers/mock';

/**
 * Capture the README screenshot set from the real app with synthetic E2E data.
 * Exact-size viewport screenshots (desktop 1440×900, mobile 390×844) are saved
 * to tests/e2e/artifacts/. Run after the functional specs so the knowledge base
 * contains documents, AI answers/citations, graph entities, review cards and a
 * created backup. No real user data is involved.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

const shot = (name: string) => resolve(artifactsDir, name);

async function settle(page: import('@playwright/test').Page, ms = 700): Promise<void> {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(ms);
}

test('capture desktop + mobile screenshots (synthetic data only)', async ({ page, browser }) => {
  mkdirSync(artifactsDir, { recursive: true });
  const api = new KnowFlowApi(page.request);
  await mockAi.reset();
  await mockAi.setMode('valid');

  // (The login screenshot `02-login-desktop.png` is captured by 01-auth in a
  // real logged-out browser context; the setup screen by 00-setup.)

  // ---- home / dashboard ----------------------------------------------------
  await page.goto('/');
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await expect(page.getByRole('heading', { name: /把读过的/ })).toBeVisible();
  await expect(page.locator('.kf-home')).toContainText('资料');
  await settle(page, 900);
  await page.screenshot({ path: shot('03-home-desktop.png') });

  // ---- library with document detail ---------------------------------------
  const doc = await api.documentByFilename('investment-notes.md');
  await page.goto(`/documents/${doc.id}`);
  const detail = page.getByTestId('doc-detail');
  await expect(detail).toBeVisible();
  await expect(detail.getByRole('heading', { level: 2 })).toBeVisible();
  await settle(page, 900);
  await page.screenshot({ path: shot('04-library-desktop.png') });

  // ---- document preview ----------------------------------------------------
  await detail.getByRole('tab', { name: '预览' }).click();
  await expect(page.getByTestId('doc-preview')).toBeVisible();
  await expect(page.locator('.kf-chunk-content').first()).toBeVisible();
  await settle(page, 600);
  await page.screenshot({ path: shot('05-document-preview-desktop.png') });

  // ---- search results ------------------------------------------------------
  await page.goto('/search?q=KnowFlowE2EVersionTwo&mode=hybrid');
  await expect(page.getByRole('list', { name: '搜索结果' })).toBeVisible({ timeout: 20_000 });
  await settle(page, 600);
  await page.screenshot({ path: shot('06-search-desktop.png') });

  // ---- AI assistant with a cited answer ------------------------------------
  await page.goto('/assistant');
  await expect(page.getByRole('heading', { name: 'AI 知识助手' })).toBeVisible();
  await page.getByTestId('new-conversation').click();
  await page.getByTestId('chat-input').fill('KnowFlow E2E 再平衡规则的触发阈值是多少？');
  await page.getByTestId('chat-send').click();
  await expect(page.getByTestId('chat-message')).toHaveCount(2, { timeout: 60_000 });
  await expect(page.locator('.kf-msg--assistant').getByLabel('引用来源')).toBeVisible();
  await settle(page, 700);
  await page.screenshot({ path: shot('07-assistant-desktop.png') });

  // ---- knowledge graph -----------------------------------------------------
  await page.goto('/graph');
  await expect(page.getByTestId('graph-svg')).toBeVisible({ timeout: 25_000 });
  await page.waitForTimeout(1500); // let the force layout settle
  await page.screenshot({ path: shot('08-graph-desktop.png') });

  // ---- review --------------------------------------------------------------
  await page.goto('/review');
  await expect(
    page.getByTestId('review-card').or(page.getByText(/现在没有到期的卡片|本轮复习完成/).first()),
  ).toBeVisible({ timeout: 20_000 });
  await settle(page, 700);
  await page.screenshot({ path: shot('09-review-desktop.png') });

  // ---- stats ---------------------------------------------------------------
  await page.goto('/stats');
  await expect(page.getByRole('heading', { name: '知识统计' })).toBeVisible();
  await expect(page.getByLabel('知识库关键指标')).toBeVisible();
  await settle(page, 800);
  await page.screenshot({ path: shot('10-stats-desktop.png') });

  // ---- settings (AI models) ------------------------------------------------
  await page.goto('/settings?tab=ai');
  await expect(page.getByRole('heading', { name: '系统设置' })).toBeVisible();
  await expect(page.getByTestId('model-card').first()).toBeVisible({ timeout: 20_000 });
  await settle(page, 700);
  await page.screenshot({ path: shot('11-settings-desktop.png') });

  // ---- mobile (390×844, authenticated via saved state) ----------------------
  const mobileContext = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    storageState: authStatePath,
  });
  const mobile = await mobileContext.newPage();
  await mobile.goto('/');
  await expect(mobile.getByTestId('app-shell')).toBeVisible();
  await expect(mobile.getByRole('heading', { name: /把读过的/ })).toBeVisible();
  await settle(mobile, 800);
  await mobile.screenshot({ path: shot('12-mobile-home.png') });

  await mobile.goto('/library');
  await expect(mobile.getByTestId('doc-row').first()).toBeVisible({ timeout: 20_000 });
  await settle(mobile, 700);
  await mobile.screenshot({ path: shot('13-mobile-library.png') });

  await mobile.goto(`/documents/${doc.id}`);
  await expect(mobile.getByTestId('doc-detail')).toBeVisible();
  await settle(mobile, 700);
  await mobile.screenshot({ path: shot('14-mobile-document.png') });

  await mobile.goto('/assistant');
  await expect(mobile.getByRole('heading', { name: 'AI 知识助手' })).toBeVisible();
  await settle(mobile, 700);
  await mobile.screenshot({ path: shot('15-mobile-assistant.png') });
  await mobileContext.close();
});
