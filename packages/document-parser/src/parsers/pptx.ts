import JSZip from 'jszip';
import { buildParsedDocument, type BlockInput } from '../build.ts';
import { truncate } from '../text.ts';
import { DocumentParseError, type ParsedDocument } from '../types.ts';
import {
  parseXml,
  xmlAttr,
  xmlChild,
  xmlChildren,
  xmlChildrenByTag,
  xmlFind,
  xmlFindAll,
  xmlRoot,
  xmlTag,
  xmlText,
  type XmlNode,
} from '../xml.ts';

const TITLE_PLACEHOLDERS = new Set(['title', 'ctrTitle']);
const SKIPPED_PLACEHOLDERS = new Set(['sldNum', 'dt', 'ftr', 'hdr']);

function resolveZipPath(baseDir: string, target: string): string {
  const clean = target.replace(/\\/g, '/');
  const combined = clean.startsWith('/') ? clean.slice(1) : `${baseDir}/${clean}`;
  const out: string[] = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function placeholderType(sp: XmlNode): string | null {
  const nvSpPr = xmlChild(sp, 'p:nvSpPr');
  const nvPr = nvSpPr ? xmlChild(nvSpPr, 'p:nvPr') : null;
  const ph = nvPr ? xmlChild(nvPr, 'p:ph') : null;
  if (!ph) return null;
  return xmlAttr(ph, 'type') ?? 'body';
}

function paragraphText(aP: XmlNode): string {
  let out = '';
  for (const child of xmlChildren(aP)) {
    const tag = xmlTag(child);
    if (!tag) continue;
    if (tag === 'a:r' || tag === 'a:fld') {
      for (const runChild of xmlChildren(child)) {
        if (xmlTag(runChild) === 'a:t') out += xmlText(runChild);
      }
    } else if (tag === 'a:br') {
      out += '\n';
    } else if (tag === 'a:t') {
      out += xmlText(child);
    }
  }
  return out;
}

function isBulletParagraph(aP: XmlNode): boolean {
  const pPr = xmlChild(aP, 'a:pPr');
  if (!pPr) return false;
  return Boolean(xmlChild(pPr, 'a:buChar') || xmlChild(pPr, 'a:buAutoNum'));
}

/** Collect shape/frame nodes in document order (handling groups and AlternateContent). */
function collectShapeNodes(node: XmlNode, out: XmlNode[]): void {
  for (const child of xmlChildren(node)) {
    const tag = xmlTag(child);
    if (!tag) continue;
    if (tag === 'p:sp' || tag === 'p:graphicFrame') {
      out.push(child);
    } else if (tag === 'p:grpSp' || tag === 'p:spTree') {
      collectShapeNodes(child, out);
    } else if (tag === 'mc:AlternateContent') {
      const choice = xmlChild(child, 'mc:Choice') ?? xmlChild(child, 'mc:Fallback');
      if (choice) collectShapeNodes(choice, out);
    }
  }
}

function shapeParagraphs(sp: XmlNode): XmlNode[] {
  const txBody = xmlChild(sp, 'p:txBody');
  return txBody ? xmlChildrenByTag(txBody, 'a:p') : [];
}

function slideTitle(spTree: XmlNode): { title: string | null; titleShape: XmlNode | null } {
  const nodes: XmlNode[] = [];
  collectShapeNodes(spTree, nodes);
  for (const sp of nodes) {
    if (xmlTag(sp) !== 'p:sp') continue;
    const ph = placeholderType(sp);
    if (!ph || !TITLE_PLACEHOLDERS.has(ph)) continue;
    for (const p of shapeParagraphs(sp)) {
      const text = paragraphText(p).replace(/\s+/g, ' ').trim();
      if (text) return { title: text, titleShape: sp };
    }
  }
  return { title: null, titleShape: null };
}

async function slideOrder(zip: JSZip): Promise<string[]> {
  const slideFiles = Object.keys(zip.files)
    .filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path))
    .sort((a, b) => {
      const na = Number(/slide(\d+)\.xml$/.exec(a)?.[1] ?? 0);
      const nb = Number(/slide(\d+)\.xml$/.exec(b)?.[1] ?? 0);
      return na - nb;
    });
  const presentationXml = await zip.file('ppt/presentation.xml')?.async('string');
  if (!presentationXml) return slideFiles;
  try {
    const root = xmlRoot(parseXml(presentationXml));
    const list = root ? xmlFind(root, 'p:sldIdLst') : null;
    if (!list) return slideFiles;
    const relsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('string');
    const rels = new Map<string, string>();
    if (relsXml) {
      const relsRoot = xmlRoot(parseXml(relsXml));
      if (relsRoot) {
        for (const rel of xmlFindAll(relsRoot, 'Relationship')) {
          const id = xmlAttr(rel, 'Id');
          const target = xmlAttr(rel, 'Target');
          if (id && target) rels.set(id, resolveZipPath('ppt', target));
        }
      }
    }
    const ordered: string[] = [];
    for (const sldId of xmlChildrenByTag(list, 'p:sldId')) {
      const relId = xmlAttr(sldId, 'r:id');
      const target = relId ? rels.get(relId) : undefined;
      if (target && zip.file(target)) ordered.push(target);
    }
    return ordered.length > 0 ? ordered : slideFiles;
  } catch {
    return slideFiles;
  }
}

