import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { describe, expect, it } from 'vitest';
import { parseDocument } from '../src/index.ts';
import { makeDocx, makePptx, makeXlsx } from './fixtures.ts';

const OLE_HEADER = Buffer.from('d0cf11e0a1b11ae1', 'hex');

describe('DOCX parsing (OOXML)', () => {
  it('extracts headings with paths, paragraphs, lists and tables with paragraph anchors', async () => {
    const doc = await parseDocument(await makeDocx(), {
      extension: 'docx',
      mimeType: 'application/octet-stream',
    });
    expect(doc.format).toBe('docx');
    expect(doc.status).toBe('complete');
    expect(doc.parser).toBe('ooxml-docx');
    expect(doc.title).toBe('季度报告');
    expect(doc.pageCount).toBeNull();

    const heading1 = doc.blocks[0];
    expect(heading1).toMatchObject({
      type: 'heading',
      text: '季度报告',
      headingLevel: 1,
      heading: '季度报告',
      locator: { paragraph: 1, heading: '季度报告' },
    });

    const body = doc.blocks.find((block) => block.text.includes('营业收入同比增长'));
    expect(body).toMatchObject({
      type: 'paragraph',
      heading: '季度报告',
      locator: { paragraph: 2, heading: '季度报告' },
    });

    const heading2 = doc.blocks.find((block) => block.text === '核心结论');
    expect(heading2).toMatchObject({
      type: 'heading',
      headingLevel: 2,
      heading: '季度报告 > 核心结论',
      locator: { paragraph: 3 },
    });

    const lists = doc.blocks.filter((block) => block.type === 'list');
    expect(lists).toHaveLength(2);
    expect(lists[0]?.text).toBe('第一条结论：收入增长。');
    expect(lists[0]?.heading).toBe('季度报告 > 核心结论');
    expect(lists[0]?.locator.paragraph).toBe(4);
    expect(lists[1]?.locator.paragraph).toBe(5);

    const tables = doc.blocks.filter((block) => block.type === 'table');
    expect(tables).toHaveLength(2);
    expect(tables[0]?.text).toBe('指标 | 数值');
    expect(tables[0]?.locator).toMatchObject({ rowStart: 1, rowEnd: 1, paragraph: 6 });
    expect(tables[1]?.text).toBe('收入增速 | 15%');
    expect(tables[1]?.locator).toMatchObject({ rowStart: 2, rowEnd: 2 });

    const appendix = doc.blocks.find((block) => block.text === '附录');
    expect(appendix).toMatchObject({
      type: 'heading',
      headingLevel: 1,
      heading: '附录',
      locator: { paragraph: 7 },
    });
    expect(doc.blocks.at(-1)).toMatchObject({
      type: 'paragraph',
      text: '附录内容：风险管理与资产配置。',
      heading: '附录',
      locator: { paragraph: 8 },
    });
    // Paragraph anchors are 1-based and increase through the body.
    const paragraphAnchors = doc.blocks
      .filter((block) => block.type !== 'table')
      .map((block) => block.locator.paragraph ?? 0);
    expect(paragraphAnchors).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('returns partial for an empty DOCX', async () => {
    const doc = await parseDocument(await makeDocx({ empty: true }), { extension: 'docx' });
    expect(doc.status).toBe('partial');
    expect(doc.blocks).toHaveLength(0);
    expect(doc.warnings.join('')).toContain('未从文件中提取到文本');
  });

  it('rejects encrypted/legacy OLE containers with ENCRYPTED_FILE', async () => {
    const bytes = Buffer.concat([OLE_HEADER, Buffer.alloc(512, 1)]);
    await expect(parseDocument(bytes, { extension: 'docx' })).rejects.toMatchObject({
      code: 'ENCRYPTED_FILE',
    });
  });

  it('rejects corrupt DOCX bytes with CORRUPT_FILE', async () => {
    await expect(parseDocument(Buffer.from('not a zip at all'), { extension: 'docx' })).rejects.toMatchObject({
      code: 'CORRUPT_FILE',
    });
    // A valid ZIP that is not a DOCX must not be reported as success.
    const zip = new JSZip();
    zip.file('hello.txt', 'hi');
    const notDocx = await zip.generateAsync({ type: 'nodebuffer' });
    await expect(parseDocument(notDocx, { extension: 'docx' })).rejects.toMatchObject({
      code: 'CORRUPT_FILE',
    });
  });
});

describe('XLSX parsing (ExcelJS)', () => {
  it('extracts sheet names, rows and row ranges', async () => {
    const doc = await parseDocument(await makeXlsx(), { extension: 'xlsx' });
    expect(doc.format).toBe('xlsx');
    expect(doc.status).toBe('complete');
    expect(doc.parser).toBe('exceljs');
    expect(doc.sheetNames).toEqual(['销售数据', '投资组合']);
    expect(doc.pageCount).toBeNull();

    const headings = doc.blocks.filter((block) => block.type === 'heading');
    expect(headings.map((block) => block.text)).toEqual(['销售数据', '投资组合']);
    expect(headings[0]).toMatchObject({
      heading: '销售数据',
      headingLevel: 1,
      locator: { sheet: '销售数据' },
    });

    const rows = doc.blocks.filter((block) => block.type === 'table');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({
      text: '产品\t销量\t备注',
      heading: '销售数据',
      locator: { sheet: '销售数据', rowStart: 1, rowEnd: 1 },
    });
    expect(rows[1]).toMatchObject({
      text: '苹果\t120\t华北',
      locator: { sheet: '销售数据', rowStart: 2, rowEnd: 2 },
    });
    expect(rows[2]).toMatchObject({
      text: '香蕉\t80\t华东',
      locator: { rowStart: 3, rowEnd: 3 },
    });
    expect(rows[3]).toMatchObject({
      text: '代码\t权重',
      heading: '投资组合',
      locator: { sheet: '投资组合', rowStart: 1, rowEnd: 1 },
    });
    expect(rows[4]).toMatchObject({
      text: 'ETF-300\t0.4',
      locator: { sheet: '投资组合', rowStart: 2, rowEnd: 2 },
    });
  });

  it('returns partial for an empty workbook and handles sparse rows', async () => {
    const workbook = new ExcelJS.Workbook();
    const empty = workbook.addWorksheet('空表');
    empty.getCell('A1').value = '';
    const emptyDoc = await parseDocument(Buffer.from(await workbook.xlsx.writeBuffer()), {
      extension: 'xlsx',
    });
    expect(emptyDoc.status).toBe('partial');
    expect(emptyDoc.blocks).toHaveLength(0);
    expect(emptyDoc.warnings.join('')).toContain('没有可提取');

    const sparse = new ExcelJS.Workbook();
    const sheet = sparse.addWorksheet('稀疏');
    sheet.getCell('A1').value = '名称';
    sheet.getCell('C1').value = '备注';
    sheet.getCell('A3').value = '苹果';
    sheet.getCell('C3').value = '甜';
    const doc = await parseDocument(Buffer.from(await sparse.xlsx.writeBuffer()), {
      extension: 'xlsx',
    });
    const rows = doc.blocks.filter((block) => block.type === 'table');
    expect(rows.map((row) => row.text)).toEqual(['名称\t\t备注', '苹果\t\t甜']);
    // Excel row numbers must survive skipped blank row 2.
    expect(rows.map((row) => row.locator.rowStart)).toEqual([1, 3]);
  });

  it('rejects corrupt and encrypted XLSX', async () => {
    await expect(parseDocument(Buffer.from('PK\u0003\u0004broken'), { extension: 'xlsx' })).rejects.toMatchObject({
      code: 'CORRUPT_FILE',
    });
    await expect(
      parseDocument(Buffer.concat([OLE_HEADER, Buffer.alloc(256, 2)]), { extension: 'xlsx' }),
    ).rejects.toMatchObject({ code: 'ENCRYPTED_FILE' });
  });
});

describe('PPTX parsing (OOXML)', () => {
  it('extracts slides in order with slide numbers, titles, bullets and tables', async () => {
    const doc = await parseDocument(await makePptx(), { extension: 'pptx' });
    expect(doc.format).toBe('pptx');
    expect(doc.status).toBe('complete');
    expect(doc.parser).toBe('ooxml-pptx');
    expect(doc.slideCount).toBe(2);
    expect(doc.title).toBe('2026 年度总结');
    expect(doc.pageCount).toBeNull();

    expect(doc.blocks[0]).toMatchObject({
      type: 'heading',
      text: '2026 年度总结',
      heading: '2026 年度总结',
      headingLevel: 1,
      locator: { slide: 1, paragraph: 1, heading: '2026 年度总结' },
    });
    const slide1Bullets = doc.blocks.filter(
      (block) => block.locator.slide === 1 && block.type === 'list',
    );
    expect(slide1Bullets.map((block) => block.text)).toEqual([
      '营业收入同比增长 15%',
      '第二点：风险管理加强',
    ]);
    for (const block of slide1Bullets) {
      expect(block.heading).toBe('2026 年度总结');
      expect(block.locator.slide).toBe(1);
    }
    expect(slide1Bullets[0]?.locator.paragraph).toBe(2);
    expect(slide1Bullets[1]?.locator.paragraph).toBe(3);

    const tables = doc.blocks.filter((block) => block.type === 'table');
    expect(tables.map((block) => block.text)).toEqual(['指标 | 数值', '收入 | 100']);
    expect(tables[0]).toMatchObject({ locator: { slide: 1 }, heading: '2026 年度总结' });

    const slide2 = doc.blocks.filter((block) => block.locator.slide === 2);
    expect(slide2[0]).toMatchObject({
      type: 'heading',
      text: '风险提示',
      heading: '风险提示',
      locator: { slide: 2, paragraph: 1 },
    });
    expect(slide2[1]).toMatchObject({
      type: 'paragraph',
      text: '市场波动可能影响收益，请关注资产配置。',
      heading: '风险提示',
      locator: { slide: 2, paragraph: 2 },
    });
    // Every block carries a slide locator; no fabricated page numbers.
    expect(doc.blocks.every((block) => block.locator.slide !== undefined)).toBe(true);
    expect(doc.blocks.every((block) => block.locator.page === undefined)).toBe(true);
  });

  it('returns partial for a deck with no textual content', async () => {
    const empty = new PptxGenJS();
    empty.layout = 'LAYOUT_16x9';
    empty.addSlide();
    const bytes = Buffer.from((await empty.write({ outputType: 'nodebuffer' })) as Uint8Array);
    const doc = await parseDocument(bytes, { extension: 'pptx' });
    expect(doc.status).toBe('partial');
    expect(doc.blocks).toHaveLength(0);
    expect(doc.slideCount).toBe(1);
    expect(doc.warnings.join('')).toContain('没有可提取的文本');
  });

  it('rejects corrupt PPTX and non-presentation ZIPs', async () => {
    await expect(parseDocument(Buffer.from('junk'), { extension: 'pptx' })).rejects.toMatchObject({
      code: 'CORRUPT_FILE',
    });
    const zip = new JSZip();
    zip.file('ppt/readme.txt', 'nothing');
    const notPptx = await zip.generateAsync({ type: 'nodebuffer' });
    await expect(parseDocument(notPptx, { extension: 'pptx' })).rejects.toMatchObject({
      code: 'CORRUPT_FILE',
    });
  });
});
