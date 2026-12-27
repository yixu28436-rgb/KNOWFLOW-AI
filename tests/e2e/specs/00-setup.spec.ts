import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test, expect } from '../helpers/test';
import { artifactsDir, authStatePath, owner } from '../helpers/env';

/**
 * First-run setup (runs as its own Playwright project before the main suite).
 *
 * The runner resets the dedicated E2E database, so the app must start in the
 * "no owner yet" state. This test drives the real setup form, verifies the
 * client-side validation, creates the single owner account, checks session
 * cookies/flags and saves the authenticated browser state for later specs.
 *
 * It also captures the setup screen screenshot used in the README.
 */
test.describe('首次初始化（first-run setup）', () => {
  test('空库进入 /setup，校验表单并创建唯一管理员，保存登录态', async ({ page }) => {
    mkdirSync(artifactsDir, { recursive: true });
    mkdirSync(dirname(authStatePath), { recursive: true });

    // 1. Any protected route sends an uninitialized instance to /setup.
    await page.goto('/');
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.getByTestId('setup-form')).toBeVisible();
    await expect(page.getByRole('heading', { name: '创建管理员账户' })).toBeVisible();

    // A setup token field only appears when the server has SETUP_TOKEN set;
    // the E2E instance starts without one (loopback setup is allowed).
    await expect(page.getByLabel(/^初始化令牌/)).toHaveCount(0);

    // README artifact: setup screen (desktop 1440×900).
    await page.screenshot({ path: resolve(artifactsDir, '01-setup-desktop.png') });

    // 2. Client-side validation: username length, password length, mismatch.
    await page.getByLabel(/^用户名/).fill('ab');
    await page.getByLabel(/^密码/).fill('short');
    await page.getByLabel(/^确认密码/).fill('different');
    await page.getByRole('button', { name: '创建管理员账户' }).click();
    await expect(page.getByText('用户名长度需为 3–32 个字符', { exact: true })).toBeVisible();
    await expect(page.getByText('密码至少需要 10 个字符', { exact: true })).toBeVisible();
    await expect(page.getByText('两次输入的密码不一致', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/setup$/);

    // 3. Valid submit creates the owner and lands on the dashboard.
    await page.getByLabel(/^用户名/).fill(owner.username);
    await page.getByLabel(/^密码/).fill(owner.password);
    await page.getByLabel(/^确认密码/).fill(owner.password);
    await page.getByRole('button', { name: '创建管理员账户' }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page.getByRole('heading', { name: /把读过的/ })).toBeVisible();

    // 4. API state: initialized + authenticated; setup is not offered again.
    const statusRes = await page.request.get('/api/auth/status');
    expect(statusRes.status()).toBe(200);
    const status = (await statusRes.json()) as {
      setupRequired: boolean;
      authenticated: boolean;
      setupTokenRequired: boolean;
      user: { username: string; role: string } | null;
    };
    expect(status.setupRequired).toBe(false);
    expect(status.authenticated).toBe(true);
    expect(status.user?.username).toBe(owner.username);
    expect(status.user?.role).toBe('owner');

    // 5. Cookies: HttpOnly session, readable CSRF cookie, SameSite=Lax.
    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === 'kf_session');
    const csrf = cookies.find((c) => c.name === 'kf_csrf');
    expect(session, 'kf_session cookie').toBeTruthy();
    expect(session!.httpOnly).toBe(true);
    expect(session!.sameSite).toBe('Lax');
    expect(csrf, 'kf_csrf cookie').toBeTruthy();
    expect(csrf!.httpOnly).toBe(false);

    // No CSRF/session token is persisted in localStorage by the SPA.
    const storageKeys = await page.evaluate(() => Object.keys(window.localStorage));
    expect(storageKeys.filter((key) => /csrf|token|session|password/i.test(key))).toEqual([]);

    // 6. Reload keeps the session; /setup redirects an authenticated owner home.
    await page.reload();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page.getByRole('heading', { name: /把读过的/ })).toBeVisible();
    await page.goto('/setup');
    await expect(page).toHaveURL(/\/$/);

    // 7. The ten primary navigation destinations are present.
    const nav = page.getByRole('navigation', { name: '主导航' });
    for (const label of [
      '知识库首页',
      '全部资料',
      '知识分类',
      '标签管理',
      '智能搜索',
      'AI 知识助手',
      '知识图谱',
      '学习与复习',
      '知识统计',
      '系统设置',
    ]) {
      await expect(nav.getByRole('link', { name: label, exact: true }), `nav item ${label}`).toBeVisible();
    }

    // 8. Save the authenticated browser state for the main "chromium" project.
    await page.context().storageState({ path: authStatePath });
  });
});
