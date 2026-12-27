import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '../helpers/test';
import { fixtureByKey, fixturePath, tmpDir } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';

/**
 * Document detail, preview, export/download, rename, versions, jobs and the
 * trash → restore → permanent-delete flow (including the second "type the
 * title" confirmation). Uses the documents uploaded in 02-upload.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(300_000);

async function openDocument(page: import('@playwright/test').Page, id: string): Promise<void> {
  await page.goto(`/documents/${id}`);
  await expect(page.getByTestId('doc-detail')).toBeVisible();
}

test.describe('资料详情、预览、版本与回收站', () => {
  test('详情/预览/下载/导出/重命名/任务：真实数据与原始文件一致，AI 未配置状态清晰', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const mdEntry = fixtureByKey('markdown');
    const md = await api.documentByFilename('investment-notes.md');
    const mdOriginal = readFileSync(fixturePath(mdEntry));

    await openDocument(page, md.id);
    const detail = page.getByTestId('doc-detail');
    await expect(detail.getByRole('heading', { name: md.title })).toBeVisible();
    await expect(detail.getByText('已就绪').first()).toBeVisible();
    await expect(detail.getByText('未配置 AI').first()).toBeVisible();
    await expect(detail.getByText('尚未运行 AI 分析')).toBeVisible();
    await expect(detail.getByText(md.originalFilename).first()).toBeVisible();

    // Structured text preview shows extracted chunks with locators.
    await detail.getByRole('tab', { name: '预览' }).click();
    const preview = page.getByTestId('doc-preview');
    await expect(preview).toBeVisible();
    await expect(preview.getByText(/结构化文本预览 · MD/)).toBeVisible();
    await expect(preview.getByText('核心资产配置').first()).toBeVisible();
    await expect(preview.getByText('再平衡阈值').first()).toBeVisible();
    await expect(preview.locator('.kf-chunk-content').first()).toBeVisible();

    // Original download through the authenticated /file endpoint.
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByLabel('下载原件').click()]);
    expect(download.suggestedFilename()).toContain('investment-notes');
    const downloaded = readFileSync((await download.path())!);
    expect(downloaded.toString('utf8')).toBe(mdOriginal.toString('utf8'));

    // Export Markdown + JSON from the "more" menu.
    await page.getByTestId('doc-more-menu').click();
    const [mdExport] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: '导出 Markdown' }).click()]);
    expect(mdExport.suggestedFilename()).toMatch(/\.md$/i);
    const mdExportText = readFileSync((await mdExport.path())!, 'utf8');
    expect(mdExportText).toContain(mdEntry.token);

    await page.getByTestId('doc-more-menu').click();
    const [jsonExport] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: '导出 JSON' }).click()]);
    expect(jsonExport.suggestedFilename()).toMatch(/\.json$/i);
    const jsonExportText = readFileSync((await jsonExport.path())!, 'utf8');
    const exported = JSON.parse(jsonExportText) as Record<string, unknown>;
    expect(JSON.stringify(exported)).toContain(mdEntry.token);

    // Rename: title only; original filename/file remain unchanged.
    const newTitle = '投资笔记：ETF 资产配置（E2E）';
    await page.getByTestId('doc-more-menu').click();
    await page.getByRole('menuitem', { name: '重命名' }).click();
    const renameInput = page.getByTestId('rename-doc-input');
    await expect(renameInput).toBeVisible();
    await renameInput.fill(newTitle);
    await page.getByTestId('rename-doc-submit').click();
    await expect(detail.getByRole('heading', { name: newTitle })).toBeVisible({ timeout: 15_000 });

    const renamed = await api.waitForDocument(md.id, (d) => d.title === newTitle, { timeoutMs: 20_000, label: 'rename' });
    expect(renamed.originalFilename).toBe('investment-notes.md');
    expect(renamed.sha256).toBe(md.sha256);
    const afterRenameFile = await api.get(`/api/documents/${md.id}/file`);
    expect(afterRenameFile.status).toBe(200);

    // Jobs tab lists the ingest job that was executed by the in-process worker.
    await detail.getByRole('tab', { name: '任务' }).click();
    await expect(detail.getByText('处理任务')).toBeVisible();
    await expect(detail.getByText('解析入库').first()).toBeVisible();
    await expect(detail.getByText('已完成').first()).toBeVisible();

    // PDF preview: iframe points at the authenticated original, chunks listed.
    const pdf = await api.documentByFilename('quarterly-report.pdf');
    await openDocument(page, pdf.id);
    const pdfDetail = page.getByTestId('doc-detail');
    await pdfDetail.getByRole('tab', { name: '预览' }).click();
    await expect(pdfDetail.getByText('PDF 原件预览')).toBeVisible();
    const frame = pdfDetail.locator('iframe.kf-preview-frame');
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute('src', new RegExp(`/api/documents/${pdf.id}/file#page=1`));
    await expect(page.getByTestId('doc-preview').locator('.kf-chunk-content').first()).toBeVisible();
    await expect(pdfDetail.getByText('第 1 页')).toBeVisible();

    // Image preview: authenticated <img> for the PNG fixture (OCR status is
    // independent of preview availability).
    const png = await api.documentByFilename('whiteboard.png');
    await openDocument(page, png.id);
    const pngDetail = page.getByTestId('doc-detail');
    await pngDetail.getByRole('tab', { name: '预览' }).click();
    const img = pngDetail.getByAltText(`${png.title} 的图片预览`);
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute('src', new RegExp(`/api/documents/${png.id}/file`));
    await expect(pngDetail.getByText('图片原件预览')).toBeVisible();
  });

  test('上传新版本：旧版本保留，当前原件与解析内容更新（immutable original）', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const original = await api.documentByFilename('investment-notes.md');
    expect(original.versions.length).toBe(1);

    const versionDir = resolve(tmpDir, 'versions');
    mkdirSync(versionDir, { recursive: true });
    // Keep the same basename: the backend updates documents.original_filename to
    // the current version's filename, and later specs locate the document by
    // this filename.
    const version2Path = resolve(versionDir, 'investment-notes.md');
    const version2Content = `# 投资笔记：ETF 资产配置（第二版）

唯一标记：KnowFlowE2EVersionTwo。检索标记：KnowFlowE2EAlpha。

## 核心资产配置（第二版）

第二版调整：股票 ETF 55%，债券 ETF 45%；再平衡阈值仍为 5 个百分点。旧版内容保留在历史版本中。
`;
    writeFileSync(version2Path, version2Content);

    await openDocument(page, original.id);
    const detail = page.getByTestId('doc-detail');
    await detail.getByRole('tab', { name: /版本/ }).click();
    await expect(detail.getByText('版本历史')).toBeVisible();

    await page.getByTestId('version-input').setInputFiles(version2Path);
    await page.getByTestId('upload-version').click();

    // New version + reprocessing.
    const updated = await api.waitForDocument(
      original.id,
      (d) => d.versions.length === 2 && ['ready', 'partial', 'failed'].includes(d.processingStatus) && d.processingStatus === 'ready',
      { timeoutMs: 120_000, label: 'second version processed' },
    );
    expect(updated.versions.filter((v) => v.isCurrent)).toHaveLength(1);
    expect(updated.versions.some((v) => v.versionNo === 1)).toBe(true);
    expect(updated.versions.some((v) => v.versionNo === 2 && v.isCurrent)).toBe(true);

    // Current original is the new content; old bytes remain in version 1.
    const file = await api.get<string>(`/api/documents/${original.id}/file`);
    expect(file.status).toBe(200);
    expect(file.text).toContain('KnowFlowE2EVersionTwo');

    // New chunks are indexed; old-only phrase from version 1 may still exist in
    // the retained version's chunks, but the new marker must be searchable.
    const search = await api.getOk<{ results: { documentId: string }[] }>(
      '/api/search?q=KnowFlowE2EVersionTwo&mode=keyword',
    );
    expect(search.results.some((r) => r.documentId === original.id)).toBe(true);

    // Refresh the versions tab: both versions are listed, old one is history.
    await page.reload();
    const reloaded = page.getByTestId('doc-detail');
    await expect(reloaded).toBeVisible();
    await reloaded.getByRole('tab', { name: /版本/ }).click();
    await expect(reloaded.locator('.kf-version-item')).toHaveCount(2);
    await expect(reloaded.getByText('当前版本').first()).toBeVisible();
    await expect(reloaded.getByText('历史版本').first()).toBeVisible();
    await expect(reloaded.getByText(original.originalFilename).first()).toBeVisible();
  });

  test('回收站：二次确认后软删除 → 恢复 → 再次删除 → 输入标题确认彻底删除', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const entry = fixtureByKey('markdownExt');
    const doc = await api.documentByFilename('reading-notes.markdown');

    // ---- Soft delete: cancel first, then confirm -------------------------
    await openDocument(page, doc.id);
    const detail = page.getByTestId('doc-detail');
    await page.getByTestId('doc-more-menu').click();
    await page.getByRole('menuitem', { name: '移入回收站…' }).click();
    const confirm = page.getByRole('dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText('移入回收站').first()).toBeVisible();
    await confirm.getByRole('button', { name: '取消' }).click();
    await expect(confirm).toBeHidden();
    // Cancelled: still active.
    expect((await api.document(doc.id)).processingStatus).toBe('ready');

    await page.getByTestId('doc-more-menu').click();
    await page.getByRole('menuitem', { name: '移入回收站…' }).click();
    await page.getByRole('dialog').getByTestId('confirm-submit').click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // Trashed: hidden from the default list and from keyword search.
    await expect
      .poll(async () => (await api.listDocuments({ pageSize: 100 })).items.some((d) => d.id === doc.id), { timeout: 15_000 })
      .toBe(false);
    const trashed = await api.listDocuments({ pageSize: 100, trash: 1 });
    expect(trashed.items.some((d) => d.id === doc.id)).toBe(true);
    const searchTrashed = await api.getOk<{ results: { documentId: string }[] }>(
      `/api/search?q=${encodeURIComponent(entry.token)}&mode=keyword`,
    );
    expect(searchTrashed.results.some((r) => r.documentId === doc.id)).toBe(false);

    // ---- Restore from the trash view -------------------------------------
    await page.goto('/library?trash=1');
    await expect(page.getByRole('heading', { name: '回收站' })).toBeVisible();
    await expect(page.getByTestId('doc-row').filter({ hasText: doc.title })).toBeVisible();
    await page.getByTestId('doc-row').filter({ hasText: doc.title }).getByRole('button', { name: doc.title, exact: true }).click();
    const trashDetail = page.getByTestId('doc-detail');
    await expect(trashDetail).toBeVisible();
    await page.getByTestId('doc-more-menu').click();
    await page.getByRole('menuitem', { name: '恢复到资料库' }).click();

    await expect
      .poll(async () => (await api.listDocuments({ pageSize: 100 })).items.some((d) => d.id === doc.id), { timeout: 15_000 })
      .toBe(true);
    const searchRestored = await api.getOk<{ results: { documentId: string }[] }>(
      `/api/search?q=${encodeURIComponent(entry.token)}&mode=keyword`,
    );
    expect(searchRestored.results.some((r) => r.documentId === doc.id)).toBe(true);

    // ---- Soft delete again, then permanent delete via trash ---------------
    await openDocument(page, doc.id);
    await page.getByTestId('doc-more-menu').click();
    await page.getByRole('menuitem', { name: '移入回收站…' }).click();
    await page.getByRole('dialog').getByTestId('confirm-submit').click();
    await expect
      .poll(async () => (await api.listDocuments({ pageSize: 100, trash: 1 })).items.some((d) => d.id === doc.id), { timeout: 15_000 })
      .toBe(true);

    await page.goto('/library?trash=1');
    await expect(page.getByTestId('doc-row').filter({ hasText: doc.title })).toBeVisible();
    await page.getByTestId('doc-row').filter({ hasText: doc.title }).getByRole('button', { name: doc.title, exact: true }).click();
    await expect(page.getByTestId('doc-detail')).toBeVisible();
    await page.getByTestId('doc-more-menu').click();
    await page.getByRole('menuitem', { name: '彻底删除…' }).click();

    const deleteModal = page.getByRole('dialog');
    await expect(deleteModal).toBeVisible();
    await expect(deleteModal.getByText('彻底删除资料')).toBeVisible();
    const submit = deleteModal.getByTestId('confirm-submit');
    await expect(submit).toBeDisabled();

    // Wrong confirmation text → error + still disabled.
    const confirmInput = deleteModal.getByTestId('confirm-input');
    await confirmInput.fill('wrong-title');
    await expect(deleteModal.getByText('输入内容不匹配')).toBeVisible();
    await expect(submit).toBeDisabled();

    // Exact title enables the destructive action.
    await confirmInput.fill(doc.title);
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(deleteModal).toBeHidden({ timeout: 20_000 });

    // Permanently gone: detail 404, original 404, absent from trash & search.
    const notFound = await api.expectFailure('GET', `/api/documents/${doc.id}`, 404);
    expect(notFound.code).toBe('NOT_FOUND');
    const fileGone = await api.expectFailure('GET', `/api/documents/${doc.id}/file`, 404);
    expect(fileGone.status).toBe(404);
    await expect
      .poll(async () => (await api.listDocuments({ pageSize: 100, trash: 1 })).items.some((d) => d.id === doc.id), { timeout: 15_000 })
      .toBe(false);
    const searchGone = await api.getOk<{ results: { documentId: string }[] }>(
      `/api/search?q=${encodeURIComponent(entry.token)}&mode=keyword`,
    );
    expect(searchGone.results.some((r) => r.documentId === doc.id)).toBe(false);

    // The trash view no longer shows the document.
    await page.goto('/library?trash=1');
    await expect(page.getByTestId('doc-row').filter({ hasText: doc.title })).toHaveCount(0);
  });
});
