import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DocumentParseError,
  ensureOcrLanguages,
  normalizeOcrText,
  parseDocument,
} from '../src/index.ts';
import { findCjkFont, makeTextImage } from './fixtures.ts';

/** Cache shared with the running app under the repo's gitignored storage/models. */
const OCR_CACHE_DIR = fileURLToPath(new URL('../../../storage/models/ocr', import.meta.url));
const hasCjkFont = findCjkFont() !== null;

describe('image OCR parsing (Tesseract.js)', () => {
  beforeAll(async () => {
    // Uses the cache when present; otherwise downloads chi_sim + eng (~31 MB gz)
    // from the Tesseract traineddata mirror. Real OCR needs real language data.
    const setup = await ensureOcrLanguages(['chi_sim', 'eng'], { cacheDir: OCR_CACHE_DIR });
    expect(setup.available).toEqual(['chi_sim', 'eng']);
  });

  it('OCRs a PNG into text blocks with a page locator (Chinese + English)', async () => {
    const png = await makeTextImage('png');
    const doc = await parseDocument(png, {
      extension: 'png',
      ocr: { cacheDir: OCR_CACHE_DIR, languages: ['chi_sim', 'eng'] },
    });
    expect(doc.format).toBe('png');
    expect(doc.parser).toBe('tesseract.js');
    expect(doc.status).toBe('complete');
    expect(doc.blocks.length).toBeGreaterThan(0);
    expect(doc.blocks[0]?.locator).toEqual({ page: 1 });
    expect(doc.blocks[0]?.type).toBe('paragraph');

    const compact = doc.text.replace(/\s+/g, '');
    expect(compact).toContain('KnowFlow');
    expect(compact).toContain('OCR');
    if (hasCjkFont) expect(compact).toContain('知识库测试');

    const ocr = doc.metadata.ocr;
    expect(ocr?.status).toBe('ok');
    expect(ocr?.languages).toEqual(['chi_sim', 'eng']);
    expect(ocr?.confidence).toBeGreaterThan(50);
    expect(doc.language).toBe('mixed');
  });

  it('OCRs a JPEG and maps the .jpeg extension alias', async () => {
    const jpg = await makeTextImage('jpg');
    const doc = await parseDocument(jpg, {
      extension: 'jpeg',
      ocr: { cacheDir: OCR_CACHE_DIR },
    });
    expect(doc.format).toBe('jpg');
    expect(doc.mimeType).toBe('image/jpeg');
    expect(doc.status).toBe('complete');
    expect(doc.text.replace(/\s+/g, '')).toContain('KnowFlow');
  });

  it('returns partial + metadata when language data is unavailable (no fake success)', async () => {
    const emptyCache = await mkdtemp(path.join(os.tmpdir(), 'kf-ocr-empty-'));
    try {
      const png = await makeTextImage('png');
      const doc = await parseDocument(png, {
        extension: 'png',
        ocr: { cacheDir: emptyCache, allowDownload: false, timeoutMs: 5_000 },
      });
      expect(doc.status).toBe('partial');
      expect(doc.blocks).toHaveLength(0);
      expect(doc.text).toBe('');
      expect(doc.metadata.ocr?.status).toBe('unavailable');
      expect(doc.metadata.ocr?.languages).toEqual([]);
      expect(doc.warnings.join('')).toContain('OCR 不可用');
      expect(doc.warnings.join('')).toContain('chi_sim');
    } finally {
      await rm(emptyCache, { recursive: true, force: true });
    }
  });

  it('OCRs with the available subset and marks the result partial when one language is missing', async () => {
    const partialCache = await mkdtemp(path.join(os.tmpdir(), 'kf-ocr-eng-'));
    try {
      // Only English data present; chi_sim must be reported missing, not faked.
      const setup = await ensureOcrLanguages(['eng'], { cacheDir: partialCache });
      expect(setup.available).toEqual(['eng']);
      const png = await makeTextImage('jpg');
      const doc = await parseDocument(png, {
        extension: 'jpg',
        ocr: {
          cacheDir: partialCache,
          languages: ['chi_sim', 'eng'],
          allowDownload: false,
          timeoutMs: 60_000,
        },
      });
      expect(doc.status).toBe('partial');
      expect(doc.metadata.ocr?.status).toBe('partial');
      expect(doc.metadata.ocr?.languages).toEqual(['eng']);
      expect(doc.metadata.ocr?.missingLanguages).toEqual(['chi_sim']);
      expect(doc.warnings.join('')).toContain('缺少 OCR 语言数据');
      expect(doc.text.replace(/\s+/g, '')).toContain('KnowFlow');
    } finally {
      await rm(partialCache, { recursive: true, force: true });
    }
  });

  it('skips OCR when ocr.enabled=false', async () => {
    const png = await makeTextImage('png');
    const doc = await parseDocument(png, { extension: 'png', ocr: { enabled: false } });
    expect(doc.status).toBe('partial');
    expect(doc.blocks).toHaveLength(0);
    expect(doc.metadata.ocr?.status).toBe('skipped');
    expect(doc.warnings.join('')).toContain('未执行 OCR');
  });

  it('rejects corrupt image bytes with CORRUPT_FILE', async () => {
    await expect(
      parseDocument(Buffer.from('this is not a png'), { extension: 'png' }),
    ).rejects.toMatchObject({ code: 'CORRUPT_FILE' });
    await expect(
      parseDocument(Buffer.from('this is not a jpeg'), { extension: 'jpg' }),
    ).rejects.toMatchObject({ code: 'CORRUPT_FILE' });
    try {
      await parseDocument(Buffer.from('this is not a png'), { extension: 'png', ocr: { enabled: false } });
    } catch (error) {
      expect(error).toBeInstanceOf(DocumentParseError);
      expect((error as Error).message).toContain('图片');
    }
  });

  it('normalizes spaces Tesseract inserts between Han characters', () => {
    expect(normalizeOcrText('知 识 库 测 试 2026\nKnowFlow OCR Test')).toBe(
      '知识库测试 2026\nKnowFlow OCR Test',
    );
    expect(normalizeOcrText('A B 中 文 C')).toBe('A B 中文 C');
  });
});
