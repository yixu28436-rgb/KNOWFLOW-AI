import { ragAnswerSchema } from './schemas.ts';
import {
  countOccurrences,
  extractQueryTerms,
  extractSourceMarkers,
  normalizeWhitespace,
} from './text.ts';
import type {
  RagAnswer,
  RagAnswerItem,
  RagCitation,
  RagSource,
  RagSourceInput,
  RagValidationOptions,
  RagValidationResult,
} from './types.ts';

const DEFAULT_VALIDATION: Required<RagValidationOptions> = {
  requireQuote: true,
  requireQuoteForInferences: false,
  requireSources: true,
  requireContent: true,
};

/** Assign canonical markers S1..Sn to sources that do not carry one yet. */
export function normalizeRagSources(sources: readonly (RagSource | RagSourceInput)[]): RagSource[] {
  return sources.map((source, index) => {
    const maybeMarker = (source as { marker?: unknown }).marker;
    let marker = `S${index + 1}`;
    if (typeof maybeMarker === 'string' && maybeMarker.trim()) {
      const extracted = extractSourceMarkers(maybeMarker);
      marker = extracted[0] ?? maybeMarker.trim();
    }
    return {
      marker,
      chunkId: String(source.chunkId ?? ''),
      documentId: String(source.documentId ?? ''),
      documentTitle: source.documentTitle ?? '',
      content: typeof source.content === 'string' ? source.content : '',
      locator: source.locator ?? null,
      headingPath: source.headingPath ?? null,
    };
  });
}

/** Remove citation-shaped markers from model prose so only validated markers remain. */
export function cleanAnswerText(input: string): string {
  return input
    .replace(/\s*[[【(（]\s*S\s*#?\s*\d+\s*[\]】)）]/gi, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Strip one pair of wrapping quotes (models sometimes quote their quote). */
function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  const pairs: Array<[string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
    ['‘', '’'],
    ['「', '」'],
    ['『', '』'],
    ['《', '》'],
  ];
  for (const [open, close] of pairs) {
    if (trimmed.startsWith(open) && trimmed.endsWith(close) && trimmed.length >= open.length + close.length) {
      return trimmed.slice(open.length, trimmed.length - close.length).trim();
    }
  }
  return trimmed;
}

/**
 * Pick a chunk-backed excerpt for an inference without a model quote: the
 * sentence/line with the most term overlap with the inference text, falling
 * back to the first sentence. The result is always a whitespace-normalized
 * substring of the chunk content (no ellipsis is appended, which would break
 * backend substring verification).
 */
export function deriveExcerpt(content: string, referenceText: string, maxLen = 240): string {
  const normalizedContent = normalizeWhitespace(content);
  if (!normalizedContent) return '';
  const segments = content
    .split(/\n+|(?<=[。！？；.!?;])/)
    .map((segment) => normalizeWhitespace(segment))
    .filter((segment) => segment.length > 0);
  const terms = extractQueryTerms(referenceText, 16);
  let best = '';
  let bestScore = -1;
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    let score = 0;
    for (const term of terms) score += countOccurrences(lower, term);
    if (score > bestScore) {
      bestScore = score;
      best = segment;
    }
  }
  let excerpt = best || normalizedContent;
  if (!normalizedContent.includes(excerpt)) excerpt = normalizedContent;
  if (excerpt.length > maxLen) excerpt = excerpt.slice(0, maxLen).trimEnd();
  if (!excerpt || !normalizedContent.includes(excerpt)) excerpt = normalizedContent.slice(0, maxLen);
  return excerpt;
}

function formatZodIssues(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
    return `${path}: ${issue.message}`;
  });
}

