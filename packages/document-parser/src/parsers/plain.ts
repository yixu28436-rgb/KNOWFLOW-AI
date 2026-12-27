import { buildParsedDocument, type BlockInput } from '../build.ts';
import { decodeTextBuffer, normalizeNewlines } from '../text.ts';
import type { ParsedDocument } from '../types.ts';

/** Maximum characters per TXT paragraph block before starting a new block. */
const TXT_BLOCK_TARGET_CHARS = 2000;

/**
 * Plain text: group non-empty lines into paragraph blocks, each carrying a
 * 1-based line range locator. Paragraphs separated by blank lines; very long
 * paragraphs are split at line boundaries so blocks stay chunk-friendly.
 */
export function parseTxt(buffer: Uint8Array): ParsedDocument {
  const { text, encoding } = decodeTextBuffer(buffer);
  const lines = normalizeNewlines(text).split('\n');
  const blocks: BlockInput[] = [];

  let startLine = 0;
  let endLine = 0;
  let currentLines: string[] = [];
  let currentChars = 0;

  const flush = (): void => {
    if (currentLines.length > 0) {
      const joined = currentLines.join('\n').replace(/[ \t]+$/gm, '');
      if (joined.trim().length > 0) {
        blocks.push({
          type: 'paragraph',
          text: joined,
          locator: { lineStart: startLine, lineEnd: endLine },
        });
      }
    }
    currentLines = [];
    currentChars = 0;
    startLine = 0;
    endLine = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? '';
    const lineNo = i + 1;
    if (rawLine.trim() === '') {
      flush();
      continue;
    }
    if (currentLines.length === 0) {
      startLine = lineNo;
    }
    currentLines.push(rawLine);
    endLine = lineNo;
    currentChars += rawLine.length + 1;
    if (currentChars >= TXT_BLOCK_TARGET_CHARS) flush();
  }
  flush();

  return buildParsedDocument({
    format: 'txt',
    parser: 'text-lines',
    blocks,
    metadata: { encoding },
  });
}
