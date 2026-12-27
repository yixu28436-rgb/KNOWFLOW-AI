import JSZip from 'jszip';
import { buildParsedDocument, type BlockInput } from '../build.ts';
import { truncate } from '../text.ts';
import { DocumentParseError, type ParsedDocument } from '../types.ts';
import {
  parseXml,
  xmlAttr,
  xmlChild,
  xmlChildren,
  xmlFind,
  xmlFindAll,
  xmlRoot,
  xmlTag,
  xmlText,
  type XmlNode,
} from '../xml.ts';

type StyleInfo = { name?: string; outlineLevel?: number };

type HeadingEntry = { level: number; title: string };

async function readZipText(zip: JSZip, path: string): Promise<string | null> {
  const file = zip.file(path);
  if (!file) return null;
  return file.async('string');
}

function readStyles(stylesXml: string | null): Map<string, StyleInfo> {
  const styles = new Map<string, StyleInfo>();
  if (!stylesXml) return styles;
  try {
    const root = xmlRoot(parseXml(stylesXml));
    if (!root) return styles;
    for (const style of xmlFindAll(root, 'w:style')) {
      const id = xmlAttr(style, 'w:styleId');
      if (!id) continue;
      const info: StyleInfo = {};
      const nameNode = xmlFind(style, 'w:name');
      const name = xmlAttr(nameNode, 'w:val');
      if (name) info.name = name;
      const pPr = xmlChild(style, 'w:pPr');
      const outlineNode = pPr ? xmlChild(pPr, 'w:outlineLvl') : null;
      const outline = outlineNode ? Number(xmlAttr(outlineNode, 'w:val')) : Number.NaN;
      if (Number.isFinite(outline)) info.outlineLevel = outline;
      styles.set(id, info);
    }
  } catch {
    // A damaged styles.xml must not block text extraction; headings fall back to style ids.
  }
  return styles;
}

function readCoreTitle(coreXml: string | null): string | undefined {
  if (!coreXml) return undefined;
  try {
    const root = xmlRoot(parseXml(coreXml));
    if (!root) return undefined;
    const node = xmlFind(root, 'dc:title');
    const title = node ? xmlText(node).trim() : '';
    return title || undefined;
  } catch {
    return undefined;
  }
}

function detectHeadingLevel(pNode: XmlNode, styles: Map<string, StyleInfo>): number | null {
  const pPr = xmlChild(pNode, 'w:pPr');
  if (!pPr) return null;
  const directOutline = xmlChild(pPr, 'w:outlineLvl');
  if (directOutline) {
    const value = Number(xmlAttr(directOutline, 'w:val'));
    if (Number.isFinite(value) && value >= 0 && value <= 8) return Math.min(6, value + 1);
  }
  const styleNode = xmlChild(pPr, 'w:pStyle');
  const styleId = styleNode ? xmlAttr(styleNode, 'w:val') : undefined;
  if (!styleId) return null;
  const info = styles.get(styleId);
  for (const candidate of [styleId, info?.name]) {
    if (!candidate) continue;
    const trimmed = candidate.trim();
    const heading = /^(?:heading|标题)[ _-]*([1-9])$/i.exec(trimmed);
    if (heading) return Math.min(6, Number(heading[1]));
    if (/^(?:title|标题)$/i.test(trimmed)) return 1;
  }
  if (info?.outlineLevel !== undefined && info.outlineLevel >= 0 && info.outlineLevel <= 8) {
    return Math.min(6, info.outlineLevel + 1);
  }
  return null;
}

function isListParagraph(pNode: XmlNode, styles: Map<string, StyleInfo>): boolean {
  const pPr = xmlChild(pNode, 'w:pPr');
  if (!pPr) return false;
  if (xmlChild(pPr, 'w:numPr')) return true;
  const styleNode = xmlChild(pPr, 'w:pStyle');
  const styleId = styleNode ? xmlAttr(styleNode, 'w:val') : undefined;
  if (!styleId) return false;
  const info = styles.get(styleId);
  return /^list/i.test(styleId) || /^list/i.test(info?.name ?? '');
}

const SKIP_CONTENT_TAGS = new Set([
  'w:drawing',
  'w:pict',
  'w:object',
  'w:del',
  'w:moveFrom',
  'w:instrText',
  'w:delText',
  'w:pPr',
  'w:rPr',
  'w:bookmarkStart',
  'w:bookmarkEnd',
  'w:commentReference',
  'w:footnoteReference',
  'w:endnoteReference',
  'w:sym',
]);

/** Extract visible text from a w:p, honouring tabs/breaks and skipping deleted/embedded content. */
function docxParagraphText(pNode: XmlNode): string {
  let out = '';
  const visit = (nodes: XmlNode[]): void => {
    for (const node of nodes) {
      const tag = xmlTag(node);
      if (!tag) continue;
      if (SKIP_CONTENT_TAGS.has(tag)) continue;
      switch (tag) {
        case 'w:t':
          out += xmlText(node);
          break;
        case 'w:tab':
          out += '\t';
          break;
        case 'w:br':
        case 'w:cr':
          out += '\n';
          break;
        case 'w:noBreakHyphen':
          out += '-';
          break;
        case 'w:softHyphen':
          break;
        default:
          visit(xmlChildren(node));
      }
    }
  };
  visit(xmlChildren(pNode));
  return out;
}