/**
 * Validate a raw RAG answer against the supplied source map and build verified
 * citations.
 *
 * Rules enforced (all errors are collected; any error means the answer must be
 * retried or rejected — never shown as-is):
 * - every `S#` referenced by facts/inferences must exist in the supplied sources;
 * - each fact/inference must have at least one source (unless requireSources=false);
 * - facts require a verbatim `quote` that is a whitespace-normalized substring
 *   of at least one cited source (unless requireQuote=false);
 * - inferences require a quote only when requireQuoteForInferences=true;
 * - a quote that is not found verbatim in any cited source is an error;
 * - a non-insufficient answer with no facts and no inferences is an error.
 *
 * When a fact cites several sources but its quote only exists in some of them,
 * the unverifiable markers are dropped with a warning (never emitted as cites).
 * Citations are only ever built from verified source/quote pairs. Facts without
 * quotes (only possible with requireQuote=false) and inferences without quotes
 * get a chunk-derived excerpt marked `quoteDerived: true`.
 */
export function validateRagAnswer(
  raw: unknown,
  sources: readonly (RagSource | RagSourceInput)[],
  options: RagValidationOptions = {},
): RagValidationResult {
  const config: Required<RagValidationOptions> = { ...DEFAULT_VALIDATION, ...options };
  const errors: string[] = [];
  const warnings: string[] = [];

  const normalizedSources = normalizeRagSources(sources);
  if (normalizedSources.length === 0) {
    errors.push('未提供任何来源（sources 为空），无法校验回答');
  }
  const sourceMap = new Map<string, RagSource>();
  for (const source of normalizedSources) {
    if (sourceMap.has(source.marker)) errors.push(`来源标记重复：${source.marker}`);
    else sourceMap.set(source.marker, source);
  }

  const parsed = ragAnswerSchema.safeParse(raw);
  if (!parsed.success) {
    errors.push(...formatZodIssues(parsed.error));
    return { ok: false, errors, warnings };
  }
  const data = parsed.data;

  const facts: RagAnswerItem[] = [];
  const inferences: RagAnswerItem[] = [];
  const citations: RagCitation[] = [];
  const citationKeys = new Set<string>();

  const addCitation = (source: RagSource, quote: string, derived: boolean): void => {
    const key = `${source.marker}\u0000${quote}`;
    if (citationKeys.has(key)) return;
    citationKeys.add(key);
    citations.push({
      marker: source.marker,
      chunkId: source.chunkId,
      documentId: source.documentId,
      documentTitle: source.documentTitle,
      quote,
      locator: source.locator,
      headingPath: source.headingPath,
      quoteDerived: derived,
    });
  };

  const processItem = (
    kind: 'facts' | 'inferences',
    rawItem: { text: string; sources: string[]; quote?: string },
    index: number,
  ): RagAnswerItem | null => {
    const label = kind === 'facts' ? '事实' : '推论';
    const ref = `${label} #${index + 1}`;
    const text = cleanAnswerText(rawItem.text ?? '');
    if (!text) {
      errors.push(`${ref} 的 text 为空（移除引用标记后）`);
      return null;
    }

    const markers: string[] = [];
    for (const rawMarker of rawItem.sources ?? []) {
      const found = extractSourceMarkers(String(rawMarker ?? ''));
      if (found.length === 0) {
        errors.push(`${ref} 的来源标记无法识别：${JSON.stringify(rawMarker)}`);
        continue;
      }
      for (const marker of found) {
        if (!markers.includes(marker)) markers.push(marker);
      }
    }
    if (markers.length === 0) {
      if (config.requireSources) errors.push(`${ref} 没有提供任何来源编号（sources 为空）`);
      return null;
    }
    const unknown = markers.filter((marker) => !sourceMap.has(marker));
    if (unknown.length > 0) {
      errors.push(`${ref} 引用了不存在的来源：${unknown.join('、')}`);
      return null;
    }

    const quoteRaw = rawItem.quote !== undefined ? stripWrappingQuotes(rawItem.quote) : '';
    const quote = normalizeWhitespace(quoteRaw);
    const requireQuote = kind === 'facts' ? config.requireQuote : config.requireQuoteForInferences;
    if (!quote && requireQuote) {
      errors.push(
        kind === 'facts'
          ? `${ref} 缺少可核验的原文引文 quote（必须从所引来源逐字复制）`
          : `${ref} 缺少可核验的原文引文 quote`,
      );
      return null;
    }

    if (quote) {
      const matching = markers.filter((marker) =>
        normalizeWhitespace(sourceMap.get(marker)?.content ?? '').includes(quote),
      );
      if (matching.length === 0) {
        errors.push(`${ref} 的 quote 未在所引来源（${markers.join('、')}）中逐字找到`);
        return null;
      }
      if (matching.length < markers.length) {
        const dropped = markers.filter((marker) => !matching.includes(marker));
        warnings.push(`${ref} 引用的 ${dropped.join('、')} 中未找到 quote，已忽略这些来源`);
      }
      const item: RagAnswerItem = { text, sources: matching, quote };
      for (const marker of matching) addCitation(sourceMap.get(marker) as RagSource, quote, false);
      return item;
    }

    // No quote: only allowed for inferences (or facts when requireQuote=false).
    // Every cited chunk gets a verified, chunk-derived excerpt.
    const item: RagAnswerItem = { text, sources: [...markers] };
    for (const marker of markers) {
      const source = sourceMap.get(marker) as RagSource;
      const excerpt = deriveExcerpt(source.content, text);
      if (!excerpt) {
        errors.push(`${ref} 引用的来源 ${marker} 内容为空，无法生成引用`);
        return null;
      }
      addCitation(source, excerpt, true);
    }
    return item;
  };

  data.facts.forEach((rawItem, index) => {
    const item = processItem('facts', rawItem, index);
    if (item) facts.push(item);
  });
  data.inferences.forEach((rawItem, index) => {
    const item = processItem('inferences', rawItem, index);
    if (item) inferences.push(item);
  });

  if (config.requireContent && !data.insufficient && facts.length === 0 && inferences.length === 0) {
    errors.push('回答既没有可验证的事实/推论，也没有标记 insufficient=true');
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  const note = data.note !== undefined ? data.note.trim() : '';
  const answer: RagAnswer = {
    facts,
    inferences,
    insufficient: data.insufficient,
    ...(note ? { note } : {}),
  };
  return { ok: true, answer, citations, errors: [], warnings };
}

function markerSuffix(sources: readonly string[]): string {
  return sources.length > 0 ? ` ${sources.map((marker) => `[${marker}]`).join('')}` : '';
}

/**
 * Build the assistant markdown from a VALIDATED answer. Only verified markers
 * (present in `answer` after validation) appear; facts and inferences are
 * rendered in clearly separated sections.
 */
export function renderRagAnswerMarkdown(
  answer: RagAnswer,
  options: { includeNote?: boolean } = {},
): string {
  const includeNote = options.includeNote !== false;
  const lines: string[] = [];

  if (answer.facts.length > 0) {
    lines.push('### 基于资料的事实', '');
    for (const fact of answer.facts) lines.push(`- ${fact.text}${markerSuffix(fact.sources)}`);
    lines.push('');
  }
  if (answer.inferences.length > 0) {
    lines.push('### 推论（基于资料的推断，非原文直接陈述）', '');
    for (const inference of answer.inferences) {
      lines.push(`- ${inference.text}${markerSuffix(inference.sources)}`);
    }
    lines.push('');
  }
  if (answer.insufficient) {
    lines.push(`> 资料不足：${answer.note ? answer.note : '现有资料不足以回答该问题。'}`, '');
  } else if (includeNote && answer.note) {
    lines.push(`> 说明：${answer.note}`, '');
  }
  if (lines.length === 0) lines.push('当前资料不足以回答该问题。');
  return lines.join('\n').trim();
}

/** Render the source list (for debugging / potential UI copy). */
export function ragCitationMarkers(citations: readonly RagCitation[]): string[] {
  return [...new Set(citations.map((citation) => citation.marker))];
}
