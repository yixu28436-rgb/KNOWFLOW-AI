#!/usr/bin/env node
/**
 * Generate the synthetic E2E fixtures (no real user data) under
 * tests/e2e/fixtures/. The generated files are small and checked in so the
 * Playwright suite and CI do not need to regenerate them; re-run this script
 * after changing fixture content.
 *
 *   node scripts/e2e/make-fixtures.mjs
 *
 * Uses dev dependencies already present in the workspace (pdfkit, docx,
 * pptxgenjs, sharp) plus exceljs from @knowflow/document-parser (the parser's
 * own dependency) for XLSX. PNG/JPG fixtures contain large English text for
 * Tesseract OCR; Chinese is covered by txt/md/csv fixtures.
 */
import { createRequire } from 'node:module';
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixturesDir = join(repoRoot, 'tests/e2e/fixtures');
const filesDir = join(fixturesDir, 'files');
const invalidDir = join(fixturesDir, 'invalid');
mkdirSync(filesDir, { recursive: true });
mkdirSync(invalidDir, { recursive: true });

const { default: PDFDocument } = await import('pdfkit');
const { Document, Packer, Paragraph, TextRun, HeadingLevel } = await import('docx');
const { default: PptxGenJS } = await import('pptxgenjs');
const { default: sharp } = await import('sharp');
const parserRequire = createRequire(join(repoRoot, 'packages/document-parser/package.json'));
const ExcelJS = parserRequire('exceljs');

const write = (rel, content) => {
  const path = join(fixturesDir, rel);
  writeFileSync(path, content);
  return path;
};

// ---------------------------------------------------------------------------
// Text formats (UTF-8; Chinese + unique ASCII tokens for deterministic search)
// ---------------------------------------------------------------------------
write(
  'files/investment-notes.md',
  `# 投资笔记：ETF 资产配置

> 合成测试资料 · KnowFlowE2EAlpha

## 核心资产配置

长期投资组合采用 **股债平衡** 思路：股票 ETF 60%，债券 ETF 40%。每年年初做一次再平衡，当偏离目标超过 5 个百分点时提前调整。

## 再平衡阈值

再平衡阈值设定为 5 个百分点。触发后优先使用新增资金补足低配资产，减少不必要的卖出。

## 风险管理

- 单一行业 ETF 占比不超过 15%
- 保留 6 个月生活费的现金缓冲
- 每季度复盘一次回撤与波动

关键词：ETF、资产配置、再平衡、风险管理。唯一标记：KnowFlowE2EAlpha。
`,
);

write(
  'files/meeting-notes.txt',
  `项目周会纪要（合成测试资料）
日期：2026-12-21
唯一标记：KnowFlowE2EBeta

议题一：知识库导入流程
本周完成 PDF、DOCX、XLSX、PPTX 与图片的导入验证，解析失败时会保留原件并给出错误提示。

议题二：检索体验
关键词检索需要覆盖中文短语；语义检索依赖 Embedding 模型，未配置时应当给出清晰提示，而不是伪造结果。

议题三：下一步
补充复习卡片、知识图谱与备份恢复的验收用例。所有演示数据均为合成数据。
`,
);

write(
  'files/holdings.csv',
  `Symbol,Name,Weight,Note
510300,沪深300ETF,30%,核心宽基 KnowFlowE2ECsv
510500,中证500ETF,15%,中小盘补充
511010,国债ETF,40%,债券底仓
000012,现金管理,15%,流动性储备
`,
);

write(
  'files/rag-knowledge.md',
  `# KnowFlow E2E 再平衡规则

KnowFlowE2ERag

## 规则正文

KnowFlow E2E 再平衡规则：目标股票仓位为 60%，债券仓位为 40%。当股票仓位偏离目标超过 5 个百分点时触发再平衡。每月最后一个交易日检查一次仓位。

## 补充说明

再平衡操作优先通过新增资金完成，以降低交易成本；若偏离超过 10 个百分点，则必须执行卖出并买入的完整再平衡。该规则由投资委员会每季度复核一次。

## 示例

若股票仓位升至 67%，相对 60% 的目标偏离 7 个百分点，触发再平衡，将股票仓位调回 60% 附近。
`,
);

