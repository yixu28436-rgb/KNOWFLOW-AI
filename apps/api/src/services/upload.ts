/**
 * Upload pipeline: stage multipart files to private temp files while hashing,
 * validate content, store content-addressed objects, deduplicate by SHA-256,
 * create document + version + ingest job rows, and add new immutable versions.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Transform } from 'node:stream'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { titleFromFilename } from '@knowflow/shared'
import type { DocumentDetail, FileExtension, UploadResponse } from '@knowflow/shared'
import { queryOne, withTransaction } from '@knowflow/database'
import type { DbPool } from '@knowflow/database'
import { objectStorageKey } from '@knowflow/storage'
import type { StorageAdapter } from '@knowflow/storage'
import type { AppConfig } from '../config.ts'
import { AppError, conflict, duplicate, isAppError, notFound } from '../errors.ts'
import { getConfiguredRoles } from './models.ts'
import { getDocumentDetail, getDocumentSummary, type DocumentRow } from './documents.ts'
import { validateFileContent } from '../security/file-validation.ts'
import { enqueueJob, findActiveJobForDocument } from '../jobs/queue.ts'
import type { RuntimeLog } from '../logger.ts'

export type StagedUpload = {
  /** Display filename (already sanitised, never used as a path). */
  filename: string
  extension: FileExtension
  mimeType: string
  sizeBytes: number
  sha256: string
  tempPath: string
}

export type UploadContext = {
  config: AppConfig
  pool: DbPool
  storage: StorageAdapter
  runtimeLog: RuntimeLog
}

/**
 * Stream a multipart file part to a private temp file while computing SHA-256
 * and enforcing the per-file size limit.
 */
export async function stageFilePart(
  stream: Readable,
  tempPath: string,
  maxBytes: number,
): Promise<{ sha256: string; sizeBytes: number }> {
  await mkdir(dirname(tempPath), { recursive: true, mode: 0o700 })
  const hash = createHash('sha256')
  let sizeBytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sizeBytes += chunk.length
      if (sizeBytes > maxBytes) {
        callback(new AppError('FILE_TOO_LARGE', `单个文件不能超过 ${Math.round(maxBytes / (1024 * 1024))} MB`))
        return
      }
      hash.update(chunk)
      callback(null, chunk)
    },
  })
  try {
    await pipeline(stream, meter, createWriteStream(tempPath, { mode: 0o600, flags: 'wx' }))
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
  return { sha256: hash.digest('hex'), sizeBytes }
}

/** Store the content-addressed object if needed and ensure its file_objects row exists. */
async function ensureObjectStored(
  db: DbPool,
  storage: StorageAdapter,
  staged: StagedUpload,
): Promise<{ id: string; key: string }> {
  const key = objectStorageKey(staged.sha256)
  if (!(await storage.exists(key))) {
    await storage.put(key, createReadStream(staged.tempPath), {
      contentType: staged.mimeType,
      sizeBytes: staged.sizeBytes,
      sha256: staged.sha256,
    })
  }
  const existing = await queryOne<{ id: string }>(db, 'SELECT id FROM file_objects WHERE sha256 = $1', [staged.sha256])
  if (existing) return { id: existing.id, key }
  await db.query(
    `INSERT INTO file_objects (id, sha256, size_bytes, mime_type, storage_key)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (sha256) DO NOTHING`,
    [randomUUID(), staged.sha256, staged.sizeBytes, staged.mimeType, key],
  )
  const row = await queryOne<{ id: string }>(db, 'SELECT id FROM file_objects WHERE sha256 = $1', [staged.sha256])
  if (!row) throw new Error('对象记录创建失败')
  return { id: row.id, key }
}

type CreateOutcome =
  | { kind: 'duplicate'; filename: string; sha256: string; existingId: string; existingTitle: string }
  | { kind: 'created'; documentId: string; jobId: string }

async function createDocumentFromStaged(
  ctx: UploadContext,
  staged: StagedUpload,
  folderId: string | null,
  source: string,
): Promise<CreateOutcome> {
  const { pool, storage } = ctx
  const object = await ensureObjectStored(pool, storage, staged)
  const roles = await getConfiguredRoles(pool)
  return withTransaction(pool, async (client) => {
    // Serialise concurrent uploads of the same bytes so dedupe is deterministic.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('knowflow:upload:' || $1))", [staged.sha256])
    const existing = await queryOne<{ id: string; title: string }>(
      client,
      `SELECT id, title FROM documents WHERE sha256 = $1 AND deleted_at IS NULL ORDER BY imported_at ASC LIMIT 1`,
      [staged.sha256],
    )
    if (existing) {
      return {
        kind: 'duplicate',
        filename: staged.filename,
        sha256: staged.sha256,
        existingId: existing.id,
        existingTitle: existing.title,
      }
    }
    const documentId = randomUUID()
    const versionId = randomUUID()
    const title = titleFromFilename(staged.filename)
    await client.query(
      `INSERT INTO documents (id, folder_id, title, original_filename, extension, mime_type, size_bytes, sha256,
         file_object_id, source, processing_status, ai_status, embedding_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'queued', $11, $12)`,
      [
        documentId,
        folderId,
        title,
        staged.filename,
        staged.extension,
        staged.mimeType,
        staged.sizeBytes,
        staged.sha256,
        object.id,
        source,
        roles.chat ? 'pending' : 'not_configured',
        roles.embedding ? 'pending' : 'not_configured',
      ],
    )
    await client.query(
      `INSERT INTO document_versions (id, document_id, version_no, file_object_id, original_filename, size_bytes, sha256, mime_type, is_current)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7, true)`,
      [versionId, documentId, object.id, staged.filename, staged.sizeBytes, staged.sha256, staged.mimeType],
    )
    await client.query('UPDATE documents SET current_version_id = $2 WHERE id = $1', [documentId, versionId])
    const jobId = await enqueueJob(client, {
      documentId,
      type: 'ingest',
      payload: { mode: 'full', expectedSha256: staged.sha256 },
    })
    return { kind: 'created', documentId, jobId }
  })
}

