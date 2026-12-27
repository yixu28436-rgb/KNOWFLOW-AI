/**
 * Document domain service: queries, metadata patches, versions, processing
 * enqueue, trash/restore/purge, preview and export. Original bytes are
 * immutable and content-addressed; user-confirmed taxonomy is never touched
 * by AI (the worker only replaces origin='ai', confirmed=false rows).
 */
import { randomUUID } from 'node:crypto'
import type {
  DocumentDetail,
  DocumentPreview,
  DocumentSummary,
  DocumentVersion,
  Locator,
  Origin,
  Paginated,
  TaxonomyRef,
} from '@knowflow/shared'
import { ALLOWED_EXTENSIONS, EXTENSION_ALIASES } from '@knowflow/shared'
import { queryOne, queryRows, withTransaction } from '@knowflow/database'
import type { DbPool, Queryable } from '@knowflow/database'
import type { StorageAdapter } from '@knowflow/storage'
import type { AppConfig } from '../config.ts'
import { AppError, conflict, notFound, validationError } from '../errors.ts'
import { ilikePattern, num, parseUuidParam, toIso } from '../http.ts'
import { getActiveModel, getConfiguredRoles } from './models.ts'
import { getExternalAiConsent } from './settings.ts'
import { getRelatedDocuments } from './related.ts'
import { enqueueJob, findActiveJobForDocument } from '../jobs/queue.ts'
import type { RuntimeLog } from '../logger.ts'

export type ProcessingMode = 'full' | 'ai' | 'embedding'

export type DocumentRow = {
  id: string
  folder_id: string | null
  title: string
  original_filename: string
  extension: string
  mime_type: string
  size_bytes: string | number
  sha256: string
  file_object_id: string
  current_version_id: string | null
  source: string
  language: string | null
  page_count: number | null
  chunk_count: number
  summary: string | null
  key_points: unknown
  keywords: unknown
  terms: unknown
  key_data: unknown
  analysis_model: string | null
  analyzed_at: Date | string | null
  ai_metadata: unknown
  processing_status: DocumentSummary['processingStatus']
  ai_status: DocumentSummary['aiStatus']
  embedding_status: 'not_configured' | 'pending' | 'processing' | 'ready' | 'failed' | 'skipped'
  processing_error: string | null
  parse_warnings: unknown
  ai_error: string | null
  embedding_error: string | null
  imported_at: Date | string
  updated_at: Date | string
  deleted_at: Date | string | null
  folder_name?: string | null
}

const DOC_COLUMNS = `d.id, d.folder_id, d.title, d.original_filename, d.extension, d.mime_type, d.size_bytes, d.sha256,
  d.file_object_id, d.current_version_id, d.source, d.language, d.page_count, d.chunk_count, d.summary, d.key_points,
  d.keywords, d.terms, d.key_data, d.analysis_model, d.analyzed_at, d.ai_metadata, d.processing_status, d.ai_status,
  d.embedding_status, d.processing_error, d.parse_warnings, d.ai_error, d.embedding_error, d.imported_at, d.updated_at, d.deleted_at`

export type DocumentTaxonomy = { collections: TaxonomyRef[]; tags: TaxonomyRef[] }

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function mapKeyPoints(value: unknown): string[] {
  return asArray(value)
    .map((item) => {
      if (typeof item === 'string') return item
      if (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string') {
        return (item as { text: string }).text
      }
      return ''
    })
    .filter((text) => text.trim() !== '')
}

function mapKeywords(value: unknown): string[] {
  return asArray(value)
    .filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    .map((item) => item.trim())
}

function mapTerms(value: unknown): DocumentDetail['terms'] {
  const out: DocumentDetail['terms'] = []
  for (const item of asArray(value)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.term !== 'string' || record.term.trim() === '') continue
    const entry: { term: string; explanation?: string } = { term: record.term }
    if (typeof record.explanation === 'string' && record.explanation.trim() !== '') entry.explanation = record.explanation
    out.push(entry)
  }
  return out
}

