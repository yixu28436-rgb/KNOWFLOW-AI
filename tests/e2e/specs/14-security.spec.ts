import { request as playwrightRequest } from '@playwright/test';
import { test, expect } from '../helpers/test';
import { baseURL } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';

/**
 * Security checks at the browser + HTTP boundary:
 *  - stored XSS in a document title and in Markdown/HTML text is rendered as
 *    inert text (no script execution, no injected elements, no javascript: links);
 *  - anonymous API access is rejected for private endpoints/files;
 *  - path traversal / forged export format / traversal filenames are handled
 *    safely; permanent delete needs the explicit confirm body;
 *  - responses, audit and runtime logs never expose passwords, API keys or
 *    document content; security headers and same-origin CORS policy are present.
 *
 * CSRF/Origin enforcement is covered in 01-auth; upload magic/extension
 * spoofing in 02-upload; rate limiting is disabled in the E2E instance and is
 * covered by backend unit/integration tests instead.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

const SECRETS = ['e2e-owner-password-123', 'e2e-dummy-key-not-real', 'dr-dummy-key-not-real'];

test.describe('XSS、路径穿越、越权与信息泄露', () => {
  test('标题与 Markdown/HTML 内容中的 XSS 载荷不执行、不注入元素；安全标题可恢复', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const xssDoc = await api.documentByFilename('xss-markdown.md');
    const maliciousTitle = `<img src=x onerror="window.__knowflowXssTitle='img'"> <script>window.__knowflowXssTitle='script'</script>`;

    // Stored title XSS via the authenticated API.
    const patched = await api.patchOk<{ title: string }>(`/api/documents/${xssDoc.id}`, { title: maliciousTitle });
    expect(patched.title).toBe(maliciousTitle);

    await page.goto('/library');
    await expect(page.getByTestId('doc-row').first()).toBeVisible({ timeout: 20_000 });
    const row = page.getByTestId('doc-row').filter({ hasText: 'window.__knowflowXssTitle' }).first();
    await expect(row).toBeVisible();
    // The title is shown as literal text, not parsed as HTML.
    await expect(row).toContainText('<img src=x');
    await expect(row).toContainText('<script>');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { __knowflowXssTitle?: string }).__knowflowXssTitle)).toBeUndefined();
    expect(await page.locator('.kf-library img[src="x"]').count()).toBe(0);
    expect(await page.locator('.kf-library script').count()).toBe(0);

    // Detail heading renders the same title as text; no element injection.
    await page.goto(`/documents/${xssDoc.id}`);
    const detail = page.getByTestId('doc-detail');
    await expect(detail).toBeVisible({ timeout: 20_000 });
    await expect(detail.getByRole('heading', { level: 2 })).toContainText('window.__knowflowXssTitle');
    expect(await page.evaluate(() => (window as unknown as { __knowflowXssTitle?: string }).__knowflowXssTitle)).toBeUndefined();
    expect(await detail.locator('img[src="x"]').count()).toBe(0);
    expect(await detail.locator('script').count()).toBe(0);

    // Markdown/HTML body content: preview chunks show raw markup as text.
    await detail.getByRole('tab', { name: '预览' }).click();
    const preview = page.getByTestId('doc-preview');
    await expect(preview).toBeVisible({ timeout: 20_000 });
    const content = preview.locator('.kf-chunk-content');
    await expect(content.filter({ hasText: 'window.__knowflowXss' }).first()).toBeVisible();
    await expect(content.filter({ hasText: '<script>' }).first()).toBeVisible();
    await page.waitForTimeout(400);

    expect(await page.evaluate(() => (window as unknown as { __knowflowXss?: string }).__knowflowXss)).toBeUndefined();
    expect(await preview.locator('script').count()).toBe(0);
    expect(await preview.locator('iframe').count()).toBe(0);
    expect(await preview.locator('img[src="x"]').count()).toBe(0);
    expect(await preview.locator('svg[onload]').count()).toBe(0);
    // Dangerous markdown links from the fixture must never become javascript: URLs.
    expect(await page.locator('a[href^="javascript:" i]').count()).toBe(0);

    // Restore a safe title so later screenshots / reads show clean metadata.
    const safeTitle = '安全测试：XSS 与 Markdown 渲染';
    await api.patchOk(`/api/documents/${xssDoc.id}`, { title: safeTitle });
    await page.reload();
    await expect(page.getByTestId('doc-detail').getByRole('heading', { level: 2 })).toHaveText(safeTitle);
  });

  test('未登录访问私有 API/原件一律 401；安全响应头与同源 CORS 策略', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const doc = await api.documentByFilename('investment-notes.md');

    // Anonymous context (no cookies / no storageState).
    // Explicit empty storageState: inside a Playwright worker, request.newContext()
    // inherits the project's authenticated storageState even without options.
    // Without this, the "anonymous" context would carry the owner's cookies.
    const anon = await playwrightRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    try {
      for (const path of [
        '/api/documents',
        `/api/documents/${doc.id}`,
        `/api/documents/${doc.id}/file`,
        `/api/documents/${doc.id}/file?download=1`,
        `/api/documents/${doc.id}/preview`,
        `/api/documents/${doc.id}/export?format=md`,
        '/api/settings',
        '/api/models',
        '/api/backups',
        '/api/jobs',
        '/api/graph',
        '/api/review/cards',
        '/api/system/audit',
        '/api/system/logs',
        '/api/system/health',
        '/api/search?q=KnowFlowE2EAlpha',
      ]) {
        const res = await anon.get(path);
        expect(res.status(), `anonymous GET ${path}`).toBe(401);
        expect(res.headers()['content-type'] ?? '', `anonymous GET ${path} content-type`).toContain('application/json');
      }
      // Public endpoints remain public and secret-free.
      const health = await anon.get('/api/health');
      expect(health.status()).toBe(200);
      const healthText = await health.text();
      expect(healthText).not.toContain('postgresql://');
      const status = await anon.get('/api/auth/status');
      expect(status.status()).toBe(200);
      const statusText = await status.text();
      for (const secret of SECRETS) expect(statusText).not.toContain(secret);
    } finally {
      await anon.dispose();
    }

    // Mutating endpoints require auth even with a CSRF token from a public call.
    const anon2 = await playwrightRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    try {
      const st = await anon2.get('/api/auth/status');
      const token = ((await st.json()) as { csrfToken: string }).csrfToken;
      const res = await anon2.post('/api/folders', {
        headers: { 'X-CSRF-Token': token, Origin: baseURL },
        data: { name: 'anon-should-fail' },
      });
      expect(res.status()).toBe(401);
      expect((await res.json()).error.code).toBe('UNAUTHENTICATED');
    } finally {
      await anon2.dispose();
    }

    // Security headers on the app shell (served by the API in the E2E setup)
    // and on API responses; CORS must not reflect a foreign origin.
    const home = await page.request.get('/');
    expect(home.status()).toBe(200);
    const homeHeaders = home.headers();
    expect(homeHeaders['content-security-policy'] ?? '').toContain("default-src 'self'");
    expect(homeHeaders['x-content-type-options']).toBe('nosniff');
    expect(homeHeaders['x-frame-options']).toBe('SAMEORIGIN');

    const apiRes = await page.request.get('/api/health', { headers: { Origin: 'https://evil.example' } });
    const apiHeaders = apiRes.headers();
    expect(apiHeaders['access-control-allow-origin']).toBeUndefined();
    expect(apiHeaders['x-content-type-options']).toBe('nosniff');

    const authStatus = await page.request.get('/api/auth/status');
    expect(authStatus.headers()['cache-control']).toContain('no-store');
  });

  test('路径穿越/伪造导出格式/穿越文件名均安全；彻底删除需要显式 confirm 体', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const doc = await api.documentByFilename('investment-notes.md');

    // Traversal in the document id → validated as an invalid id, never a file path.
    for (const path of [
      '/api/documents/..%2F..%2Fetc%2Fpasswd',
      '/api/documents/%2e%2e%2f%2e%2e%2fetc%2fpasswd/file',
      `/api/documents/${doc.id}/file?path=..%2F..%2Fetc%2Fpasswd`,
    ]) {
      if (path.includes('/file')) {
        // Extra/unknown query fields are rejected by the API's stricter query
        // schema (400) or ignored (200) — either is safe, as long as no host
        // file is ever read. A 200 may only return this document's own bytes.
        const res = await api.get(path);
        expect([200, 400]).toContain(res.status);
        expect(res.text).not.toContain('root:');
        if (res.status === 200) expect(res.text).toContain('KnowFlowE2E'); // v1 or current v2 content
      } else {
        const failure = await api.expectFailure('GET', path, [400, 404]);
        expect(failure.code).toMatch(/VALIDATION|NOT_FOUND/);
        expect(JSON.stringify(failure.data)).not.toContain('root:');
      }
    }

    // Export format is allow-listed.
    const badFormat = await api.expectFailure('GET', `/api/documents/${doc.id}/export?format=..%2F..%2Fetc%2Fpasswd`, 400);
    expect(badFormat.code).toBe('VALIDATION_ERROR');

    // Upload with a traversal filename: stored safely, displayed name sanitized.
    const { readFileSync } = await import('node:fs');
    const { fixturePath } = await import('../helpers/env');
    const marker = `KnowFlowE2EPathTraversal-${Date.now()}`;
    const content = `# 路径穿越测试\n\n${marker}\n\nSynthetic content for filename traversal validation.\n`;
    const uploaded = await api.upload([
      { name: '../../evil-e2e.md', mimeType: 'text/markdown', buffer: Buffer.from(content) },
    ]);
    expect(uploaded.status).toBe(200);
    const payload = uploaded.data as {
      uploaded: { id: string; originalFilename: string; title: string }[];
      failed: { filename: string; message: string }[];
    };
    expect(payload.failed).toHaveLength(0);
    expect(payload.uploaded).toHaveLength(1);
    const evilDoc = payload.uploaded[0]!;
    expect(evilDoc.originalFilename).not.toMatch(/[\\/]/);
    expect(evilDoc.originalFilename).not.toContain('..');
    expect(evilDoc.title).not.toContain('..');
    // Original bytes are served only through the authenticated endpoint.
    const file = await api.get(`/api/documents/${evilDoc.id}/file`);
    expect(file.status).toBe(200);
    expect(file.text).toBe(content);

    // Folder names are data, never paths; they can contain ".." literally.
    const folderName = `../E2E-folder-${Date.now()}`;
    const folder = await api.createFolder(folderName);
    expect(folder.name).toBe(folderName);
    expect((await api.folders()).some((f) => f.id === folder.id && f.name === folderName)).toBe(true);
    await api.deleteOk(`/api/folders/${folder.id}`);

    // Permanent delete requires the explicit {confirm:true} body and keeps the doc otherwise.
    const noConfirm = await api.expectFailure('DELETE', `/api/documents/${doc.id}/permanent`, 400, {
      data: { confirm: false },
    });
    expect(noConfirm.code).toBe('VALIDATION_ERROR');
    expect((await api.document(doc.id)).id).toBe(doc.id);

    // Clean up the traversal test doc (trash → permanent).
    await api.deleteOk(`/api/documents/${evilDoc.id}`);
    await api.deleteOk(`/api/documents/${evilDoc.id}/permanent`, { confirm: true });
    await api.expectFailure('GET', `/api/documents/${evilDoc.id}`, 404);
    expect(readFileSync(fixturePath({ file: 'files/investment-notes.md' })).length).toBeGreaterThan(0);
  });

  test('模型/设置/审计/运行日志不回显密钥、密码或资料正文', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    const models = await api.get('/api/models');
    expect(models.status).toBe(200);
    const modelsText = JSON.stringify(models.data);
    for (const secret of SECRETS) expect(modelsText).not.toContain(secret);
    expect(modelsText).not.toMatch(/ciphertext|apiKeyCiphertext|api_key/i);
    expect(modelsText).toContain('hasApiKey');

    const settings = await api.get('/api/settings');
    const settingsText = JSON.stringify(settings.data);
    for (const secret of SECRETS) expect(settingsText).not.toContain(secret);
    expect(settingsText).not.toMatch(/APP_ENCRYPTION_KEY|SESSION_SECRET|POSTGRES_PASSWORD|DATABASE_URL/);

    const audit = await api.get('/api/system/audit?limit=100');
    const logs = await api.get('/api/system/logs?limit=200');
    for (const [name, res] of [
      ['audit', audit],
      ['logs', logs],
    ] as const) {
      expect(res.status, `${name} endpoint`).toBe(200);
      const text = JSON.stringify(res.data);
      for (const secret of SECRETS) expect(text, `${name} leaks secret`).not.toContain(secret);
      expect(text, `${name} leaks document content`).not.toContain('KnowFlowE2EBeta');
      expect(text, `${name} leaks raw prompt`).not.toContain('目标股票仓位');
      expect(text, `${name} leaks env names`).not.toMatch(/APP_ENCRYPTION_KEY=|SESSION_SECRET=/);
    }
    // Action audit has useful (metadata-only) entries.
    const auditActions = ((audit.data as { items: { action: string }[] }).items ?? []).map((i) => i.action);
    expect(auditActions.length).toBeGreaterThan(0);
    // Recent mandatory actions are visible in the latest 100 entries
    // (older entries such as auth.setup may fall outside the window).
    expect(auditActions).toEqual(expect.arrayContaining(['backup.create', 'ai.external_consent']));
  });
});
