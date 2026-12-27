import { parse as parseCsv } from 'csv-parse/sync';
import { buildParsedDocument, type BlockInput } from '../build.ts';
import { decodeTextBuffer, normalizeNewlines } from '../text.ts';
import type { ParsedDocument } from '../types.ts';

type CsvRecord = { record: string[]; info?: { lines?: number } };

/** Choose the delimiter with the most unquoted occurrences on the first line. */
export function detectCsvDelimiter(text: string): string {
  const firstLine = normalizeNewlines(text).split('\n').find((line) => line.trim() !== '') ?? '';
  const counts: Record<string, number> = { ',': 0, '\t': 0, ';': 0, '|': 0 };
  let inQuotes = false;
  for (const char of firstLine) {
    if (char === '"') inQuotes = !inQuotes;
    else if (!inQuotes && char in counts) counts[char] = (counts[char] ?? 0) + 1;
  }
  let best = ',';
  let bestCount = 0;
  for (const [delimiter, count] of Object.entries(counts)) {
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

function rowToText(record: string[]): string {
  const cells = record.map((cell) =>
    (cell ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/\s*\n\s*/g, ' ')
      .trim(),
  );
  while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
  return cells.join('\t');
}

/**
 * CSV: one block per non-empty record, with both the CSV record (row) number
 * and physical line range. The first row is treated as a normal table row and
 * included verbatim (the chunker keeps header + following rows together while
 * they fit). Malformed CSV falls back to line blocks with a warning.
 */
export function parseCsvText(
  buffer: Uint8Array,
  options: { delimiter?: string } = {},
): ParsedDocument {
  const { text, encoding } = decodeTextBuffer(buffer);
  const delimiter = options.delimiter ?? detectCsvDelimiter(text);
  const blocks: BlockInput[] = [];
  const warnings: string[] = [];

  try {
    const records = parseCsv(text, {
      delimiter,
      bom: true,
      info: true,
      columns: false,
      skip_empty_lines: false,
      relax_column_count: true,
      relax_quotes: true,
      trim: false,
    }) as unknown as CsvRecord[];

    // csv-parse's info.lines is the cumulative line number at which the
    // record ends (it includes the record's own line count, not a delta).
    let lastLine = 0;
    let rowNumber = 0;
    for (const entry of records) {
      const record = entry.record ?? [];
      const lineEnd = entry.info?.lines ?? lastLine + 1;
      const lineStart = lastLine + 1;
      lastLine = lineEnd;
      rowNumber += 1;
      const rowText = rowToText(record);
      if (!rowText) continue;
      blocks.push({
        type: 'table',
        text: rowText,
        locator: {
          rowStart: rowNumber,
          rowEnd: rowNumber,
          lineStart,
          lineEnd,
        },
      });
    }
  } catch (error) {
    warnings.push(
      `CSV 解析异常，已按纯文本行回退：${error instanceof Error ? error.message : String(error)}`,
    );
    const lines = normalizeNewlines(text).split('\n');
    let rowNumber = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = (lines[i] ?? '').trimEnd();
      if (line.trim() === '') continue;
      rowNumber += 1;
      blocks.push({
        type: 'table',
        text: line,
        locator: { rowStart: rowNumber, rowEnd: rowNumber, lineStart: i + 1, lineEnd: i + 1 },
      });
    }
  }

  return buildParsedDocument({
    format: 'csv',
    parser: 'csv-parse',
    blocks,
    warnings,
    metadata: { encoding, csvDelimiter: delimiter },
  });
}
