import type { LanguageCode } from './types.ts';

/** Normalize all newline variants to "\n" and strip a leading BOM. */
export function normalizeNewlines(input: string): string {
  return input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/**
 * Clean extracted text without changing its meaning: normalize newlines, drop
 * control characters (except tab/newline), trim trailing spaces on each line,
 * collapse 3+ consecutive newlines to a blank line and trim the result.
 */
export function cleanText(input: string): string {
  const normalized = normalizeNewlines(input)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  return normalized.trim();
}

/**
 * Decode a text buffer. UTF-8 (with/without BOM), UTF-16 LE/BE with BOM, and
 * GB18030 fallback for legacy Chinese TXT/CSV files.
 */
export function decodeTextBuffer(input: Uint8Array): { text: string; encoding: string } {
  if (input.length >= 2) {
    if (input[0] === 0xff && input[1] === 0xfe) {
      return { text: new TextDecoder('utf-16le').decode(input), encoding: 'utf-16le' };
    }
    if (input[0] === 0xfe && input[1] === 0xff) {
      return { text: new TextDecoder('utf-16be').decode(input), encoding: 'utf-16be' };
    }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(input), encoding: 'utf-8' };
  } catch {
    // Not valid UTF-8: most commonly a GBK/GB18030 Chinese text file.
    try {
      return { text: new TextDecoder('gb18030').decode(input), encoding: 'gb18030' };
    } catch {
      return {
        text: new TextDecoder('utf-8').decode(input),
        encoding: 'utf-8-lossy',
      };
    }
  }
}

export function countChars(text: string, pattern: RegExp): number {
  let count = 0;
  for (const _ of text.matchAll(pattern)) count += 1;
  return count;
}

/**
 * Lightweight script heuristic used for the DocumentDetail.language field.
 * Returns "zh" for mostly-CJK text, "en" for Latin-only text, "mixed" when
 * substantial CJK and Latin text coexist, or null for no letters at all.
 */
export function detectLanguage(text: string): LanguageCode | null {
  const sample = text.slice(0, 200_000);
  const cjk = countChars(sample, /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g);
  const kana = countChars(sample, /[\u3040-\u30FF]/g);
  const latin = countChars(sample, /[A-Za-z]/g);
  if (cjk === 0 && kana === 0) return latin > 0 ? 'en' : null;
  if (latin === 0) return 'zh';
  // CJK scripts dominate: call it zh. Otherwise both are meaningful.
  return cjk + kana >= latin * 0.35 ? 'zh' : 'mixed';
}

/** Collapse all whitespace runs to single spaces (used for quote/evidence matching). */
export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

/** Truncate to at most `max` characters, appending an ellipsis when cut. */
export function truncate(input: string, max: number): string {
  if (input.length <= max) return input;
  return `${input.slice(0, Math.max(0, max - 1))}…`;
}

/** Human-readable label for error messages; never includes file contents. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Join non-empty lines with a single newline, e.g. for table rows. */
export function joinLines(lines: string[]): string {
  return lines.filter((line) => line.length > 0).join('\n');
}
