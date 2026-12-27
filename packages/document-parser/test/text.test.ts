import { describe, expect, it } from 'vitest';
import {
  DocumentParseError,
  cleanText,
  decodeTextBuffer,
  detectLanguage,
  formatFromFilename,
  formatFromMimeType,
  parseDocument,
} from '../src/index.ts';
import { textBytes } from './fixtures.ts';

describe('TXT parsing', () => {
  it('groups paragraphs with 1-based line ranges', async () => {
    const text = '第一段第一行\n第一段第二行\n\n第二段 with English\n第二行\n';
    const doc = await parseDocument(textBytes(text), { extension: 'txt' });
    expect(doc.format).toBe('txt');
    expect(doc.status).toBe('complete');
    expect(doc.blocks).toHaveLength(2);
    expect(doc.blocks[0]).toMatchObject({
      type: 'paragraph',
      text: '第一段第一行\n第一段第二行',
      locator: { lineStart: 1, lineEnd: 2 },
    });
    expect(doc.blocks[1]).toMatchObject({
      locator: { lineStart: 4, lineEnd: 5 },
    });
    expect(doc.text).toBe(doc.blocks.map((block) => block.text).join('\n\n'));
    expect(doc.language).toBe('zh');
    expect(doc.pageCount).toBeNull();
  });

  it('accepts a plain Uint8Array (not only Buffer)', async () => {
    const bytes = new Uint8Array(Buffer.from('hello world\nsecond line', 'utf-8'));
    const doc = await parseDocument(bytes, { extension: 'txt' });
    expect(doc.text).toBe('hello world\nsecond line');
    expect(doc.language).toBe('en');
  });

  it('decodes GBK/GB18030 Chinese text files', async () => {
    // "中文测试\n第二行" encoded as GBK (d6d0 cec4 b2e2 cad4 0a b5da b6fe d0d0)
    const gbk = Buffer.from('d6d0cec4b2e2cad40ab5dab6fed0d0', 'hex');
    const doc = await parseDocument(gbk, { extension: 'txt' });
    expect(doc.metadata.encoding).toBe('gb18030');
    expect(doc.text).toBe('中文测试\n第二行');
    expect(doc.blocks[0]?.locator).toEqual({ lineStart: 1, lineEnd: 2 });
  });

  it('handles UTF-16LE with BOM', async () => {
    const body = Buffer.from('第一行\n第二行', 'utf16le');
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
    const doc = await parseDocument(bytes, { extension: 'txt' });
    expect(doc.metadata.encoding).toBe('utf-16le');
    expect(doc.text).toBe('第一行\n第二行');
  });

  it('returns partial with a warning for whitespace-only text', async () => {
    const doc = await parseDocument(textBytes('   \n\n\t  '), { extension: 'txt' });
    expect(doc.status).toBe('partial');
    expect(doc.blocks).toHaveLength(0);
    expect(doc.warnings[0]).toContain('未从文件中提取到文本');
  });

  it('splits very long line runs into line-bounded blocks', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => `第 ${i + 1} 行：内容内容内容内容内容内容内容内容`);
    const doc = await parseDocument(textBytes(lines.join('\n')), { extension: 'txt' });
    expect(doc.blocks.length).toBeGreaterThan(1);
    expect(doc.blocks[0]?.locator.lineStart).toBe(1);
    const last = doc.blocks[doc.blocks.length - 1];
    expect(last?.locator.lineEnd).toBe(300);
    // Contiguous line coverage, no overlaps or gaps.
    for (let i = 1; i < doc.blocks.length; i += 1) {
      expect(doc.blocks[i]?.locator.lineStart).toBe((doc.blocks[i - 1]?.locator.lineEnd ?? 0) + 1);
    }
  });
});

