import { buildParsedDocument, type BlockInput } from '../build.ts';
import { recognizeImage, resolveOcrCacheDir } from '../ocr.ts';
import { sniffMagic } from '../detect.ts';
import type { OcrOptions, ParsedDocument } from '../types.ts';
import { DocumentParseError } from '../types.ts';
import { cleanText } from '../text.ts';

/**
 * Tesseract's Chinese model often inserts a space between each Han character
 * ("知 识 库"). Remove spaces that sit purely between CJK ideographs so the
 * extracted text is readable and searchable; spaces around Latin words/digits
 * are preserved.
 */
export function normalizeOcrText(text: string): string {
  return cleanText(text).replace(
    /(?<=[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF])[ \t]+(?=[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF])/g,
    '',
  );
}

function splitOcrParagraphs(text: string): string[] {
  const cleaned = normalizeOcrText(text);
  if (!cleaned) return [];
  return cleaned
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * PNG/JPG: local OCR via Tesseract.js (chi_sim + eng by default).
 *
 * Honest outcomes:
 * - OCR succeeds → text blocks with a `{ page: 1 }` locator (single image page).
 * - Language data missing and undownloadable → partial result, zero blocks,
 *   warning + metadata.ocr.status='unavailable' (never fake success).
 * - Some languages missing → OCR with the available ones, partial + warning.
 * - OCR runs but finds no text → partial + warning.
 * - Corrupt/non-image data → DocumentParseError('CORRUPT_FILE').
 */
export async function parseImage(
  buffer: Uint8Array,
  format: 'png' | 'jpg',
  options: OcrOptions = {},
): Promise<ParsedDocument> {
  const magic = sniffMagic(buffer);
  const expected = format === 'png' ? 'png' : 'jpg';
  if (magic !== expected) {
    throw new DocumentParseError(
      'CORRUPT_FILE',
      `图片内容与扩展名不符或已损坏：期望有效的 ${format === 'png' ? 'PNG' : 'JPEG'} 数据。`,
      { format },
    );
  }

  const requestedLanguages =
    options.languages && options.languages.length > 0 ? options.languages : ['chi_sim', 'eng'];
  const cacheDir = resolveOcrCacheDir(options.cacheDir);

  if (options.enabled === false) {
    return buildParsedDocument({
      format,
      parser: 'tesseract.js',
      blocks: [],
      status: 'partial',
      warnings: ['该图片未执行 OCR（ocr.enabled=false），因此没有提取到文本内容。'],
      metadata: {
        ocr: { status: 'skipped', languages: [] },
      },
    });
  }

  const recognition = await recognizeImage(buffer, { ...options, cacheDir });
  const warnings: string[] = [];

  if (!recognition.ok) {
    const state = recognition.reason === 'unavailable' ? 'unavailable' : 'failed';
    warnings.push(
      recognition.reason === 'unavailable'
        ? `OCR 不可用：${recognition.error}。图片已保存，但未提取到文本；请准备 Tesseract 语言数据（chi_sim、eng）后重新处理。`
        : `OCR 识别失败：${recognition.error}。图片已保存，但未提取到文本；可稍后重试。`,
    );
    return buildParsedDocument({
      format,
      parser: 'tesseract.js',
      blocks: [],
      status: 'partial',
      warnings,
      metadata: {
        ocr: {
          status: state,
          languages: recognition.languages,
          missingLanguages: recognition.missing.map((item) => item.language),
          error: recognition.error,
        },
      },
    });
  }

  const missingLanguages = recognition.missing.map((item) => item.language);
  let ocrStatus: 'ok' | 'partial' = 'ok';
  if (missingLanguages.length > 0) {
    ocrStatus = 'partial';
    warnings.push(
      `缺少 OCR 语言数据：${missingLanguages.join('、')}；已使用 ${recognition.languages.join('、')} 识别，结果可能不完整。`,
    );
  }

  const paragraphs = splitOcrParagraphs(recognition.text);
  const blocks: BlockInput[] = paragraphs.map((text) => ({
    type: 'paragraph',
    text,
    locator: { page: 1 },
  }));

  if (blocks.length === 0) {
    warnings.push('OCR 已执行但未识别到文字（图片可能为空白、分辨率过低或文字过于模糊）。');
  }

  return buildParsedDocument({
    format,
    parser: 'tesseract.js',
    blocks,
    status: ocrStatus === 'partial' ? 'partial' : 'complete',
    warnings,
    metadata: {
      ocr: {
        status: ocrStatus,
        languages: recognition.languages,
        ...(missingLanguages.length > 0 ? { missingLanguages } : {}),
        confidence: Math.round(recognition.confidence * 100) / 100,
      },
    },
  });
}
