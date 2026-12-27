import { cleanText, detectLanguage } from './text.ts';
import type {
  Locator,
  ParsedDocument,
  ParsedDocumentMetadata,
  TextBlock,
  TextBlockType,
} from './types.ts';
import { FORMAT_MIME_TYPES, type DocumentFormat } from './types.ts';

export type BlockInput = {
  type: TextBlockType;
  text: string;
  locator: Locator;
  heading?: string;
  headingLevel?: number;
};

export type BuildDocumentArgs = {
  format: DocumentFormat;
  mimeType?: string;
  parser: string;
  blocks: BlockInput[];
  status?: 'complete' | 'partial';
  title?: string;
  pageCount?: number | null;
  slideCount?: number | null;
  sheetNames?: string[];
  warnings?: string[];
  metadata?: ParsedDocumentMetadata;
};

/** Remove undefined keys and clean text values so Locators stay valid JSON. */
export function compactLocator(locator: Locator): Locator {
  const result: Locator = {};
  if (locator.page !== undefined) result.page = locator.page;
  if (locator.slide !== undefined) result.slide = locator.slide;
  if (locator.sheet !== undefined && locator.sheet !== '') result.sheet = locator.sheet;
  if (locator.rowStart !== undefined) result.rowStart = locator.rowStart;
  if (locator.rowEnd !== undefined) result.rowEnd = locator.rowEnd;
  if (locator.lineStart !== undefined) result.lineStart = locator.lineStart;
  if (locator.lineEnd !== undefined) result.lineEnd = locator.lineEnd;
  if (locator.paragraph !== undefined) result.paragraph = locator.paragraph;
  if (locator.heading !== undefined && locator.heading !== '') result.heading = locator.heading;
  return result;
}

function dedupeWarnings(warnings: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const warning of warnings) {
    const text = warning.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

/**
 * Finalize parser output: trim/clean blocks, drop empty ones, assign indices,
 * derive the normalized `text`, language heuristic and honest status/warnings.
 */
export function buildParsedDocument(args: BuildDocumentArgs): ParsedDocument {
  const blocks: TextBlock[] = [];
  for (const raw of args.blocks) {
    const text = cleanText(raw.text);
    if (!text) continue;
    const block: TextBlock = {
      index: blocks.length,
      type: raw.type,
      text,
      locator: compactLocator(raw.locator),
    };
    const heading = raw.heading?.trim();
    if (heading) {
      block.heading = heading;
      if (block.locator.heading === undefined) block.locator.heading = heading;
    }
    if (raw.headingLevel !== undefined && raw.type === 'heading') {
      block.headingLevel = raw.headingLevel;
    }
    blocks.push(block);
  }

  const warnings = dedupeWarnings(args.warnings ?? []);
  let status: 'complete' | 'partial' = args.status ?? 'complete';
  if (blocks.length === 0) {
    status = 'partial';
    if (warnings.length === 0) {
      warnings.push('未从文件中提取到文本内容（可能是空文档、扫描件或纯图片）');
    }
  } else if (status === 'partial' && warnings.length === 0) {
    warnings.push('部分内容可能未成功解析，请检查原文');
  }

  const text = blocks.map((block) => block.text).join('\n\n');
  const title = args.title?.trim() || undefined;

  return {
    format: args.format,
    mimeType: args.mimeType ?? FORMAT_MIME_TYPES[args.format],
    parser: args.parser,
    status,
    ...(title ? { title } : {}),
    language: detectLanguage(text),
    blocks,
    text,
    pageCount: args.pageCount ?? null,
    slideCount: args.slideCount ?? null,
    sheetNames: args.sheetNames ?? [],
    warnings,
    metadata: args.metadata ?? {},
    stats: {
      blockCount: blocks.length,
      charCount: text.length,
    },
  };
}

/** Merge adjacent locators for line/row-based formats (used outside by tests/consumers). */
export function mergeLocators(a: Locator, b: Locator): Locator {
  const out: Locator = { ...a };
  if (a.lineStart !== undefined && b.lineEnd !== undefined) {
    out.lineStart = Math.min(a.lineStart, b.lineStart ?? a.lineStart);
    out.lineEnd = Math.max(a.lineEnd ?? a.lineStart, b.lineEnd);
  }
  if (a.rowStart !== undefined && b.rowEnd !== undefined) {
    out.rowStart = Math.min(a.rowStart, b.rowStart ?? a.rowStart);
    out.rowEnd = Math.max(a.rowEnd ?? a.rowStart, b.rowEnd);
  }
  if (a.heading !== undefined) out.heading = a.heading;
  else if (b.heading !== undefined) out.heading = b.heading;
  return out;
}
