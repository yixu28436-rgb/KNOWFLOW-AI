import { readFileSync } from 'node:fs';
import { test, expect } from '../helpers/test';
import { owner } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';
import { mockAi, mockAiConfig } from '../helpers/mock';

/**
 * System settings:
 *  - model form validation (bad Base URL is rejected client-side with a
 *    readable message), creating a local openai-compatible chat model, real
 *    "test" call against the mock, then deleting it;
 *  - external AI consent toggle (disclosure dialog → API flag + audit);
 *  - backup create → download (tar.gz) → delete through the UI;
 *  - jobs table, audit/runtime logs (no secrets/content leaked), system health,
 *    account password form validation (no password change, so later specs and
 *    DR test can still log in).
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

const SECRETS = [owner.password, 'e2e-dummy-key-not-real', 'dr-dummy-key-not-real'];

test.describe('系统设置', () => {
  test('AI 模型：表单校验 → 创建本地兼容模型 → 真实测试 → 删除；外部 AI 授权开关', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const label = 'E2E UI 校验模型';
    await mockAi.reset();

    // ---- external consent toggle (confirm dialogs) ------------------------
    await page.goto('/settings?tab=ai');
    await expect(page.getByRole('heading', { name: '系统设置' })).toBeVisible();
    await expect(page.getByTestId('consent-toggle')).toContainText('授权外部 AI 调用');
    await page.getByTestId('consent-toggle').click();
    const consentDialog = page.getByRole('dialog');
    await expect(consentDialog).toBeVisible();
    await expect(consentDialog.getByText('开启外部 AI 调用授权').first()).toBeVisible();
    await expect(consentDialog).toContainText('不会发送原始文件');
    await consentDialog.getByTestId('confirm-submit').click();
    await expect(consentDialog).toBeHidden({ timeout: 15_000 });
    await expect
      .poll(async () => (await api.settings()).externalAiConsent, { timeout: 15_000 })
      .toBe(true);
    await expect(page.getByTestId('consent-toggle')).toContainText('撤销外部授权');

    await page.getByTestId('consent-toggle').click();
    const revokeDialog = page.getByRole('dialog');
    await expect(revokeDialog).toBeVisible();
    await expect(revokeDialog.getByText('撤销外部 AI 调用授权').first()).toBeVisible();
    await revokeDialog.getByTestId('confirm-submit').click();
    await expect(revokeDialog).toBeHidden({ timeout: 15_000 });
    await expect
      .poll(async () => (await api.settings()).externalAiConsent, { timeout: 15_000 })
      .toBe(false);
    await expect(page.getByTestId('consent-toggle')).toContainText('授权外部 AI 调用');

    // ---- create model via UI with invalid Base URL ------------------------
    await page.getByTestId('model-add').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('新建模型')).toBeVisible();
    await dialog.getByLabel(/^显示名称/).fill(label);
    await dialog.getByLabel(/^模型 ID/).fill('e2e-ui-chat');
    await dialog.getByLabel(/^提供方/).click();
    await page.getByRole('option', { name: 'OpenAI 兼容（对话 / 向量）', exact: true }).click();
    // Pointing at a local mock server → external switch off (no API key needed).
    const externalSwitch = dialog.getByRole('switch', { name: /外部服务/ });
    await externalSwitch.click();
    await expect(externalSwitch).not.toBeChecked();
    await dialog.getByLabel(/^Base URL/).fill('ftp://invalid.example/v1');
    await page.getByTestId('model-submit').click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(dialog.getByRole('alert')).toContainText(/Base URL 只支持 http|Base URL 格式/);
    await expect(dialog).toBeVisible();

    // Fix the Base URL → save succeeds.
    await dialog.getByLabel(/^Base URL/).fill(mockAiConfig.baseUrl);
    await page.getByTestId('model-submit').click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    const created = await (async () => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const found = (await api.models()).find((m) => m.label === label);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error('UI-created model not found via API');
    })();
    expect(created.role).toBe('chat');
    expect(created.provider).toBe('openai-compatible');
    expect(created.isExternal).toBe(false);
    expect(created.hasApiKey).toBe(false);
    expect(created.isDefault).toBe(false);

    // Real test call through the UI (mock responds "OK").
    const card = page.getByTestId('model-card').filter({ hasText: label });
    await expect(card).toBeVisible();
    await card.getByTestId('model-test').click();
    await expect(card.getByRole('status')).toContainText('测试通过', { timeout: 20_000 });

    // Delete via confirmation.
    await card.getByRole('button', { name: '删除', exact: true }).click();
    const deleteDialog = page.getByRole('dialog');
    await expect(deleteDialog).toBeVisible();
    await expect(deleteDialog.getByText('删除模型').first()).toBeVisible();
    await deleteDialog.getByTestId('confirm-submit').click();
    await expect(deleteDialog).toBeHidden();
    await expect
      .poll(async () => (await api.models()).some((m) => m.id === created.id), { timeout: 15_000 })
      .toBe(false);
    await expect(card).toHaveCount(0);

    // The existing local mock chat model remains the default.
    const models = await api.models();
    expect(models.filter((m) => m.role === 'chat' && m.isDefault)).toHaveLength(1);
    expect(models.find((m) => m.role === 'chat' && m.isDefault)?.label).toBe('E2E Mock 对话模型');
  });

  test('备份：UI 创建 → 下载 tar.gz → 列表显示 → 删除；自动备份配置可保存', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const note = 'E2E UI 备份';
    await page.goto('/settings?tab=backups');
    await expect(page.getByRole('heading', { name: '系统设置' })).toBeVisible();
    await expect(page.getByText('备份与恢复').first()).toBeVisible();

    await page.getByLabel('备份备注').fill(note);
    await page.getByTestId('backup-create').click();

    const record = await (async () => {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const found = (await api.backups()).find((b) => b.note === note && b.status === 'completed');
        if (found) return found;
        await new Promise((r) => setTimeout(r, 400));
      }
      throw new Error('backup created through UI not found');
    })();
    expect(record.kind).toBe('manual');
    expect(record.filename).toMatch(/\.tar\.gz$/);
    expect(record.sizeBytes).toBeGreaterThan(100);

    const list = page.getByRole('list', { name: '备份列表' });
    await expect(list).toBeVisible();
    const row = list.locator('li').filter({ hasText: record.filename ?? record.id });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row).toContainText(note);

    // Download through the UI.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      row.getByRole('button', { name: /^下载备份 / }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.tar\.gz$/);
    const bytes = readFileSync((await download.path())!);
    expect(bytes.length).toBe(record.sizeBytes ?? bytes.length);
    expect(bytes[0]).toBe(0x1f);
    expect(bytes[1]).toBe(0x8b);

    // Auto-backup config: enable, save, verify; then disable and verify the
    // disable wins even though enabling schedules an immediate first auto
    // backup (backend fix for the stale-snapshot race; see worker.ts).
    const autoSwitch = page.getByRole('switch', { name: '启用自动备份' });
    const saveBtn = page.getByTestId('backup-config-save');
    await expect(autoSwitch).not.toBeChecked();
    await autoSwitch.click();
    await expect(autoSwitch).toBeChecked();
    await page.getByLabel(/^备份间隔/).fill('24');
    await page.getByLabel(/^自动备份保留数量/).fill('7');
    await expect(saveBtn).toBeEnabled();
    await saveBtn.click();
    const cfg = await (async () => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const c = await api.getOk<{ enabled: boolean; intervalHours: number; retentionCount: number }>(
          '/api/backups/config',
        );
        if (c.enabled === true && c.intervalHours === 24 && c.retentionCount === 7) return c;
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error('auto-backup config not saved');
    })();
    expect(cfg.enabled).toBe(true);
    await expect(saveBtn).toBeDisabled({ timeout: 15_000 });

    // Disable again; the user's disable must win over the auto-backup worker.
    await autoSwitch.click();
    await expect(autoSwitch).not.toBeChecked();
    await expect(saveBtn).toBeEnabled();
    await saveBtn.click();
    await expect
      .poll(async () => (await api.getOk<{ enabled: boolean }>('/api/backups/config')).enabled, { timeout: 20_000 })
      .toBe(false);
    await expect(saveBtn).toBeDisabled({ timeout: 15_000 });

    // Delete the backup through the UI; record + file go away.
    await row.getByRole('button', { name: /^删除备份 / }).click();
    const deleteDialog = page.getByRole('dialog');
    await expect(deleteDialog).toBeVisible();
    await expect(deleteDialog.getByText('删除备份').first()).toBeVisible();
    await deleteDialog.getByTestId('confirm-submit').click();
    await expect(deleteDialog).toBeHidden();
    await expect.poll(async () => (await api.backups()).some((b) => b.id === record.id), { timeout: 15_000 }).toBe(false);
    await expect(list.locator('li').filter({ hasText: record.filename ?? record.id })).toHaveCount(0);
  });

  test('任务队列、日志审计（不含密钥/正文）、系统健康、账户密码表单校验', async ({ page }) => {
    const api = new KnowFlowApi(page.request);

    // ---- jobs ----------------------------------------------------------------
    await page.goto('/settings?tab=jobs');
    await expect(page.getByRole('heading', { name: '系统设置' })).toBeVisible();
    await expect(page.getByTestId('job-row').first()).toBeVisible({ timeout: 20_000 });
    const jobRows = page.getByTestId('job-row');
    expect(await jobRows.count()).toBeGreaterThanOrEqual(1);
    const jobsApi = await api.jobs({ limit: 100 });
    expect(jobsApi.length).toBeGreaterThanOrEqual(1);
    expect(jobsApi.some((job) => job.type === 'ingest')).toBe(true);
    await expect(page.getByText('解析入库').first()).toBeVisible();

    // ---- logs & audit --------------------------------------------------------
    await page.goto('/settings?tab=logs');
    const auditList = page.getByRole('list', { name: '操作审计记录' });
    await expect(auditList).toBeVisible({ timeout: 20_000 });
    await expect(auditList.getByText('backup.create').first()).toBeVisible();
    await expect(auditList.getByText('ai.external_consent').first()).toBeVisible();

    const auditApi = await api.getOk<{ items: { action: string; metadata: unknown }[] }>('/api/system/audit', {
      limit: 100,
    });
    expect(auditApi.items.some((a) => a.action === 'backup.create')).toBe(true);
    expect(auditApi.items.some((a) => a.action === 'ai.external_consent')).toBe(true);
    const auditJson = JSON.stringify(auditApi.items);
    for (const secret of SECRETS) expect(auditJson).not.toContain(secret);
    expect(auditJson).not.toContain('KnowFlowE2EBeta');

    // Runtime logs view (redacted).
    await page.getByText('运行日志', { exact: true }).click();
    const logList = page.getByRole('list', { name: '运行日志' });
    await expect(logList).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('logs-refresh').click();
    const logsApi = await api.getOk<{ items: { message?: string; msg?: string; event?: string }[] }>(
      '/api/system/logs',
      { limit: 200 },
    );
    expect(Array.isArray(logsApi.items)).toBe(true);
    const logsJson = JSON.stringify(logsApi.items);
    for (const secret of SECRETS) expect(logsJson).not.toContain(secret);
    expect(logsJson).not.toContain('KnowFlowE2EBeta');
    expect(logsJson).not.toContain('KnowFlow E2E 再平衡规则');

    // ---- health --------------------------------------------------------------
    await page.goto('/settings?tab=health');
    await expect(page.getByText('系统运行正常')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('数据库').first()).toBeVisible();
    await expect(page.getByText('连接正常').first()).toBeVisible();
    await expect(page.getByText('存储').first()).toBeVisible();
    await expect(page.getByText('队列').first()).toBeVisible();
    await expect(page.getByText('内存').first()).toBeVisible();
    await page.getByTestId('health-refresh').click();

    const health = await api.getOk<{
      status: string;
      version: string;
      uptimeSec: number;
      database: { ok: boolean; latencyMs: number };
      storage: { ok: boolean; driver: string; writable: boolean };
      queue: { queued: number; running: number; failed: number };
      ai: { chatConfigured: boolean; embeddingConfigured: boolean; externalAiConsent: boolean };
      memory: { rssBytes: number; heapUsedBytes: number };
    }>('/api/system/health');
    expect(health.status).toBe('ok');
    expect(health.version).toBeTruthy();
    expect(health.uptimeSec).toBeGreaterThanOrEqual(0);
    expect(health.database.ok).toBe(true);
    expect(health.storage.ok).toBe(true);
    expect(health.storage.writable).toBe(true);
    expect(health.ai.chatConfigured).toBe(true);
    expect(health.ai.externalAiConsent).toBe(false);
    expect(health.memory.rssBytes).toBeGreaterThan(0);

    // Public health via the same origin exposes no secrets.
    const publicHealth = await page.request.get('/api/health');
    const publicBody = await publicHealth.text();
    expect(publicHealth.status()).toBe(200);
    for (const secret of SECRETS) expect(publicBody).not.toContain(secret);
    expect(publicBody).not.toContain('DATABASE_URL');
    expect(publicBody).not.toContain('postgresql://');

    // ---- account & security --------------------------------------------------
    await page.goto('/settings?tab=account');
    await expect(page.getByTestId('change-password-form')).toBeVisible();
    await expect(page.getByText(owner.username).first()).toBeVisible();
    await expect(page.getByTestId('account-logout')).toBeVisible();

    // Client-side validation only: mismatch is rejected before any request;
    // the password is NOT changed (later specs / DR still log in).
    await page.getByLabel(/^当前密码/).fill(owner.password);
    await page.getByLabel(/^新密码/).fill('new-password-123');
    await page.getByLabel(/^确认新密码/).fill('different-password-123');
    await page.getByTestId('change-password-submit').click();
    await expect(page.getByText('两次输入的新密码不一致')).toBeVisible();
    // Still logged in with the original password.
    await expect
      .poll(async () => (await (await page.request.get('/api/auth/status')).json()).authenticated, { timeout: 10_000 })
      .toBe(true);
  });
});