write(
  'files/reading-notes.markdown',
  `# 读书笔记：学习的方法

合成测试资料，使用 .markdown 扩展名。唯一标记：KnowFlowE2EMarkdown。

- 主动回忆比反复阅读更有效
- 间隔重复有助于长期记忆
- 用自己的话复述概念，并记录来源
`,
);

write(
  'files/xss-markdown.md',
  `# 安全测试：XSS 与 Markdown 渲染

唯一标记：KnowFlowE2EXss。

正常段落：这段文字应当被安全渲染。

<script>window.__knowflowXss = 'script';</script>

<img src="x" onerror="window.__knowflowXss = 'img'">

[危险链接](javascript:window.__knowflowXss='link')

<iframe src="javascript:alert(1)"></iframe>

<svg onload="window.__knowflowXss='svg'"></svg>

结束段落：KnowFlowE2EXss。
`,
);

// ---------------------------------------------------------------------------
// PDF — 2 pages, extractable English text + token
// ---------------------------------------------------------------------------
await new Promise((resolvePdf, rejectPdf) => {
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: 'Quarterly Report 2026', Author: 'KnowFlow E2E' } });
  const out = join(filesDir, 'quarterly-report.pdf');
  const stream = createWriteStream(out);
  doc.pipe(stream);
  doc.fontSize(20).text('Quarterly Report 2026', { underline: true });
  doc.moveDown();
  doc.fontSize(12).text('Synthetic fixture for the KnowFlow E2E suite. Marker: KnowFlowE2EPdf.');
  doc.moveDown();
  doc.fontSize(14).text('Portfolio Summary');
  doc.fontSize(11).text(
    'The balanced portfolio returned 7.4 percent in 2026. Equity ETF exposure ended the year at 62 percent, slightly above the 60 percent target. Rebalancing is triggered when the equity weight deviates by more than 5 percentage points.',
  );
  doc.moveDown();
  doc.fontSize(14).text('Risk Notes');
  doc.fontSize(11).text(
    'Concentration in a single sector should stay below 15 percent. Cash reserves cover six months of living expenses. The investment committee reviews the rebalancing rules every quarter.',
  );
  doc.addPage();
  doc.fontSize(16).text('Appendix: Search Markers');
  doc.moveDown();
  doc.fontSize(11).text('KnowFlowE2EPdf marks this document for end-to-end search and preview checks.');
  doc.moveDown();
  doc.fontSize(11).text('Page 2 unique phrase: KnowFlow Pdf Appendix Sentinel.');
  doc.end();
  stream.on('finish', resolvePdf);
  stream.on('error', rejectPdf);
});

