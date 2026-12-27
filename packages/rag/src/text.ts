import type { Locator } from './types.ts';

/** Small, dependency-free text utilities shared by chunking, fusion, rerank and validation. */

/** Collapse all whitespace runs to one space and trim. */
export function normalizeWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

export function isCjkChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) || // kana
    (code >= 0xac00 && code <= 0xd7af) // hangul
  );
}

/**
 * Cheap, deterministic token estimate. CJK/kana/hangul characters ≈ 1 token
 * each; other non-space characters ≈ 1 token per 4. It is intentionally
 * conservative for Chinese text (BERT-style tokenizers are ≈1 token per Han
 * character, which matters for BGE-small-zh's 512-token limit).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    if (isCjkChar(char)) cjk += 1;
    else if (/\s/.test(char)) continue;
    else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}

const EN_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by', 'can', 'could', 'did',
  'do', 'does', 'for', 'from', 'had', 'has', 'have', 'he', 'her', 'here', 'him', 'his', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'me', 'more', 'most', 'my', 'no', 'not', 'of',
  'on', 'or', 'our', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their', 'them',
  'then', 'there', 'these', 'they', 'this', 'those', 'to', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your',
]);

/** Chinese question/filler phrases removed before bigram extraction. */
const ZH_FILLER = /(什么是|是什么|为什么|怎么样|怎么办|怎么|如何|哪些|哪一些|请问|介绍一下|介绍|告诉我|帮我|关于|有关|以及|是否|可以|能够|这个|那个|这些|那些|一下|总结|概括|分析|一下)/g;

/**
 * Extract matching terms from a query: lowercased Latin words (stopwords
 * removed) and CJK bigrams (short runs kept whole). Deterministic order,
 * de-duplicated, limited to `limit` terms. Also used for dedupe fingerprints.
 */
export function extractQueryTerms(query: string, limit = 24): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  const add = (term: string): void => {
    if (!term || seen.has(term)) return;
    seen.add(term);
    terms.push(term);
  };
  const lower = query.toLowerCase();
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_-]*/g)) {
    const word = match[0];
    if (word.length >= 2 && !EN_STOPWORDS.has(word)) add(word);
  }
  const stripped = lower.replace(ZH_FILLER, ' ');
  for (const match of stripped.matchAll(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g)) {
    const run = match[0];
    if (run.length <= 2) {
      add(run);
    } else {
      for (let i = 0; i < run.length - 1; i += 1) add(run.slice(i, i + 2));
    }
  }
  return terms.slice(0, Math.max(1, limit));
}

/** Set of terms used for similarity/dedupe comparisons. */
export function termSet(text: string, limit = 500): Set<string> {
  return new Set(extractQueryTerms(text, limit));
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const value of a) {
    if (b.has(value)) intersection += 1;
  }
  return intersection / (a.size + b.size - intersection);
}

/** Count non-overlapping occurrences of `needle` in `haystack` (case-insensitive by caller). */
export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/** Remove Markdown-ish inline wrappers for display-safe citation labels. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
}

/** Extract every S<number> marker from a string (tolerates "[S1]", "S1,S2", "S#1"). */
export function extractSourceMarkers(input: string): string[] {
  const markers: string[] = [];
  for (const match of input.matchAll(/S\s*#?\s*(\d+)/gi)) {
    markers.push(`S${Number(match[1])}`);
  }
  return markers;
}

/** Human-readable Chinese locator label used in prompts and UI hints. */
export function describeLocator(locator: Locator | null | undefined): string {
  if (!locator) return '';
  const parts: string[] = [];
  if (locator.page !== undefined) parts.push(`第 ${locator.page} 页`);
  if (locator.slide !== undefined) parts.push(`幻灯片 ${locator.slide}`);
  if (locator.sheet !== undefined) {
    const row =
      locator.rowStart !== undefined
        ? locator.rowStart === locator.rowEnd || locator.rowEnd === undefined
          ? ` 第 ${locator.rowStart} 行`
          : ` 第 ${locator.rowStart}-${locator.rowEnd} 行`
        : '';
    parts.push(`工作表「${locator.sheet}」${row}`);
  } else if (locator.rowStart !== undefined) {
    const row =
      locator.rowStart === locator.rowEnd || locator.rowEnd === undefined
        ? `第 ${locator.rowStart} 行`
        : `第 ${locator.rowStart}-${locator.rowEnd} 行`;
    parts.push(`表格${row}`);
  }
  if (locator.lineStart !== undefined) {
    const line =
      locator.lineEnd === undefined || locator.lineEnd === locator.lineStart
        ? `第 ${locator.lineStart} 行`
        : `第 ${locator.lineStart}-${locator.lineEnd} 行`;
    parts.push(line);
  }
  if (locator.paragraph !== undefined) parts.push(`第 ${locator.paragraph} 段`);
  return parts.join('，');
}
