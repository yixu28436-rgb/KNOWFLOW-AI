/**
 * Document routes: multipart upload, list/detail, metadata/taxonomy patch,
 * processing, versions, authenticated file streaming (Range), preview, export,
 * trash/restore/permanent purge.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  EXTENSION_MIME,
  documentsQuerySchema,
  exportQuerySchema,
  permanentDeleteSchema,
  processSchema,
  documentPatchSchema,
} from '@knowflow/shared'
import { queryOne } from '@knowflow/database'
import { StorageNotFoundError, StorageRangeError } from '@knowflow/storage'
import type { ApiContext } from '../context.ts'
import { AppError, isAppError, notFound, validationError } from '../errors.ts'
import { parseBody, parseQuery, parseUuidParam } from '../http.ts'
import { writeAudit } from '../services/audit.ts'
import {
  getDocumentDetail,
  getDocumentPreview,
  getDocumentRow,
  listDocuments,
  loadDocumentExport,
  patchDocument,
  permanentDeleteDocument,
  renderDocumentJson,
  renderDocumentMarkdown,
  restoreDocument,
  softDeleteDocument,
  startDocumentProcess,
} from '../services/documents.ts'
import {
  addDocumentVersion,
  processUploadedFiles,
  stageFilePart,
  type StagedUpload,
} from '../services/upload.ts'
import {
  canonicalExtension,
  displayFilename,
  unsupportedExtensionMessage,
  validateFileContent,
} from '../security/file-validation.ts'
import { createTempDir } from '../paths.ts'

function docId(request: FastifyRequest): string {
  return parseUuidParam((request.params as { id?: string }).id, '文档 ID')
}

function userId(request: FastifyRequest): string | null {
  return request.auth?.user.id ?? null
}

/** RFC 5987 encoding for Content-Disposition filename*. */
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