function mapKeyData(value: unknown): DocumentDetail['keyData'] {
  const out: DocumentDetail['keyData'] = []
  for (const item of asArray(value)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.label !== 'string' || typeof record.value !== 'string') continue
    const entry: { label: string; value: string; evidence?: string } = { label: record.label, value: record.value }
    if (typeof record.evidence === 'string' && record.evidence.trim() !== '') entry.evidence = record.evidence
    out.push(entry)
  }
  return out
}

/** Batch-load collections/tags (including unconfirmed AI suggestions) for documents. */
export async function loadTaxonomy(db: Queryable, documentIds: string[]): Promise<Map<string, DocumentTaxonomy>> {
  const map = new Map<string, DocumentTaxonomy>()
  for (const id of documentIds) map.set(id, { collections: [], tags: [] })
  if (documentIds.length === 0) return map
  const collectionRows = await queryRows<{ document_id: string; id: string; name: string; origin: Origin; confirmed: boolean }>(
    db,
    `SELECT dc.document_id, c.id, c.name, dc.origin, dc.confirmed
     FROM document_collections dc JOIN collections c ON c.id = dc.collection_id
     WHERE dc.document_id = ANY($1::uuid[])
     ORDER BY c.name ASC, c.id ASC`,
    [documentIds],
  )
  for (const row of collectionRows) {
    map.get(row.document_id)?.collections.push({ id: row.id, name: row.name, origin: row.origin, confirmed: row.confirmed })
  }
  const tagRows = await queryRows<{ document_id: string; id: string; name: string; origin: Origin; confirmed: boolean }>(
    db,
    `SELECT dt.document_id, t.id, t.name, dt.origin, dt.confirmed
     FROM document_tags dt JOIN tags t ON t.id = dt.tag_id
     WHERE dt.document_id = ANY($1::uuid[])
     ORDER BY t.name ASC, t.id ASC`,
    [documentIds],
  )
  for (const row of tagRows) {
    map.get(row.document_id)?.tags.push({ id: row.id, name: row.name, origin: row.origin, confirmed: row.confirmed })
  }
  return map
}

export function rowToSummary(row: DocumentRow, taxonomy: DocumentTaxonomy = { collections: [], tags: [] }): DocumentSummary {
  return {
    id: row.id,
    title: row.title,
    originalFilename: row.original_filename,
    extension: row.extension,
    mimeType: row.mime_type,
    sizeBytes: num(row.size_bytes),
    folderId: row.folder_id,
    folderName: row.folder_name ?? null,
    source: row.source,
    importedAt: toIso(row.imported_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
    processingStatus: row.processing_status,
    aiStatus: row.ai_status,
    processingError: row.processing_error,
    summary: row.summary,
    pageCount: row.page_count,
    chunkCount: num(row.chunk_count),
    collections: taxonomy.collections,
    tags: taxonomy.tags,
    deletedAt: toIso(row.deleted_at),
  }
}

/** Load one document row with its folder name. */
export async function getDocumentRow(db: Queryable, id: string): Promise<DocumentRow | null> {
  const row = await queryOne<DocumentRow>(
    db,
    `SELECT ${DOC_COLUMNS}, f.name AS folder_name FROM documents d LEFT JOIN folders f ON f.id = d.folder_id WHERE d.id = $1`,
    [id],
  )
  return row ?? null
}

export async function requireDocumentRow(db: Queryable, id: string): Promise<DocumentRow> {
  const row = await getDocumentRow(db, id)
  if (!row) throw notFound('文档不存在')
  return row
}

export async function getDocumentSummary(db: Queryable, id: string): Promise<DocumentSummary> {
  const row = await requireDocumentRow(db, id)
  const taxonomy = await loadTaxonomy(db, [id])
  return rowToSummary(row, taxonomy.get(id))
}

export type ListDocumentsParams = {
  q?: string
  folderId?: string
  collectionId?: string
  tagId?: string
  type?: string
  trash: boolean
  status?: DocumentSummary['processingStatus']
  sort: 'recent' | 'title' | 'size'
  page: number
  pageSize: number
}

function normalizeTypeFilter(type: string): string {
  const raw = type.trim().toLowerCase()
  const mapped = EXTENSION_ALIASES[raw] ?? raw
  if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(mapped)) {
    throw validationError('type 参数不合法', [{ path: 'type', message: '不支持的文件类型' }])
  }
  return mapped
}

