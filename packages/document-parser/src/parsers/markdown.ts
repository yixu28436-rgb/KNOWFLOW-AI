import { buildParsedDocument, type BlockInput } from '../build.ts';
import { decodeTextBuffer, normalizeNewlines, truncate } from '../text.ts';
import type { ParsedDocument } from '../types.ts';

type HeadingEntry = { level: number; title: string };

const ATX_HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;
const BLOCKQUOTE = /^ {0,3}>/;
const HORIZONTAL_RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

/** Remove a few inline Markdown markers (links, images, inline code, bold). */
export function stripInlineMarkdown(input: string): string {
  return input
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/~~(.+?)~~/g, '$1')
    .trim();
}

function isParagraphish(line: string): boolean {
  if (line.trim() === '') return false;
  if (ATX_HEADING.test(line)) return false;
  if (FENCE_OPEN.test(line)) return false;
  if (BLOCKQUOTE.test(line)) return false;
  if (LIST_ITEM.test(line)) return false;
  if (line.trimStart().startsWith('|')) return false;
  return true;
}

function startsNewBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? '';
  if (line.trim() === '') return true;
  if (ATX_HEADING.test(line)) return true;
  if (FENCE_OPEN.test(line)) return true;
  if (BLOCKQUOTE.test(line)) return true;
  if (LIST_ITEM.test(line)) return true;
  if (line.trimStart().startsWith('|')) return true;
  if (HORIZONTAL_RULE.test(line)) return true;
  if (SETEXT_UNDERLINE.test(line) && index > 0 && isParagraphish(lines[index - 1] ?? '')) return true;
  return false;
}

/**
 * Markdown: headings (ATX + setext) build a heading path; paragraphs, lists,
 * code fences, tables and blockquotes become typed blocks with 1-based line
 * ranges. Inline markers are lightly stripped; code blocks are kept verbatim.
 * YAML front matter is consumed for the title and not emitted as content.
 */
