import { test, expect } from '../helpers/test';
import { fixtureByKey, fixturePath, loadManifest } from '../helpers/env';
import { KnowFlowApi, type DocumentDetail } from '../helpers/api';

/**
 * Upload + library listing for all supported formats, using the real upload
 * dialog and synthetic fixtures from tests/e2e/fixtures.
 *
 * Runs before any chat model is configured, so every document must end with
 * aiStatus='not_configured' (no fake AI results). Local embeddings are
 * disabled for the E2E instance, so text formats must finish 'ready' from
 * parsing/chunking alone. Images (OCR) may honestly end partial/failed if OCR
 * language data is unavailable; in that case the error must be visible.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(420_000);

const TEXT_KEYS = ['markdown', 'txt', 'pdf', 'docx', 'xlsx', 'pptx', 'csv', 'markdownExt', 'rag', 'xss'];
const IMAGE_KEYS = ['png', 'jpg'];

async function waitAllTerminal(api: KnowFlowApi, ids: string[], timeoutMs = 300_000): Promise<DocumentDetail[]> {
  const deadline = Date.now() + timeoutMs;
  let last: string[] = [];
  while (Date.now() < deadline) {
    const docs = await Promise.all(ids.map((id) => api.document(id)));
    last = docs.map((d) => `${d.originalFilename}:${d.processingStatus}/${d.aiStatus}${d.processingError ? ` (${d.processingError})` : ''}`);
    if (docs.every((d) => ['ready', 'partial', 'failed'].includes(d.processingStatus))) return docs;
    await new Promise((r) => setTimeout(r, 700));
  }
  throw new Error(`documents did not reach a terminal state:\n${last.join('\n')}`);
}

test.describe('资料上传与列表', () => {
  test('上传 12 份合法夹具：全部格式入库、文本解析就绪、AI 未配置如实显示', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const manifest = loadManifest();
    const validFiles = manifest.valid.map((entry) => fixturePath(entry));

    await page.goto('/library?upload=1');
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('upload-input')).toBeAttached();

    // Pick all 12 synthetic fixtures (md/txt/pdf/docx/xlsx/pptx/csv/png/jpg,
    // .markdown extension, RAG fixture, XSS fixture).
    await modal.getByTestId('upload-input').setInputFiles(validFiles);
    await expect(modal.getByText(`待上传文件（${validFiles.length}）`)).toBeVisible();
    await expect(modal.getByTestId('upload-submit')).toContainText('开始上传（12）');

    await modal.getByTestId('upload-submit').click();
    await expect(modal.getByText('已加入解析队列')).toBeVisible({ timeout: 60_000 });
    await modal.getByTestId('upload-done').click();
    await expect(modal).toBeHidden();

    // Every valid file produced exactly one document with its original filename.
    const docs: DocumentDetail[] = [];
    for (const entry of manifest.valid) {
      const filename = entry.file.split('/').pop()!;
      const matches = await api.documentsByFilename(filename);
      expect(matches, `${filename} should be listed once`).toHaveLength(1);
      docs.push(await api.document(matches[0]!.id));
    }
    expect(new Set(docs.map((d) => d.id)).size).toBe(manifest.valid.length);

    // Wait for the in-process worker to finish parsing/chunking.
    const processed = await waitAllTerminal(
      api,
      docs.map((d) => d.id),
    );
    const byKey = new Map(manifest.valid.map((entry, index) => [entry.key, processed[index]!]));

    for (const key of TEXT_KEYS) {
      const doc = byKey.get(key)!;
      expect(doc.processingStatus, `${doc.originalFilename} processingStatus`).toBe('ready');
      expect(doc.processingError ?? null, `${doc.originalFilename} processingError`).toBeNull();
      expect(doc.chunkCount, `${doc.originalFilename} chunks`).toBeGreaterThan(0);
      expect(doc.aiStatus, `${doc.originalFilename} aiStatus`).toBe('not_configured');
    }
    for (const key of IMAGE_KEYS) {
      const doc = byKey.get(key)!;
      expect(['ready', 'partial', 'failed'], `${doc.originalFilename} terminal status`).toContain(doc.processingStatus);
      expect(doc.aiStatus, `${doc.originalFilename} aiStatus`).toBe('not_configured');
      if (doc.processingStatus !== 'ready') {
        // OCR may be unavailable (language data / engine); the failure must be
        // explicit, never silent.
        expect(doc.processingError ?? '', `${doc.originalFilename} explicit error`).not.toBe('');
      }
      test.info().annotations.push({
        type: 'ocr',
        description: `${doc.originalFilename}: ${doc.processingStatus}${doc.processingError ? ` — ${doc.processingError}` : ''}`,
      });
    }

    // The library UI lists the new documents and the detail panel shows AI as
    // "not configured" (no fake summary / AI results).
    await page.goto('/library');
    await expect(page.getByTestId('doc-row').first()).toBeVisible();
    const expectedCount = manifest.valid.length;
    await expect
      .poll(async () => page.getByTestId('doc-row').count(), { timeout: 15_000 })
      .toBeGreaterThanOrEqual(expectedCount);
    await expect(page.getByTestId('doc-row').filter({ hasText: 'investment-notes' })).toBeVisible();

    const txtDoc = byKey.get('txt')!;
    await page.goto(`/documents/${txtDoc.id}`);
    const detail = page.getByTestId('doc-detail');
    await expect(detail).toBeVisible();
    await expect(detail.getByRole('heading', { name: txtDoc.title })).toBeVisible();
    await expect(detail.getByText('未配置 AI').first()).toBeVisible();
    // The overview states clearly that no model is configured and offers a settings link.
    await expect(detail.getByText(/尚未配置对话模型|未配置对话模型|配置.*模型/).first()).toBeVisible();
  });

  test('重复与非法上传：重复跳过、伪造类型失败、exe 被拦截，服务端同样拒绝（无入库）', async ({ page }) => {
    const api = new KnowFlowApi(page.request);
    const manifest = loadManifest();
    const dupTxt = fixtureByKey('txt');
    const exe = manifest.invalid.find((i) => i.key === 'exe')!;
    const fakePdf = manifest.invalid.find((i) => i.key === 'fakePdf')!;
    const fakePng = manifest.invalid.find((i) => i.key === 'fakePng')!;
    const fakeDocx = manifest.invalid.find((i) => i.key === 'fakeDocx')!;

    const before = await api.listDocuments({ pageSize: 100 });

    await page.goto('/library?upload=1');
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();

    await modal.getByTestId('upload-input').setInputFiles([
      fixturePath(exe),
      fixturePath(dupTxt),
      fixturePath(fakePdf),
      fixturePath(fakePng),
      fixturePath(fakeDocx),
    ]);

    // The .exe is rejected client-side before upload; the four allowed-extension
    // files (one duplicate + three with forged content) remain in the queue.
    await expect(modal.getByText('1 个文件未加入上传')).toBeVisible();
    await expect(modal.getByText('不支持的文件类型').first()).toBeVisible();
    await expect(modal.getByText('待上传文件（4）')).toBeVisible();

    await modal.getByTestId('upload-submit').click();
    await expect(modal.getByText('内容重复，未重复保存')).toBeVisible({ timeout: 60_000 });
    await expect(modal.getByText('上传失败', { exact: true })).toBeVisible();
    // Duplicate + each failed file are listed with a per-file message.
    await expect(modal.getByText(dupTxt.file.split('/').pop()!)).toBeVisible();
    for (const bad of [fakePdf, fakePng, fakeDocx]) {
      await expect(modal.getByText(bad.file.split('/').pop()!).first()).toBeVisible();
    }
    await expect(modal.getByText('已加入解析队列')).toHaveCount(0);

    await modal.getByTestId('upload-done').click();
    await expect(modal).toBeHidden();

    const after = await api.listDocuments({ pageSize: 100 });
    expect(after.total).toBe(before.total);
    expect(await api.documentsByFilename('fake.pdf')).toHaveLength(0);
    expect(await api.documentsByFilename('fake.png')).toHaveLength(0);
    expect(await api.documentsByFilename('fake.docx')).toHaveLength(0);
    expect(await api.documentsByFilename(dupTxt.file.split('/').pop()!)).toHaveLength(1);

    // Server-side enforcement (bypassing the client filter): unsupported
    // extension and forged magic bytes must not create documents.
    // Note: Playwright's APIRequestContext multipart does not support arrays of
    // file payloads (stream.on bug), so each forged file is sent individually;
    // the batch UI upload above already covers multi-file requests.
    const { readFileSync } = await import('node:fs');
    const forged = [
      { name: 'malware.exe', mimeType: 'application/octet-stream', buffer: readFileSync(fixturePath(exe)) },
      { name: 'fake.pdf', mimeType: 'application/pdf', buffer: readFileSync(fixturePath(fakePdf)) },
      { name: 'fake.png', mimeType: 'image/png', buffer: readFileSync(fixturePath(fakePng)) },
      {
        name: 'fake.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: readFileSync(fixturePath(fakeDocx)),
      },
    ];
    const serverFailed: { filename: string; message: string }[] = [];
    for (const file of forged) {
      const serverUpload = await api.upload([file]);
      expect(serverUpload.status, `server upload ${file.name}`).toBe(200);
      const payload = serverUpload.data as {
        uploaded: unknown[];
        duplicates: unknown[];
        failed: { filename: string; message: string }[];
      };
      expect(payload.uploaded, `${file.name} must not be stored`).toHaveLength(0);
      expect(payload.failed, `${file.name} per-file failure`).toHaveLength(1);
      serverFailed.push({ filename: payload.failed[0]!.filename, message: payload.failed[0]!.message });
    }
    expect(serverFailed.map((f) => f.filename).sort()).toEqual(
      ['fake.docx', 'fake.pdf', 'fake.png', 'malware.exe'].sort(),
    );
    for (const failure of serverFailed) {
      expect(failure.message.length, `message for ${failure.filename}`).toBeGreaterThan(0);
    }
    expect((await api.listDocuments({ pageSize: 100 })).total).toBe(after.total);
  });
});