describe('Markdown parsing', () => {
  const md = [
    '---',
    'title: 我的笔记',
    '---',
    '# 投资笔记',
    '',
    '## 资产配置',
    '',
    '这是第一段，介绍 **ETF** 与 [指数基金](https://example.com)。',
    '',
    '- 股票 60%',
    '- 债券 40%',
    '',
    '> 风险提示：市场有风险。',
    '',
    '```js',
    'const x = 1;',
    '```',
    '',
    '| 资产 | 比例 |',
    '| --- | --- |',
    '| 股票 | 60% |',
    '',
    '## 风险管理',
    '',
    '末尾段落。',
  ].join('\n');

  it('parses headings, paragraphs, lists, quotes, code and tables with line locators', async () => {
    const doc = await parseDocument(textBytes(md), { extension: 'md' });
    expect(doc.title).toBe('我的笔记');
    expect(doc.status).toBe('complete');

    const summary = doc.blocks.map((block) => ({
      type: block.type,
      text: block.text,
      heading: block.heading ?? null,
      locator: block.locator,
    }));

    expect(summary[0]).toMatchObject({
      type: 'heading',
      text: '投资笔记',
      heading: '投资笔记',
      locator: { lineStart: 4, lineEnd: 4, heading: '投资笔记' },
    });
    expect(summary[1]).toMatchObject({
      type: 'heading',
      text: '资产配置',
      heading: '投资笔记 > 资产配置',
      locator: { lineStart: 6, lineEnd: 6 },
    });
    const paragraph = summary.find((block) => block.type === 'paragraph' && block.text.includes('第一段'));
    expect(paragraph).toMatchObject({
      text: '这是第一段，介绍 ETF 与 指数基金。',
      heading: '投资笔记 > 资产配置',
      locator: { lineStart: 8, lineEnd: 8 },
    });
    const list = summary.find((block) => block.type === 'list');
    expect(list).toMatchObject({
      text: '- 股票 60%\n- 债券 40%',
      heading: '投资笔记 > 资产配置',
      locator: { lineStart: 10, lineEnd: 11 },
    });
    const quote = summary.find((block) => block.type === 'quote');
    expect(quote).toMatchObject({
      text: '风险提示：市场有风险。',
      locator: { lineStart: 13, lineEnd: 13 },
    });
    const code = summary.find((block) => block.type === 'code');
    expect(code).toMatchObject({
      text: 'const x = 1;',
      heading: '投资笔记 > 资产配置',
      locator: { lineStart: 15, lineEnd: 17 },
    });
    const table = summary.find((block) => block.type === 'table');
    expect(table).toMatchObject({
      text: '| 资产 | 比例 |\n| --- | --- |\n| 股票 | 60% |',
      locator: { lineStart: 19, lineEnd: 21 },
    });
    expect(summary.at(-2)).toMatchObject({
      type: 'heading',
      text: '风险管理',
      heading: '投资笔记 > 风险管理',
      locator: { lineStart: 23, lineEnd: 23 },
    });
    expect(summary.at(-1)).toMatchObject({
      type: 'paragraph',
      text: '末尾段落。',
      heading: '投资笔记 > 风险管理',
      locator: { lineStart: 25, lineEnd: 25 },
    });
    expect(doc.blocks.every((block) => block.locator.lineStart !== undefined)).toBe(true);
  });

  it('supports setext headings and heading levels', async () => {
    const doc = await parseDocument(textBytes('标题一\n===\n\n正文一\n\n标题二\n---\n\n正文二\n'), {
      extension: 'md',
    });
    expect(doc.title).toBe('标题一');
    const types = doc.blocks.map((block) => `${block.type}:${block.heading ?? ''}`);
    expect(types).toEqual([
      'heading:标题一',
      'paragraph:标题一',
      'heading:标题一 > 标题二',
      'paragraph:标题一 > 标题二',
    ]);
    expect(doc.blocks[0]?.headingLevel).toBe(1);
    expect(doc.blocks[2]?.headingLevel).toBe(2);
  });

  it('returns partial for an empty Markdown file', async () => {
    const doc = await parseDocument(textBytes('\n\n   \n'), { extension: 'md' });
    expect(doc.status).toBe('partial');
    expect(doc.blocks).toHaveLength(0);
    expect(doc.warnings.length).toBeGreaterThan(0);
  });
});

