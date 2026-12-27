/**
 * Upload content validation: allowlisted extension + magic-byte checks and an
 * OOXML zip-bomb guard (entry count, uncompressed size, compression ratio and
 * required document parts). User filenames are never used for storage paths.
 */
import { open } from 'node:fs/promises'
import { fileTypeFromBuffer } from 'file-type'
import {
  ALLOWED_EXTENSIONS,
  EXTENSION_ALIASES,
  EXTENSION_LABELS,
  extensionOf,
  sanitizeFilename,
} from '@knowflow/shared'
import type { FileExtension } from '@knowflow/shared'
import { AppError } from '../errors.ts'

const MAX_ZIP_ENTRIES = 5000
const MAX_ZIP_CENTRAL_DIRECTORY = 16 * 1024 * 1024
const MAX_ZIP_UNCOMPRESSED_TOTAL = 300 * 1024 * 1024
const MAX_ZIP_UNCOMPRESSED_ENTRY = 200 * 1024 * 1024
const ZIP_BOMB_TOTAL_THRESHOLD = 64 * 1024 * 1024
const ZIP_BOMB_RATIO = 100

const OOXML_SPEC: Record<'docx' | 'xlsx' | 'pptx', { prefix: string; main: string }> = {
  docx: { prefix: 'word/', main: 'word/document.xml' },
  xlsx: { prefix: 'xl/', main: 'xl/workbook.xml' },
  pptx: { prefix: 'ppt/', main: 'ppt/presentation.xml' },
}

function unsupported(message: string): AppError {
  return new AppError('UNSUPPORTED_FILE', message)
}

/**
 * Resolve a client filename to a canonical allowed extension.
 * Returns null when the extension is missing or not allowlisted.
 */
export function canonicalExtension(filename: string): FileExtension | null {
  const raw = extensionOf(sanitizeFilename(filename))
  if (!raw) return null
  const mapped = EXTENSION_ALIASES[raw] ?? raw
  return (ALLOWED_EXTENSIONS as readonly string[]).includes(mapped) ? (mapped as FileExtension) : null
}

export function unsupportedExtensionMessage(filename: string): string {
  const raw = extensionOf(sanitizeFilename(filename))
  const allowed = 'PDF、DOCX、XLSX、PPTX、TXT、MD、CSV、PNG、JPG'
  return raw ? `不支持的文件类型 .${raw}（支持 ${allowed}）` : `文件缺少扩展名，无法识别类型（支持 ${allowed}）`
}

function readUInt32(buffer: Buffer, offset: number): number {
  return buffer.readUInt32LE(offset)
}

type ZipInspection = {
  entries: number
  totalUncompressed: number
  totalCompressed: number
  names: Set<string>
}

