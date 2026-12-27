import { parseCsvText } from './parsers/csv.ts';
import { parseDocx } from './parsers/docx.ts';
import { parseImage } from './parsers/image.ts';
import { parseMarkdown } from './parsers/markdown.ts';
import { parsePdf } from './parsers/pdf.ts';
import { parsePptx } from './parsers/pptx.ts';
import { parseTxt } from './parsers/plain.ts';
import { parseXlsx } from './parsers/xlsx.ts';
import { detectFormat, looksLikeOleContainer, sniffMagic } from './detect.ts';
import { truncate } from './text.ts';
import {
  DOCUMENT_FORMATS,
  DocumentParseError,
  type DocumentFormat,
  type ParseOptions,
  type ParsedDocument,
} from './types.ts';

export * from './types.ts';
export { detectFormat, sniffMagic, looksLikeOleContainer } from './detect.ts';
export {
  formatFromExtension,
  formatFromFilename,
  formatFromMimeType,
  normalizeExtension,
} from './detect.ts';
export {
  DEFAULT_OCR_LANG_BASE_URL,
  DEFAULT_OCR_LANGUAGES,
  ensureOcrLanguages,
  recognizeImage,
  resolveOcrCacheDir,
  type OcrLanguageSetup,
  type OcrRecognition,
} from './ocr.ts';
export { buildParsedDocument, compactLocator, mergeLocators } from './build.ts';
export { normalizeOcrText } from './parsers/image.ts';
export { collapseWhitespace, decodeTextBuffer, detectLanguage, cleanText } from './text.ts';

const OFFICE_FORMATS = new Set<DocumentFormat>(['docx', 'xlsx', 'pptx']);
const TEXT_FORMATS = new Set<DocumentFormat>(['txt', 'md', 'csv']);

function unsupportedMessage(options: ParseOptions): string {
  const declared = options.extension || options.filename || options.mimeType || '未知类型';
  const supported = DOCUMENT_FORMATS.join('、');
  return `不支持的文件类型（${declared}）；当前支持：${supported}。`;
}

/**
 * Parse a supported document from a buffer.
 *
 * - Returns a ParsedDocument with text blocks + locators for supported formats.
 * - Throws DocumentParseError (Chinese message, stable `code`) for unsupported,
 *   empty, corrupt or encrypted files.
 * - Valid but text-less inputs (scanned PDF, image OCR unavailable, empty
 *   document) resolve with `status: 'partial'`, zero or partial blocks and
 *   explicit `warnings` — never a fake success.
 */
export async function parseDocument(
  input: Uint8Array | Buffer,
  options: ParseOptions = {},
): Promise<ParsedDocument> {
  if (!(input instanceof Uint8Array)) {
    throw new TypeError('parseDocument 需要 Buffer 或 Uint8Array 输入');
  }
  if (input.byteLength === 0) {
    throw new DocumentParseError('EMPTY_FILE', '文件为空（0 字节），无法解析。');
  }
  const buffer = input;

  const format = await detectFormat({
    extension: options.extension,
    filename: options.filename,
    mimeType: options.mimeType,
    buffer,
  });
  if (!format) {
    throw new DocumentParseError('UNSUPPORTED_FORMAT', unsupportedMessage(options));
  }

  // Encrypted OOXML files are OLE2 compound files, not ZIP packages.
  if (OFFICE_FORMATS.has(format) && looksLikeOleContainer(buffer)) {
    throw new DocumentParseError(
      'ENCRYPTED_FILE',
      '文件已加密（受密码保护的 Office 文档）或为旧版二进制 Office 格式，无法解析；请上传未加密的 DOCX/XLSX/PPTX 文件。',
      { format },
    );
  }

  // A text-extension file whose content is a binary container is a mismatch.
  if (TEXT_FORMATS.has(format)) {
    const magic = sniffMagic(buffer);
    if (magic !== null) {
      throw new DocumentParseError(
        'CORRUPT_FILE',
        `文件扩展名（${format}）与实际内容（${magic}）不符，无法按文本解析。`,
        { format },
      );
    }
  }

  try {
    switch (format) {
      case 'pdf':
        return await parsePdf(buffer);
      case 'docx':
        return await parseDocx(buffer);
      case 'xlsx':
        return await parseXlsx(buffer);
      case 'pptx':
        return await parsePptx(buffer);
      case 'txt':
        return parseTxt(buffer);
      case 'md':
        return parseMarkdown(buffer);
      case 'csv':
        return parseCsvText(buffer, options.csv);
      case 'png':
        return await parseImage(buffer, 'png', options.ocr);
      case 'jpg':
        return await parseImage(buffer, 'jpg', options.ocr);
      default:
        throw new DocumentParseError('UNSUPPORTED_FORMAT', unsupportedMessage(options));
    }
  } catch (error) {
    if (error instanceof DocumentParseError) throw error;
    throw new DocumentParseError(
      'PARSE_FAILED',
      `解析 ${format} 文件时发生错误：${truncate(error instanceof Error ? error.message : String(error), 160)}`,
      { format, cause: error },
    );
  }
}

/** Convenience alias used by some callers. */
export const parseBuffer = parseDocument;

/** Best-effort format detection without parsing. */
export async function detectDocumentFormat(
  input: Uint8Array,
  options: Pick<ParseOptions, 'extension' | 'filename' | 'mimeType'> = {},
): Promise<DocumentFormat | null> {
  return detectFormat({ ...options, buffer: input });
}