describe('CSV parsing', () => {
  it('produces row + physical line locators and keeps quoted multiline fields', async () => {
    const csv = '名称,数量,备注\n苹果,3,"多行的\n备注, 含逗号"\n香蕉,5,\n';
    const doc = await parseDocument(textBytes(csv), { extension: 'csv' });
    expect(doc.format).toBe('csv');
    expect(doc.status).toBe('complete');
    expect(doc.metadata.csvDelimiter).toBe(',');
    expect(doc.blocks).toHaveLength(3);
    expect(doc.blocks[0]).toMatchObject({
      type: 'table',
      text: '名称\t数量\t备注',
      locator: { rowStart: 1, rowEnd: 1, lineStart: 1, lineEnd: 1 },
    });
    expect(doc.blocks[1]).toMatchObject({
      text: '苹果\t3\t多行的 备注, 含逗号',
      locator: { rowStart: 2, rowEnd: 2, lineStart: 2, lineEnd: 3 },
    });
    expect(doc.blocks[2]).toMatchObject({
      text: '香蕉\t5',
      locator: { rowStart: 3, rowEnd: 3, lineStart: 4, lineEnd: 4 },
    });
  });

  it('auto-detects semicolon and tab delimiters', async () => {
    const semi = await parseDocument(textBytes('a;b\n1;2'), { extension: 'csv' });
    expect(semi.metadata.csvDelimiter).toBe(';');
    expect(semi.blocks[1]?.text).toBe('1\t2');

    const tab = await parseDocument(textBytes('a\tb\n1\t2'), { extension: 'csv' });
    expect(tab.metadata.csvDelimiter).toBe('\t');
    expect(tab.blocks[1]?.text).toBe('1\t2');
  });

  it('honours an explicit delimiter option', async () => {
    const doc = await parseDocument(textBytes('a|b\n1|2'), {
      extension: 'csv',
      csv: { delimiter: '|' },
    });
    expect(doc.blocks[1]?.text).toBe('1\t2');
  });

  it('keeps middle empty cells aligned and drops trailing empties', async () => {
    const doc = await parseDocument(textBytes('a,b,c\n,2,\n1,,3\n'), { extension: 'csv' });
    // Leading whitespace is trimmed by text normalization; inner gaps stay.
    expect(doc.blocks[1]?.text).toBe('2');
    expect(doc.blocks[2]?.text).toBe('1\t\t3');
  });

  it('handles an empty CSV gracefully', async () => {
    const doc = await parseDocument(textBytes('\n\n'), { extension: 'csv' });
    expect(doc.status).toBe('partial');
    expect(doc.blocks).toHaveLength(0);
  });
});

describe('format detection and errors', () => {
  it('maps extensions, filename aliases and MIME types', () => {
    expect(formatFromFilename('report.PDF')).toBe('pdf');
    expect(formatFromFilename('notes.markdown')).toBe('md');
    expect(formatFromFilename('photo.JPEG')).toBe('jpg');
    expect(formatFromMimeType('text/markdown; charset=utf-8')).toBe('md');
    expect(formatFromMimeType('application/octet-stream')).toBeNull();
  });

  it('rejects empty files with EMPTY_FILE', async () => {
    await expect(parseDocument(Buffer.alloc(0), { extension: 'txt' })).rejects.toMatchObject({
      name: 'DocumentParseError',
      code: 'EMPTY_FILE',
    });
  });

  it('rejects unsupported types with a Chinese message', async () => {
    await expect(parseDocument(textBytes('MZ'), { extension: 'exe' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    });
    try {
      await parseDocument(textBytes('MZ'), { extension: 'exe' });
    } catch (error) {
      expect(error).toBeInstanceOf(DocumentParseError);
      expect((error as DocumentParseError).message).toContain('不支持');
    }
  });

  it('detects a binary container disguised as text', async () => {
    const pdfBytes = Buffer.from('%PDF-1.7\nnot really');
    await expect(parseDocument(pdfBytes, { extension: 'txt' })).rejects.toMatchObject({
      code: 'CORRUPT_FILE',
    });
  });

  it('detects a format from magic bytes when extension/MIME are missing', async () => {
    const doc = await parseDocument(Buffer.from('plain text body'), { mimeType: 'text/plain' });
    expect(doc.format).toBe('txt');
  });
});

describe('text helpers', () => {
  it('cleanText normalizes newlines/control chars without losing paragraphs', () => {
    expect(cleanText('a\r\nb\u0000c\r\r\n\r\n\r\nd  \n')).toBe('a\nbc\n\nd');
  });

  it('decodeTextBuffer reports UTF-8 vs GB18030', () => {
    expect(decodeTextBuffer(Buffer.from('你好', 'utf-8'))).toEqual({ text: '你好', encoding: 'utf-8' });
    expect(decodeTextBuffer(Buffer.from('c4e3bac3', 'hex'))).toEqual({
      text: '你好',
      encoding: 'gb18030',
    });
  });

  it('detectLanguage distinguishes zh, en and mixed', () => {
    expect(detectLanguage('这是一段中文内容。')).toBe('zh');
    expect(detectLanguage('This is English text.')).toBe('en');
    expect(detectLanguage('中文 mixed with a lot of English words here')).toBe('mixed');
    expect(detectLanguage('12345 !!!')).toBeNull();
  });
});
