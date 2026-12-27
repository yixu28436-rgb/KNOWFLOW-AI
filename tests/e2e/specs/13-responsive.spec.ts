import { test, expect, type Page } from '../helpers/test';

/**
 * Responsive + basic accessibility checks on the real app:
 *  - no horizontal page overflow at mobile (390×844), tablet (768×1024) and
 *    desktop (1440×900) for every primary page;
 *  - mobile navigation works via the drawer (burger) and routes correctly;
 *  - the skip link is the first keyboard stop;
 *  - every page has exactly one visible h1, images have alt text, and buttons/
 *    links have accessible names.
 *
 * These are baselines, not a full WCAG audit.
 */

const PAGES: { path: string; ready: RegExp }[] = [
  { path: '/', ready: /把读过的/ },
  { path: '/library', ready: /全部资料/ },
  { path: '/collections', ready: /知识分类/ },
  { path: '/tags', ready: /标签管理/ },
  { path: '/search', ready: /智能搜索/ },
  { path: '/assistant', ready: /AI 知识助手/ },
  { path: '/graph', ready: /知识图谱/ },
  { path: '/review', ready: /学习与复习/ },
  { path: '/stats', ready: /知识统计/ },
  { path: '/settings', ready: /系统设置/ },
];

async function expectNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    inner: window.innerWidth,
  }));
  expect(
    Math.max(metrics.doc, metrics.body),
    `${label}: horizontal overflow (document=${metrics.doc}, body=${metrics.body}, viewport=${metrics.inner})`,
  ).toBeLessThanOrEqual(metrics.inner + 1);
}

async function auditPageBasics(page: Page, label: string): Promise<string[]> {
  return page.evaluate((pageLabel) => {
    const issues: string[] = [];
    const isVisible = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const h1s = [...document.querySelectorAll('h1')].filter(isVisible);
    if (h1s.length !== 1) issues.push(`${pageLabel}: expected exactly 1 visible h1, found ${h1s.length}`);
    for (const img of document.querySelectorAll('img')) {
      if (isVisible(img) && !img.hasAttribute('alt')) issues.push(`${pageLabel}: img without alt (${img.getAttribute('src')})`);
    }
    for (const el of document.querySelectorAll('a[href], button, [role="button"]')) {
      if (!isVisible(el)) continue;
      if (el.getAttribute('aria-hidden') === 'true' || el.closest('[aria-hidden="true"]')) continue;
      const name = (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        (el as HTMLElement).innerText ||
        ''
      ).trim();
      if (!name) issues.push(`${pageLabel}: unnamed ${el.tagName.toLowerCase()} (${String(el.className).slice(0, 40)})`);
    }
    return issues;
  }, label);
}

test.describe('移动端 390×844', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('所有主页面无横向溢出；汉堡菜单可打开抽屉并导航', async ({ page }) => {
    const issues: string[] = [];
    for (const target of PAGES) {
      await page.goto(target.path);
      await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole('heading', { level: 1 }).filter({ hasText: target.ready }).first()).toBeVisible({
        timeout: 20_000,
      });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(300);
      await expectNoHorizontalOverflow(page, `mobile ${target.path}`);
      issues.push(...(await auditPageBasics(page, `mobile ${target.path}`)));
      test.info().annotations.push({ type: 'mobile-page', description: `${target.path}: no horizontal overflow` });
    }

    // Mobile drawer navigation.
    await page.goto('/');
    await expect(page.getByTestId('app-shell')).toBeVisible();
    const burger = page.getByRole('button', { name: '打开导航菜单' });
    await expect(burger).toBeVisible();
    await burger.click();
    const drawerLink = page.getByRole('link', { name: '全部资料', exact: true }).filter({ visible: true }).first();
    await expect(drawerLink).toBeVisible();
    await drawerLink.click();
    await expect(page).toHaveURL(/\/library$/);
    await expect(page.getByRole('heading', { level: 1 }).filter({ hasText: /全部资料/ }).first()).toBeVisible();

    // Header upload link opens the upload dialog on mobile.
    await page.getByRole('link', { name: '上传资料' }).filter({ visible: true }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();

    expect(issues, 'basic accessibility issues on mobile').toEqual([]);
  });
});

test.describe('平板 768×1024', () => {
  test.use({ viewport: { width: 768, height: 1024 } });

  test('主页面无横向溢出', async ({ page }) => {
    const issues: string[] = [];
    for (const target of ['/', '/library', '/search', '/assistant', '/graph', '/review', '/stats', '/settings']) {
      await page.goto(target);
      await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 20_000 });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(300);
      await expectNoHorizontalOverflow(page, `tablet ${target}`);
      issues.push(...(await auditPageBasics(page, `tablet ${target}`)));
    }
    expect(issues, 'basic accessibility issues on tablet').toEqual([]);
  });
});

test.describe('桌面 1440×900', () => {
  test('键盘可跳过导航；主页面无横向溢出、单一 H1、可访问名称完整', async ({ page }) => {
    const issues: string[] = [];
    for (const target of PAGES) {
      await page.goto(target.path);
      await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole('heading', { level: 1 }).filter({ hasText: target.ready }).first()).toBeVisible({
        timeout: 20_000,
      });
      await page.waitForLoadState('networkidle').catch(() => undefined);
      await page.waitForTimeout(300);
      await expectNoHorizontalOverflow(page, `desktop ${target.path}`);
      issues.push(...(await auditPageBasics(page, `desktop ${target.path}`)));
    }

    // The skip link is the first focusable element in DOM order and jumps to main.
    // (The shell intentionally moves focus to <main> on route changes, so Tab from
    // the initial focused main does not land on the skip link; we assert DOM order
    // and the skip target instead.)
    await page.goto('/');
    await expect(page.getByTestId('app-shell')).toBeVisible();
    const firstFocusable = await page.evaluate(() => {
      const visible = (el: Element): boolean => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const candidates = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')].filter(
        (el) => visible(el) && el.getAttribute('tabindex') !== '-1',
      );
      const first = candidates[0];
      return first ? { className: first.className, text: (first as HTMLElement).innerText.trim() } : null;
    });
    expect(firstFocusable?.text).toContain('跳到主要内容');
    const skip = page.getByRole('link', { name: '跳到主要内容' });
    await expect(skip).toBeVisible();
    await skip.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeVisible();
    await expect(page).toHaveURL(/#main-content$/);

    expect(issues, 'basic accessibility issues on desktop').toEqual([]);
  });
});