/**
 * Process staged files for POST /api/documents/upload. Per-file validation
 * failures become `failed[]` entries; duplicates become `duplicates[]`.
 * `config`/`runtimeLog` kept in the context for future limits/logging.
 */
export async function processUploadedFiles(
  ctx: UploadContext,
  stagedFiles: StagedUpload[],
  options: { folderId: string | null; source: string },
): Promise<UploadResponse> {
  const response: UploadResponse = { uploaded: [], duplicates: [], failed: [], jobIds: [] }
  for (const staged of stagedFiles) {
    try {
      await validateFileContent(staged.tempPath, staged.extension, staged.sizeBytes)
    } catch (error) {
      if (isAppError(error)) {
        response.failed.push({ filename: staged.filename, message: error.message })
        continue
      }
      throw error
    }
    try {
      const outcome = await createDocumentFromStaged(ctx, staged, options.folderId, options.source)
      if (outcome.kind === 'duplicate') {
        response.duplicates.push({
          filename: outcome.filename,
          sha256: outcome.sha256,
          existingId: outcome.existingId,
          existingTitle: outcome.existingTitle,
        })
      } else {
        const summary = await getDocumentSummary(ctx.pool, outcome.documentId)
        response.uploaded.push(summary)
        response.jobIds.push(outcome.jobId)
      }
    } catch (error) {
      if (isAppError(error) && error.status < 500) {
        response.failed.push({ filename: staged.filename, message: error.message })
        continue
      }
      throw error
    }
  }
  return response
}

/**
 * Add a new immutable version to a document: new object + version row, old
 * versions retained, AI-derived artifacts cleared (user-confirmed taxonomy,
 * cards and relations preserved), ingest job enqueued.
 */
export async function addDocumentVersion(
  ctx: UploadContext,
  documentId: string,
  staged: StagedUpload,
): Promise<{ document: DocumentDetail; jobId: string }> {
  const { pool, storage, config } = ctx
  await validateFileContent(staged.tempPath, staged.extension, staged.sizeBytes)
  const object = await ensureObjectStored(pool, storage, staged)
  const roles = await getConfiguredRoles(pool)
  const jobId = await withTransaction(pool, async (client) => {
    const locked = await client.query<DocumentRow>('SELECT * FROM documents WHERE id = $1 FOR UPDATE', [documentId])
    const row = locked.rows[0]
    if (!row) throw notFound('文档不存在')
    if (row.deleted_at) throw conflict('文档在回收站中，请先恢复后再上传新版本')
    if (row.sha256 === staged.sha256) throw duplicate('新版本内容与当前版本完全相同，无需上传')
    const active = await findActiveJobForDocument(client, documentId)
    if (active) throw conflict('该文档正在处理中，请等待完成后再上传新版本', { jobId: active.id })

    const maxRow = await queryOne<{ max: number | null }>(
      client,
      'SELECT max(version_no) AS max FROM document_versions WHERE document_id = $1',
      [documentId],
    )
    const versionNo = (maxRow?.max ?? 0) + 1
    const versionId = randomUUID()
    await client.query('UPDATE document_versions SET is_current = false WHERE document_id = $1 AND is_current', [documentId])
    await client.query(
      `INSERT INTO document_versions (id, document_id, version_no, file_object_id, original_filename, size_bytes, sha256, mime_type, is_current)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)`,
      [versionId, documentId, versionNo, object.id, staged.filename, staged.sizeBytes, staged.sha256, staged.mimeType],
    )
    // Drop AI-derived suggestions for the previous content; keep user-confirmed data.
    await client.query("DELETE FROM knowledge_cards WHERE document_id = $1 AND origin = 'ai'", [documentId])
    await client.query("DELETE FROM document_collections WHERE document_id = $1 AND origin = 'ai' AND confirmed = false", [documentId])
    await client.query("DELETE FROM document_tags WHERE document_id = $1 AND origin = 'ai' AND confirmed = false", [documentId])
    await client.query('DELETE FROM document_entity_mentions WHERE document_id = $1', [documentId])
    await client.query("DELETE FROM relations WHERE origin = 'ai' AND confirmed = false AND evidence_document_id = $1", [documentId])
    await client.query(
      `UPDATE documents SET
         original_filename = $2, extension = $3, mime_type = $4, size_bytes = $5, sha256 = $6,
         file_object_id = $7, current_version_id = $8, language = NULL, page_count = NULL, chunk_count = 0,
         summary = NULL, key_points = NULL, keywords = NULL, terms = NULL, key_data = NULL,
         analysis_model = NULL, analyzed_at = NULL, ai_metadata = NULL,
         processing_status = 'queued', ai_status = $9, embedding_status = $10,
         processing_error = NULL, parse_warnings = '[]'::jsonb, ai_error = NULL, embedding_error = NULL
       WHERE id = $1`,
      [
        documentId,
        staged.filename,
        staged.extension,
        staged.mimeType,
        staged.sizeBytes,
        staged.sha256,
        object.id,
        versionId,
        roles.chat ? 'pending' : 'not_configured',
        roles.embedding ? 'pending' : 'not_configured',
      ],
    )
    return enqueueJob(client, { documentId, type: 'ingest', payload: { mode: 'full', expectedSha256: staged.sha256 } })
  })
  const document = await getDocumentDetail(pool, documentId)
  return { document, jobId }
}

