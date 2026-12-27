import { createHash } from 'node:crypto';
import { estimateTokens } from './text.ts';
import {
  DEFAULT_CHUNK_OPTIONS,
  type Chunk,
  type ChunkableBlock,
  type ChunkOptions,
  type Locator,
} from './types.ts';

type PreparedBlock = {
  text: string;
  locator: Locator;
  headingPath: string | null;
  kind: 'heading' | 'body';
  start: number;
  end: number;
};

type Unit = {
  text: string;
  locator: Locator;
  headingPath: string | null;
  kind: 'heading' | 'body';
  charStart: number;
  charEnd: number;
  /** True for slices of a block that was split because it exceeded the limits. */
  standalone: boolean;
};

type Prefix = { text: string; chars: number; tokens: number };

type CurrentChunk = {
  units: Unit[];
  headingPath: string | null;
  anchor: string | null;
  /** Body text including the leading overlap (if any), excluding the heading prefix. */
  body: string;
  prefix: Prefix;
  charStart: number;
  charEnd: number;
};

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function cleanBlockText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

function normalizeHeading(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** The locator boundary a chunk must not cross (page > slide > sheet). */
function anchorKey(locator: Locator | null | undefined): string | null {
  if (!locator) return null;
  if (locator.page !== undefined) return `page:${locator.page}`;
  if (locator.slide !== undefined) return `slide:${locator.slide}`;
  if (locator.sheet !== undefined && locator.sheet !== '') return `sheet:${locator.sheet}`;
  return null;
}

function makePrefix(headingPath: string | null, prependHeading: boolean, maxChars: number): Prefix {
  if (!prependHeading || !headingPath) return { text: '', chars: 0, tokens: 0 };
  let path = headingPath;
  // Keep at least ~120 chars of body even for pathologically long headings.
  const maxHeadingChars = Math.max(20, maxChars - 120);
  if (path.length > maxHeadingChars) path = `${path.slice(0, maxHeadingChars - 1)}…`;
  const text = `${path}\n`;
  return { text, chars: text.length, tokens: estimateTokens(text) };
}

/** A heading block's text is represented by the heading prefix when it matches. */
function headingRepresentedByPrefix(unit: Unit, prependHeading: boolean): boolean {
  if (!prependHeading || unit.kind !== 'heading' || !unit.headingPath) return false;
  return unit.headingPath === unit.text || unit.headingPath.endsWith(` > ${unit.text}`);
}

/** Pick a cut position near `maxEnd`, preferring sentence/line then whitespace boundaries. */
function findCutBoundary(text: string, start: number, maxEnd: number): number {
  const length = maxEnd - start;
  if (length <= 1) return maxEnd;
  const searchFrom = start + Math.floor(length * 0.6);
  const window = text.slice(searchFrom, maxEnd);
  for (let i = window.length - 1; i >= 0; i -= 1) {
    if (/[\n。！？；;.!?]/.test(window[i] ?? '')) return searchFrom + i + 1;
  }
  for (let i = window.length - 1; i >= 0; i -= 1) {
    if (/\s/.test(window[i] ?? '')) return searchFrom + i;
  }
  return maxEnd;
}

/** Split oversized text into windows that respect both the character and token budgets. */
function splitTextWindows(
  text: string,
  charBudget: number,
  tokenBudget: number,
  overlapChars: number,
): Array<{ start: number; end: number; text: string }> {
  const slices: Array<{ start: number; end: number; text: string }> = [];
  let start = 0;
  let guard = 0;
  while (start < text.length && guard < 100_000) {
    guard += 1;
    let maxEnd = Math.min(text.length, start + charBudget);
    while (maxEnd > start + 1 && estimateTokens(text.slice(start, maxEnd)) > tokenBudget) {
      maxEnd = start + Math.max(1, Math.floor((maxEnd - start) * 0.8));
    }
    let end = maxEnd;
    if (end < text.length) {
      const cut = findCutBoundary(text, start, end);
      if (cut > start && cut <= end) end = cut;
    }
    const slice = text.slice(start, end);
    if (slice.trim()) slices.push({ start, end, text: slice });
    if (end >= text.length) break;
    let next = end - overlapChars;
    if (next <= start) next = end;
    // Avoid starting in the middle of a Latin word when possible.
    if (
      next > start &&
      next < end &&
      /[A-Za-z0-9]/.test(text[next] ?? '') &&
      /[A-Za-z0-9]/.test(text[next - 1] ?? '')
    ) {
      let advance = next;
      while (advance < end && !/[\s。！？；;.!?]/.test(text[advance] ?? '')) advance += 1;
      if (advance < end) next = advance + 1;
    }
    if (next <= start) next = end;
    start = next;
  }
  return slices;
}

/** Trailing text of the previous chunk body used as overlap; trimmed to a boundary when early. */
function overlapTail(prevBody: string, overlapChars: number): string {
  if (overlapChars <= 0 || !prevBody) return '';
  const tail = prevBody.slice(-overlapChars);
  const limit = Math.floor(tail.length * 0.4);
  for (let i = 0; i < limit; i += 1) {
    const ch = tail[i] ?? '';
    if (ch === '\n' || '。！？；;.!?'.includes(ch)) {
      const candidate = tail.slice(i + 1).trim();
      if (candidate) return candidate;
      break;
    }
  }
  return tail.trim();
}

function mergeChunkLocator(units: Unit[], headingPath: string | null): Locator {
  const locator: Locator = {};
  const pages = units.map((unit) => unit.locator.page).filter((value): value is number => value !== undefined);
  if (pages.length === units.length && new Set(pages).size === 1) locator.page = pages[0];
  const slides = units.map((unit) => unit.locator.slide).filter((value): value is number => value !== undefined);
  if (slides.length === units.length && new Set(slides).size === 1) locator.slide = slides[0];
  const sheets = units
    .map((unit) => unit.locator.sheet)
    .filter((value): value is string => value !== undefined && value !== '');
  if (sheets.length === units.length && new Set(sheets).size === 1) locator.sheet = sheets[0];

  // Row ranges only make sense when every non-heading unit carries rows
  // (XLSX: sheet heading + rows; CSV: rows only; DOCX: table rows mix with paragraphs).
  const bodyUnits = units.filter((unit) => unit.kind !== 'heading');
  const rangeUnits = bodyUnits.length > 0 ? bodyUnits : units;
  const rowStarts = rangeUnits.map((unit) => unit.locator.rowStart);
  if (rowStarts.length > 0 && rowStarts.every((value): value is number => value !== undefined)) {
    const rowEnds = rangeUnits.map((unit) => unit.locator.rowEnd ?? unit.locator.rowStart ?? 0);
    locator.rowStart = Math.min(...rowStarts);
    locator.rowEnd = Math.max(...rowEnds);
  }

  // Line ranges include heading lines when every unit has them (Markdown).
  const lineUnits = units.every((unit) => unit.locator.lineStart !== undefined) ? units : rangeUnits;
  const lineStarts = lineUnits.map((unit) => unit.locator.lineStart);
  if (lineStarts.length > 0 && lineStarts.every((value): value is number => value !== undefined)) {
    const lineEnds = lineUnits.map((unit) => unit.locator.lineEnd ?? unit.locator.lineStart ?? 0);
    locator.lineStart = Math.min(...lineStarts);
    locator.lineEnd = Math.max(...lineEnds);
  }

  const paragraphUnit = units.find((unit) => unit.locator.paragraph !== undefined);
  if (paragraphUnit?.locator.paragraph !== undefined) locator.paragraph = paragraphUnit.locator.paragraph;
  if (headingPath) locator.heading = headingPath;
  return locator;
}

function makeChunk(state: CurrentChunk, chunkIndex: number): Chunk | null {
  const content = (state.prefix.text + state.body).trimEnd();
  if (!content.trim()) return null;
  return {
    chunkIndex,
    content,
    locator: mergeChunkLocator(state.units, state.headingPath),
    headingPath: state.headingPath,
    charStart: state.charStart,
    charEnd: state.charEnd,
    tokenCount: estimateTokens(content),
    contentHash: sha256Hex(content),
  };
}

/**
 * Structure-aware chunking of parsed blocks.
 *
 * - Blocks are split when a single block exceeds maxChars or maxTokens, at
 *   line/sentence/whitespace boundaries.
 * - Chunks never cross page/slide/sheet boundaries (preserveBoundaries), never
 *   cross a heading change, and a heading block always starts a new chunk.
 * - Chunk content starts with the heading path (prependHeading) so retrieved
 *   chunks carry their section context; the heading block's own text is not
 *   duplicated when it is already the last segment of the path.
 * - Consecutive chunks in the same section share up to overlapChars characters
 *   of overlap (taken from the previous chunk's body).
 * - Locators are merged: page/slide/sheet when consistent, line/row ranges
 *   widened, and the first paragraph ordinal kept as the anchor for DOCX.
 * - charStart/charEnd reference normalized document text
 *   (blocks.map(b => b.text).join('\n\n')); overlap text does not extend the
 *   source range.
 */
export function chunkBlocks(inputBlocks: readonly ChunkableBlock[], options: ChunkOptions = {}): Chunk[] {
  const maxChars = Math.max(100, Math.floor(options.maxChars ?? DEFAULT_CHUNK_OPTIONS.maxChars));
  const overlapChars = Math.max(
    0,
    Math.min(Math.floor(options.overlapChars ?? DEFAULT_CHUNK_OPTIONS.overlapChars), Math.floor(maxChars / 3)),
  );
  const maxTokens = Math.max(60, Math.floor(options.maxTokens ?? DEFAULT_CHUNK_OPTIONS.maxTokens));
  const preserveBoundaries = options.preserveBoundaries ?? DEFAULT_CHUNK_OPTIONS.preserveBoundaries;
  const prependHeading = options.prependHeading ?? DEFAULT_CHUNK_OPTIONS.prependHeading;

  // 1. Prepare blocks and character offsets.
  const prepared: PreparedBlock[] = [];
  let offset = 0;
  for (const block of inputBlocks) {
    if (!block || typeof block.text !== 'string') continue;
    const text = cleanBlockText(block.text);
    if (!text) continue;
    prepared.push({
      text,
      locator: block.locator ?? {},
      headingPath: normalizeHeading(block.heading ?? block.locator?.heading ?? null),
      kind: block.type === 'heading' ? 'heading' : 'body',
      start: offset,
      end: offset + text.length,
    });
    offset += text.length + 2;
  }
  if (prepared.length === 0) return [];

  const prefixCache = new Map<string | null, Prefix>();
  const getPrefix = (headingPath: string | null): Prefix => {
    const key = headingPath;
    let prefix = prefixCache.get(key);
    if (!prefix) {
      prefix = makePrefix(headingPath, prependHeading, maxChars);
      prefixCache.set(key, prefix);
    }
    return prefix;
  };

  // 2. Turn blocks into units, splitting oversized ones with overlap windows.
  const units: Unit[] = [];
  for (const block of prepared) {
    const prefix = getPrefix(block.headingPath);
    const charBudget = Math.max(60, maxChars - prefix.chars);
    const tokenBudget = Math.max(30, maxTokens - prefix.tokens);
    if (block.text.length <= charBudget && estimateTokens(block.text) <= tokenBudget) {
      units.push({
        text: block.text,
        locator: block.locator,
        headingPath: block.headingPath,
        kind: block.kind,
        charStart: block.start,
        charEnd: block.end,
        standalone: false,
      });
      continue;
    }
    const slices = splitTextWindows(block.text, charBudget, tokenBudget, overlapChars);
    for (const slice of slices) {
      units.push({
        text: slice.text,
        locator: block.locator,
        headingPath: block.headingPath,
        kind: block.kind,
        charStart: block.start + slice.start,
        charEnd: block.start + slice.end,
        standalone: true,
      });
    }
  }
  if (units.length === 0) return [];

  // 3. Greedily group units into chunks.
  const chunks: Chunk[] = [];
  let current: CurrentChunk | null = null;
  let previous: { body: string; headingPath: string | null; anchor: string | null } | null = null;

  const emit = (): void => {
    if (!current) return;
    const chunk = makeChunk(current, chunks.length);
    if (chunk) {
      chunks.push(chunk);
      previous = { body: current.body, headingPath: current.headingPath, anchor: current.anchor };
    }
    current = null;
  };

  const startChunk = (unit: Unit, anchor: string | null): CurrentChunk => {
    const prefix = getPrefix(unit.headingPath);
    let overlap = '';
    if (
      unit.kind !== 'heading' &&
      overlapChars > 0 &&
      previous &&
      previous.headingPath === unit.headingPath &&
      previous.anchor === anchor
    ) {
      let candidate = overlapTail(previous.body, overlapChars);
      const includeText = !headingRepresentedByPrefix(unit, prependHeading);
      while (
        candidate.length > 0 &&
        (prefix.chars + candidate.length + 1 + unit.text.length > maxChars ||
          prefix.tokens + estimateTokens(`${candidate}\n${includeText ? unit.text : ''}`) > maxTokens)
      ) {
        candidate = candidate.slice(Math.max(1, Math.ceil(candidate.length * 0.15))).trimStart();
      }
      overlap = candidate;
    }
    const pieces: string[] = [];
    if (overlap) pieces.push(overlap);
    if (!headingRepresentedByPrefix(unit, prependHeading)) pieces.push(unit.text);
    return {
      units: [unit],
      headingPath: unit.headingPath,
      anchor,
      body: pieces.join('\n'),
      prefix,
      charStart: unit.charStart,
      charEnd: unit.charEnd,
    };
  };

  for (const unit of units) {
    const anchor = preserveBoundaries ? anchorKey(unit.locator) : null;

    if (unit.standalone) {
      // Slices of an oversized block are emitted as their own chunks; overlap
      // between slices is already baked into the windows.
      emit();
      const prefix = getPrefix(unit.headingPath);
      const includeText = !headingRepresentedByPrefix(unit, prependHeading);
      const body = includeText ? unit.text : '';
      const chunk = makeChunk(
        {
          units: [unit],
          headingPath: unit.headingPath,
          anchor,
          body,
          prefix,
          charStart: unit.charStart,
          charEnd: unit.charEnd,
        },
        chunks.length,
      );
      if (chunk) {
        chunks.push(chunk);
        previous = { body, headingPath: unit.headingPath, anchor };
      }
      continue;
    }

    if (current) {
      const sectionBreak =
        unit.kind === 'heading' ||
        (unit.headingPath ?? '') !== (current.headingPath ?? '') ||
        (preserveBoundaries && anchor !== current.anchor);
      if (sectionBreak) emit();
    }

    if (current) {
      const candidateBody = current.body ? `${current.body}\n${unit.text}` : unit.text;
      const exceeds =
        current.prefix.chars + candidateBody.length > maxChars ||
        current.prefix.tokens + estimateTokens(candidateBody) > maxTokens;
      if (exceeds) emit();
    }

    if (!current) {
      current = startChunk(unit, anchor);
    } else {
      const chunk: CurrentChunk = current;
      chunk.body = chunk.body ? `${chunk.body}\n${unit.text}` : unit.text;
      chunk.units.push(unit);
      chunk.charEnd = unit.charEnd;
    }
  }
  emit();

  return chunks;
}

export type ChunkableDocument = { blocks: readonly ChunkableBlock[] };

/**
 * Chunk a parsed document directly. Accepts the ParsedDocument returned by
 * @knowflow/document-parser (structural typing) or any `{ blocks }` object.
 * Passing an array of blocks is also accepted for convenience.
 */
export function chunkDocument(
  doc: ChunkableDocument | readonly ChunkableBlock[],
  options: ChunkOptions = {},
): Chunk[] {
  const blocks = Array.isArray(doc) ? (doc as readonly ChunkableBlock[]) : (doc as ChunkableDocument).blocks;
  return chunkBlocks(blocks ?? [], options);
}