export function parseMarkdown(buffer: Uint8Array): ParsedDocument {
  const { text, encoding } = decodeTextBuffer(buffer);
  const lines = normalizeNewlines(text).split('\n');
  const blocks: BlockInput[] = [];
  const headingStack: HeadingEntry[] = [];
  let title: string | undefined;
  let i = 0;

  // YAML front matter (only when the document starts with it and it closes).
  if ((lines[0] ?? '').trim() === '---') {
    let close = -1;
    for (let j = 1; j < Math.min(lines.length, 80); j += 1) {
      if ((lines[j] ?? '').trim() === '---') {
        close = j;
        break;
      }
    }
    if (close > 0) {
      for (let j = 1; j < close; j += 1) {
        const match = /^title\s*:\s*(.*)$/i.exec(lines[j] ?? '');
        if (match) {
          const value = (match[1] ?? '').trim().replace(/^["']|["']$/g, '');
          if (value) title = value;
        }
      }
      i = close + 1;
    }
  }

  const headingPath = (): string | undefined =>
    headingStack.length > 0 ? headingStack.map((entry) => entry.title).join(' > ') : undefined;

  const addHeading = (level: number, rawTitle: string, lineStart: number, lineEnd: number): void => {
    const headingTitle = stripInlineMarkdown(rawTitle);
    if (!headingTitle) return;
    while (headingStack.length > 0 && (headingStack[headingStack.length - 1]?.level ?? 0) >= level) {
      headingStack.pop();
    }
    headingStack.push({ level, title: headingTitle });
    const path = headingPath();
    blocks.push({
      type: 'heading',
      text: headingTitle,
      headingLevel: level,
      heading: path,
      locator: { lineStart, lineEnd, heading: path },
    });
    if (level === 1 && !title) title = headingTitle;
  };

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const lineNo = i + 1;

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block.
    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const marker = fence[1] ?? '```';
      const fenceChar = marker[0] ?? '`';
      const fenceLen = marker.length;
      const closeRe = new RegExp(`^ {0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLen},}[ \\t]*$`);
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < lines.length && !closeRe.test(lines[j] ?? '')) {
        codeLines.push(lines[j] ?? '');
        j += 1;
      }
      const endLine = j < lines.length ? j + 1 : lines.length;
      const path = headingPath();
      const codeText = codeLines.join('\n').trimEnd();
      if (codeText.trim().length > 0) {
        blocks.push({
          type: 'code',
          text: codeText,
          ...(path ? { heading: path } : {}),
          locator: { lineStart: lineNo, lineEnd: endLine, ...(path ? { heading: path } : {}) },
        });
      }
      i = j < lines.length ? j + 1 : lines.length;
      continue;
    }

    // ATX heading.
    const atx = ATX_HEADING.exec(line);
    if (atx) {
      addHeading((atx[1] ?? '#').length, atx[2] ?? '', lineNo, lineNo);
      i += 1;
      continue;
    }

    // Setext heading.
    if (i + 1 < lines.length && SETEXT_UNDERLINE.test(lines[i + 1] ?? '') && isParagraphish(line)) {
      const underline = (lines[i + 1] ?? '').trimStart()[0];
      addHeading(underline === '=' ? 1 : 2, line.trim(), lineNo, lineNo + 1);
      i += 2;
      continue;
    }

    // Horizontal rule (not a setext underline here).
    if (HORIZONTAL_RULE.test(line)) {
      i += 1;
      continue;
    }

    // Markdown table: consecutive lines starting with "|".
    if (line.trimStart().startsWith('|')) {
      const tableLines: string[] = [];
      let j = i;
      while (j < lines.length && (lines[j] ?? '').trimStart().startsWith('|')) {
        tableLines.push((lines[j] ?? '').trim());
        j += 1;
      }
      const path = headingPath();
      blocks.push({
        type: 'table',
        text: tableLines.join('\n'),
        ...(path ? { heading: path } : {}),
        locator: { lineStart: lineNo, lineEnd: j, ...(path ? { heading: path } : {}) },
      });
      i = j;
      continue;
    }

    // Blockquote: consecutive ">" lines, marker stripped.
    if (BLOCKQUOTE.test(line)) {
      const quoteLines: string[] = [];
      let j = i;
      while (j < lines.length && BLOCKQUOTE.test(lines[j] ?? '')) {
        quoteLines.push((lines[j] ?? '').replace(/^ {0,3}> ?/, ''));
        j += 1;
      }
      const path = headingPath();
      const quoteText = stripInlineMarkdown(quoteLines.join('\n'));
      if (quoteText.trim().length > 0) {
        blocks.push({
          type: 'quote',
          text: quoteText,
          ...(path ? { heading: path } : {}),
          locator: { lineStart: lineNo, lineEnd: j, ...(path ? { heading: path } : {}) },
        });
      }
      i = j;
      continue;
    }

    // List: consecutive list items plus indented continuation lines.
    if (LIST_ITEM.test(line)) {
      const listLines: string[] = [];
      let j = i;
      while (j < lines.length) {
        const current = lines[j] ?? '';
        if (LIST_ITEM.test(current)) {
          listLines.push(current.replace(/[ \t]+$/g, ''));
          j += 1;
          continue;
        }
        if (current.trim() === '') break;
        // Indented continuation or lazy continuation of the previous item.
        if (/^[ \t]{2,}\S/.test(current) && !ATX_HEADING.test(current.trimStart())) {
          listLines.push(current.replace(/[ \t]+$/g, ''));
          j += 1;
          continue;
        }
        break;
      }
      const path = headingPath();
      blocks.push({
        type: 'list',
        text: listLines.join('\n'),
        ...(path ? { heading: path } : {}),
        locator: { lineStart: lineNo, lineEnd: j, ...(path ? { heading: path } : {}) },
      });
      i = j;
      continue;
    }

    // Paragraph: gather until the next block-level construct or blank line.
    const paragraphLines: string[] = [];
    let j = i;
    while (j < lines.length) {
      const current = lines[j] ?? '';
      if (current.trim() === '') break;
      if (j > i && startsNewBlock(lines, j)) break;
      // A setext underline belongs to this paragraph line -> handled on next loop.
      paragraphLines.push(current.trim());
      j += 1;
    }
    if (paragraphLines.length > 0) {
      const path = headingPath();
      const paragraphText = stripInlineMarkdown(paragraphLines.join('\n'));
      if (paragraphText.trim().length > 0) {
        blocks.push({
          type: 'paragraph',
          text: paragraphText,
          ...(path ? { heading: path } : {}),
          locator: { lineStart: lineNo, lineEnd: j, ...(path ? { heading: path } : {}) },
        });
      }
      i = j;
    } else {
      // Defensive: never loop forever on an unrecognized line.
      blocks.push({
        type: 'paragraph',
        text: truncate(line.trim(), 4000),
        locator: { lineStart: lineNo, lineEnd: lineNo },
      });
      i += 1;
    }
  }

  return buildParsedDocument({
    format: 'md',
    parser: 'markdown-lines',
    blocks,
    title,
    metadata: { encoding },
  });
}