function contentDisposition(disposition: 'inline' | 'attachment', filename: string, fallback: string): string {
  const clean = filename.replace(/[\r\n"\\]/g, '_')
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(clean)}`
}

const ALLOWED_EXTENSIONS_MSG = '支持 PDF、DOCX、XLSX、PPTX、TXT、MD、CSV、PNG、JPG'

export function registerDocumentRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { config, pool, storage, runtimeLog } = ctx
  const maxUploadBytes = config.maxUploadMb * 1024 * 1024

  // --- List ---------------------------------------------------------------

  app.get('/api/documents', async (request) => {
    const query = parseQuery(documentsQuerySchema, request.query)
    return listDocuments(pool, {
      q: query.q,
      folderId: query.folderId,
      collectionId: query.collectionId,
      tagId: query.tagId,
      type: query.type,
      trash: query.trash === '1',
      status: query.status,
      sort: query.sort,
      page: query.page,
      pageSize: query.pageSize,
    })
  })

  // --- Upload -------------------------------------------------------------

  app.post('/api/documents/upload', async (request, reply) => {
    if (!request.isMultipart()) {
      throw validationError('上传请求必须使用 multipart/form-data')
    }
    const tempDir = await createTempDir(config, 'upload')
    const staged: StagedUpload[] = []
    const failed: { filename: string; message: string }[] = []
    const fields: Record<string, string> = {}
    let fileIndex = 0
    try {
      for await (const part of request.parts()) {
        if (part.type === 'field') {
          if (part.fieldname === 'folderId' || part.fieldname === 'source') {
            fields[part.fieldname] = String(part.value ?? '')
          }
          continue
        }
        const rawName = part.filename ?? ''
        const safeName = displayFilename(rawName)
        // Always drain unknown / rejected file parts so the multipart stream can advance.
        if (part.fieldname !== 'files') {
          await drain(part.file)
          failed.push({ filename: safeName, message: '未知的文件字段' })
          continue
        }
        const extension = canonicalExtension(rawName)
        if (!extension) {
          await drain(part.file)
          failed.push({ filename: safeName, message: unsupportedExtensionMessage(rawName) })
          continue
        }
        const tempPath = join(tempDir, `part-${fileIndex}.bin`)
        fileIndex += 1
        try {
          const { sha256, sizeBytes } = await stageFilePart(part.file, tempPath, maxUploadBytes)
          if (part.file.truncated) {
            await rm(tempPath, { force: true }).catch(() => undefined)
            failed.push({ filename: safeName, message: `文件超过大小限制（最大 ${config.maxUploadMb} MB）` })
            continue
          }
          staged.push({
            filename: safeName,
            extension,
            mimeType: EXTENSION_MIME[extension],
            sizeBytes,
            sha256,
            tempPath,
          })
        } catch (error) {
          await rm(tempPath, { force: true }).catch(() => undefined)
          if (isAppError(error)) {
            failed.push({ filename: safeName, message: error.message })
            continue
          }
          throw error
        }
      }

      // Fields may arrive after files, so validate them only now.
      let folderId: string | null = null
      if (fields.folderId !== undefined && fields.folderId.trim() !== '') {
        folderId = parseUuidParam(fields.folderId.trim(), 'folderId')
        const folder = await queryOne<{ id: string }>(pool, 'SELECT id FROM folders WHERE id = $1', [folderId])
        if (!folder) {
          throw validationError('文件夹不存在', [{ path: 'folderId', message: '文件夹不存在' }])
        }
      }
      const source = (fields.source ?? '').trim() || 'upload'
      if (source.length > 40) throw validationError('source 过长（最多 40 个字符）')

      const result = await processUploadedFiles(ctx, staged, { folderId, source })
      result.failed = [...failed, ...result.failed]
      for (const summary of result.uploaded) {
        await writeAudit(
          pool,
          {
            userId: userId(request),
            action: 'document.upload',
            entityType: 'document',
            entityId: summary.id,
            metadata: { extension: summary.extension, sizeBytes: summary.sizeBytes, folderId, source },
          },
          runtimeLog,
        )
      }
      if (result.uploaded.length > 0) {
        runtimeLog.info('document.uploaded', { count: result.uploaded.length, duplicates: result.duplicates.length, failed: result.failed.length })
      }
      return reply.code(200).send(result)
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  // --- Detail / preview / export -----------------------------------------

  app.get('/api/documents/:id', async (request) => getDocumentDetail(pool, docId(request)))

  app.get('/api/documents/:id/preview', async (request) => getDocumentPreview(pool, docId(request)))

  app.get('/api/documents/:id/export', async (request, reply) => {
    const id = docId(request)
    const query = parseQuery(exportQuerySchema, request.query)
    const data = await loadDocumentExport(pool, id)
    const title = data.detail.title.replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80) || 'document'
    if (query.format === 'json') {
      reply
        .header('Content-Type', 'application/json; charset=utf-8')
        .header('Content-Disposition', contentDisposition('attachment', `${title}.json`, `document-${id}.json`))
        .header('X-Content-Type-Options', 'nosniff')
      await writeAudit(pool, { userId: userId(request), action: 'document.export', entityType: 'document', entityId: id, metadata: { format: 'json' } }, runtimeLog)
      return reply.send(renderDocumentJson(data))
    }
    reply
      .header('Content-Type', 'text/markdown; charset=utf-8')
      .header('Content-Disposition', contentDisposition('attachment', `${title}.md`, `document-${id}.md`))
      .header('X-Content-Type-Options', 'nosniff')
    await writeAudit(pool, { userId: userId(request), action: 'document.export', entityType: 'document', entityId: id, metadata: { format: 'md' } }, runtimeLog)
    return reply.send(renderDocumentMarkdown(data))
  })

  // --- PATCH metadata / taxonomy -----------------------------------------

  app.patch('/api/documents/:id', async (request) => {
    const id = docId(request)
    const body = parseBody(documentPatchSchema, request.body)
    await patchDocument(pool, id, body)
    const detail = await getDocumentDetail(pool, id)
    const fields = Object.keys(body)
    await writeAudit(
      pool,
      {
        userId: userId(request),
        action: 'document.update',
        entityType: 'document',
        entityId: id,
        metadata: {
          fields,
          collectionCount: body.collectionIds?.length,
          tagCount: body.tagIds?.length,
          folderId: body.folderId,
        },
      },
      runtimeLog,
    )
    return detail
  })

  // --- Processing ---------------------------------------------------------

  app.post('/api/documents/:id/process', async (request, reply) => {
    const id = docId(request)
    const body = parseBody(processSchema, request.body ?? {})
    const { jobId } = await startDocumentProcess({ config, pool, runtimeLog }, id, body.mode)
    await writeAudit(pool, { userId: userId(request), action: 'document.process', entityType: 'document', entityId: id, metadata: { mode: body.mode, jobId } }, runtimeLog)
    runtimeLog.info('document.process_queued', { documentId: id, mode: body.mode, jobId })
    return reply.code(202).send({ jobId })
  })

  // --- New version --------------------------------------------------------

  app.post('/api/documents/:id/versions', async (request) => {
    const id = docId(request)
    if (!request.isMultipart()) throw validationError('上传新版本必须使用 multipart/form-data')
    const existing = await getDocumentRow(pool, id)
    if (!existing) throw notFound('文档不存在')
    const tempDir = await createTempDir(config, 'version')
    let staged: StagedUpload | null = null
    try {
      for await (const part of request.parts()) {
        if (part.type === 'field') continue
        const rawName = part.filename ?? ''
        const safeName = displayFilename(rawName)
        if (part.fieldname !== 'file') {
          await drain(part.file)
          continue
        }
        if (staged) {
          await drain(part.file)
          throw validationError('一次只能上传一个新版本文件')
        }
        const extension = canonicalExtension(rawName)
        if (!extension) {
          await drain(part.file)
          throw new AppError('UNSUPPORTED_FILE', unsupportedExtensionMessage(rawName))
        }
        const tempPath = join(tempDir, 'version.bin')
        const { sha256, sizeBytes } = await stageFilePart(part.file, tempPath, maxUploadBytes)
        if (part.file.truncated) {
          throw new AppError('FILE_TOO_LARGE', `文件超过大小限制（最大 ${config.maxUploadMb} MB）`)
        }
        staged = { filename: safeName, extension, mimeType: EXTENSION_MIME[extension], sizeBytes, sha256, tempPath }
      }
      if (!staged) throw validationError('缺少文件字段 file')
      await validateFileContent(staged.tempPath, staged.extension, staged.sizeBytes)
      const result = await addDocumentVersion(ctx, id, staged)
      await writeAudit(
        pool,
        {
          userId: userId(request),
          action: 'document.version',
          entityType: 'document',
          entityId: id,
          metadata: { extension: staged.extension, sizeBytes: staged.sizeBytes, jobId: result.jobId },
        },
        runtimeLog,
      )
      runtimeLog.info('document.version_added', { documentId: id, jobId: result.jobId })
      return result
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  // --- File streaming -----------------------------------------------------

  app.get('/api/documents/:id/file', async (request, reply) => {
    const id = docId(request)
    const row = await getDocumentRow(pool, id)
    if (!row || !row.current_version_id) throw notFound('文档不存在')
    const object = await queryOne<{ storage_key: string; size_bytes: string | number }>(
      pool,
      `SELECT fo.storage_key, fo.size_bytes FROM document_versions dv JOIN file_objects fo ON fo.id = dv.file_object_id WHERE dv.id = $1`,
      [row.current_version_id],
    )
    if (!object) throw notFound('原始文件不存在')
    const key = object.storage_key
    let totalSize: number
    try {
      const stat = await storage.stat(key)
      if (!stat) throw notFound('原始文件不存在')
      totalSize = stat.sizeBytes
    } catch (error) {
      if (error instanceof StorageNotFoundError) throw notFound('原始文件不存在')
      throw error
    }
    const query = request.query as { download?: string }
    const download = query.download === '1' || query.download === 'true'

    reply
      .header('Content-Type', row.mime_type)
      .header('Accept-Ranges', 'bytes')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=0')
      .header(
        'Content-Disposition',
        contentDisposition(download ? 'attachment' : 'inline', row.original_filename, `document-${row.id}.${row.extension}`),
      )

    const rangeHeader = request.headers.range
    let range: { start: number; end: number } | undefined
    if (typeof rangeHeader === 'string' && rangeHeader.trim() !== '') {
      const parsed = parseRangeHeader(rangeHeader, totalSize)
      if (!parsed) {
        return sendRangeError(reply, totalSize)
      }
      range = parsed
      if (range.end - range.start + 1 < totalSize) {
        reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${totalSize}`)
      }
    }
    const contentLength = range ? range.end - range.start + 1 : totalSize
    reply.header('Content-Length', String(contentLength))
    try {
      const stream = await storage.getStream(key, range)
      return reply.send(stream)
    } catch (error) {
      if (error instanceof StorageRangeError) {
        return sendRangeError(reply, totalSize)
      }
      if (error instanceof StorageNotFoundError) throw notFound('原始文件不存在')
      throw error
    }
  })

  // --- Trash / restore / permanent delete ---------------------------------

  app.delete('/api/documents/:id', async (request) => {
    const id = docId(request)
    await softDeleteDocument(pool, id)
    await writeAudit(pool, { userId: userId(request), action: 'document.delete', entityType: 'document', entityId: id }, runtimeLog)
    runtimeLog.info('document.trashed', { documentId: id })
    return { ok: true }
  })

  app.post('/api/documents/:id/restore', async (request) => {
    const id = docId(request)
    await restoreDocument(pool, id)
    await writeAudit(pool, { userId: userId(request), action: 'document.restore', entityType: 'document', entityId: id }, runtimeLog)
    return getDocumentDetail(pool, id)
  })

  app.delete('/api/documents/:id/permanent', async (request) => {
    const id = docId(request)
    // The contract requires an explicit JSON body `{confirm:true}` for purge.
    if (request.body === undefined || request.body === null || request.body === '') {
      throw validationError('彻底删除需要 JSON 请求体 {"confirm": true}')
    }
    parseBody(permanentDeleteSchema, request.body)
    const keys = await permanentDeleteDocument(pool, storage, id)
    await writeAudit(
      pool,
      { userId: userId(request), action: 'document.purge', entityType: 'document', entityId: id, metadata: { objectsRemoved: keys.length } },
      runtimeLog,
    )
    runtimeLog.info('document.purged', { documentId: id, objectsRemoved: keys.length })
    return { ok: true }
  })
}

