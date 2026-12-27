import { extractText, getDocumentProxy } from 'unpdf';
import { buildParsedDocument, type BlockInput } from '../build.ts';
import { cleanText, normalizeNewlines, truncate } from '../text.ts';
import { DocumentParseError, type ParsedDocument } from '../types.ts';

function classifyPdfError(error: unknown): DocumentParseError {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : '';
  const lower = `${name} ${message}`.toLowerCase();
  if (lower.includes('password') || lower.includes('encrypt')) {
    return new DocumentParseError(
      'ENCRYPTED_FILE',
      'PDF 已加密（需要密码），无法解析；请上传未加密的副本或移除密码保护后重试。',
      { format: 'pdf', cause: error },
    );
  }
  if (
    lower.includes('invalidpdf') ||
    lower.includes('formaterror') ||
    lower.includes('invalid pdf') ||
    lower.includes('missingpdf') ||
    lower.includes('structure')
  ) {
    return new DocumentParseError('CORRUPT_FILE', 'PDF 文件已损坏或格式无效，无法解析。', {
      format: 'pdf',
      details: truncate(message, 200),
      cause: error,
    });
  }
  return new DocumentParseError('PARSE_FAILED', `PDF 解析失败：${truncate(message, 160)}`, {
    format: 'pdf',
    cause: error,
  });
}

/**
 * PDF text extraction via unpdf (PDF.js serverless build). One block per page
 * with a 1-based page locator. Scanned/image-only PDFs are NOT OCR'd here: if
 * no page yields text the document is returned as partial with a clear warning.
 */
export async function parsePdf(buffer: Uint8Array): Promise<ParsedDocument> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
    const totalPages = pdf.numPages;
    let title: string | undefined;
    try {
      const metadata = await pdf.getMetadata();
      const info = (metadata?.info ?? {}) as { Title?: unknown };
      if (typeof info.Title === 'string' && info.Title.trim()) title = info.Title.trim();
    } catch {
      // Metadata is optional; never fail the parse because of it.
    }

    const { text } = await extractText(pdf, { mergePages: false });
    const pages = Array.isArray(text) ? text : [text];

    const blocks: BlockInput[] = [];
    for (let i = 0; i < pages.length; i += 1) {
      const pageText = cleanText(normalizeNewlines(pages[i] ?? ''));
      if (!pageText) continue;
      blocks.push({
        type: 'paragraph',
        text: pageText,
        locator: { page: i + 1 },
      });
    }

    const warnings: string[] = [];
    if (blocks.length === 0) {
      warnings.push(
        'PDF 未提取到文本内容（可能是扫描件、纯图片或被裁剪的文本）；当前版本不对 PDF 做 OCR，请上传可复制文本的 PDF 或对页面截图后以图片方式导入。',
      );
    }

    return buildParsedDocument({
      format: 'pdf',
      parser: 'unpdf/pdf.js',
      blocks,
      title,
      pageCount: totalPages,
      warnings,
      metadata: { pdf: { encrypted: false, pageCount: totalPages } },
    });
  } catch (error) {
    if (error instanceof DocumentParseError) throw error;
    throw classifyPdfError(error);
  } finally {
    if (pdf) {
      try {
        await pdf.cleanup();
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}