// ---------------------------------------------------------------------------
// DOCX — headings + paragraphs with token
// ---------------------------------------------------------------------------
{
  const doc = new Document({
    creator: 'KnowFlow E2E',
    title: 'Project Plan 2026',
    description: 'Synthetic DOCX fixture',
    sections: [
      {
        properties: {},
        children: [
          new Paragraph({ text: 'Project Plan 2026', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({
            children: [new TextRun('Synthetic fixture. Marker: KnowFlowE2EDocx.')],
          }),
          new Paragraph({ text: 'Milestones', heading: HeadingLevel.HEADING_2 }),
          new Paragraph(
            'Phase 1: import documents from PDF, DOCX, XLSX and PPTX, then extract structured chunks with source locators.',
          ),
          new Paragraph(
            'Phase 2: enable hybrid search with keyword matching plus semantic embeddings, and expose verified citations in the assistant.',
          ),
          new Paragraph({ text: 'Risks and Owners', heading: HeadingLevel.HEADING_2 }),
          new Paragraph(
            'Owner: Knowledge Platform team. Risk: OCR quality for photographed receipts. Mitigation: mark OCR results as partial when language data is unavailable.',
          ),
          new Paragraph('End of DOCX fixture — KnowFlowE2EDocx.'),
        ],
      },
    ],
  });
  const buffer = await Packer.toBuffer(doc);
  write('files/project-plan.docx', buffer);
}

// ---------------------------------------------------------------------------
// XLSX — using the parser's own ExcelJS dependency
// ---------------------------------------------------------------------------
{
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'KnowFlow E2E';
  workbook.created = new Date('2026-12-01T00:00:00Z');
  const sheet = workbook.addWorksheet('Budget');
  sheet.columns = [
    { header: 'Category', key: 'category', width: 22 },
    { header: 'Amount', key: 'amount', width: 14 },
    { header: 'Note', key: 'note', width: 32 },
  ];
  sheet.addRow({ category: 'Knowledge Tools', amount: 1200, note: 'KnowFlowE2EXlsx' });
  sheet.addRow({ category: 'Books', amount: 800, note: 'Reading budget' });
  sheet.addRow({ category: 'Courses', amount: 2400, note: 'Online learning' });
  sheet.addRow({ category: 'Cloud Storage', amount: 600, note: 'Backups' });
  sheet.addRow({ category: 'Total', amount: 5000, note: 'Sum of categories' });
  const sheet2 = workbook.addWorksheet('Notes');
  sheet2.addRow(['Sheet marker', 'KnowFlowE2EXlsx']);
  sheet2.addRow(['Sheet 2', 'Second sheet content for parser locator checks']);
  const buffer = await workbook.xlsx.writeBuffer();
  write('files/budget-2026.xlsx', Buffer.from(buffer));
}

// ---------------------------------------------------------------------------
// PPTX — 2 slides with token
// ---------------------------------------------------------------------------
{
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = 'KnowFlow E2E';
  pptx.title = 'AI Trends 2026';
  const slide1 = pptx.addSlide();
  slide1.addText('AI Trends 2026', { x: 0.6, y: 0.5, w: 11, h: 0.8, fontSize: 30, bold: true });
  slide1.addText('Synthetic PPTX fixture — marker KnowFlowE2EPptx', { x: 0.6, y: 1.4, w: 11, h: 0.5, fontSize: 16 });
  slide1.addText(
    'Local-first knowledge tools combine document parsing, retrieval augmented generation and spaced repetition.',
    { x: 0.6, y: 2.2, w: 10.5, h: 1.2, fontSize: 16 },
  );
  const slide2 = pptx.addSlide();
  slide2.addText('Practical Takeaways', { x: 0.6, y: 0.5, w: 11, h: 0.8, fontSize: 28, bold: true });
  slide2.addText(
    'Slides should be parsed with slide numbers as locators so citations can jump back to the right page.',
    { x: 0.6, y: 1.5, w: 10.5, h: 1.2, fontSize: 16 },
  );
  const buffer = await pptx.write({ outputType: 'nodebuffer' });
  write('files/ai-trends.pptx', buffer);
}

// ---------------------------------------------------------------------------
// PNG / JPG — large high-contrast English text for Tesseract OCR
// ---------------------------------------------------------------------------
async function textImage({ text, width, height, format }) {
  const safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#ffffff"/>
    <text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle"
      font-family="DejaVu Sans, Liberation Sans, Noto Sans, sans-serif" font-size="${Math.round(height / 7)}" font-weight="700" fill="#111111">${safe}</text>
  </svg>`;
  const pipeline = sharp(Buffer.from(svg));
  return format === 'jpeg' ? pipeline.jpeg({ quality: 92 }).toBuffer() : pipeline.png().toBuffer();
}

write(
  'files/whiteboard.png',
  await textImage({
    text: 'KNOWFLOW OCR WHITEBOARD 2026',
    width: 1400,
    height: 500,
    format: 'png',
  }),
);
write(
  'files/receipt.jpg',
  await textImage({
    text: 'KNOWFLOW E2E RECEIPT TOTAL 128.50',
    width: 1400,
    height: 600,
    format: 'jpeg',
  }),
);

// ---------------------------------------------------------------------------
// Invalid / spoofed uploads (must be rejected with honest per-file errors)
// ---------------------------------------------------------------------------
write('invalid/malware.exe', 'MZ\x90\x00 synthetic unsupported executable fixture for KnowFlow E2E');
write(
  'invalid/fake.pdf',
  'This is plain text, not a PDF. It must be rejected by magic-byte validation. KnowFlow E2E fake PDF.\n',
);
write('invalid/fake.png', 'This is plain text, not a PNG image. KnowFlow E2E fake PNG.\n');
write('invalid/fake.docx', 'This is plain text, not a DOCX (OOXML zip). KnowFlow E2E fake DOCX.\n');

// ---------------------------------------------------------------------------
// Manifest consumed by the E2E helpers
// ---------------------------------------------------------------------------
const manifest = {
  generatedBy: 'scripts/e2e/make-fixtures.mjs',
  note: 'All fixtures are synthetic and contain no real user data.',
  valid: [
    { key: 'markdown', file: 'files/investment-notes.md', extension: 'md', token: 'KnowFlowE2EAlpha', title: '投资笔记：ETF 资产配置' },
    { key: 'txt', file: 'files/meeting-notes.txt', extension: 'txt', token: 'KnowFlowE2EBeta', title: '项目周会纪要' },
    { key: 'pdf', file: 'files/quarterly-report.pdf', extension: 'pdf', token: 'KnowFlowE2EPdf', title: 'quarterly-report' },
    { key: 'docx', file: 'files/project-plan.docx', extension: 'docx', token: 'KnowFlowE2EDocx', title: 'project-plan' },
    { key: 'xlsx', file: 'files/budget-2026.xlsx', extension: 'xlsx', token: 'KnowFlowE2EXlsx', title: 'budget-2026' },
    { key: 'pptx', file: 'files/ai-trends.pptx', extension: 'pptx', token: 'KnowFlowE2EPptx', title: 'ai-trends' },
    { key: 'csv', file: 'files/holdings.csv', extension: 'csv', token: 'KnowFlowE2ECsv', title: 'holdings' },
    { key: 'png', file: 'files/whiteboard.png', extension: 'png', token: 'KnowFlowOcrWhiteboard', title: 'whiteboard' },
    { key: 'jpg', file: 'files/receipt.jpg', extension: 'jpg', token: 'KnowFlowE2EReceipt', title: 'receipt' },
    { key: 'rag', file: 'files/rag-knowledge.md', extension: 'md', token: 'KnowFlowE2ERag', title: 'KnowFlow E2E 再平衡规则' },
    { key: 'markdownExt', file: 'files/reading-notes.markdown', extension: 'markdown', token: 'KnowFlowE2EMarkdown', title: '读书笔记' },
    { key: 'xss', file: 'files/xss-markdown.md', extension: 'md', token: 'KnowFlowE2EXss', title: '安全测试' },
  ],
  invalid: [
    { key: 'exe', file: 'invalid/malware.exe', extension: 'exe', reason: 'unsupported' },
    { key: 'fakePdf', file: 'invalid/fake.pdf', extension: 'pdf', reason: 'magic' },
    { key: 'fakePng', file: 'invalid/fake.png', extension: 'png', reason: 'magic' },
    { key: 'fakeDocx', file: 'invalid/fake.docx', extension: 'docx', reason: 'magic' },
  ],
};
writeFileSync(join(fixturesDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

console.log(`[fixtures] wrote ${manifest.valid.length} valid + ${manifest.invalid.length} invalid fixtures to tests/e2e/fixtures/`);