function docxTableCellText(cell: XmlNode): string {
  const paragraphs = xmlFindAll(cell, 'w:p')
    .map((p) => docxParagraphText(p).replace(/\s+/g, ' ').trim())
    .filter((text) => text.length > 0);
  return paragraphs.join(' ');
}

/**
 * DOCX via OOXML (JSZip + ordered XML parsing). Extracts heading levels
 * (w:pStyle HeadingN / 标题 N, w:outlineLvl, styles.xml), paragraph text,
 * list paragraphs and tables. Locators use 1-based body paragraph ordinals
 * (empty paragraphs count so anchors match the Word document); table rows use
 * the preceding body paragraph ordinal plus their row number. There are no
 * reliable page numbers in DOCX, so `page` is never fabricated.
 */
export async function parseDocx(buffer: Uint8Array): Promise<ParsedDocument> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (error) {
    throw new DocumentParseError('CORRUPT_FILE', 'DOCX 文件已损坏或不是有效的 Office 文档（ZIP 结构无效）。', {
      format: 'docx',
      details: truncate(error instanceof Error ? error.message : String(error), 200),
      cause: error,
    });
  }

  const documentXml = await readZipText(zip, 'word/document.xml');
  if (!documentXml) {
    throw new DocumentParseError(
      'CORRUPT_FILE',
      'DOCX 文件缺少 word/document.xml，文件可能已损坏或并非有效的 DOCX 文档。',
      { format: 'docx' },
    );
  }
  const [stylesXml, coreXml] = await Promise.all([
    readZipText(zip, 'word/styles.xml'),
    readZipText(zip, 'docProps/core.xml'),
  ]);

  let root: XmlNode | null;
  try {
    root = xmlRoot(parseXml(documentXml));
  } catch (error) {
    throw new DocumentParseError('CORRUPT_FILE', 'DOCX 正文 XML 无法解析，文件可能已损坏。', {
      format: 'docx',
      details: truncate(error instanceof Error ? error.message : String(error), 200),
      cause: error,
    });
  }
  const body = root ? xmlFind(root, 'w:body') : null;
  if (!root || !body) {
    throw new DocumentParseError('CORRUPT_FILE', 'DOCX 中未找到正文（w:body），文件可能已损坏。', {
      format: 'docx',
    });
  }

  const styles = readStyles(stylesXml);
  const blocks: BlockInput[] = [];
  const headingStack: HeadingEntry[] = [];
  let paragraphCount = 0;
  let title: string | undefined;
  let hasAltChunk = false;

  const headingPath = (): string | undefined =>
    headingStack.length > 0 ? headingStack.map((entry) => entry.title).join(' > ') : undefined;

  const handleParagraph = (pNode: XmlNode, paragraphNumber: number): void => {
    const raw = docxParagraphText(pNode).replace(/[ \t]+$/gm, '');
    const text = raw.trim();
    if (!text) return;
    const level = detectHeadingLevel(pNode, styles);
    if (level) {
      const headingTitle = text.replace(/\s+/g, ' ').trim();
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
        locator: { paragraph: paragraphNumber, ...(path ? { heading: path } : {}) },
      });
      if (level === 1 && !title) title = headingTitle;
      return;
    }
    const path = headingPath();
    blocks.push({
      type: isListParagraph(pNode, styles) ? 'list' : 'paragraph',
      text,
      ...(path ? { heading: path } : {}),
      locator: { paragraph: paragraphNumber, ...(path ? { heading: path } : {}) },
    });
  };

  const handleTable = (tableNode: XmlNode): void => {
    const rows = xmlFindAll(tableNode, 'w:tr');
    const path = headingPath();
    const anchorParagraph = Math.max(1, paragraphCount);
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      if (!row) continue;
      const cells = xmlChildrenByTag(row, 'w:tc').map(docxTableCellText);
      while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
      if (cells.length === 0) continue;
      const rowNumber = r + 1;
      blocks.push({
        type: 'table',
        text: cells.join(' | '),
        ...(path ? { heading: path } : {}),
        locator: {
          paragraph: anchorParagraph,
          rowStart: rowNumber,
          rowEnd: rowNumber,
          ...(path ? { heading: path } : {}),
        },
      });
    }
  };

  const visitBody = (nodes: XmlNode[]): void => {
    for (const node of nodes) {
      const tag = xmlTag(node);
      if (!tag) continue;
      if (tag === 'w:p') {
        paragraphCount += 1;
        handleParagraph(node, paragraphCount);
      } else if (tag === 'w:tbl') {
        handleTable(node);
      } else if (tag === 'w:sdt') {
        const content = xmlChild(node, 'w:sdtContent');
        if (content) visitBody(xmlChildren(content));
      } else if (tag === 'w:customXml' || tag === 'w:smartTag') {
        visitBody(xmlChildren(node));
      } else if (tag === 'w:altChunk') {
        hasAltChunk = true;
      }
    }
  };
  visitBody(xmlChildren(body));

  const warnings: string[] = [];
  if (hasAltChunk) {
    warnings.push('DOCX 包含嵌入的 altChunk 内容，当前版本未解析该部分，文本可能不完整。');
  }

  const coreTitle = readCoreTitle(coreXml);
  return buildParsedDocument({
    format: 'docx',
    parser: 'ooxml-docx',
    blocks,
    title: title ?? coreTitle,
    warnings,
    metadata: { headings: headingStack.map((entry) => entry.title) },
  });
}

function xmlChildrenByTag(node: XmlNode, tag: string): XmlNode[] {
  return xmlChildren(node).filter((child) => xmlTag(child) === tag);
}
