import { test, expect } from '../helpers/test';
import { owner } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';

/**
 * In-app restore (same instance) — the last spec, because it invalidates all
 * sessions:
 *  1. create a backup (API) with the current knowledge base;
 *  2. add a marker tag AFTER the backup;
 *  3. restore the backup through the real Settings UI (type RESTORE → confirm);
 *  4. the session is invalidated → /login; old cookie gets 401;
 *  5. log in with the original owner password; the marker tag is gone, data
 *     from the backup is back, and a pre-restore snapshot backup exists.
 *
 * The fresh-instance disaster-recovery path (CLI restore into an empty DB and
 * DATA_DIR, plus tampered-archive rejection and a different master key) is
 * covered separately by scripts/e2e/backup-dr.mjs.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

test('同一实例恢复：备份 → 修改 → UI 输入 RESTORE 恢复 → 会话失效 → 原密码登录 → 数据回滚', async ({ page }) => {
  const api = new KnowFlowApi(page.request);

  // 1. Backup before the marker change.
  const backup = await api.postOk<{ id: string; filename?: string | null; status: string }>('/api/backups', {
    note: 'E2E 同一实例恢复测试',
  });
  expect(backup.id).toBeTruthy();
  const backupsBefore = await api.backups();
  expect(backupsBefore.some((b) => b.id === backup.id)).toBe(true);
  const backupRecord = backupsBefore.find((b) => b.id === backup.id)!;
  expect(backupRecord.status).toBe('completed');

  // 2. Data created after the backup must disappear after restore.
  const markerName = `恢复后应消失-${Date.now()}`;
  const markerTag = await api.createTag(markerName);
  expect((await api.tags()).some((t) => t.id === markerTag.id)).toBe(true);

  // 3. Restore via the Settings UI.
  await page.goto('/settings?tab=backups');
  await expect(page.getByRole('heading', { name: '系统设置' })).toBeVisible();
  const list = page.getByRole('list', { name: '备份列表' });
  await expect(list).toBeVisible({ timeout: 20_000 });
  const row = list.locator('li').filter({ hasText: backupRecord.filename ?? backup.id });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.getByRole('button', { name: /^从备份 / }).click();

  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible();
  await expect(modal.getByText('从备份恢复知识库').first()).toBeVisible();
  await expect(modal).toContainText('恢复前系统会自动创建一个恢复前备份');
  const submit = modal.getByTestId('confirm-submit');
  await expect(submit).toBeDisabled();
  // Wrong text / wrong case cannot confirm.
  await modal.getByTestId('confirm-input').fill('restore');
  await expect(submit).toBeDisabled();
  await modal.getByTestId('confirm-input').fill('RESTORE');
  await expect(submit).toBeEnabled();
  await submit.click();

  // 4. Restore finishes, sessions are invalidated and the SPA redirects to login.
  await expect(modal).toBeHidden({ timeout: 60_000 });
  await expect(page.getByTestId('login-form')).toBeVisible({ timeout: 60_000 });
  const oldCookie = await page.request.get('/api/documents');
  expect(oldCookie.status(), 'old session invalidated').toBe(401);
  const status = (await (await page.request.get('/api/auth/status')).json()) as { authenticated: boolean };
  expect(status.authenticated).toBe(false);

  // 5. Log in again with the ORIGINAL credentials (restored owner hash).
  await page.getByLabel(/^用户名/).fill(owner.username);
  await page.getByLabel(/^密码/).fill(owner.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  // Login may land back on the deep link that triggered the 401 redirect
  // (`/settings?tab=backups`) or on `/`; both are valid. Assert the shell, then
  // open the home page to confirm the restored dashboard renders.
  await expect(page.getByTestId('app-shell')).toBeVisible({ timeout: 30_000 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /把读过的/ })).toBeVisible({ timeout: 20_000 });

  const api2 = new KnowFlowApi(page.request);
  await api2.refreshCsrf();

  // Marker created after the backup is gone; data from the backup is back.
  const tags = await api2.tags();
  expect(tags.some((t) => t.id === markerTag.id), 'post-backup marker tag removed').toBe(false);
  expect(tags.some((t) => t.name === 'E2E标签'), 'backup-era tag restored').toBe(true);
  const docs = await api2.listDocuments({ pageSize: 100 });
  expect(docs.total).toBeGreaterThanOrEqual(10);
  expect(docs.items.some((d) => d.originalFilename === 'investment-notes.md')).toBe(true);

  // Model config (encrypted with the same master key) is intact and still default.
  const models = await api2.models();
  const mockModel = models.find((m) => m.label === 'E2E Mock 对话模型');
  expect(mockModel, 'mock model restored').toBeTruthy();
  expect(mockModel!.isDefault).toBe(true);
  expect(mockModel!.hasApiKey).toBe(false);

  // The backup record itself and the automatic pre-restore snapshot remain.
  const backupsAfter = await api2.backups();
  expect(backupsAfter.some((b) => b.id === backup.id), 'restored-from backup record kept').toBe(true);
  expect(backupsAfter.length, 'pre-restore snapshot record added').toBeGreaterThanOrEqual(backupsBefore.length + 1);
  expect(backupsAfter.some((b) => b.id !== backup.id && b.status === 'completed')).toBe(true);

  // Restore is audited (metadata only).
  const audit = await api2.getOk<{ items: { action: string }[] }>('/api/system/audit', { limit: 50 });
  expect(audit.items.some((item) => item.action === 'backup.restore')).toBe(true);
});
