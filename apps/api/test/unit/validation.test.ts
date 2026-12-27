/**
 * Unit tests for pure validation helpers: byte ranges, file extension/magic
 * checks, query terms/snippets, config key decoding and reset guards.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  canonicalExtension,
  displayFilename,
  unsupportedExtensionMessage,
  validateFileContent,
} from '../../src/security/file-validation.ts'
import { parseRangeHeader } from '../../src/routes/documents.ts'
import { extractQueryTerms, makeSnippet } from '../../src/services/search.ts'
import { decodeEncryptionKey } from '../../src/config.ts'
import { assertResetAllowed } from '@knowflow/database'
import { collectionSeedId, stableUuid } from '@knowflow/database'
import { normalizeTagName, normalizeDisplayName, sanitizeFilename, titleFromFilename } from '@knowflow/shared'

describe('byte ranges', () => {
  it('parses single byte ranges', () => {
    expect(parseRangeHeader('bytes=0-9', 100)).toEqual({ start: 0, end: 9 })
    expect(parseRangeHeader('bytes=5-', 100)).toEqual({ start: 5, end: 99 })
    expect(parseRangeHeader('bytes=-10', 100)).toEqual({ start: 90, end: 99 })
    expect(parseRangeHeader('bytes=0-999', 100)).toEqual({ start: 0, end: 99 })
    expect(parseRangeHeader('bytes=-999', 100)).toEqual({ start: 0, end: 99 })
    expect(parseRangeHeader('bytes=99-99', 100)).toEqual({ start: 99, end: 99 })
  })

  it('rejects unsatisfiable, malformed and multi-range requests', () => {
    expect(parseRangeHeader('bytes=100-', 100)).toBeNull()
    expect(parseRangeHeader('bytes=5-2', 100)).toBeNull()
    expect(parseRangeHeader('bytes=-0', 100)).toBeNull()
    expect(parseRangeHeader('bytes=0-1,3-4', 100)).toBeNull()
    expect(parseRangeHeader('items=0-1', 100)).toBeNull()
    expect(parseRangeHeader('bytes=0-1', 0)).toBeNull()
    expect(parseRangeHeader('bytes=abc', 100)).toBeNull()
  })
})

describe('file validation', () => {
  let dir: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'kf-validate-'))
  })
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('normalises allowed extensions and rejects others', () => {
    expect(canonicalExtension('report.pdf')).toBe('pdf')
    expect(canonicalExtension('photo.JPEG')).toBe('jpg')
    expect(canonicalExtension('notes.markdown')).toBe('md')
    expect(canonicalExtension('archive.exe')).toBeNull()
    expect(canonicalExtension('no-extension')).toBeNull()
    expect(canonicalExtension('../../etc/passwd.txt')).toBe('txt')
    expect(unsupportedExtensionMessage('bad.exe')).toContain('.exe')
    expect(displayFilename('..\\..\\evil.txt')).toBe('evil.txt')
  })

  it('accepts text formats and rejects renamed binaries or NUL bytes', async () => {
    const textPath = join(dir, 'a.txt')
    await writeFile(textPath, 'hello knowflow\nsecond line\n')
    await expect(validateFileContent(textPath, 'txt', 30)).resolves.toBeUndefined()
    const mdPath = join(dir, 'a.md')
    await writeFile(mdPath, '# Title\n\n- item\n')
    await expect(validateFileContent(mdPath, 'md', 18)).resolves.toBeUndefined()

    const nulPath = join(dir, 'nul.txt')
    await writeFile(nulPath, Buffer.from([0x68, 0x69, 0x00, 0x01, 0x02]))
    await expect(validateFileContent(nulPath, 'txt', 5)).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })

    const renamedPng = join(dir, 'renamed.txt')
    await writeFile(renamedPng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]))
    await expect(validateFileContent(renamedPng, 'txt', 10)).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })

    const emptyPath = join(dir, 'empty.txt')
    await writeFile(emptyPath, Buffer.alloc(0))
    await expect(validateFileContent(emptyPath, 'txt', 0)).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })
  })

  it('checks PDF/PNG/JPG magic bytes', async () => {
    const pdfPath = join(dir, 'a.pdf')
    await writeFile(pdfPath, '%PDF-1.7\n%fake body')
    await expect(validateFileContent(pdfPath, 'pdf', 19)).resolves.toBeUndefined()
    const fakePdf = join(dir, 'fake.pdf')
    await writeFile(fakePdf, 'PK\x03\x04 not a pdf')
    await expect(validateFileContent(fakePdf, 'pdf', 16)).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })

    const pngPath = join(dir, 'a.png')
    await writeFile(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]))
    await expect(validateFileContent(pngPath, 'png', 12)).resolves.toBeUndefined()
    await expect(validateFileContent(pngPath, 'jpg', 12)).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })

    const jpgPath = join(dir, 'a.jpg')
    await writeFile(jpgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))
    await expect(validateFileContent(jpgPath, 'jpg', 6)).resolves.toBeUndefined()
    await expect(validateFileContent(jpgPath, 'png', 6)).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })
  })

  it('rejects non-zip content for Office extensions', async () => {
    const fakeDocx = join(dir, 'fake.docx')
    await writeFile(fakeDocx, 'this is not a zip archive at all')
    await expect(validateFileContent(fakeDocx, 'docx', 31)).rejects.toMatchObject({ code: 'UNSUPPORTED_FILE' })
  })
})

describe('query terms and snippets', () => {
  it('extracts meaningful CJK/Latin terms and drops stop words', () => {
    expect(extractQueryTerms('什么是ETF')).toEqual(['etf'])
    const terms = extractQueryTerms('如何选择股票')
    expect(terms).toContain('股票')
    expect(terms).toContain('选择股票')
    expect(terms).not.toContain('如何')
    expect(extractQueryTerms('the quick brown fox')).toEqual(['quick', 'brown', 'fox'])
    expect(extractQueryTerms('的了吗呢')).toEqual([])
    expect(extractQueryTerms('')).toEqual([])
  })

  it('builds a plain-text snippet around the match without HTML', () => {
    const content = `${'前文 '.repeat(40)}目标短语出现在这里，后面还有更多内容。${'后续 '.repeat(40)}`
    const snippet = makeSnippet(content, '目标短语', 80)
    expect(snippet).toContain('目标短语')
    expect(snippet.length).toBeLessThanOrEqual(84)
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet).not.toContain('<')
    expect(makeSnippet('short text', 'missing')).toBe('short text')
    expect(makeSnippet('   ', 'x')).toBe('')
  })
})

describe('config and seed helpers', () => {
  it('decodes only 32-byte base64 keys', () => {
    const key = Buffer.alloc(32, 7)
    expect(decodeEncryptionKey(key.toString('base64')).equals(key)).toBe(true)
    expect(() => decodeEncryptionKey('')).toThrow()
    expect(() => decodeEncryptionKey(Buffer.alloc(16).toString('base64'))).toThrow()
    expect(() => decodeEncryptionKey('not base64!!!')).toThrow()
  })

  it('produces stable UUID-shaped seed ids', () => {
    const a = stableUuid('collection:投资与金融')
    const b = stableUuid('collection:投资与金融')
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(collectionSeedId('投资与金融/股票投资')).not.toBe(collectionSeedId('投资与金融'))
  })

  it('guards the test-database reset', () => {
    expect(() => assertResetAllowed('postgresql://u:p@127.0.0.1:5432/knowflow', 'true')).toThrow(/test|e2e/)
    expect(() => assertResetAllowed('postgresql://u:p@127.0.0.1:5432/knowflow_test', undefined)).toThrow(/ALLOW_DB_RESET/)
    expect(assertResetAllowed('postgresql://u:p@127.0.0.1:5432/knowflow_test', 'true')).toBe('knowflow_test')
    expect(assertResetAllowed('postgresql://u:p@127.0.0.1:5432/knowflow_e2e', 'true')).toBe('knowflow_e2e')
  })

  it('normalises display names, tags and filenames', () => {
    expect(normalizeDisplayName('  My   Folder  ')).toBe('My Folder')
    expect(normalizeTagName('  ETF  ')).toBe('etf')
    expect(sanitizeFilename('C:\\Users\\me\\note.md')).toBe('note.md')
    expect(sanitizeFilename('a\u0000b\u202e.md')).toBe('ab.md')
    expect(titleFromFilename('报告 2026.pdf')).toBe('报告 2026')
    expect(titleFromFilename('.hidden')).toBe('.hidden')
  })
})
