import JSZip from 'jszip';
import type { DocumentFormat } from './types.ts';

const EXTENSION_MAP: Record<string, DocumentFormat> = {
  pdf: 'pdf',
  docx: 'docx',
  xlsx: 'xlsx',
  pptx: 'pptx',
  txt: 'txt',
  text: 'txt',
  md: 'md',
  markdown: 'md',
  csv: 'csv',
  png: 'png',
  jpg: 'jpg',
  jpeg: 'jpg',
};

const MIME_MAP: Record<string, DocumentFormat> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/x-markdown': 'md',
  'text/csv': 'csv',
  'application/csv': 'csv',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
};

export function normalizeExtension(ext: string): string {
  return ext.trim().replace(/^\.+/, '').toLowerCase();
}

export function formatFromExtension(extension: string): DocumentFormat | null {
  return EXTENSION_MAP[normalizeExtension(extension)] ?? null;
}

export function formatFromFilename(filename: string): DocumentFormat | null {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  return formatFromExtension(base.slice(dot + 1));
}

export function formatFromMimeType(mimeType: string | undefined | null): DocumentFormat | null {
  if (!mimeType) return null;
  const base = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  return MIME_MAP[base] ?? null;
}

export type MagicKind = 'pdf' | 'png' | 'jpg' | 'zip' | 'ole' | null;

/** Detect container magic bytes without trusting the file extension. */
export function sniffMagic(buffer: Uint8Array): MagicKind {
  const startsWith = (bytes: number[]): boolean =>
    buffer.length >= bytes.length && bytes.every((byte, index) => buffer[index] === byte);
  if (startsWith([0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf'; // %PDF-
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith([0xff, 0xd8, 0xff])) return 'jpg';
  if (
    startsWith([0x50, 0x4b, 0x03, 0x04]) ||
    startsWith([0x50, 0x4b, 0x05, 0x06]) ||
    startsWith([0x50, 0x4b, 0x07, 0x08])
  ) {
    return 'zip';
  }
  // OLE2 compound file: legacy .doc/.xls/.ppt or password-protected OOXML.
  if (
    startsWith([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  ) {
    return 'ole';
  }
  return null;
}

/** True when the bytes are an OLE2 container (encrypted OOXML or legacy Office). */
export function looksLikeOleContainer(buffer: Uint8Array): boolean {
  return sniffMagic(buffer) === 'ole';
}

export type DetectFormatInput = {
  extension?: string;
  filename?: string;
  mimeType?: string;
  buffer?: Uint8Array;
};

/**
 * Resolve the document format from the declared extension/filename, MIME type,
 * and finally container magic (ZIP entries are inspected when needed). Returns
 * null when the format is unsupported or cannot be determined.
 */
export async function detectFormat(input: DetectFormatInput): Promise<DocumentFormat | null> {
  const fromExt = input.extension
    ? formatFromExtension(input.extension)
    : input.filename
      ? formatFromFilename(input.filename)
      : null;
  if (fromExt) return fromExt;

  const fromMime = formatFromMimeType(input.mimeType);
  if (fromMime) return fromMime;

  const buffer = input.buffer;
  if (!buffer || buffer.length === 0) return null;
  const magic = sniffMagic(buffer);
  if (magic === 'pdf') return 'pdf';
  if (magic === 'png') return 'png';
  if (magic === 'jpg') return 'jpg';
  if (magic === 'zip') {
    try {
      const zip = await JSZip.loadAsync(buffer);
      if (zip.file('word/document.xml')) return 'docx';
      if (zip.file('xl/workbook.xml')) return 'xlsx';
      if (zip.file('ppt/presentation.xml')) return 'pptx';
    } catch {
      return null;
    }
  }
  return null;
}

/** Canonical file extension (for filenames/Content-Type purposes). */
export function formatToExtension(format: DocumentFormat): string {
  return format;
}

/**
 * Check whether a ZIP-based buffer is actually a valid package of the expected
 * kind. Used to turn "valid ZIP but wrong content" into an honest parse error.
 */
export async function inspectOfficeZip(buffer: Uint8Array): Promise<{
  ok: boolean;
  entries: Set<string>;
  error?: string;
}> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    return { ok: true, entries: new Set(Object.keys(zip.files)) };
  } catch (error) {
    return {
      ok: false,
      entries: new Set(),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