/**
 * PPTX via OOXML: walks slides in presentation order and emits a block per
 * non-empty paragraph (plus table rows), each with a 1-based slide locator.
 * Title placeholders become heading blocks and title text becomes the heading
 * path for the slide's other blocks. Speaker notes, slide numbers, dates and
 * footers are skipped. No pixel-level slide rendering is attempted.
 */
export async function parsePptx(buffer: Uint8Array): Promise<ParsedDocument> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (error) {
    throw new DocumentParseError('CORRUPT_FILE', 'PPTX 文件已损坏或不是有效的演示文稿（ZIP 结构无效）。', {
      format: 'pptx',
      details: truncate(error instanceof Error ? error.message : String(error), 200),
      cause: error,
    });
  }

  const hasPresentation = Boolean(zip.file('ppt/presentation.xml'));
  let slidePaths: string[] = [];
  try {
    slidePaths = await slideOrder(zip);
  } catch (error) {
    throw new DocumentParseError('CORRUPT_FILE', 'PPTX 无法读取幻灯片结构，文件可能已损坏。', {
      format: 'pptx',
      details: truncate(error instanceof Error ? error.message : String(error), 200),
      cause: error,
    });
  }
  if (!hasPresentation && slidePaths.length === 0) {
    throw new DocumentParseError(
      'CORRUPT_FILE',
      'PPTX 文件缺少 ppt/presentation.xml 与幻灯片，文件可能已损坏或并非有效的 PPTX 文档。',
      { format: 'pptx' },
    );
  }

  const blocks: BlockInput[] = [];
  const warnings: string[] = [];
  let docTitle: string | undefined;

  for (let s = 0; s < slidePaths.length; s += 1) {
    const slidePath = slidePaths[s] ?? '';
    const slideNo = s + 1;
    const slideXml = await zip.file(slidePath)?.async('string');
    if (!slideXml) {
      warnings.push(`第 ${slideNo} 张幻灯片文件缺失，已跳过。`);
      continue;
    }
    let root: XmlNode | null;
    try {
      root = xmlRoot(parseXml(slideXml));
    } catch (error) {
      warnings.push(
        `第 ${slideNo} 张幻灯片 XML 无法解析，已跳过（${truncate(error instanceof Error ? error.message : String(error), 80)}）。`,
      );
      continue;
    }
    if (!root) continue;
    const spTree = xmlFind(root, 'p:spTree');
    if (!spTree) continue;

    const { title } = slideTitle(spTree);
    if (title && !docTitle) docTitle = title;
    const headingPath = title ?? undefined;
    let paragraphOrdinal = 0;
    let slideTextBlocks = 0;

    const nodes: XmlNode[] = [];
    collectShapeNodes(spTree, nodes);

    for (const node of nodes) {
      const tag = xmlTag(node);
      if (tag === 'p:sp') {
        const ph = placeholderType(node);
        if (ph && SKIPPED_PLACEHOLDERS.has(ph)) continue;
        const isTitleShape = Boolean(ph && TITLE_PLACEHOLDERS.has(ph));
        let titleEmitted = false;
        for (const aP of shapeParagraphs(node)) {
          const text = paragraphText(aP).replace(/[ \t]+$/gm, '').trim();
          if (!text) continue;
          paragraphOrdinal += 1;
          if (isTitleShape && !titleEmitted && title) {
            titleEmitted = true;
            blocks.push({
              type: 'heading',
              text: title,
              headingLevel: 1,
              heading: title,
              locator: { slide: slideNo, paragraph: paragraphOrdinal, heading: title },
            });
            slideTextBlocks += 1;
            continue;
          }
          const isBullet = isBulletParagraph(aP);
          blocks.push({
            type: isBullet ? 'list' : 'paragraph',
            text,
            ...(headingPath ? { heading: headingPath } : {}),
            locator: { slide: slideNo, paragraph: paragraphOrdinal, ...(headingPath ? { heading: headingPath } : {}) },
          });
          slideTextBlocks += 1;
        }
      } else if (tag === 'p:graphicFrame') {
        const tables = xmlFindAll(node, 'a:tbl');
        for (const table of tables) {
          for (const tr of xmlChildrenByTag(table, 'a:tr')) {
            const cells = xmlChildrenByTag(tr, 'a:tc').map((tc) =>
              xmlFindAll(tc, 'a:p')
                .map((aP) => paragraphText(aP).replace(/\s+/g, ' ').trim())
                .filter((text) => text.length > 0)
                .join(' '),
            );
            while (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
            if (cells.length === 0) continue;
            blocks.push({
              type: 'table',
              text: cells.join(' | '),
              ...(headingPath ? { heading: headingPath } : {}),
              locator: { slide: slideNo, ...(headingPath ? { heading: headingPath } : {}) },
            });
            slideTextBlocks += 1;
          }
        }
      }
    }
  }

  const warningsFinal = warnings;
  if (blocks.length === 0) {
    warningsFinal.push('演示文稿中没有可提取的文本内容（幻灯片可能只包含图片或图形）。');
  }

  return buildParsedDocument({
    format: 'pptx',
    parser: 'ooxml-pptx',
    blocks,
    title: docTitle,
    slideCount: slidePaths.length,
    warnings: warningsFinal,
    metadata: { slideCount: slidePaths.length },
  });
}
