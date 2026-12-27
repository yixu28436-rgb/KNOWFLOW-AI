import { describe, expect, it } from 'vitest';
import { parseDocument } from '../src/index.ts';
import { findCjkFont, makePdf } from './fixtures.ts';

describe('PDF parsing (unpdf / pdf.js)', () => {
  it('extracts text per page with 1-based page locators', async () => {
    const pdf = await makePdf(
      ['Quarterly Report 2026\nRevenue grew 15% year over year.', 'Second page about ETF allocation and risk.'],
      { title: 'Quarterly Report' },
    );
    const doc = await parseDocument(pdf, { extension: 'pdf' });
    expect(doc.format).toBe('pdf');
    expect(doc.status).toBe('complete');
    expect(doc.parser).toContain('unpdf');
    expect(doc.pageCount).toBe(2);
    expect(doc.title).toBe('Quarterly Report');
    expect(doc.blocks).toHaveLength(2);
    expect(doc.blocks[0]).toMatchObject({
      type: 'paragraph',
      locator: { page: 1 },
    });
    expect(doc.blocks[0]?.text).toContain('Quarterly Report 2026');
    expect(doc.blocks[1]).toMatchObject({ locator: { page: 2 } });
    expect(doc.blocks[1]?.text).toContain('ETF allocation');
    expect(doc.language).toBe('en');
  });

  it.skipIf(findCjkFont() === null)('extracts Chinese text embedded with a CJK font', async () => {
    const pdf = await makePdf(['季度报告：营业收入同比增长 15%。', '第二页：ETF 资产配置与风险管理。'], {
      cjk: true,
      title: '季度报告',
    });
    const doc = await parseDocument(pdf, { extension: 'pdf' });
    expect(doc.language).toBe('zh');
    expect(doc.blocks).toHaveLength(2);
    expect(doc.blocks[0]?.text).toContain('季度报告');
    expect(doc.blocks[1]?.text).toContain('资产配置');
    expect(doc.blocks[1]?.locator.page).toBe(2);
  });

  it('rejects password-protected PDFs with ENCRYPTED_FILE', async () => {
    const pdf = await makePdf(['Secret content that should not be readable'], { encrypted: true });
    await expect(parseDocument(pdf, { extension: 'pdf' })).rejects.toMatchObject({
      name: 'DocumentParseError',
      code: 'ENCRYPTED_FILE',
      format: 'pdf',
    });
    try {
      await parseDocument(pdf, { extension: 'pdf' });
    } catch (error) {
      expect((error as Error).message).toMatch(/加密/);
    }
  });

  it('rejects a corrupt PDF with CORRUPT_FILE', async () => {
    const corrupt = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nthis is not a valid pdf body');
    await expect(parseDocument(corrupt, { extension: 'pdf' })).rejects.toMatchObject({
      code: 'CORRUPT_FILE',
    });
  });

  it('returns partial (not an error) for a text-less / scanned PDF', async () => {
    const pdf = await makePdf(['']);
    const doc = await parseDocument(pdf, { extension: 'pdf' });
    expect(doc.status).toBe('partial');
    expect(doc.blocks).toHaveLength(0);
    expect(doc.pageCount).toBe(1);
    expect(doc.warnings.join('')).toContain('未提取到文本');
  });

  it('handles extension alias and byte input types', async () => {
    const pdf = await makePdf(['Alias check']);
    const bytes = new Uint8Array(pdf);
    const doc = await parseDocument(bytes, { extension: '.PDF' });
    expect(doc.text).toContain('Alias check');
  });
});
