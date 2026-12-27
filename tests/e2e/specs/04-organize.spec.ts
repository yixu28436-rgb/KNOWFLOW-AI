import { test, expect } from '../helpers/test';
import { e2e } from '../helpers/env';
import { KnowFlowApi } from '../helpers/api';

/**
 * Folders and taxonomy through the real UI:
 *  - create folder + child folder (tree), delete empty child folder
 *  - move a document into a folder (detail "移动到文件夹")
 *  - folder with documents cannot be deleted (server 409 surfaced in dialog)
 *  - assign an existing collection + create/assign a new tag in the 归类 tab,
 *    saved as user-confirmed relations, persisted across reload.
 */
test.describe.configure({ mode: 'serial' });

test.describe('文件夹与知识分类', () => {
  test('新建文件夹/子文件夹 → 移入资料 → 空子文件夹可删除 → 含资料文件夹被拒绝删除', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const doc = await api.documentByFilename('investment-notes.md');

    await page.goto('/library');
    const tree = page.getByTestId('folder-tree');
    await expect(tree).toBeVisible();

    // 1. Root folder.
    await tree.getByTestId('new-folder-button').click();
    const prompt = page.getByTestId('folder-prompt-input');
    await expect(prompt).toBeVisible();
    await prompt.fill(e2e.folderName);
    await page.getByTestId('folder-prompt-submit').click();
    const parent = await (async () => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const found = (await api.folders()).find((f) => f.name === e2e.folderName);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error(`folder ${e2e.folderName} was not created`);
    })();
    await expect(tree.getByText(e2e.folderName).first()).toBeVisible();
    expect(parent.parentId).toBeNull();

    // 2. Child folder via the folder action menu.
    await tree.getByRole('button', { name: `文件夹「${e2e.folderName}」操作` }).click();
    await page.getByRole('menuitem', { name: '新建子文件夹' }).click();
    await expect(prompt).toBeVisible();
    await prompt.fill(e2e.childFolderName);
    await page.getByTestId('folder-prompt-submit').click();
    const child = await (async () => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        const found = (await api.folders()).find((f) => f.name === e2e.childFolderName);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error(`child folder ${e2e.childFolderName} was not created`);
    })();
    expect(child.parentId).toBe(parent.id);
    await expect(tree.getByText(e2e.childFolderName).first()).toBeVisible();

    // 3. Delete the empty child folder through the UI confirmation.
    await tree.getByRole('button', { name: `文件夹「${e2e.childFolderName}」操作` }).click();
    await page.getByRole('menuitem', { name: '删除文件夹' }).click();
    const confirm = page.getByRole('dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText('删除文件夹').first()).toBeVisible();
    await confirm.getByTestId('confirm-submit').click();
    await expect(confirm).toBeHidden();
    await expect
      .poll(async () => (await api.folders()).some((f) => f.id === child.id), { timeout: 15_000 })
      .toBe(false);
    await expect(tree.getByText(e2e.childFolderName)).toHaveCount(0);

    // 4. Move a document into the parent folder from its detail panel.
    await page.goto(`/documents/${doc.id}`);
    const detail = page.getByTestId('doc-detail');
    await expect(detail).toBeVisible();
    await page.getByTestId('doc-more-menu').click();
    await page.getByRole('menuitem', { name: '移动到文件夹' }).click();
    await page.getByRole('combobox', { name: '目标文件夹' }).click();
    await page.getByRole('option', { name: e2e.folderName, exact: true }).click();
    await page.getByTestId('move-doc-submit').click();
    await expect(detail.getByRole('link', { name: e2e.folderName })).toBeVisible({ timeout: 15_000 });

    const moved = await api.waitForDocument(doc.id, (d) => d.folderId === parent.id, {
      timeoutMs: 20_000,
      label: 'document moved into folder',
    });
    expect(moved.folderName).toBe(e2e.folderName);

    // 5. Folder view lists the moved document.
    await page.goto('/library');
    await tree.getByRole('button', { name: new RegExp(`^${e2e.folderName}`) }).click();
    await expect(page).toHaveURL(new RegExp(`folderId=${parent.id}`));
    await expect(page.getByTestId('doc-row').filter({ hasText: '投资笔记' })).toBeVisible();

    // 6. Deleting a folder that still contains a document is rejected by the
    //    server (409) and the error is shown inside the confirmation dialog.
    await tree.getByRole('button', { name: `文件夹「${e2e.folderName}」操作` }).click();
    await page.getByRole('menuitem', { name: '删除文件夹' }).click();
    const rejectDialog = page.getByRole('dialog');
    await expect(rejectDialog).toBeVisible();
    await rejectDialog.getByTestId('confirm-submit').click();
    await expect(rejectDialog.getByRole('alert')).toBeVisible();
    await expect(rejectDialog.getByRole('alert')).toContainText(/仍有文档|请先移动|无法删除/);
    await rejectDialog.getByRole('button', { name: '取消' }).click();
    expect((await api.folders()).some((f) => f.id === parent.id)).toBe(true);

    // API-level check of the same rule (and that it is a 409 conflict).
    const conflict = await api.expectFailure('DELETE', `/api/folders/${parent.id}`, 409);
    expect(conflict.code).toBe('CONFLICT');
  });

  test('归类：选择预置分类 + 新建标签，保存为用户确认关系并在刷新后保留', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const doc = await api.documentByFilename('meeting-notes.txt');
    expect(doc.collections).toHaveLength(0);
    expect(doc.tags).toHaveLength(0);

    await page.goto(`/documents/${doc.id}`);
    const detail = page.getByTestId('doc-detail');
    await expect(detail).toBeVisible();
    await detail.getByRole('tab', { name: '归类' }).click();

    const taxonomy = detail.locator('.kf-taxonomy');
    await expect(taxonomy.getByText('知识分类')).toBeVisible();

    // Choose the preset collection "人工智能" (child of 人工智能与技术).
    await detail.getByLabel('选择分类').click();
    await page.getByRole('option', { name: /人工智能$/ }).click();
    await page.keyboard.press('Escape');

    // Create + select a new tag from the taxonomy tab.
    await detail.getByRole('button', { name: '新建标签并选中' }).click();
    const tagPrompt = page.getByTestId('new-tag-input');
    await expect(tagPrompt).toBeVisible();
    await tagPrompt.fill(e2e.tagName);
    await page.getByTestId('new-tag-submit').click();
    await expect(tagPrompt).toBeHidden();

    await expect(taxonomy.getByText('有未保存的修改')).toBeVisible();
    await page.getByTestId('save-taxonomy').click();
    await expect(taxonomy.getByText('当前归类已保存')).toBeVisible({ timeout: 15_000 });

    // Server state: user-confirmed relations, never AI/unconfirmed.
    const saved = await api.waitForDocument(
      doc.id,
      (d) => d.collections.some((c) => c.name === e2e.collectionName) && d.tags.some((t) => t.name === e2e.tagName),
      { timeoutMs: 20_000, label: 'taxonomy saved' },
    );
    for (const ref of saved.collections) {
      expect(ref.origin).toBe('user');
      expect(ref.confirmed).toBe(true);
    }
    for (const ref of saved.tags) {
      expect(ref.origin).toBe('user');
      expect(ref.confirmed).toBe(true);
    }
    const collectionRef = saved.collections.find((c) => c.name === e2e.collectionName)!;
    expect(collectionRef.origin).toBe('user');
    expect(collectionRef.confirmed).toBe(true);
    const tagRef = saved.tags.find((t) => t.name === e2e.tagName)!;

    // Tag exists exactly once (normalized, case-insensitive) and counts the doc.
    const tags = await api.tags();
    const created = tags.filter((t) => t.name.toLowerCase() === e2e.tagName.toLowerCase());
    expect(created).toHaveLength(1);
    expect(created[0]!.documentCount).toBeGreaterThanOrEqual(1);
    const collections = await api.collections();
    expect(collections.find((c) => c.id === collectionRef.id)?.documentCount).toBeGreaterThanOrEqual(1);
    expect(collections).toHaveLength(27);

    // Persisted across reload; pills show the selected values.
    await page.reload();
    const reloaded = page.getByTestId('doc-detail');
    await expect(reloaded).toBeVisible();
    await reloaded.getByRole('tab', { name: '归类' }).click();
    await expect(reloaded.locator('.kf-taxonomy').getByText(e2e.tagName).first()).toBeVisible();
    await expect(reloaded.locator('.kf-taxonomy').getByText(e2e.collectionName, { exact: true }).first()).toBeVisible();
    await expect(reloaded.getByText('当前归类已保存')).toBeVisible();

    // Duplicate tag name (different case/whitespace) is rejected by the API.
    const dupTag = await api.expectFailure('POST', '/api/tags', 409, {
      data: { name: `  ${e2e.tagName.toUpperCase()}  ` },
    });
    expect(dupTag.code).toMatch(/CONFLICT|DUPLICATE/);
    expect(tagRef.id).toBeTruthy();
  });
});
