import ExcelJS from 'exceljs';
import { buildParsedDocument, type BlockInput } from '../build.ts';
import { truncate } from '../text.ts';
import { DocumentParseError, type ParsedDocument } from '../types.ts';

/** Maximum non-empty rows parsed per worksheet; protects against huge workbooks. */
const MAX_ROWS_PER_SHEET = 20_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Display text for a cell: prefer ExcelJS's formatted text, then a structured fallback. */
function cellText(cell: ExcelJS.Cell): string {
  if (cell.isMerged && cell.master && cell.master.address !== cell.address) return '';
  try {
    const formatted = cell.text;
    if (typeof formatted === 'string' && formatted.trim() !== '') return formatted;
  } catch {
    // Fall through to manual value coercion.
  }
  const value: unknown = cell.value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (isRecord(value)) {
    const rich = value.richText;
    if (Array.isArray(rich)) {
      return rich
        .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
        .join('');
    }
    if ('formula' in value || 'sharedFormula' in value) {
      const result = value.result;
      if (result === null || result === undefined) return '';
      if (typeof result === 'string' || typeof result === 'number' || typeof result === 'boolean') {
        return String(result);
      }
      if (result instanceof Date) return result.toISOString();
      return '';
    }
    if ('hyperlink' in value) {
      const text = value.text;
      if (typeof text === 'string') return text;
      return typeof value.hyperlink === 'string' ? value.hyperlink : '';
    }
    if ('error' in value) return String(value.error);
  }
  return '';
}

function slugSheet(value: unknown): string {
  return String(value ?? '').trim();
}

/**
 * XLSX via ExcelJS: each non-empty row becomes a table block with a 1-based
 * Excel row locator and the sheet name. A heading block carrying the sheet
 * name precedes each sheet's rows so the chunker can preserve sheet context.
 * Blank cells inside a row are kept as empty tab-separated fields.
 */
export async function parseXlsx(buffer: Uint8Array): Promise<ParsedDocument> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Buffer.from(buffer) as unknown as ExcelJS.Buffer);
  } catch (error) {
    throw new DocumentParseError(
      'CORRUPT_FILE',
      'XLSX 文件已损坏或不是有效的工作簿（ZIP/XML 结构无效）。',
      {
        format: 'xlsx',
        details: truncate(error instanceof Error ? error.message : String(error), 200),
        cause: error,
      },
    );
  }

  const worksheets = workbook.worksheets ?? [];
  const blocks: BlockInput[] = [];
  const warnings: string[] = [];
  const sheetNames = worksheets.map((sheet) => slugSheet(sheet.name));
  let totalRows = 0;

  for (const sheet of worksheets) {
    const sheetName = slugSheet(sheet.name);
    const rows: BlockInput[] = [];
    let sheetRows = 0;
    let truncated = false;

    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (sheetRows >= MAX_ROWS_PER_SHEET) {
        truncated = true;
        return;
      }
      const cells = new Map<number, string>();
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const text = cellText(cell)
          .replace(/\r\n?/g, '\n')
          .replace(/\s*\n\s*/g, ' ')
          .trim();
        if (text) cells.set(colNumber, text);
      });
      if (cells.size === 0) return;
      let maxCol = 0;
      for (const col of cells.keys()) maxCol = Math.max(maxCol, col);
      const values: string[] = [];
      for (let col = 1; col <= maxCol; col += 1) values.push(cells.get(col) ?? '');
      while (values.length > 0 && values[values.length - 1] === '') values.pop();
      const text = values.join('\t');
      if (!text) return;
      sheetRows += 1;
      rows.push({
        type: 'table',
        text,
        heading: sheetName,
        locator: { sheet: sheetName, rowStart: rowNumber, rowEnd: rowNumber },
      });
    });

    if (truncated) {
      warnings.push(
        `工作表「${sheetName}」超过 ${MAX_ROWS_PER_SHEET} 行，仅解析前 ${MAX_ROWS_PER_SHEET} 行。`,
      );
    }
    if (rows.length > 0) {
      blocks.push({
        type: 'heading',
        text: sheetName,
        headingLevel: 1,
        heading: sheetName,
        locator: { sheet: sheetName },
      });
      blocks.push(...rows);
      totalRows += rows.length;
    }
  }

  if (totalRows === 0) {
    warnings.push('工作簿中没有可提取的单元格内容（所有工作表均为空）。');
  }

  return buildParsedDocument({
    format: 'xlsx',
    parser: 'exceljs',
    blocks,
    warnings,
    sheetNames,
    metadata: { sheets: sheetNames, rowCount: totalRows },
  });
}