export async function listDocuments(db: Queryable, params: ListDocumentsParams): Promise<Paginated<DocumentSummary>> {
  const conditions: string[] = []
  const values: unknown[] = []
  const add = (value: unknown): string => {
    values.push(value)
    return `$${values.length}`
  }
  conditions.push(params.trash ? 'd.deleted_at IS NOT NULL' : 'd.deleted_at IS NULL')
  if (params.q) {
    const placeholder = add(ilikePattern(params.q))
    conditions.push(`(d.title ILIKE ${placeholder} OR d.original_filename ILIKE ${placeholder} OR d.summary ILIKE ${placeholder})`)
  }
  if (params.folderId) conditions.push(`d.folder_id = ${add(parseUuidParam(params.folderId, 'folderId'))}`)
  if (params.collectionId) {
    conditions.push(
      `EXISTS (SELECT 1 FROM document_collections dc WHERE dc.document_id = d.id AND dc.collection_id = ${add(
        parseUuidParam(params.collectionId, 'collectionId'),
      )} AND dc.confirmed)`,
    )
  }
  if (params.tagId) {
    conditions.push(
      `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = d.id AND dt.tag_id = ${add(
        parseUuidParam(params.tagId, 'tagId'),
      )} AND dt.confirmed)`,
    )
  }
  if (params.type) conditions.push(`d.extension = ${add(normalizeTypeFilter(params.type))}`)
  if (params.status) conditions.push(`d.processing_status = ${add(params.status)}`)
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const orderBy =
    params.sort === 'title'
      ? 'ORDER BY lower(d.title) ASC, d.id ASC'
      : params.sort === 'size'
        ? 'ORDER BY d.size_bytes DESC, d.id DESC'
        : 'ORDER BY d.imported_at DESC, d.id DESC'

  const countRow = await queryOne<{ count: string }>(db, `SELECT count(*)::text AS count FROM documents d ${where}`, values)
  const total = Number(countRow?.count ?? 0)
  const limitPlaceholder = add(params.pageSize)
  const offsetPlaceholder = add((params.page - 1) * params.pageSize)
  const rows = await queryRows<DocumentRow>(
    db,
    `SELECT ${DOC_COLUMNS}, f.name AS folder_name FROM documents d LEFT JOIN folders f ON f.id = d.folder_id
     ${where} ${orderBy} LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
    values,
  )
  const taxonomy = await loadTaxonomy(
    db,
    rows.map((row) => row.id),
  )
  return {
    items: rows.map((row) => rowToSummary(row, taxonomy.get(row.id))),
    total,
    page: params.page,
    pageSize: params.pageSize,
  }
}

export async function getDocumentVersions(db: Queryable, documentId: string): Promise<DocumentVersion[]> {
  const rows = await queryRows<{
    id: string
    version_no: number
    original_filename: string
    size_bytes: string | number
    sha256: string
    created_at: Date | string
    is_current: boolean
  }>(
    db,
    `SELECT id, version_no, original_filename, size_bytes, sha256, created_at, is_current
     FROM document_versions WHERE document_id = $1 ORDER BY version_no ASC`,
    [documentId],
  )
  return rows.map((row) => ({
    id: row.id,
    versionNo: row.version_no,
    originalFilename: row.original_filename,
    sizeBytes: num(row.size_bytes),
    sha256: row.sha256,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    isCurrent: row.is_current,
  }))
}

export type DocumentChunkRow = {
  id: string
  chunk_index: number
  content: string
  locator: Locator | null
  heading_path: string | null
  version_id: string
}

/** Chunks of the current version only (old versions keep their file but not searchable text). */
export async function getCurrentChunks(db: Queryable, documentId: string, currentVersionId: string | null): Promise<DocumentChunkRow[]> {
  if (!currentVersionId) return []
  return queryRows<DocumentChunkRow>(
    db,
    `SELECT id, chunk_index, content, locator, heading_path, version_id
     FROM document_chunks WHERE document_id = $1 AND version_id = $2 ORDER BY chunk_index ASC`,
    [documentId, currentVersionId],
  )
}

export async function getDocumentDetail(db: Queryable, id: string): Promise<DocumentDetail> {
  const row = await requireDocumentRow(db, id)
  const [taxonomy, versions, related] = await Promise.all([
    loadTaxonomy(db, [id]),
    getDocumentVersions(db, id),
    getRelatedDocuments(db, id),
  ])
  const summary = rowToSummary(row, taxonomy.get(id))
  return {
    ...summary,
    sha256: row.sha256,
    language: row.language,
    keyPoints: mapKeyPoints(row.key_points),
    keywords: mapKeywords(row.keywords),
    terms: mapTerms(row.terms),
    keyData: mapKeyData(row.key_data),
    analysisModel: row.analysis_model,
    analyzedAt: toIso(row.analyzed_at),
    versions,
    related,
  }
}

export async function getDocumentPreview(db: Queryable, id: string): Promise<DocumentPreview> {
  const row = await requireDocumentRow(db, id)
  const chunks = await getCurrentChunks(db, id, row.current_version_id)
  const mode: DocumentPreview['mode'] =
    row.extension === 'pdf' ? 'pdf' : row.extension === 'png' || row.extension === 'jpg' ? 'image' : 'structured'
  return {
    mode,
    mimeType: row.mime_type,
    pageCount: row.page_count,
    chunks: chunks.map((chunk) => ({
      id: chunk.id,
      content: chunk.content,
      heading: chunk.heading_path ?? chunk.locator?.heading ?? null,
      locator: chunk.locator ?? {},
    })),
  }
}

// ---------------------------------------------------------------------------
// PATCH metadata / taxonomy
// ---------------------------------------------------------------------------

export type PatchDocumentInput = {
  title?: string
  folderId?: string | null
  collectionIds?: string[]
  tagIds?: string[]
}

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids)]
}

export async function patchDocument(db: DbPool, id: string, input: PatchDocumentInput): Promise<void> {
  await withTransaction(db, async (client) => {
    const locked = await client.query<DocumentRow>('SELECT * FROM documents WHERE id = $1 FOR UPDATE', [id])
    const row = locked.rows[0]
    if (!row) throw notFound('文档不存在')
    if (row.deleted_at) throw conflict('文档在回收站中，请先恢复后再编辑')

    const sets: string[] = []
    const values: unknown[] = []
    const push = (value: unknown): string => {
      values.push(value)
      return `$${values.length}`
    }
    if (input.title !== undefined) sets.push(`title = ${push(input.title)}`)
    if (input.folderId !== undefined) {
      if (input.folderId !== null) {
        const folder = await queryOne<{ id: string }>(client, 'SELECT id FROM folders WHERE id = $1', [input.folderId])
        if (!folder) throw validationError('文件夹不存在', [{ path: 'folderId', message: '文件夹不存在' }])
      }
      sets.push(`folder_id = ${push(input.folderId)}`)
    }

    if (input.collectionIds !== undefined) {
      const ids = uniqueIds(input.collectionIds)
      if (ids.length > 0) {
        const found = await queryRows<{ id: string }>(client, 'SELECT id FROM collections WHERE id = ANY($1::uuid[])', [ids])
        const foundSet = new Set(found.map((r) => r.id))
        const missing = ids.filter((value) => !foundSet.has(value))
        if (missing.length > 0) {
          throw validationError('部分分类不存在', [{ path: 'collectionIds', message: '存在无效的分类 ID', missing }])
        }
      }
      await client.query('DELETE FROM document_collections WHERE document_id = $1', [id])
      for (const collectionId of ids) {
        await client.query(
          `INSERT INTO document_collections (document_id, collection_id, origin, confirmed, confidence)
           VALUES ($1, $2, 'user', true, NULL)`,
          [id, collectionId],
        )
      }
    }
    if (input.tagIds !== undefined) {
      const ids = uniqueIds(input.tagIds)
      if (ids.length > 0) {
        const found = await queryRows<{ id: string }>(client, 'SELECT id FROM tags WHERE id = ANY($1::uuid[])', [ids])
        const foundSet = new Set(found.map((r) => r.id))
        const missing = ids.filter((value) => !foundSet.has(value))
        if (missing.length > 0) {
          throw validationError('部分标签不存在', [{ path: 'tagIds', message: '存在无效的标签 ID', missing }])
        }
      }
      await client.query('DELETE FROM document_tags WHERE document_id = $1', [id])
      for (const tagId of ids) {
        await client.query(
          `INSERT INTO document_tags (document_id, tag_id, origin, confirmed, confidence)
           VALUES ($1, $2, 'user', true, NULL)`,
          [id, tagId],
        )
      }
    }
    // Always bump updated_at for metadata/taxonomy-only edits too.
    if (sets.length > 0) {
      values.push(id)
      await client.query(`UPDATE documents SET ${sets.join(', ')} WHERE id = $${values.length}`, values)
    } else {
      await client.query('UPDATE documents SET updated_at = now() WHERE id = $1', [id])
    }
  })
}

// ---------------------------------------------------------------------------
// Trash / restore / permanent purge
// ---------------------------------------------------------------------------

export async function softDeleteDocument(db: DbPool, id: string): Promise<void> {
  await withTransaction(db, async (client) => {
    const locked = await client.query<{ id: string; deleted_at: Date | null }>(
      'SELECT id, deleted_at FROM documents WHERE id = $1 FOR UPDATE',
      [id],
    )
    const row = locked.rows[0]
    if (!row) throw notFound('文档不存在')
    if (row.deleted_at) return
    await client.query('UPDATE documents SET deleted_at = now() WHERE id = $1', [id])
    // Queued jobs for a trashed document are canceled; a running job notices
    // deleted_at at its next checkpoint and aborts without overwriting data.
    await client.query(
      "UPDATE processing_jobs SET status = 'canceled', finished_at = now(), error = '文档已移入回收站' WHERE document_id = $1 AND status = 'queued'",
      [id],
    )
  })
}

export async function restoreDocument(db: DbPool, id: string): Promise<void> {
  await withTransaction(db, async (client) => {
    const locked = await client.query<{ id: string; deleted_at: Date | null }>(
      'SELECT id, deleted_at FROM documents WHERE id = $1 FOR UPDATE',
      [id],
    )
    const row = locked.rows[0]
    if (!row) throw notFound('文档不存在')
    if (!row.deleted_at) return
    await client.query('UPDATE documents SET deleted_at = NULL WHERE id = $1', [id])
  })
}

/**
 * Permanently delete a document and its derived rows; objects that are no
 * longer referenced by any document/version are removed from storage.
 * Returns the storage keys deleted (for audit/tests).
 */
export async function permanentDeleteDocument(db: DbPool, storage: StorageAdapter, id: string): Promise<string[]> {
  const keys = await withTransaction(db, async (client) => {
    const locked = await client.query<DocumentRow>('SELECT * FROM documents WHERE id = $1 FOR UPDATE', [id])
    if (!locked.rows[0]) throw notFound('文档不存在')
    // Unconfirmed AI relations derived from this document are removed; confirmed ones survive without evidence.
    await client.query("DELETE FROM relations WHERE origin = 'ai' AND confirmed = false AND evidence_document_id = $1", [id])
    const objectRows = await queryRows<{ file_object_id: string }>(
      client,
      'SELECT file_object_id FROM document_versions WHERE document_id = $1 UNION SELECT file_object_id FROM documents WHERE id = $1',
      [id],
    )
    await client.query('DELETE FROM documents WHERE id = $1', [id])
    const removedKeys: string[] = []
    for (const object of objectRows) {
      const refs = await queryOne<{ count: string }>(
        client,
        `SELECT ((SELECT count(*) FROM document_versions WHERE file_object_id = $1) +
                 (SELECT count(*) FROM documents WHERE file_object_id = $1))::text AS count`,
        [object.file_object_id],
      )
      if (Number(refs?.count ?? 0) === 0) {
        const deleted = await client.query<{ storage_key: string }>(
          'DELETE FROM file_objects WHERE id = $1 RETURNING storage_key',
          [object.file_object_id],
        )
        if (deleted.rows[0]) removedKeys.push(deleted.rows[0].storage_key)
      }
    }
    return removedKeys
  })
  for (const key of keys) {
    try {
      await storage.delete(key)
    } catch {
      // Orphaned object bytes are harmless and can be cleaned manually.
    }
  }
  return keys
}

// ---------------------------------------------------------------------------
// Processing enqueue
// ---------------------------------------------------------------------------

export type StartProcessContext = {
  config: AppConfig
  pool: DbPool
  runtimeLog?: RuntimeLog
}

/**
 * Enqueue a processing job for a document. Validates model configuration and
 * external-AI consent up front for explicit `ai` / `embedding` modes so the
 * user gets a clear 409/403 instead of a silently failing background job.
 */
export async function startDocumentProcess(ctx: StartProcessContext, id: string, mode: ProcessingMode): Promise<{ jobId: string }> {
  const { config, pool } = ctx
  const roles = await getConfiguredRoles(pool)
  if (mode === 'ai') {
    const model = await getActiveModel(pool, config, 'chat')
    if (!model) throw new AppError('NO_CHAT_MODEL')
    if (model.isExternal && !(await getExternalAiConsent(pool))) throw new AppError('EXTERNAL_AI_CONSENT_REQUIRED')
  } else if (mode === 'embedding') {
    const model = await getActiveModel(pool, config, 'embedding')
    if (!model) throw new AppError('NO_EMBEDDING_MODEL')
    if (model.isExternal && !(await getExternalAiConsent(pool))) throw new AppError('EXTERNAL_AI_CONSENT_REQUIRED')
  }

  return withTransaction(pool, async (client) => {
    const locked = await client.query<DocumentRow>('SELECT * FROM documents WHERE id = $1 FOR UPDATE', [id])
    const row = locked.rows[0]
    if (!row) throw notFound('文档不存在')
    if (row.deleted_at) throw conflict('文档在回收站中，请先恢复后再处理')
    const active = await findActiveJobForDocument(client, id)
    if (active) throw conflict('该文档已有进行中的处理任务，请等待完成或取消后再试', { jobId: active.id, status: active.status })

    let chunkCount = 0
    if (mode === 'ai' || mode === 'embedding') {
      const chunks = await queryOne<{ count: string }>(
        client,
        'SELECT count(*)::text AS count FROM document_chunks WHERE document_id = $1 AND version_id = $2',
        [id, row.current_version_id],
      )
      chunkCount = Number(chunks?.count ?? 0)
      if (chunkCount === 0) throw conflict('文档尚未解析出文本，请先执行完整处理')
    }

    if (mode === 'full') {
      await client.query(
        `UPDATE documents SET processing_status = 'queued', ai_status = $2, embedding_status = $3,
           processing_error = NULL, parse_warnings = '[]'::jsonb, ai_error = NULL, embedding_error = NULL
         WHERE id = $1`,
        [id, roles.chat ? 'pending' : 'not_configured', roles.embedding ? 'pending' : 'not_configured'],
      )
    } else if (mode === 'ai') {
      await client.query(`UPDATE documents SET ai_status = 'pending', ai_error = NULL WHERE id = $1`, [id])
    } else {
      await client.query(`UPDATE documents SET embedding_status = 'pending', embedding_error = NULL WHERE id = $1`, [id])
    }
    let jobId: string
    try {
      jobId = await enqueueJob(client, { documentId: id, type: mode === 'full' ? 'ingest' : mode, payload: { mode } })
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505') {
        throw conflict('该文档已有进行中的处理任务，请等待完成或取消后再试')
      }
      throw error
    }
    return { jobId }
  })
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function locatorLabel(locator: Locator | null | undefined): string {
  if (!locator) return ''
  const parts: string[] = []
  if (typeof locator.page === 'number') parts.push(`第 ${locator.page} 页`)
  if (typeof locator.slide === 'number') parts.push(`幻灯片 ${locator.slide}`)
  if (typeof locator.sheet === 'string') {
    let sheet = `工作表 ${locator.sheet}`
    if (typeof locator.rowStart === 'number') {
      sheet += typeof locator.rowEnd === 'number' && locator.rowEnd !== locator.rowStart ? ` 第 ${locator.rowStart}-${locator.rowEnd} 行` : ` 第 ${locator.rowStart} 行`
    }
    parts.push(sheet)
  }
  if (typeof locator.lineStart === 'number' && parts.length === 0) {
    parts.push(
      typeof locator.lineEnd === 'number' && locator.lineEnd !== locator.lineStart
        ? `第 ${locator.lineStart}-${locator.lineEnd} 行`
        : `第 ${locator.lineStart} 行`,
    )
  }
  if (typeof locator.paragraph === 'number' && parts.length === 0) parts.push(`第 ${locator.paragraph} 段`)
  return parts.join(' · ')
}

function taxonomyLine(refs: TaxonomyRef[]): string {
  if (refs.length === 0) return '（无）'
  return refs.map((ref) => (ref.confirmed ? ref.name : `${ref.name}（AI 建议，待确认）`)).join('、')
}

export type DocumentExportChunk = {
  id: string
  index: number
  content: string
  locator: Locator | null
  headingPath: string | null
}

export type DocumentExportData = {
  detail: DocumentDetail
  chunks: DocumentExportChunk[]
}

export async function loadDocumentExport(db: Queryable, id: string): Promise<DocumentExportData> {
  const detail = await getDocumentDetail(db, id)
  const row = await requireDocumentRow(db, id)
  const chunks = await getCurrentChunks(db, id, row.current_version_id)
  return {
    detail,
    chunks: chunks.map((chunk) => ({
      id: chunk.id,
      index: chunk.chunk_index,
      content: chunk.content,
      locator: chunk.locator,
      headingPath: chunk.heading_path,
    })),
  }
}

export function renderDocumentMarkdown(data: DocumentExportData): string {
  const { detail, chunks } = data
  const lines: string[] = []
  lines.push(`# ${detail.title}`, '')
  lines.push(`- 原始文件：${detail.originalFilename}`)
  lines.push(`- 类型：${detail.extension.toUpperCase()} · ${detail.sizeBytes} 字节`)
  lines.push(`- 导入时间：${detail.importedAt}`)
  lines.push(`- 处理状态：${detail.processingStatus}${detail.aiStatus !== 'not_configured' ? ` · AI 状态：${detail.aiStatus}` : ''}`)
  lines.push(`- 分类：${taxonomyLine(detail.collections)}`)
  lines.push(`- 标签：${taxonomyLine(detail.tags)}`)
  if (detail.analysisModel) lines.push(`- AI 分析模型：${detail.analysisModel}（生成时间：${detail.analyzedAt ?? '未知'}）`)
  lines.push('')
  if (detail.summary) {
    lines.push('## AI 摘要', '', detail.summary, '')
  }
  if (detail.keyPoints.length > 0) {
    lines.push('## 核心观点', '')
    for (const point of detail.keyPoints) lines.push(`- ${point}`)
    lines.push('')
  }
  if (detail.keywords.length > 0) {
    lines.push('## 关键词', '', detail.keywords.join('、'), '')
  }
  if (detail.terms.length > 0) {
    lines.push('## 专业术语', '')
    for (const term of detail.terms) lines.push(`- **${term.term}**${term.explanation ? `：${term.explanation}` : ''}`)
    lines.push('')
  }
  if (detail.keyData.length > 0) {
    lines.push('## 重要数据', '')
    for (const item of detail.keyData) {
      lines.push(`- ${item.label}：${item.value}${item.evidence ? `（依据：${item.evidence}）` : ''}`)
    }
    lines.push('')
  }
  lines.push('## 原文片段', '')
  if (chunks.length === 0) {
    lines.push('（暂无已提取的文本片段）', '')
  }
  for (const chunk of chunks) {
    const label = locatorLabel(chunk.locator)
    lines.push(`### 片段 ${chunk.index + 1}${label ? ` · ${label}` : ''}`, '')
    if (chunk.headingPath) lines.push(`> ${chunk.headingPath}`, '')
    lines.push(chunk.content, '')
  }
  lines.push('---', `由 KnowFlow AI 导出 · ${new Date().toISOString()}`, '')
  return lines.join('\n')
}

export function renderDocumentJson(data: DocumentExportData): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      application: 'KnowFlow AI',
      document: data.detail,
      chunks: data.chunks,
      note: 'AI 生成的分析内容仅作为建议；分类/标签中 confirmed=false 的条目尚未经用户确认。',
    },
    null,
    2,
  )
}

/** Verify UUID path params for document routes. */
export function documentIdFromParam(value: unknown): string {
  return parseUuidParam(value, '文档 ID')
}

/** Generate a fresh UUID (used by upload/version services). */
export function newId(): string {
  return randomUUID()
}
