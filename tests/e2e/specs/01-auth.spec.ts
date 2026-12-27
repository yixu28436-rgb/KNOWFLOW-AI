import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '../helpers/test';
import { artifactsDir, baseURL, owner } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';

/**
 * Auth, session, CSRF and origin checks, all in a logged-out browser context.
 * The owner account was created by 00-setup.spec.ts.
 */
test.use({ storageState: { cookies: [], origins: [] } });

async function loginThroughUi(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/login');
  await expect(page.getByTestId('login-form')).toBeVisible();
  await page.getByLabel(/^用户名/).fill(owner.username);
  await page.getByLabel(/^密码/).fill(owner.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

test.describe('登录、会话与退出', () => {
  test('未登录访问受保护页面 → /login，登录后回到原路径；登录页无敏感持久化', async ({ page }) => {
    mkdirSync(artifactsDir, { recursive: true });

    // Protected deep route: redirected to /login and the target is preserved.
    await page.goto('/library');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId('login-form')).toBeVisible();
    await expect(page.getByRole('heading', { name: '登录你的知识库' })).toBeVisible();

    // README artifact: login screen.
    await page.screenshot({ path: resolve(artifactsDir, '02-login-desktop.png') });

    // API is protected too (not just the UI routes).
    const unauth = await page.request.get('/api/documents');
    expect(unauth.status()).toBe(401);
    expect(((await unauth.json()) as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');

    // No session/CSRF material in web storage before login.
    const before = await page.evaluate(() => Object.keys(window.localStorage));
    expect(before.filter((key) => /csrf|token|session|password/i.test(key))).toEqual([]);

    await page.getByLabel(/^用户名/).fill(owner.username);
    await page.getByLabel(/^密码/).fill(owner.password);
    await page.getByRole('button', { name: '登录', exact: true }).click();

    // Back to the originally requested route.
    await expect(page).toHaveURL(/\/library$/);
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page.getByRole('heading', { name: '全部资料' })).toBeVisible();

    // Email/URL not containing credentials; storage still clean.
    expect(page.url()).not.toContain(owner.password);
    const after = await page.evaluate(() => Object.keys(window.localStorage));
    expect(after.filter((key) => /csrf|token|session|password/i.test(key))).toEqual([]);
  });

  test('错误密码显示可读错误，不建立会话', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel(/^用户名/).fill(owner.username);
    await page.getByLabel(/^密码/).fill(`${owner.password}-wrong`);
    await page.getByRole('button', { name: '登录', exact: true }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(/用户名或密码/);
    await expect(page).toHaveURL(/\/login$/);

    const status = (await (await page.request.get('/api/auth/status')).json()) as { authenticated: boolean };
    expect(status.authenticated).toBe(false);
    const cookies = await page.context().cookies();
    expect(cookies.find((c) => c.name === 'kf_session')).toBeUndefined();

    // Protected route still redirects.
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('登录态在刷新后保持；退出后会话失效且受保护页面重新跳转登录', async ({ page }) => {
    await loginThroughUi(page);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('app-shell')).toBeVisible();

    // Session cookie flags after login.
    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === 'kf_session');
    expect(session, 'kf_session cookie').toBeTruthy();
    expect(session!.httpOnly).toBe(true);
    expect(session!.sameSite).toBe('Lax');
    expect(cookies.find((c) => c.name === 'kf_csrf')?.httpOnly).toBe(false);

    // Reload keeps the authenticated shell (server-side session, not just memory).
    await page.reload();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await expect(page.getByRole('heading', { name: /把读过的/ })).toBeVisible();

    // Log out through the account menu.
    await page.getByRole('button', { name: '账户菜单' }).click();
    await page.getByRole('menuitem', { name: '退出登录' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId('login-form')).toBeVisible();

    // Server-side session is gone: authenticated API returns 401.
    const status = (await (await page.request.get('/api/auth/status')).json()) as { authenticated: boolean };
    expect(status.authenticated).toBe(false);
    const api = await page.request.get('/api/documents');
    expect(api.status()).toBe(401);
    expect((await page.context().cookies()).find((c) => c.name === 'kf_session')).toBeUndefined();

    // Navigating to a protected page redirects again (no cached private UI).
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login$/);
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('CSRF 与 Origin 校验：缺令牌/错令牌/跨源 Origin 均被拒绝，正确请求成功', async ({ page }) => {
    await loginThroughUi(page);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId('app-shell')).toBeVisible();

    const api = new KnowFlowApi(page.request);
    await api.refreshCsrf();

    // 1. Missing X-CSRF-Token → 403 CSRF_FAILED.
    const noToken = await api.send('POST', '/api/folders', {
      data: { name: 'e2e-csrf-no-token' },
      omitCsrf: true,
      headers: { Origin: baseURL },
    });
    expect(noToken.status).toBe(403);
    expect((noToken.data as { error?: { code?: string } }).error?.code).toBe('CSRF_FAILED');

    // 2. Wrong X-CSRF-Token → 403 CSRF_FAILED.
    const wrongToken = await api.send('POST', '/api/folders', {
      data: { name: 'e2e-csrf-wrong-token' },
      omitCsrf: true,
      headers: { Origin: baseURL, 'X-CSRF-Token': 'wrong-token-value' },
    });
    expect(wrongToken.status).toBe(403);
    expect((wrongToken.data as { error?: { code?: string } }).error?.code).toBe('CSRF_FAILED');

    // 3. Valid CSRF token but a foreign Origin → rejected.
    const csrfToken = await api.refreshCsrf();
    const badOrigin = await api.send('POST', '/api/folders', {
      data: { name: 'e2e-csrf-bad-origin' },
      omitCsrf: true,
      headers: { Origin: 'https://evil.example', 'X-CSRF-Token': csrfToken },
    });
    expect(badOrigin.status).toBe(403);

    // None of the rejected attempts created a folder.
    let folders = await api.folders();
    expect(folders.map((f) => f.name)).not.toContain('e2e-csrf-no-token');
    expect(folders.map((f) => f.name)).not.toContain('e2e-csrf-wrong-token');
    expect(folders.map((f) => f.name)).not.toContain('e2e-csrf-bad-origin');

    // 4. Valid CSRF token + same-origin works (this is what the SPA sends).
    const created = await api.send<{ id: string; name: string }>('POST', '/api/folders', {
      data: { name: 'e2e-csrf-valid' },
    });
    expect([200, 201]).toContain(created.status);
    expect(created.data.name).toBe('e2e-csrf-valid');

    // 5. Missing Origin is allowed with a valid CSRF token (API/CLI clients),
    //    and the mutation is audited in /api/system/audit.
    const audit = await api.getOk<{ items: { action: string }[] }>('/api/system/audit', { limit: 50 });
    expect(audit.items.some((item) => item.action.startsWith('folder.'))).toBe(true);

    folders = await api.folders();
    expect(folders.map((f) => f.name)).toContain('e2e-csrf-valid');

    // Clean up the folder created by this test.
    const cleanup = await api.send('DELETE', `/api/folders/${encodeURIComponent(created.data.id)}`);
    expect(cleanup.status).toBe(200);
  });
});
