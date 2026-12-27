# @knowflow/document-parser

Buffer-in, structured-text-out parsing for KnowFlow AI. Pure local processing: no
network calls except on-demand OCR language-data download (Tesseract `chi_sim` +
`eng`) when the cache is empty.

```ts
import { parseDocument, DocumentParseError, isDocumentParseError } from '@knowflow/document-parser';

const doc = await parseDocument(buffer, {
  extension: 'pdf',            // or filename / mimeType; magic bytes are checked too
  ocr: { cacheDir: '<DATA_DIR>/models/ocr', languages: ['chi_sim', 'eng'] },
});
// doc.blocks: { index, type, text, locator, heading?, headingLevel? }[]
// doc.text === doc.blocks.map(b => b.text).join('\n\n')
// doc.status: 'complete' | 'partial'; doc.warnings: string[]
```

`parseDocument` resolves for valid files and rejects with `DocumentParseError`
(`code`, Chinese `message`) for unsupported / empty / corrupt / encrypted input.
Text-less but valid files (scanned PDF, empty DOCX, OCR unavailable) resolve with
`status: 'partial'` and explicit `warnings`, never a fake success.

## Formats and locators

| Format | Parser | Locator | Notes |
| --- | --- | --- | --- |
| PDF | unpdf / PDF.js | `{ page }` (1-based) | One block per page. Scanned PDFs are **not** OCR'd; they return `partial` with zero blocks and a warning. Password-protected PDFs throw `ENCRYPTED_FILE`. |
| DOCX | OOXML (JSZip + ordered XML) | `{ paragraph }` (1-based body paragraph ordinal, empty paragraphs counted) | Heading levels from `w:pStyle` (`HeadingN`, `标题 N`, `Title`), `w:outlineLvl` and `styles.xml`; paragraphs, lists, tables. Table rows also carry `rowStart/rowEnd` and the preceding body-paragraph ordinal. No page numbers are fabricated. |
| XLSX | ExcelJS | `{ sheet, rowStart, rowEnd }` | One block per non-empty row, cells joined with tabs (inner empty cells kept), a sheet-name heading block per non-empty sheet, hidden sheets included. Formula cells use the cached result. Capped at 20,000 rows per sheet with a warning. |
| PPTX | OOXML | `{ slide, paragraph? }` (1-based) | Slides in presentation order; title placeholders become headings/heading paths; bullets and table rows extracted; slide numbers, dates, footers and speaker notes skipped. No pixel-level slide rendering. |
| TXT | lines | `{ lineStart, lineEnd }` | Paragraphs split on blank lines; very long paragraphs split at line boundaries (~2,000 chars). UTF-8/UTF-16 BOM and GB18030 fallback. |
| MD | line parser | `{ lineStart, lineEnd }` | ATX + setext headings, heading paths, paragraphs, lists, fenced code, blockquotes, tables; YAML front matter consumed for title. Inline link/bold markers lightly stripped. |
| CSV | csv-parse | `{ rowStart, rowEnd, lineStart, lineEnd }` | One block per non-empty record (1-based record number + physical lines); quoted multiline fields supported; delimiter auto-detected (`, \t ; |`) or via `csv.delimiter`. |
| PNG/JPG | Tesseract.js (WASM) | `{ page: 1 }` | Real OCR with `chi_sim` + `eng`; missing language data falls back to available languages and `partial`; no data at all → `partial`, zero blocks, `metadata.ocr.status = 'unavailable'`. OCR confidence and languages are in `metadata.ocr`. |

`heading` on blocks is the nearest heading path (`"第一章 > 第二节"`), also copied
into `locator.heading`. Images use `{ page: 1 }` because the preview is a single
image page; no other locator keys are invented.

## OCR language data

- Default cache: `KNOWFLOW_OCR_CACHE_DIR`, else
  `<KNOWFLOW_MODEL_DIR|cwd/storage/models>/ocr`.
- Files: `<cacheDir>/<lang>.traineddata.gz` (source) and the worker's decompressed
  `<lang>.traineddata` cache. `ensureOcrLanguages()` downloads missing files from
  `https://tessdata.projectnaptha.com/4.0.0` (override with
  `KNOWFLOW_OCR_LANG_BASE_URL`) with a timeout and atomic rename. Default
  tesseract.js CDN (`cdn.jsdelivr.net`) is not reachable from this device.
- Offline: set `ocr.allowDownload: false`; missing data produces an honest
  `partial` result. Never commit language files or the cache (gitignored under
  `storage/`).
- Verified on this device: PNG and JPEG with Chinese + English text recognized
  correctly (confidence ≈ 93–95); worker boot + OCR ≈ 2.7–3.3 s per image with
  warm language data.

## Limitations / honest notes

- DOCX/XLSX/PPTX have no reliable page numbers; only paragraph/sheet/slide
  anchors are reported. DOCX tables are an approximation (row range + preceding
  paragraph ordinal).
- Scanned PDFs are not rasterized/OCR'd (would need a canvas renderer); the
  result is `partial` with zero blocks. Users can import page screenshots as
  images for OCR.
- PDF text order follows the PDF.js extraction; multi-column layouts may
  interleave lines.
- `mammoth` remains a package dependency for future DOCX edge cases but the
  parser reads OOXML directly to keep heading levels and paragraph anchors.
- Images with a valid magic header but corrupt payload can fail inside OCR and
  resolve as `partial` (OCR failed) rather than throwing `CORRUPT_FILE`.
