/**
 * Integration tests: upload (multipart, dedupe, validation, limits), worker
 * processing, previews/locators, file streaming with Range, exports, versions,
 * folders/collections/tags, keyword search + history, jobs, trash/restore and
 * permanent purge. Real PostgreSQL + real parser/chunker; no AI models are
 * configured here (docs finish ready with aiStatus=not_configured).
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  TestClient,
  createTestApp,
  errorCode,
  header,
  json,
  textFixture,
  type TestApp,
} from './helpers.ts'

type Fixtures = {
  makePdf: (pages: string[], options?: Record<string, unknown>) => Promise<Buffer>
  makeDocx: (options?: Record<string, unknown>) => Promise<Buffer>
  makeXlsx: () => Promise<Buffer>
  makePptx: () => Promise<Buffer>
  makeTextImage: (format: 'png' | 'jpg') => Promise<Buffer>
}

let fixtures: Fixtures
async function loadFixtures(): Promise<Fixtures> {
  // Loaded dynamically (absolute file URL) so the API's tsc program does not
  // drag in root test-only libs (pdfkit/docx/exceljs/pptxgenjs/sharp).
  const candidates = [
    resolve(process.cwd(), '../../packages/document-parser/test/fixtures.ts'),
    resolve(process.cwd(), 'packages/document-parser/test/fixtures.ts'),
  ]
  const file = candidates.find((candidate) => existsSync(candidate))
  if (!file) throw new Error('找不到 document-parser 测试夹具')
  return (await import(pathToFileURL(file).href)) as Fixtures
}

let ctx: TestApp
let app: TestApp['app']
let client: TestClient

const alphaText =
  'Alpha Project Notes\n\nQuantum computing uses qubits. Photosynthesis converts light energy into chemical energy.\n\nQuantum entanglement is a key resource for quantum networks.\n'
const betaText =
  '# Beta Research\n\nZebrafish regenerate heart tissue in the laboratory. Beta cells secrete insulin in the pancreas.\n\n## Details\n\nThis section covers beta cell biology and zebrafish research methods.\n'

type DocItem = {
  id: string
  title: string
  originalFilename: string
  extension: string
  processingStatus: string
  aiStatus: string
  chunkCount: number
  folderId: string | null
  folderName: string | null
  processingError?: string | null
  summary?: string | null
  pageCount?: number | null
  collections: { id: string; name: string; origin: string; confirmed: boolean }[]
  tags: { id: string; name: string; origin: string; confirmed: boolean }[]
  deletedAt?: string | null
}

const ids = {
  alpha: '',
  beta: '',
  pdf: '',
  docx: '',
  xlsx: '',
  pptx: '',
  empty: '',
  folderRoot: '',
  folderChild: '',
  userCard: '',
  jobDoc: '',
  otherTag: '',
  collection2: '',
}
let etfCollectionId = ''
let topCollectionId = ''
let tagId = ''

async function listDocs(query = ''): Promise<{ items: DocItem[]; total: number; page: number; pageSize: number }> {
  const response = await client.get(`/api/documents${query}`)
  expect(response.statusCode, response.body).toBe(200)
  return json(response)
}

async function detail(id: string): Promise<Record<string, unknown>> {
  const response = await client.get(`/api/documents/${id}`)
  expect(response.statusCode, response.body).toBe(200)
  return json(response) as Record<string, unknown>
}

async function drain(): Promise<number> {
  return ctx.worker.drain()
}

beforeAll(async () => {
  fixtures = await loadFixtures()
  ctx = await createTestApp()
  app = ctx.app
  client = new TestClient(app)
  await client.setupOwner()
})

afterAll(async () => {
  await ctx.close()
})

describe('collections presets', () => {
  it('exposes the 27 seeded categories (5 roots + 22 children)', async () => {
    const response = await client.get('/api/collections')
    expect(response.statusCode).toBe(200)
    const items = json<{ items: { id: string; name: string; parentId: string | null; isSystem: boolean; documentCount: number }[] }>(response).items
    expect(items).toHaveLength(27)
    const top = items.find((item) => item.name === '投资与金融')
    const etf = items.find((item) => item.name === 'ETF')
    expect(top?.parentId).toBeNull()
    expect(etf?.parentId).toBe(top?.id)
    etfCollectionId = etf?.id ?? ''
    topCollectionId = top?.id ?? ''
    expect(etfCollectionId).toBeTruthy()
  })
})

describe('upload', () => {
  it('accepts a multipart batch, reports unsupported extension per file and dedupes by SHA-256', async () => {
    const response = await client.upload('/api/documents/upload', [
      { filename: 'alpha-notes.txt', content: textFixture(alphaText) },
      { filename: 'beta-research.md', content: textFixture(betaText) },
      { filename: 'bad.exe', content: Buffer.from('MZ not allowed') },
    ])
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{
      uploaded: DocItem[]
      duplicates: { filename: string; sha256: string; existingId: string; existingTitle: string }[]
      failed: { filename: string; message: string }[]
      jobIds: string[]
    }>(response)
    expect(body.uploaded).toHaveLength(2)
    expect(body.failed).toEqual([{ filename: 'bad.exe', message: expect.stringContaining('不支持') }])
    expect(body.jobIds).toHaveLength(2)
    for (const doc of body.uploaded) {
      expect(doc.processingStatus).toBe('queued')
      expect(doc.aiStatus).toBe('not_configured')
      expect(doc.chunkCount).toBe(0)
      expect(doc.collections).toEqual([])
      expect(doc.tags).toEqual([])
      expect(doc.title).not.toContain('.')
    }
    const alpha = body.uploaded.find((doc) => doc.originalFilename === 'alpha-notes.txt')
    const beta = body.uploaded.find((doc) => doc.originalFilename === 'beta-research.md')
    expect(alpha?.title).toBe('alpha-notes')
    expect(beta?.title).toBe('beta-research')
    ids.alpha = alpha?.id ?? ''
    ids.beta = beta?.id ?? ''
    expect(ids.alpha).toBeTruthy()
    // Uploaded docs are queued: no chunks yet.
    const before = await listDocs()
    expect(before.items.find((doc) => doc.id === ids.alpha)?.processingStatus).toBe('queued')
  })

  it('reports duplicate content with the existing document instead of creating a new one', async () => {
    const sha = (await import('node:crypto')).createHash('sha256').update(textFixture(alphaText)).digest('hex')
    const response = await client.upload('/api/documents/upload', [
      { filename: 'alpha-copy.txt', content: textFixture(alphaText) },
    ])
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{ uploaded: DocItem[]; duplicates: { filename: string; sha256: string; existingId: string; existingTitle: string }[] }>(response)
    expect(body.uploaded).toHaveLength(0)
    expect(body.duplicates).toHaveLength(1)
    expect(body.duplicates[0]).toMatchObject({ filename: 'alpha-copy.txt', sha256: sha, existingId: ids.alpha, existingTitle: 'alpha-notes' })
    const all = await listDocs('?pageSize=100')
    expect(all.items.filter((doc) => doc.originalFilename === 'alpha-copy.txt')).toHaveLength(0)
  })

  it('rejects content whose magic bytes mismatch the extension', async () => {
    const response = await client.upload('/api/documents/upload', [
      { filename: 'fake.pdf', content: textFixture('this is plain text, not a pdf') },
      { filename: 'fake.docx', content: textFixture('this is not a zip archive') },
      { filename: 'notimage.png', content: Buffer.from('not a png at all') },
    ])
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{ uploaded: DocItem[]; failed: { filename: string; message: string }[] }>(response)
    expect(body.uploaded).toHaveLength(0)
    expect(body.failed).toHaveLength(3)
    for (const failed of body.failed) expect(failed.message).toContain('不符')
    const all = await listDocs('?pageSize=100')
    expect(all.items.some((doc) => ['fake.pdf', 'fake.docx', 'notimage.png'].includes(doc.originalFilename))).toBe(false)
  })

  it('enforces the batch file limit and the per-file size limit', async () => {
    const tooMany = await client.upload('/api/documents/upload', [
      { filename: 'm1.txt', content: textFixture('one') },
      { filename: 'm2.txt', content: textFixture('two') },
      { filename: 'm3.txt', content: textFixture('three') },
      { filename: 'm4.txt', content: textFixture('four') },
    ])
    expect(tooMany.statusCode).toBe(400)
    expect(errorCode(tooMany)).toBe('VALIDATION_ERROR')
    expect(tooMany.body).toContain('3')

    const big = Buffer.alloc(2 * 1024 * 1024 + 64, 0x61) // > MAX_UPLOAD_MB=2 in tests
    const oversize = await client.upload('/api/documents/upload', [{ filename: 'big.txt', content: big }])
    expect(oversize.statusCode, oversize.body).toBe(200)
    const body = json<{ uploaded: DocItem[]; failed: { filename: string; message: string }[] }>(oversize)
    expect(body.uploaded).toHaveLength(0)
    expect(body.failed).toHaveLength(1)
    expect(body.failed[0]?.message).toContain('大小限制')
  })
})

describe('worker processing and previews', () => {
  it('processes queued text documents to ready with chunks', async () => {
    const processed = await drain()
    expect(processed).toBeGreaterThanOrEqual(2)
    const alpha = await detail(ids.alpha)
    expect(alpha).toMatchObject({ processingStatus: 'ready', aiStatus: 'not_configured', processingError: null, summary: null })
    expect(alpha.chunkCount as number).toBeGreaterThan(0)
    expect(alpha.keyPoints).toEqual([])
    expect(alpha.keywords).toEqual([])
    const beta = await detail(ids.beta)
    expect(beta.processingStatus).toBe('ready')
    expect(beta.chunkCount as number).toBeGreaterThan(0)
    // Versions exist and are marked current.
    const versions = alpha.versions as { versionNo: number; originalFilename: string; isCurrent: boolean; sha256: string; sizeBytes: number }[]
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({ versionNo: 1, originalFilename: 'alpha-notes.txt', isCurrent: true })
    expect(versions[0]?.sha256).toMatch(/^[0-9a-f]{64}$/)
    // Jobs succeeded with attempts recorded.
    const jobs = json<{ items: { id: string; status: string; progress: number; documentId: string | null; documentTitle?: string }[] }>(
      await client.get(`/api/jobs?documentId=${ids.alpha}`),
    )
    expect(jobs.items[0]).toMatchObject({ status: 'succeeded', progress: 100, documentId: ids.alpha, documentTitle: 'alpha-notes' })
  })

  it('parses PDF/DOCX/XLSX/PPTX with source locators and line/page/sheet/slide previews', async () => {
    const pdf = await fixtures.makePdf(['Zebrafish study page one. UniqueMarkerPDF appears here.', 'Second page about galaxies and stars.'])
    const docx = await fixtures.makeDocx({ title: 'Fixture Docx' })
    const xlsx = await fixtures.makeXlsx()
    const first = await client.upload('/api/documents/upload', [
      { filename: 'zebra-study.pdf', content: pdf },
      { filename: 'fixture.docx', content: docx },
      { filename: 'fixture.xlsx', content: xlsx },
    ])
    expect(first.statusCode, first.body).toBe(200)
    const firstBody = json<{ uploaded: DocItem[]; failed: { filename: string; message: string }[] }>(first)
    expect(firstBody.failed).toEqual([])
    expect(firstBody.uploaded).toHaveLength(3)
    ids.pdf = firstBody.uploaded.find((doc) => doc.extension === 'pdf')?.id ?? ''
    ids.docx = firstBody.uploaded.find((doc) => doc.extension === 'docx')?.id ?? ''
    ids.xlsx = firstBody.uploaded.find((doc) => doc.extension === 'xlsx')?.id ?? ''
    const pptx = await fixtures.makePptx()
    const second = await client.upload('/api/documents/upload', [{ filename: 'fixture.pptx', content: pptx }])
    expect(second.statusCode, second.body).toBe(200)
    const secondBody = json<{ uploaded: DocItem[]; failed: { filename: string; message: string }[] }>(second)
    expect(secondBody.failed).toEqual([])
    ids.pptx = secondBody.uploaded[0]?.id ?? ''
    await drain()

    const pdfDetail = await detail(ids.pdf)
    expect(pdfDetail.processingStatus).toBe('ready')
    expect(pdfDetail.pageCount).toBe(2)
    const pdfPreview = json<{ mode: string; mimeType: string; pageCount: number; chunks: { locator: Record<string, unknown>; content: string }[] }>(
      await client.get(`/api/documents/${ids.pdf}/preview`),
    )
    expect(pdfPreview.mode).toBe('pdf')
    expect(pdfPreview.mimeType).toBe('application/pdf')
    expect(pdfPreview.chunks.length).toBeGreaterThan(0)
    expect(pdfPreview.chunks[0]?.locator.page).toBe(1)
    expect(pdfPreview.chunks.map((chunk) => chunk.content).join(' ')).toContain('UniqueMarkerPDF')

    const docxPreview = json<{ mode: string; chunks: { locator: Record<string, unknown> }[] }>(
      await client.get(`/api/documents/${ids.docx}/preview`),
    )
    expect(docxPreview.mode).toBe('structured')
    expect(docxPreview.chunks.length).toBeGreaterThan(0)
    expect(docxPreview.chunks[0]?.locator).toHaveProperty('paragraph')

    const xlsxPreview = json<{ chunks: { locator: Record<string, unknown> }[] }>(await client.get(`/api/documents/${ids.xlsx}/preview`))
    expect(xlsxPreview.chunks.some((chunk) => typeof chunk.locator.sheet === 'string')).toBe(true)

    const pptxPreview = json<{ chunks: { locator: Record<string, unknown> }[] }>(await client.get(`/api/documents/${ids.pptx}/preview`))
    expect(pptxPreview.chunks.some((chunk) => typeof chunk.locator.slide === 'number')).toBe(true)

    // Keyword search returns the real PDF page locator.
    const search = json<{ results: { documentId: string; chunkId: string; locator: { page?: number }; snippet: string; matchedBy: string }[] }>(
      await client.get('/api/search?q=UniqueMarkerPDF&mode=keyword'),
    )
    const hit = search.results.find((result) => result.documentId === ids.pdf)
    expect(hit).toBeTruthy()
    expect(hit?.locator.page).toBe(1)
    expect(hit?.chunkId).toBeTruthy()
    expect(hit?.snippet).toContain('UniqueMarkerPDF')
  })

  it('marks empty documents as failed with a clear error (no fake readiness)', async () => {
    const response = await client.upload('/api/documents/upload', [{ filename: 'empty.txt', content: Buffer.from('   \n\n  ') }])
    expect(response.statusCode, response.body).toBe(200)
    const uploaded = json<{ uploaded: DocItem[] }>(response).uploaded
    expect(uploaded).toHaveLength(1)
    const id = uploaded[0]?.id ?? ''
    await drain()
    const doc = await detail(id)
    expect(doc.processingStatus).toBe('failed')
    expect(String(doc.processingError)).toContain('文本内容')
    expect(doc.chunkCount).toBe(0)
    ids.empty = id
    // Chunks are not searchable for a failed doc.
    const search = json<{ results: unknown[] }>(await client.get('/api/search?q=' + encodeURIComponent('alpha-notes') + '&mode=keyword'))
    expect(search.results.every((item) => (item as { documentId: string }).documentId !== id)).toBe(true)
  })

  it('rejects a non-multipart upload request', async () => {
    const response = await client.request('POST', '/api/documents/upload', { payload: { files: 'nope' } })
    expect(response.statusCode).toBe(400)
    expect(errorCode(response)).toBe('VALIDATION_ERROR')
  })

  it('accepts PNG/JPG uploads but rejects unsupported/mismatched images', async () => {
    const png = await fixtures.makeTextImage('png')
    const jpg = await fixtures.makeTextImage('jpg')
    const response = await client.upload('/api/documents/upload', [
      { filename: 'scan.png', content: png },
      { filename: 'scan.jpg', content: jpg },
      { filename: 'bad.jpg', content: png },
    ])
    expect(response.statusCode, response.body).toBe(200)
    const body = json<{ uploaded: DocItem[]; failed: { filename: string; message: string }[] }>(response)
    expect(body.uploaded).toHaveLength(2)
    expect(body.failed).toHaveLength(1)
    expect(body.failed[0]?.filename).toBe('bad.jpg')
    // Do not process these images here (OCR is covered by the parser test suite);
    // clean them up while they are queued so OCR never runs in this file.
    for (const doc of body.uploaded) {
      const del = await client.delete(`/api/documents/${doc.id}/permanent`, { confirm: true })
      expect(del.statusCode, del.body).toBe(200)
    }
  })
})

describe('file streaming, preview and export', () => {
  it('streams the original with correct headers', async () => {
    const response = await client.get(`/api/documents/${ids.alpha}/file`)
    expect(response.statusCode).toBe(200)
    expect(header(response, 'content-type')).toContain('text/plain')
    expect(header(response, 'accept-ranges')).toBe('bytes')
    expect(header(response, 'x-content-type-options')).toBe('nosniff')
    expect(header(response, 'cache-control')).toBe('private, max-age=0')
    expect(header(response, 'content-disposition')).toContain('inline')
    expect(header(response, 'content-disposition')).toContain("filename*=UTF-8''alpha-notes.txt")
    expect(response.rawPayload.toString('utf8')).toBe(alphaText)
  })

  it('supports single byte ranges (206) and rejects invalid ranges (416)', async () => {
    const full = Buffer.from(alphaText, 'utf8')
    const range = await client.request('GET', `/api/documents/${ids.alpha}/file`, { headers: { range: 'bytes=0-9' }, absorb: false })
    expect(range.statusCode).toBe(206)
    expect(header(range, 'content-range')).toBe(`bytes 0-9/${full.length}`)
    expect(header(range, 'content-length')).toBe('10')
    expect(range.rawPayload.equals(full.subarray(0, 10))).toBe(true)

    const suffix = await client.request('GET', `/api/documents/${ids.alpha}/file`, { headers: { range: 'bytes=-5' }, absorb: false })
    expect(suffix.statusCode).toBe(206)
    expect(suffix.rawPayload.equals(full.subarray(full.length - 5))).toBe(true)

    const invalid = await client.request('GET', `/api/documents/${ids.alpha}/file`, { headers: { range: 'bytes=999999-' }, absorb: false })
    expect(invalid.statusCode).toBe(416)
    expect(header(invalid, 'content-range')).toBe(`bytes */${full.length}`)
    const multi = await client.request('GET', `/api/documents/${ids.alpha}/file`, { headers: { range: 'bytes=0-1,3-4' }, absorb: false })
    expect(multi.statusCode).toBe(416)
  })

  it('adds attachment disposition when download=1', async () => {
    const response = await client.get(`/api/documents/${ids.pdf}/file?download=1`)
    expect(response.statusCode).toBe(200)
    expect(header(response, 'content-disposition')).toMatch(/^attachment; filename="document-/)
    expect(header(response, 'content-type')).toBe('application/pdf')
    expect(response.rawPayload.subarray(0, 5).toString('latin1')).toBe('%PDF-')
  })

  it('exports Markdown and JSON knowledge documents', async () => {
    const md = await client.get(`/api/documents/${ids.alpha}/export?format=md`)
    expect(md.statusCode).toBe(200)
    expect(header(md, 'content-type')).toContain('text/markdown')
    expect(header(md, 'content-disposition')).toContain('attachment')
    expect(md.body).toContain('# alpha-notes')
    expect(md.body).toContain('Quantum computing uses qubits')
    expect(md.body).toContain('## 原文片段')

    const asJson = await client.get(`/api/documents/${ids.alpha}/export?format=json`)
    expect(asJson.statusCode).toBe(200)
    expect(header(asJson, 'content-type')).toContain('application/json')
    const body = json<{ document: { id: string; title: string }; chunks: { content: string; locator: Record<string, unknown> }[] }>(asJson)
    expect(body.document).toMatchObject({ id: ids.alpha, title: 'alpha-notes' })
    expect(body.chunks.length).toBeGreaterThan(0)
    expect(body.chunks[0]?.locator).toBeTruthy()

    const badFormat = await client.get(`/api/documents/${ids.alpha}/export?format=exe`)
    expect(badFormat.statusCode).toBe(400)
    expect(errorCode(badFormat)).toBe('VALIDATION_ERROR')
  })

  it('returns 404 for unknown documents and 400 for malformed ids', async () => {
    const missing = await client.get('/api/documents/00000000-0000-4000-8000-000000000000')
    expect(missing.statusCode).toBe(404)
    expect(errorCode(missing)).toBe('NOT_FOUND')
    const malformed = await client.get('/api/documents/not-a-uuid')
    expect(malformed.statusCode).toBe(400)
    expect(errorCode(malformed)).toBe('VALIDATION_ERROR')
    expect((await client.get('/api/documents/00000000-0000-4000-8000-000000000000/file')).statusCode).toBe(404)
    expect((await client.get('/api/documents/00000000-0000-4000-8000-000000000000/preview')).statusCode).toBe(404)
  })
})

describe('folders, collections and tags', () => {
  it('supports folders (CRUD, cycle rejection, uniqueness, deletion rules)', async () => {
    const root = await client.post('/api/folders', { name: '  资料  ' })
    expect(root.statusCode, root.body).toBe(200)
    const rootFolder = json<{ id: string; name: string; parentId: string | null; documentCount: number }>(root)
    expect(rootFolder.name).toBe('资料')
    ids.folderRoot = rootFolder.id
    const child = await client.post('/api/folders', { name: '子目录', parentId: rootFolder.id })
    expect(child.statusCode, child.body).toBe(200)
    ids.folderChild = json<{ id: string }>(child).id
    const dup = await client.post('/api/folders', { name: ' 资料 ', parentId: null })
    expect(dup.statusCode).toBe(409)
    expect(errorCode(dup)).toBe('DUPLICATE')
    // Moving root under its child would create a cycle.
    const cycle = await client.patch(`/api/folders/${rootFolder.id}`, { parentId: ids.folderChild })
    expect(cycle.statusCode).toBe(409)
    expect(errorCode(cycle)).toBe('CONFLICT')
    // Moving the child to root works.
    const moved = await client.patch(`/api/folders/${ids.folderChild}`, { parentId: null })
    expect(moved.statusCode, moved.body).toBe(200)
    expect(json<{ parentId: string | null }>(moved).parentId).toBeNull()
    // Move back under root for the document assignment test.
    const movedBack = await client.patch(`/api/folders/${ids.folderChild}`, { parentId: ids.folderRoot })
    expect(movedBack.statusCode).toBe(200)
    // Deleting the folder that still has a child is rejected.
    const delRootWithChild = await client.delete(`/api/folders/${ids.folderRoot}`)
    expect(delRootWithChild.statusCode).toBe(409)
    expect(errorCode(delRootWithChild)).toBe('CONFLICT')
    // Empty folder deletion works.
    const empty = await client.post('/api/folders', { name: '临时空目录' })
    const emptyId = json<{ id: string }>(empty).id
    expect((await client.delete(`/api/folders/${emptyId}`)).statusCode).toBe(200)
  })

  it('validates folder names and references', async () => {
    expect((await client.post('/api/folders', { name: '   ' })).statusCode).toBe(400)
    expect((await client.post('/api/folders', { name: 'x'.repeat(121) })).statusCode).toBe(400)
    const badParent = await client.post('/api/folders', { name: 'orphan', parentId: '00000000-0000-4000-8000-000000000000' })
    expect(badParent.statusCode).toBe(400)
    expect(errorCode(badParent)).toBe('VALIDATION_ERROR')
  })

  it('creates tags, normalises names and enforces uniqueness', async () => {
    const created = await client.post('/api/tags', { name: '  ETF  ' })
    expect(created.statusCode, created.body).toBe(200)
    const tag = json<{ id: string; name: string; documentCount: number }>(created)
    tagId = tag.id
    expect(tag.name).toBe('ETF')
    const dup = await client.post('/api/tags', { name: 'etf' })
    expect(dup.statusCode).toBe(409)
    expect(errorCode(dup)).toBe('DUPLICATE')
    const tooLong = await client.post('/api/tags', { name: 'x'.repeat(61) })
    expect(tooLong.statusCode).toBe(400)
    const other = await client.post('/api/tags', { name: '研究' })
    ids.otherTag = json<{ id: string }>(other).id
    const renamed = await client.patch(`/api/tags/${tagId}`, { name: 'ETF 投资' })
    expect(renamed.statusCode, renamed.body).toBe(200)
    expect(json<{ name: string }>(renamed).name).toBe('ETF 投资')
    const clash = await client.patch(`/api/tags/${tagId}`, { name: '研究' })
    expect(clash.statusCode).toBe(409)
    const renameBack = await client.patch(`/api/tags/${tagId}`, { name: 'ETF' })
    expect(renameBack.statusCode).toBe(200)
    // Delete unused tag works; in-use tag requires force (tested after assignment).
    expect((await client.delete(`/api/tags/${ids.otherTag}`)).statusCode).toBe(200)
  })

  it('allows creating custom collections, rejects cycles and depth > 5', async () => {
    const custom = await client.post('/api/collections', { name: '自定义分类', parentId: etfCollectionId, description: '测试用' })
    expect(custom.statusCode, custom.body).toBe(200)
    ids.collection2 = json<{ id: string }>(custom).id
    // depth: root(0) -> ETF(1) -> custom(2) -> l3(3) -> l4(4); l5 would be depth 5 (> 5 levels).
    const l3 = await client.post('/api/collections', { name: 'L3', parentId: ids.collection2 })
    expect(l3.statusCode).toBe(200)
    const l3id = json<{ id: string }>(l3).id
    const l4 = await client.post('/api/collections', { name: 'L4', parentId: l3id })
    expect(l4.statusCode).toBe(200)
    const l4id = json<{ id: string }>(l4).id
    const l5 = await client.post('/api/collections', { name: 'L5', parentId: l4id })
    expect(l5.statusCode).toBe(409)
    expect(errorCode(l5)).toBe('CONFLICT')
    // Cycle: move ETF under its descendant L3.
    const cycle = await client.patch(`/api/collections/${etfCollectionId}`, { parentId: l3id })
    expect(cycle.statusCode).toBe(409)
    // Duplicate under same parent.
    const dup = await client.post('/api/collections', { name: 'etf', parentId: topCollectionId })
    expect(dup.statusCode).toBe(409)
    // Deleting a collection with children is rejected.
    expect((await client.delete(`/api/collections/${etfCollectionId}`)).statusCode).toBe(409)
    // Rename + re-parent L4 to the top level (no descendants -> fine).
    const moved = await client.patch(`/api/collections/${l4id}`, { name: 'L4 移动', parentId: null })
    expect(moved.statusCode, moved.body).toBe(200)
    expect(json<{ name: string; parentId: string | null }>(moved)).toMatchObject({ name: 'L4 移动', parentId: null })
    // Cleanup custom chain.
    await client.delete(`/api/collections/${l4id}`)
    await client.delete(`/api/collections/${l3id}`)
    await client.delete(`/api/collections/${ids.collection2}`)
    const after = json<{ items: { name: string }[] }>(await client.get('/api/collections'))
    expect(after.items.find((item) => item.name === 'L4 移动')).toBeUndefined()
  })

  it('assigns folder, collections and tags via PATCH and filters documents accordingly', async () => {
    const response = await client.patch(`/api/documents/${ids.alpha}`, {
      title: 'Alpha 项目笔记',
      folderId: ids.folderChild,
      collectionIds: [etfCollectionId],
      tagIds: [tagId],
    })
    expect(response.statusCode, response.body).toBe(200)
    const doc = json<DocItem & { folderName: string | null; collections: { origin: string; confirmed: boolean }[] }>(response)
    expect(doc.title).toBe('Alpha 项目笔记')
    expect(doc.folderId).toBe(ids.folderChild)
    expect(doc.folderName).toBe('子目录')
    expect(doc.collections).toEqual([{ id: etfCollectionId, name: 'ETF', origin: 'user', confirmed: true }])
    expect(doc.tags).toEqual([{ id: tagId, name: 'ETF', origin: 'user', confirmed: true }])

    const byFolder = await listDocs(`?folderId=${ids.folderChild}`)
    expect(byFolder.items.map((item) => item.id)).toEqual([ids.alpha])
    expect(byFolder.items[0]?.folderName).toBe('子目录')
    const byCollection = await listDocs(`?collectionId=${etfCollectionId}`)
    expect(byCollection.items.map((item) => item.id)).toEqual([ids.alpha])
    const byTag = await listDocs(`?tagId=${tagId}`)
    expect(byTag.items.map((item) => item.id)).toEqual([ids.alpha])
    const byType = await listDocs('?type=md')
    expect(byType.items.map((item) => item.id)).toContain(ids.beta)
    expect(byType.items.every((item) => item.extension === 'md')).toBe(true)
    const byQuery = await listDocs('?q=Alpha')
    expect(byQuery.items.map((item) => item.id)).toContain(ids.alpha)
    const byTitle = await listDocs('?q=beta-research&sort=title')
    expect(byTitle.items.map((item) => item.id)).toContain(ids.beta)

    // Tag counts: confirmed usage only.
    const tags = json<{ items: { id: string; name: string; documentCount: number }[] }>(await client.get('/api/tags'))
    expect(tags.items.find((tag) => tag.id === tagId)?.documentCount).toBe(1)
    const collections = json<{ items: { id: string; name: string; documentCount: number }[] }>(await client.get('/api/collections'))
    expect(collections.items.find((item) => item.id === etfCollectionId)?.documentCount).toBe(1)
    // Tag/collection in use cannot be deleted without force.
    expect((await client.delete(`/api/tags/${tagId}`)).statusCode).toBe(409)
    expect((await client.delete(`/api/collections/${etfCollectionId}`)).statusCode).toBe(409)
    // Folder with documents (even trashed) cannot be deleted.
    expect((await client.delete(`/api/folders/${ids.folderChild}`)).statusCode).toBe(409)
  })

  it('replaces relations when PATCH sends new id arrays, and rejects unknown ids', async () => {
    const tag2 = await client.post('/api/tags', { name: '临时标签' })
    const tag2Id = json<{ id: string }>(tag2).id
    const replaced = await client.patch(`/api/documents/${ids.alpha}`, { tagIds: [tag2Id] })
    expect(replaced.statusCode, replaced.body).toBe(200)
    const doc = json<DocItem>(replaced)
    expect(doc.tags.map((tag) => tag.name)).toEqual(['临时标签'])
    // Restore original tag for later tests (replace).
    const restored = await client.patch(`/api/documents/${ids.alpha}`, { tagIds: [tagId] })
    expect(json<DocItem>(restored).tags.map((tag) => tag.name)).toEqual(['ETF'])
    // Force-delete the unused tag.
    expect((await client.delete(`/api/tags/${tag2Id}`)).statusCode).toBe(200)

    const unknownCollection = await client.patch(`/api/documents/${ids.alpha}`, { collectionIds: ['00000000-0000-4000-8000-000000000000'] })
    expect(unknownCollection.statusCode).toBe(400)
    expect(errorCode(unknownCollection)).toBe('VALIDATION_ERROR')
    const unknownTag = await client.patch(`/api/documents/${ids.alpha}`, { tagIds: ['00000000-0000-4000-8000-000000000000'] })
    expect(unknownTag.statusCode).toBe(400)
    const unknownFolder = await client.patch(`/api/documents/${ids.alpha}`, { folderId: '00000000-0000-4000-8000-000000000000' })
    expect(unknownFolder.statusCode).toBe(400)
    // Moving to root folder works.
    const cleared = await client.patch(`/api/documents/${ids.alpha}`, { folderId: null })
    expect(json<DocItem>(cleared).folderId).toBeNull()
    const back = await client.patch(`/api/documents/${ids.alpha}`, { folderId: ids.folderChild })
    expect(json<DocItem>(back).folderId).toBe(ids.folderChild)
  })

  it('supports collection and tag force deletion, removing relations', async () => {
    const custom = await client.post('/api/collections', { name: '强制删除测试' })
    const customId = json<{ id: string }>(custom).id
    await client.patch(`/api/documents/${ids.alpha}`, { collectionIds: [etfCollectionId, customId] })
    const refused = await client.delete(`/api/collections/${customId}`)
    expect(refused.statusCode).toBe(409)
    const forced = await client.delete(`/api/collections/${customId}?force=true`)
    expect(forced.statusCode, forced.body).toBe(200)
    expect(json<{ ok: boolean; relationsRemoved: number }>(forced).relationsRemoved).toBe(1)
    const doc = await detail(ids.alpha)
    expect((doc.collections as { id: string }[]).map((item) => item.id)).toEqual([etfCollectionId])
    // Tag force delete path.
    const scratchTag = await client.post('/api/tags', { name: '强制标签' })
    const scratchTagId = json<{ id: string }>(scratchTag).id
    await client.patch(`/api/documents/${ids.beta}`, { tagIds: [scratchTagId] })
    expect((await client.delete(`/api/tags/${scratchTagId}`)).statusCode).toBe(409)
    const tagForced = await client.delete(`/api/tags/${scratchTagId}?force=true`)
    expect(tagForced.statusCode, tagForced.body).toBe(200)
    expect(json<{ ok: boolean; relationsRemoved: number }>(tagForced).relationsRemoved).toBe(1)
  })
})

describe('keyword search and history', () => {
  it('finds chunks, titles and applies filters with locators', async () => {
    const quantum = json<{
      query: string
      mode: string
      results: { documentId: string; chunkId: string | null; matchedBy: string; locator: { lineStart?: number; lineEnd?: number } | null; snippet: string; relevance: number }[]
      total: number
      tookMs: number
    }>(await client.get('/api/search?q=quantum&mode=keyword'))
    expect(quantum.query).toBe('quantum')
    expect(quantum.mode).toBe('keyword')
    expect(typeof quantum.tookMs).toBe('number')
    const hit = quantum.results.find((item) => item.documentId === ids.alpha)
    expect(hit).toBeTruthy()
    expect(hit?.matchedBy).toBe('keyword')
    expect(hit?.chunkId).toBeTruthy()
    expect(hit?.locator).toMatchObject({ lineStart: expect.any(Number) })
    expect(hit?.snippet.toLowerCase()).toContain('quantum')
    expect(hit?.relevance).toBeGreaterThan(0)
    expect(hit?.relevance).toBeLessThanOrEqual(1)

    const titleHit = json<{ results: { documentId: string; chunkId: string | null; matchedBy: string; locator: unknown }[] }>(
      await client.get('/api/search?q=beta-research&mode=keyword'),
    )
    const title = titleHit.results.find((item) => item.documentId === ids.beta)
    expect(title).toMatchObject({ matchedBy: 'title', chunkId: null, locator: null })

    // Filters.
    const filtered = json<{ results: { documentId: string }[]; total: number }>(
      await client.get(`/api/search?q=${encodeURIComponent('量子')}&mode=keyword&collectionId=${etfCollectionId}&type=txt`),
    )
    // Chinese term not present in the English fixture -> zero results, no error.
    expect(filtered.results).toEqual([])
    expect(filtered.total).toBe(0)
    const byCollection = json<{ results: { documentId: string }[] }>(
      await client.get(`/api/search?q=quantum&mode=keyword&collectionId=${etfCollectionId}`),
    )
    expect(byCollection.results.some((item) => item.documentId === ids.alpha)).toBe(true)
    const otherCollection = json<{ results: { documentId: string }[] }>(
      await client.get('/api/search?q=Zebrafish&mode=keyword&collectionId=' + topCollectionId),
    )
    expect(otherCollection.results.some((item) => item.documentId === ids.beta)).toBe(false)
    const byFolder = json<{ results: { documentId: string }[] }>(
      await client.get(`/api/search?q=quantum&mode=keyword&folderId=${ids.folderChild}`),
    )
    expect(byFolder.results.map((item) => item.documentId)).toEqual([ids.alpha])
    const byTag = json<{ results: { documentId: string }[] }>(await client.get(`/api/search?q=quantum&mode=keyword&tagId=${tagId}`))
    expect(byTag.results.map((item) => item.documentId)).toEqual([ids.alpha])
    const excluded = json<{ results: { documentId: string }[] }>(await client.get('/api/search?q=Zebrafish&mode=keyword&type=pdf'))
    expect(excluded.results.some((item) => item.documentId === ids.beta)).toBe(false)
  })

  it('degrades hybrid to keyword when no embedding model is configured; semantic returns 409', async () => {
    const hybrid = json<{ mode: string; results: { matchedBy: string }[] }>(await client.get('/api/search?q=quantum&mode=hybrid'))
    expect(hybrid.mode).toBe('keyword')
    expect(hybrid.results.length).toBeGreaterThan(0)
    expect(hybrid.results.every((item) => ['title', 'keyword'].includes(item.matchedBy))).toBe(true)
    const semantic = await client.get('/api/search?q=quantum&mode=semantic')
    expect(semantic.statusCode).toBe(409)
    expect(errorCode(semantic)).toBe('NO_EMBEDDING_MODEL')
  })

  it('validates the query and paginates', async () => {
    for (const url of ['/api/search', '/api/search?q=', '/api/search?q=%20%20']) {
      const response = await client.get(url)
      expect(response.statusCode, url).toBe(400)
      expect(errorCode(response)).toBe('EMPTY_QUERY')
    }
    const invalidMode = await client.get('/api/search?q=quantum&mode=fuzzy')
    expect(invalidMode.statusCode).toBe(400)
    const page = json<{ results: unknown[]; total: number }>(await client.get('/api/search?q=quantum&mode=keyword&limit=1&offset=0'))
    expect(page.results.length).toBeLessThanOrEqual(1)
    expect(page.total).toBeGreaterThanOrEqual(page.results.length)
    const badDate = await client.get('/api/search?q=quantum&from=not-a-date')
    expect(badDate.statusCode).toBe(400)
  })

  it('records searches in history without results and can clear them', async () => {
    const history = json<{ items: { id: string; query: string; mode: string; createdAt: string }[] }>(
      await client.get('/api/search/history?limit=50'),
    )
    expect(history.items.length).toBeGreaterThan(0)
    expect(history.items.some((item) => item.query === 'quantum')).toBe(true)
    expect(history.items[0]).not.toHaveProperty('results')
    const limited = json<{ items: unknown[] }>(await client.get('/api/search/history?limit=2'))
    expect(limited.items).toHaveLength(2)
    const cleared = await client.delete('/api/search/history')
    expect(cleared.statusCode).toBe(200)
    expect(json(cleared)).toEqual({ ok: true })
    expect(json<{ items: unknown[] }>(await client.get('/api/search/history')).items).toEqual([])
  })
})

describe('versions, jobs and trash', () => {
  it('adds a new immutable version, rejects duplicate current content and preserves user data', async () => {
    // User-created card + confirmed taxonomy must survive a new version.
    const card = await client.post('/api/review/cards', {
      documentId: ids.alpha,
      front: '什么是量子纠缠？',
      back: '量子纠缠是一种量子关联。',
    })
    expect(card.statusCode, card.body).toBe(200)
    const userCardId = json<{ id: string }>(card).id
    ids.userCard = userCardId

    const same = await client.upload(`/api/documents/${ids.alpha}/versions`, [{ filename: 'alpha-notes.txt', content: textFixture(alphaText) }], {})
    // Wrong field name: nothing staged -> validation error.
    expect(same.statusCode).toBe(400)

    const versionText = 'Alpha Version Two\n\nUpdated quantum content with new material about lasers and optics.\n'
    const upload = await client.upload(`/api/documents/${ids.alpha}/versions`, [{ filename: 'alpha-v2.txt', content: textFixture(versionText) }], {})
    // `upload` sends field 'files' by default; versions expects 'file'.
    expect(upload.statusCode).toBe(400)
    const put = async (filename: string, content: Buffer) =>
      client.upload(`/api/documents/${ids.alpha}/versions`, [{ filename, content, field: 'file' }])
    const ok = await put('alpha-v2.txt', textFixture(versionText))
    expect(ok.statusCode, ok.body).toBe(200)
    const body = json<{ document: { versions: { versionNo: number; originalFilename: string; isCurrent: boolean }[]; processingStatus: string }; jobId: string }>(ok)
    expect(body.jobId).toBeTruthy()
    expect(body.document.processingStatus).toBe('queued')
    expect(body.document.versions.map((version) => version.versionNo)).toEqual([1, 2])
    expect(body.document.versions.find((version) => version.versionNo === 2)).toMatchObject({ originalFilename: 'alpha-v2.txt', isCurrent: true })
    expect(body.document.versions.find((version) => version.versionNo === 1)?.isCurrent).toBe(false)

    // A second version upload while processing is queued is rejected.
    const busy = await put('alpha-v3.txt', textFixture('third version'))
    expect(busy.statusCode).toBe(409)
    expect(errorCode(busy)).toBe('CONFLICT')

    await drain()
    const after = await detail(ids.alpha)
    expect(after.processingStatus).toBe('ready')
    expect(after.originalFilename).toBe('alpha-v2.txt')
    expect(after.versions).toHaveLength(2)
    const preview = json<{ chunks: { content: string }[] }>(await client.get(`/api/documents/${ids.alpha}/preview`))
    expect(preview.chunks.map((chunk) => chunk.content).join(' ')).toContain('Updated quantum content')
    expect(preview.chunks.map((chunk) => chunk.content).join(' ')).not.toContain('Photosynthesis')
    // Search only sees the current version's text.
    const oldSearch = json<{ results: { documentId: string }[] }>(await client.get('/api/search?q=Photosynthesis&mode=keyword'))
    expect(oldSearch.results.some((item) => item.documentId === ids.alpha)).toBe(false)
    // User-confirmed taxonomy + user card survived.
    expect((after.collections as { id: string }[]).map((item) => item.id)).toEqual([etfCollectionId])
    expect((after.tags as { id: string }[]).map((item) => item.id)).toEqual([tagId])
    const cards = json<{ items: { id: string; origin: string }[] }>(await client.get(`/api/review/cards?documentId=${ids.alpha}`))
    expect(cards.items.find((item) => item.id === userCardId)).toMatchObject({ origin: 'user' })
    // Rejecting the current content as a new version is a 409 DUPLICATE (upload while idle).
    await drain()
    const duplicate = await put('alpha-v2.txt', textFixture(versionText))
    expect(duplicate.statusCode).toBe(409)
    expect(errorCode(duplicate)).toBe('DUPLICATE')
    // Unsupported extension in a version upload returns 400.
    const badExt = await put('evil.exe', Buffer.from('MZ'))
    expect(badExt.statusCode).toBe(400)
    expect(errorCode(badExt)).toBe('UNSUPPORTED_FILE')
    // Missing file field -> 400.
    const missing = await client.upload(`/api/documents/${ids.alpha}/versions`, [{ filename: 'x.txt', content: textFixture('x') }], {})
    expect(missing.statusCode).toBe(400)
  })

  it('lists, cancels and retries jobs', async () => {
    const upload = await client.upload('/api/documents/upload', [{ filename: 'job-test.txt', content: textFixture('Job control test document about scheduling.') }])
    const body = json<{ uploaded: DocItem[]; jobIds: string[] }>(upload)
    const docId = body.uploaded[0]?.id ?? ''
    const jobId = body.jobIds[0] ?? ''
    ids.jobDoc = docId
    const queued = await client.get('/api/jobs?status=queued')
    expect(json<{ items: { id: string; type: string; documentId: string }[] }>(queued).items.some((job) => job.id === jobId && job.type === 'ingest' && job.documentId === docId)).toBe(true)

    const cancel = await client.post(`/api/jobs/${jobId}/cancel`)
    expect(cancel.statusCode, cancel.body).toBe(200)
    const docAfterCancel = await detail(docId)
    expect(docAfterCancel.processingStatus).toBe('failed')
    expect(String(docAfterCancel.processingError)).toContain('取消')
    const cancelAgain = await client.post(`/api/jobs/${jobId}/cancel`)
    expect(cancelAgain.statusCode).toBe(409)

    const retry = await client.post(`/api/jobs/${jobId}/retry`)
    expect(retry.statusCode, retry.body).toBe(200)
    expect(json<{ ok: boolean; jobId: string }>(retry)).toEqual({ ok: true, jobId })
    expect((await detail(docId)).processingStatus).toBe('queued')
    // Retry while queued is rejected.
    expect((await client.post(`/api/jobs/${jobId}/retry`)).statusCode).toBe(409)
    await drain()
    expect((await detail(docId)).processingStatus).toBe('ready')
    const succeeded = json<{ items: { id: string; status: string; attempts: number }[] }>(await client.get(`/api/jobs?documentId=${docId}`))
    expect(succeeded.items[0]).toMatchObject({ status: 'succeeded', attempts: 1 })
    // Cancel on a finished job -> 409.
    expect((await client.post(`/api/jobs/${jobId}/cancel`)).statusCode).toBe(409)
    // Retry on a non-retryable id -> 404 / invalid id -> 400.
    expect((await client.post('/api/jobs/00000000-0000-4000-8000-000000000000/retry')).statusCode).toBe(404)
    expect((await client.post('/api/jobs/not-a-uuid/retry')).statusCode).toBe(400)
  })

  it('supports an active-job conflict on retry and cancel only for queued jobs', async () => {
    const upload = await client.upload('/api/documents/upload', [{ filename: 'job-test-2.txt', content: textFixture('Second job control document about cancellation handling.') }])
    const body = json<{ uploaded: DocItem[]; jobIds: string[] }>(upload)
    const docId = body.uploaded[0]?.id ?? ''
    const jobId = body.jobIds[0] ?? ''
    // Process endpoint while a queued job exists -> 409 CONFLICT.
    const processWhileQueued = await client.post(`/api/documents/${docId}/process`, { mode: 'full' })
    expect(processWhileQueued.statusCode).toBe(409)
    expect(errorCode(processWhileQueued)).toBe('CONFLICT')
    // Cancel then retry a second failed job state.
    expect((await client.post(`/api/jobs/${jobId}/cancel`)).statusCode).toBe(200)
    // Explicit AI/embedding modes require configured models -> 409.
    const aiMode = await client.post(`/api/documents/${docId}/process`, { mode: 'ai' })
    expect(aiMode.statusCode).toBe(409)
    expect(errorCode(aiMode)).toBe('NO_CHAT_MODEL')
    const embedMode = await client.post(`/api/documents/${docId}/process`, { mode: 'embedding' })
    expect(embedMode.statusCode).toBe(409)
    expect(errorCode(embedMode)).toBe('NO_EMBEDDING_MODEL')
    // Full reprocess works and is idempotent.
    const full = await client.post(`/api/documents/${docId}/process`, { mode: 'full' })
    expect(full.statusCode, full.body).toBe(202)
    expect(json<{ jobId: string }>(full).jobId).toBeTruthy()
    await drain()
    const doc = await detail(docId)
    expect(doc.processingStatus).toBe('ready')
  })

  it('trashes, restores and permanently purges documents and unreferenced objects', async () => {
    // A dedicated document for purge checks.
    const content = textFixture('Temporary permanent deletion marker: UnicornPurgeMarker.')
    const upload = await client.upload('/api/documents/upload', [{ filename: 'purge-me.txt', content }])
    const uploaded = json<{ uploaded: DocItem[]; jobIds: string[] }>(upload)
    const docId = uploaded.uploaded[0]?.id ?? ''
    await drain()
    const object = await ctx.pool.query<{ storage_key: string; file_object_id: string }>(
      'SELECT fo.storage_key, fo.id AS file_object_id FROM documents d JOIN file_objects fo ON fo.id = d.file_object_id WHERE d.id = $1',
      [docId],
    )
    const key = object.rows[0]?.storage_key ?? ''
    expect(await ctx.storage.exists(key)).toBe(true)

    // Soft delete: disappears from default list and search, appears in trash.
    const deleted = await client.delete(`/api/documents/${docId}`)
    expect(deleted.statusCode, deleted.body).toBe(200)
    expect(json(deleted)).toEqual({ ok: true })
    const activeList = await listDocs('?pageSize=100')
    expect(activeList.items.some((item) => item.id === docId)).toBe(false)
    const trashList = await listDocs('?trash=1&pageSize=100')
    const trashed = trashList.items.find((item) => item.id === docId)
    expect(trashed).toBeTruthy()
    expect(trashed?.deletedAt).toBeTruthy()
    // Detail still works while trashed; PATCH is rejected; search excludes it.
    expect((await detail(docId)).id).toBe(docId)
    const patchTrashed = await client.patch(`/api/documents/${docId}`, { title: 'nope' })
    expect(patchTrashed.statusCode).toBe(409)
    expect(errorCode(patchTrashed)).toBe('CONFLICT')
    const searchTrashed = json<{ results: { documentId: string }[] }>(await client.get('/api/search?q=UnicornPurgeMarker&mode=keyword'))
    expect(searchTrashed.results.some((item) => item.documentId === docId)).toBe(false)
    // Uploading the same bytes while the original is trashed is allowed (dedupe is per active document).
    const reupload = await client.upload('/api/documents/upload', [{ filename: 'purge-me-again.txt', content }])
    const reuploaded = json<{ uploaded: DocItem[]; duplicates: unknown[] }>(reupload)
    expect(reuploaded.uploaded).toHaveLength(1)
    const secondId = reuploaded.uploaded[0]?.id ?? ''
    expect(secondId).not.toBe(docId)
    // Purging the first document must NOT delete the object (still referenced by the second).
    const purgeFirst = await client.delete(`/api/documents/${docId}/permanent`, { confirm: true })
    expect(purgeFirst.statusCode, purgeFirst.body).toBe(200)
    expect(await ctx.storage.exists(key)).toBe(true)
    expect((await client.get(`/api/documents/${docId}`)).statusCode).toBe(404)
    // Purge the second document: object now unreferenced and removed from storage.
    const purgeSecond = await client.delete(`/api/documents/${secondId}/permanent`, { confirm: true })
    expect(purgeSecond.statusCode, purgeSecond.body).toBe(200)
    expect(await ctx.storage.exists(key)).toBe(false)
    const objectRow = await ctx.pool.query('SELECT id FROM file_objects WHERE sha256 = $1', [(await import('node:crypto')).createHash('sha256').update(content).digest('hex')])
    expect(objectRow.rowCount).toBe(0)
    const chunkRow = await ctx.pool.query('SELECT count(*)::int AS count FROM document_chunks WHERE document_id = $1', [docId])
    expect(chunkRow.rows[0]?.count).toBe(0)
    expect((await client.get(`/api/documents/${docId}/file`)).statusCode).toBe(404)
    // Trash listing no longer includes purged docs.
    expect((await listDocs('?trash=1&pageSize=100')).items.some((item) => item.id === docId)).toBe(false)

    // Restore flow on another document.
    const restoreUpload = await client.upload('/api/documents/upload', [{ filename: 'restore-me.txt', content: textFixture('Restorable content for the restore endpoint.') }])
    const restoreDoc = json<{ uploaded: DocItem[] }>(restoreUpload).uploaded[0]
    await drain()
    expect((await client.delete(`/api/documents/${restoreDoc?.id}`)).statusCode).toBe(200)
    const restore = await client.post(`/api/documents/${restoreDoc?.id}/restore`)
    expect(restore.statusCode, restore.body).toBe(200)
    expect(json<DocItem>(restore).id).toBe(restoreDoc?.id)
    expect((await listDocs('?pageSize=100')).items.some((item) => item.id === restoreDoc?.id)).toBe(true)

    // Permanent delete requires explicit confirmation.
    const noConfirm = await client.delete(`/api/documents/${docId}/permanent`)
    expect(noConfirm.statusCode).toBe(400)
    expect(errorCode(noConfirm)).toBe('VALIDATION_ERROR')
    const falseConfirm = await client.delete(`/api/documents/${restoreDoc?.id}/permanent`, { confirm: false })
    expect(falseConfirm.statusCode).toBe(400)
    const wrongConfirm = await client.delete(`/api/documents/${restoreDoc?.id}/permanent`, { confirm: 'yes' })
    expect(wrongConfirm.statusCode).toBe(400)
  })
})

describe('pagination, sorting and stats hooks', () => {
  it('paginates documents with stable totals', async () => {
    const first = await listDocs('?page=1&pageSize=3')
    expect(first.page).toBe(1)
    expect(first.pageSize).toBe(3)
    expect(first.items.length).toBeLessThanOrEqual(3)
    expect(first.total).toBeGreaterThanOrEqual(first.items.length)
    const second = await listDocs('?page=2&pageSize=3')
    expect(second.page).toBe(2)
    expect(second.total).toBe(first.total)
    const all = await listDocs('?pageSize=100')
    expect(all.total).toBeGreaterThanOrEqual(5)
    expect(all.items.length).toBe(all.total)
    // Invalid pagination -> 400.
    expect((await client.get('/api/documents?pageSize=101')).statusCode).toBe(400)
    expect((await client.get('/api/documents?page=0')).statusCode).toBe(400)
    expect((await client.get('/api/documents?trash=2')).statusCode).toBe(400)
    // sort=size returns descending sizes; sort=title ascending (case-insensitive).
    const bySize = await listDocs('?sort=size&pageSize=100')
    const sizes = bySize.items.map((item) => (item as unknown as { sizeBytes: number }).sizeBytes)
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a))
    const byTitle = await listDocs('?sort=title&pageSize=100')
    const titles = byTitle.items.map((item) => item.title.toLowerCase())
    expect(titles).toEqual([...titles].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
  })

  it('reports stats from real data', async () => {
    const overview = json<{
      documents: { total: number; ready: number; processing: number; failed: number; pendingOrganize: number; trash: number }
      collections: { id: string; name: string; count: number }[]
      recentDocuments: DocItem[]
      recentlyUpdated: { id: string; title: string; updatedAt: string }[]
      recentSearches: { query: string; mode: string }[]
      cards: { total: number; dueToday: number; reviewedToday: number }
      tasks: { queued: number; running: number; failed: number }
      ai: { chatConfigured: boolean; embeddingConfigured: boolean; embeddingModel: string | null; externalAiConsent: boolean }
      storage: { driver: string; usedBytes: number }
    }>(await client.get('/api/stats/overview'))
    expect(overview.documents.total).toBeGreaterThanOrEqual(5)
    expect(overview.documents.ready).toBeGreaterThanOrEqual(1)
    expect(overview.documents.failed).toBeGreaterThanOrEqual(1) // empty.txt
    expect(overview.documents.pendingOrganize).toBeGreaterThanOrEqual(1)
    expect(overview.collections.find((item) => item.id === topCollectionId)?.count).toBeGreaterThanOrEqual(1)
    expect(overview.recentDocuments.length).toBeGreaterThan(0)
    expect(overview.recentDocuments.length).toBeLessThanOrEqual(5)
    expect(overview.recentlyUpdated.length).toBeGreaterThan(0)
    expect(Array.isArray(overview.recentSearches)).toBe(true)
    expect(overview.recentSearches.length).toBeLessThanOrEqual(5)
    expect(overview.cards.total).toBeGreaterThanOrEqual(1)
    expect(overview.ai).toMatchObject({ chatConfigured: false, embeddingConfigured: false, embeddingModel: null, externalAiConsent: false })
    expect(overview.storage.driver).toBe('local')
    expect(overview.storage.usedBytes).toBeGreaterThan(0)
    expect(overview.tasks.queued).toBe(0) // images were purged, all jobs drained

    const knowledge = json<{
      byType: { type: string; count: number }[]
      byCollection: { id: string; name: string; count: number }[]
      importsByMonth: { month: string; count: number }[]
      cards: { total: number; due: number; reviewedThisWeek: number }
      topTags: { id: string; name: string; count: number }[]
      totalSizeBytes: number
    }>(await client.get('/api/stats/knowledge'))
    expect(knowledge.byType.find((item) => item.type === 'txt')?.count).toBeGreaterThanOrEqual(1)
    expect(knowledge.byType.find((item) => item.type === 'pdf')?.count).toBe(1)
    expect(knowledge.byCollection.find((item) => item.id === etfCollectionId)?.count).toBe(1)
    expect(knowledge.importsByMonth.length).toBe(12)
    expect(knowledge.importsByMonth.reduce((sum, item) => sum + item.count, 0)).toBe(overview.documents.total)
    expect(knowledge.topTags.find((item) => item.id === tagId)?.count).toBe(1)
    expect(knowledge.totalSizeBytes).toBeGreaterThan(0)
  })
})
