/**
 * Synthetic fixture builders for the document-parser test suite.
 * Everything is generated at test time — no binary fixtures are committed.
 *
 * Fixture libraries (pdfkit, docx, exceljs, pptxgenjs, sharp) are root
 * devDependencies; they are only imported by tests, never by runtime code.
 */
import { existsSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import ExcelJS from 'exceljs';
import PptxGenJS from 'pptxgenjs';
import JSZip from 'jszip';
import sharp from 'sharp';

/** Noto CJK TTC available on this device; used for Chinese PDF/OCR fixtures. */
const CJK_FONT_CANDIDATES = [
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
];

export function findCjkFont(): string | null {
  return CJK_FONT_CANDIDATES.find((candidate) => existsSync(candidate)) ?? null;
}

/** Register font name used by PDFKit; Noto TTC needs its PostScript name. */
function cjkPdfFont(): { path: string; postscript: string } | null {
  const noto = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc';
  if (existsSync(noto)) return { path: noto, postscript: 'NotoSansCJKsc-Regular' };
  const wqy = '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc';
  if (existsSync(wqy)) return { path: wqy, postscript: 'WenQuanYiZenHei' };
  return null;
}

export type MakePdfOptions = {
  /** Adds Chinese text using an embedded CJK font. Returns null font if unavailable. */
  cjk?: boolean;
  encrypted?: boolean;
  title?: string;
};

/** Build a PDF with one text string per page. */
export async function makePdf(pages: string[], options: MakePdfOptions = {}): Promise<Buffer> {
  const font = options.cjk ? cjkPdfFont() : null;
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      ...(options.encrypted ? { userPassword: 'secret-password', ownerPassword: 'owner-password' } : {}),
      ...(options.title ? { info: { Title: options.title } } : {}),
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    if (font) doc.registerFont('cjk', font.path, font.postscript);
    pages.forEach((text, index) => {
      if (index > 0) doc.addPage();
      if (font && options.cjk) {
        doc.font('cjk').fontSize(14).text(text);
      } else {
        doc.font('Helvetica').fontSize(14).text(text);
      }
    });
    doc.end();
  });
}

export type MakeDocxOptions = { title?: string; empty?: boolean };

/** Build a DOCX with H1/H2 headings, paragraphs, list items, a table and core title. */
export async function makeDocx(options: MakeDocxOptions = {}): Promise<Buffer> {
  const children = options.empty
    ? []
    : [
        new Paragraph({ text: '季度报告', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({
          children: [new TextRun('本季度营业收入同比增长 15%，主要来自核心产品线。')],
        }),
        new Paragraph({ text: '核心结论', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({ text: '第一条结论：收入增长。', bullet: { level: 0 } }),
        new Paragraph({ text: '第二条结论：成本保持稳定。', bullet: { level: 0 } }),
        new Paragraph({
          children: [new TextRun('普通段落，包含 English words and 数字 42。')],
        }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({
              children: [
                new TableCell({ children: [new Paragraph('指标')] }),
                new TableCell({ children: [new Paragraph('数值')] }),
              ],
            }),
            new TableRow({
              children: [
                new TableCell({ children: [new Paragraph('收入增速')] }),
                new TableCell({ children: [new Paragraph('15%')] }),
              ],
            }),
          ],
        }),
        new Paragraph({ text: '附录', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '附录内容：风险管理与资产配置。' }),
      ];
  const doc = new Document({
    title: options.title ?? '季度报告测试文档',
    creator: 'KnowFlow tests',
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}

/** Build an XLSX with two sheets (Chinese sheet names, numbers and text). */
export async function makeXlsx(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sales = workbook.addWorksheet('销售数据');
  sales.addRow(['产品', '销量', '备注']);
  sales.addRow(['苹果', 120, '华北']);
  sales.addRow(['香蕉', 80, '华东']);
  const portfolio = workbook.addWorksheet('投资组合');
  portfolio.addRow(['代码', '权重']);
  portfolio.addRow(['ETF-300', '0.4']);
  const data = await workbook.xlsx.writeBuffer();
  return Buffer.from(data);
}

/** Build a PPTX with two slides: titles, bullets, a table and a paragraph. */
export async function makePptx(): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9';
  pptx.title = '2026 年度总结';

  const slide1 = pptx.addSlide();
  slide1.addText('2026 年度总结', { placeholder: 'title' });
  slide1.addText('营业收入同比增长 15%', {
    x: 0.6,
    y: 1.5,
    w: 8.5,
    h: 0.6,
    fontSize: 18,
    bullet: true,
  });
  slide1.addText('第二点：风险管理加强', {
    x: 0.6,
    y: 2.2,
    w: 8.5,
    h: 0.6,
    fontSize: 18,
    bullet: true,
  });
  slide1.addTable(
    [
      ['指标', '数值'],
      ['收入', '100'],
    ],
    { x: 0.6, y: 3.2, w: 6 },
  );

  const slide2 = pptx.addSlide();
  slide2.addText('风险提示', { placeholder: 'title' });
  slide2.addText('市场波动可能影响收益，请关注资产配置。', {
    x: 0.6,
    y: 1.5,
    w: 8.5,
    h: 0.6,
    fontSize: 18,
  });

  const out = await pptx.write({ outputType: 'nodebuffer' });
  // PptxGenJS does not emit title placeholders for addText(), so patch the
  // first shape of each slide into a real title placeholder (as PowerPoint does).
  // This lets tests cover title detection/heading paths from actual OOXML.
  const zip = await JSZip.loadAsync(Buffer.from(out as Uint8Array));
  for (const path of ['ppt/slides/slide1.xml', 'ppt/slides/slide2.xml']) {
    const xml = await zip.file(path)?.async('string');
    if (!xml) continue;
    zip.file(
      path,
      xml.replace(
        '<p:nvSpPr><p:cNvPr id="2" name="Text 0"></p:cNvPr><p:cNvSpPr/><p:nvPr></p:nvPr></p:nvSpPr>',
        '<p:nvSpPr><p:cNvPr id="2" name="Text 0"></p:cNvPr><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>',
      ),
    );
  }
  return zip.generateAsync({ type: 'nodebuffer' }) as Promise<Buffer>;
}

/**
 * Render a white PNG/JPEG with large Chinese + English text for real OCR tests.
 * Falls back to English-only text when no CJK font is installed.
 */
export async function makeTextImage(format: 'png' | 'jpg'): Promise<Buffer> {
  const hasCjk = findCjkFont() !== null;
  const cjkLine = hasCjk
    ? '<text x="40" y="105" font-family="Noto Sans CJK SC, WenQuanYi Zen Hei, sans-serif" font-size="56" fill="#111">知识库测试 2026</text>'
    : '';
  const englishY = hasCjk ? 205 : 120;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="340">
  <rect width="100%" height="100%" fill="white"/>
  ${cjkLine}
  <text x="40" y="${englishY}" font-family="Liberation Sans, DejaVu Sans, sans-serif" font-size="52" fill="#111">KnowFlow OCR Test</text>
</svg>`;
  const pipeline = sharp(Buffer.from(svg));
  if (format === 'png') return pipeline.png().toBuffer();
  return pipeline.jpeg({ quality: 95 }).toBuffer();
}

/** Plain-text fixture bytes. */
export function textBytes(text: string): Buffer {
  return Buffer.from(text, 'utf-8');
}
