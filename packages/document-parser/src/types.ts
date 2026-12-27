/**
 * Public types for @knowflow/document-parser.
 *
 * Locator matches the API contract (docs/api-contract.md):
 * `{ page?, slide?, sheet?, rowStart?, rowEnd?, lineStart?, lineEnd?, paragraph?, heading? }`.
 * All line/row/page/slide/paragraph numbers are 1-based; heading is the nearest
 * heading path (e.g. "第一章 > 第二节").
 */

export const DOCUMENT_FORMATS = [
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'txt',
  'md',
  'csv',
  'png',
  'jpg',
] as const;

export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];

/** Canonical MIME type for each supported format. */
export const FORMAT_MIME_TYPES: Record<DocumentFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  png: 'image/png',
  jpg: 'image/jpeg',
};

export type Locator = {
  page?: number;
  slide?: number;
  sheet?: string;
  rowStart?: number;
  rowEnd?: number;
  lineStart?: number;
  lineEnd?: number;
  paragraph?: number;
  heading?: string;
};

export type TextBlockType =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'table'
  | 'code'
  | 'quote'
  | 'text';

export type TextBlock = {
  /** 0-based position in ParsedDocument.blocks. */
  index: number;
  type: TextBlockType;
  text: string;
  locator: Locator;
  /** Nearest heading path (including the heading itself for heading blocks). */
  heading?: string;
  /** 1..6 for heading blocks. */
  headingLevel?: number;
};

export type LanguageCode = 'zh' | 'en' | 'mixed';

export type OcrStatus = 'ok' | 'unavailable' | 'failed' | 'skipped' | 'partial';

export type OcrMetadata = {
  status: OcrStatus;
  languages: string[];
  missingLanguages?: string[];
  confidence?: number;
  error?: string;
};

export type ParsedDocument = {
  format: DocumentFormat;
  mimeType: string;
  /** Which implementation produced this result, e.g. "unpdf", "ooxml-docx", "tesseract.js". */
  parser: string;
  /**
   * "complete": all content extracted.
   * "partial": the file is valid and was accepted, but some or all text could not
   * be extracted (scanned PDF, OCR language data unavailable, one damaged page...).
   * Consumers should surface `warnings`; a partial document with zero blocks means
   * "no usable text", never fake success.
   */
  status: 'complete' | 'partial';
  title?: string;
  language: LanguageCode | null;
  blocks: TextBlock[];
  /** Normalized full text: `blocks.map(b => b.text).join('\n\n')`. */
  text: string;
  pageCount: number | null;
  slideCount: number | null;
  sheetNames: string[];
  warnings: string[];
  metadata: ParsedDocumentMetadata;
  stats: {
    blockCount: number;
    charCount: number;
  };
};

export type ParsedDocumentMetadata = {
  encoding?: string;
  ocr?: OcrMetadata;
  [key: string]: unknown;
};

export type OcrOptions = {
  /** Default true for png/jpg. When false the image is accepted with a warning and no text. */
  enabled?: boolean;
  /** Tesseract language codes, default ['chi_sim', 'eng']. */
  languages?: string[];
  /**
   * Directory holding `<lang>.traineddata.gz` source files and the worker's
   * decompressed cache. Missing language files are downloaded on demand.
   * Default: KNOWFLOW_OCR_CACHE_DIR or `<KNOWFLOW_MODEL_DIR|cwd/storage/models>/ocr`.
   */
  cacheDir?: string;
  /** Optional override for the Tesseract `langPath` (directory or URL). */
  langPath?: string;
  /** Timeout for language download + recognition, default 120000 ms. */
  timeoutMs?: number;
  /** Set false to never download missing language data (offline mode). */
  allowDownload?: boolean;
};

export type CsvOptions = {
  /** Field delimiter; auto-detected from the first record when omitted. */
  delimiter?: string;
};

export type ParseOptions = {
  /** File extension without dot (e.g. "pdf", "md", "jpeg"). */
  extension?: string;
  mimeType?: string;
  filename?: string;
  ocr?: OcrOptions;
  csv?: CsvOptions;
};

export type DocumentParseErrorCode =
  | 'UNSUPPORTED_FORMAT'
  | 'EMPTY_FILE'
  | 'CORRUPT_FILE'
  | 'ENCRYPTED_FILE'
  | 'OCR_UNAVAILABLE'
  | 'OCR_FAILED'
  | 'PARSE_FAILED';

/** Typed parse failure with a user-presentable Chinese `message`. */
export class DocumentParseError extends Error {
  readonly code: DocumentParseErrorCode;
  readonly format?: DocumentFormat;
  readonly details?: unknown;

  constructor(
    code: DocumentParseErrorCode,
    message: string,
    options?: { format?: DocumentFormat; details?: unknown; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'DocumentParseError';
    this.code = code;
    this.format = options?.format;
    this.details = options?.details;
  }
}

export function isDocumentParseError(error: unknown): error is DocumentParseError {
  return error instanceof DocumentParseError;
}