/**
 * 416 response for unsatisfiable ranges. The normal branch has already set the
 * file's Content-Type, so reset it to JSON before sending an object payload.
 */
function sendRangeError(reply: FastifyReply, totalSize: number): FastifyReply {
  reply.removeHeader('content-disposition')
  return reply
    .code(416)
    .header('Content-Range', `bytes */${totalSize}`)
    .header('Content-Type', 'application/json; charset=utf-8')
    .header('Cache-Control', 'no-store')
    .send(JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: '请求的字节范围不合法' } }))
}

async function drain(stream: NodeJS.ReadableStream): Promise<void> {
  try {
    for await (const _chunk of stream) {
      // discard
    }
  } catch {
    // A truncated oversize stream may error while draining; ignore.
  }
}

/**
 * Parse a single byte-range header. Returns null for unsatisfiable / invalid
 * or multi-range requests (the caller answers 416).
 */
export function parseRangeHeader(header: string, totalSize: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  if (totalSize <= 0) return null
  const startRaw = match[1] ?? ''
  const endRaw = match[2] ?? ''
  if (startRaw === '' && endRaw === '') return null
  let start: number
  let end: number
  if (startRaw === '') {
    const suffixLength = Number(endRaw)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return null
    start = Math.max(0, totalSize - suffixLength)
    end = totalSize - 1
  } else {
    start = Number(startRaw)
    end = endRaw === '' ? totalSize - 1 : Number(endRaw)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null
    if (start >= totalSize) return null
    end = Math.min(end, totalSize - 1)
  }
  if (start < 0 || end < start) return null
  return { start, end }
}