async function inspectZip(filePath: string, sizeBytes: number): Promise<ZipInspection> {
  const handle = await open(filePath, 'r')
  try {
    if (sizeBytes < 22) throw unsupported('文件内容不是有效的 ZIP/Office 文档')
    const tailLength = Math.min(sizeBytes, 65_557)
    const tail = Buffer.alloc(tailLength)
    await handle.read(tail, 0, tailLength, sizeBytes - tailLength)
    let eocd = -1
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (readUInt32(tail, i) === 0x06054b50) {
        const commentLength = tail.readUInt16LE(i + 20)
        if (i + 22 + commentLength <= tail.length) {
          eocd = i
          break
        }
      }
    }
    if (eocd < 0) throw unsupported('文件内容不是有效的 Office 文档（缺少 ZIP 目录）')
    const entries = tail.readUInt16LE(eocd + 10)
    const cdSize = readUInt32(tail, eocd + 12)
    const cdOffset = readUInt32(tail, eocd + 16)
    if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw unsupported('暂不支持 ZIP64 格式的 Office 文档')
    }
    if (entries === 0) throw unsupported('Office 文档为空或已损坏')
    if (entries > MAX_ZIP_ENTRIES) throw unsupported('Office 文档内部条目过多（疑似压缩炸弹）')
    if (cdSize > MAX_ZIP_CENTRAL_DIRECTORY || cdOffset + cdSize > sizeBytes) {
      throw unsupported('Office 文档结构异常（ZIP 目录越界）')
    }
    const cd = Buffer.alloc(cdSize)
    await handle.read(cd, 0, cdSize, cdOffset)
    let cursor = 0
    let totalUncompressed = 0
    let totalCompressed = 0
    const names = new Set<string>()
    for (let index = 0; index < entries; index += 1) {
      if (cursor + 46 > cd.length || readUInt32(cd, cursor) !== 0x02014b50) {
        throw unsupported('Office 文档结构异常（ZIP 条目损坏）')
      }
      const flags = cd.readUInt16LE(cursor + 8)
      const compressed = readUInt32(cd, cursor + 20)
      const uncompressed = readUInt32(cd, cursor + 24)
      const nameLength = cd.readUInt16LE(cursor + 28)
      const extraLength = cd.readUInt16LE(cursor + 30)
      const commentLength = cd.readUInt16LE(cursor + 32)
      if (flags & 0x1) throw unsupported('不支持加密的 Office 文档，请先移除密码保护')
      if (compressed === 0xffffffff || uncompressed === 0xffffffff) {
        throw unsupported('暂不支持 ZIP64 格式的 Office 文档')
      }
      const nameStart = cursor + 46
      if (nameStart + nameLength > cd.length) throw unsupported('Office 文档结构异常（条目名称越界）')
      const name = cd.subarray(nameStart, nameStart + nameLength).toString('utf8')
      names.add(name)
      cursor = nameStart + nameLength + extraLength + commentLength
      if (uncompressed > MAX_ZIP_UNCOMPRESSED_ENTRY) {
        throw unsupported('Office 文档内部单个文件解压后过大（疑似压缩炸弹）')
      }
      if (uncompressed > 10 * 1024 * 1024 && uncompressed > Math.max(compressed, 1) * 500) {
        throw unsupported('Office 文档压缩比异常（疑似压缩炸弹）')
      }
      totalUncompressed += uncompressed
      totalCompressed += compressed
      if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_TOTAL) {
        throw unsupported('Office 文档解压后总大小超出限制（疑似压缩炸弹）')
      }
    }
    if (totalUncompressed > ZIP_BOMB_TOTAL_THRESHOLD && totalUncompressed > Math.max(totalCompressed, 1) * ZIP_BOMB_RATIO) {
      throw unsupported('Office 文档压缩比异常（疑似压缩炸弹）')
    }
    return { entries, totalUncompressed, totalCompressed, names }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

async function readHead(filePath: string, length: number): Promise<Buffer> {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * Validate that a staged file's actual content matches its canonical extension.
 * Throws AppError('UNSUPPORTED_FILE') with a Chinese message on mismatch.
 */
export async function validateFileContent(filePath: string, extension: FileExtension, sizeBytes: number): Promise<void> {
  const label = EXTENSION_LABELS[extension]
  const header = await readHead(filePath, Math.min(sizeBytes, 65_536))
  if (header.length === 0 || sizeBytes === 0) throw unsupported('文件为空')

  if (extension === 'pdf') {
    const index = header.subarray(0, Math.min(header.length, 1024)).indexOf(Buffer.from('%PDF-', 'latin1'))
    if (index < 0) throw unsupported(`文件内容与扩展名不符：不是有效的 PDF（${label}）`)
    return
  }
  if (extension === 'png') {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    if (header.length < 8 || !header.subarray(0, 8).equals(signature)) {
      throw unsupported('文件内容与扩展名不符：不是有效的 PNG 图片')
    }
    return
  }
  if (extension === 'jpg') {
    if (header.length < 3 || header[0] !== 0xff || header[1] !== 0xd8 || header[2] !== 0xff) {
      throw unsupported('文件内容与扩展名不符：不是有效的 JPEG 图片')
    }
    return
  }
  if (extension === 'docx' || extension === 'xlsx' || extension === 'pptx') {
    if (header.length < 4 || header[0] !== 0x50 || header[1] !== 0x4b || header[2] !== 0x03 || header[3] !== 0x04) {
      throw unsupported(`文件内容与扩展名不符：不是有效的 ${label} 文件`)
    }
    const zip = await inspectZip(filePath, sizeBytes)
    const spec = OOXML_SPEC[extension]
    if (!zip.names.has(spec.main) || !zip.names.has('[Content_Types].xml') || ![...zip.names].some((name) => name.startsWith(spec.prefix))) {
      throw unsupported(`文件内容与扩展名不符：不是有效的 ${label} 文件`)
    }
    return
  }
  // txt / md / csv: must be text-like, not a renamed binary format.
  if (header.includes(0x00)) {
    throw unsupported(`文件内容与扩展名不符：${label} 文件包含二进制内容`)
  }
  const detected = await fileTypeFromBuffer(header)
  if (detected) {
    throw unsupported(`文件内容与扩展名不符：检测到 ${detected.ext.toUpperCase()} 二进制内容，但扩展名为 .${extension}`)
  }
}

/** Safe display name for error/duplicate lists (never used for paths). */
export function displayFilename(raw: string): string {
  return sanitizeFilename(raw) || '未命名文件'
}
