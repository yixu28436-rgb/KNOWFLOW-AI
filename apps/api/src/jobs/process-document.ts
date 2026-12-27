/**
 * Document worker pipeline: parse -> chunk -> embed -> AI extraction, plus the
 * standalone `ai` and `embedding` modes.
 *
 * Idempotency & ownership rules:
 * - A full ingest clears all derived data for the document first (chunks,
 *   embeddings, AI cards, unconfirmed AI taxonomy, mentions, unconfirmed AI
 *   relations, analysis fields) and regenerates it. User-confirmed taxonomy
 *   (origin='user' / confirmed=true), user-owned cards (origin='user') and
 *   confirmed/user relations are NEVER deleted or overwritten.
 * - AI extraction always runs against the current version's chunks; a stale
 *   job aborts (canceled) if the document was trashed or got a new version.
 * - Failures are honest: parse errors -> processingStatus=failed; embedding/AI
 *   errors -> processingStatus=partial + aiStatus/embeddingStatus=failed and a
 *   clear processingError. No fake analysis is ever written.
 */
import { randomUUID } from 'node:crypto'
import { normalizeDisplayName, normalizeEntityName, normalizeTagName } from '@knowflow/shared'
import { queryOne, queryRows, withTransaction } from '@knowflow/database'
import { StorageNotFoundError } from '@knowflow/storage'
import type { Locator } from '@knowflow/shared'
import { AppError, isAppError, safeErrorMessage } from '../errors.ts'
import { writeAudit } from '../services/audit.ts'
import { getActiveModel, getConfiguredRoles } from '../services/models.ts'
import { getExternalAiConsent } from '../services/settings.ts'
import { getDocumentRow, type DocumentRow } from '../services/documents.ts'
import { DocumentParseFailure } from '../ai/runtime.ts'
import type { ActiveModel, ExtractionResult, ParsedDocument } from '../ai/types.ts'
import { AiCallError } from '../ai/errors.ts'
import { JobCanceledError, type ClaimedJob, type WorkerDeps } from './types.ts'

const MAX_ERROR_LENGTH = 800

type AiChunk = {
  id: string
  content: string
  content_hash: string
  locator: Locator | null
  heading_path: string | null
  chunk_index: number
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '') : []
}

function clampError(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_ERROR_LENGTH)
}

async function setJobProgress(deps: WorkerDeps, jobId: string, progress: number, stage: string): Promise<void> {
  await deps.pool.query('UPDATE processing_jobs SET progress = $2, stage = $3 WHERE id = $1', [jobId, Math.max(0, Math.min(100, Math.round(progress))), stage])
}

/** Recompute processingStatus/processingError from parse warnings + AI/embedding errors. */
async function recomputeDocumentStatus(deps: WorkerDeps, docId: string): Promise<void> {
  const row = await queryOne<{
    processing_status: string
    parse_warnings: unknown
    ai_status: string
    ai_error: string | null
    embedding_status: string
    embedding_error: string | null
  }>(deps.pool, 'SELECT processing_status, parse_warnings, ai_status, ai_error, embedding_status, embedding_error FROM documents WHERE id = $1', [docId])
  if (!row) return
  if (row.processing_status === 'failed') return
  const warnings = asStringArray(row.parse_warnings)
  const errors: string[] = []
  if (warnings.length > 0) errors.push(...warnings)
  if (row.embedding_error) errors.push(`Embedding 失败：${row.embedding_error}`)
  if (row.ai_error) errors.push(`AI 分析失败：${row.ai_error}`)
  const status = errors.length > 0 ? 'partial' : 'ready'
  await deps.pool.query('UPDATE documents SET processing_status = $2, processing_error = $3 WHERE id = $1', [
    docId,
    status,
    errors.length > 0 ? clampError(errors.join('；')) : null,
  ])
}

async function loadAiChunks(deps: WorkerDeps, docId: string, versionId: string): Promise<AiChunk[]> {
  return queryRows<AiChunk>(
    deps.pool,
    `SELECT id, content, content_hash, locator, heading_path, chunk_index
     FROM document_chunks WHERE document_id = $1 AND version_id = $2 ORDER BY chunk_index ASC`,
    [docId, versionId],
  )
}

/** Load and validate the document row for processing; abort if trashed/missing. */
async function loadJobDocument(deps: WorkerDeps, job: ClaimedJob): Promise<DocumentRow & { current_version_id: string }> {
  if (!job.document_id) throw new AppError('VALIDATION_ERROR', '文档任务缺少文档 ID')
  const row = await getDocumentRow(deps.pool, job.document_id)
  if (!row) throw new JobCanceledError('文档已不存在')
  if (row.deleted_at) throw new JobCanceledError('文档已移入回收站')
  if (!row.current_version_id) throw new AppError('VALIDATION_ERROR', '文档缺少当前版本信息')
  return row as DocumentRow & { current_version_id: string }
}

// ---------------------------------------------------------------------------
// Ingest
// ---------------------------------------------------------------------------

async function runIngest(deps: WorkerDeps, job: ClaimedJob): Promise<void> {
  const { pool, config, storage, ai } = deps
  const doc = await loadJobDocument(deps, job)
  const docId = doc.id
  const versionId = doc.current_version_id
  const roles = await getConfiguredRoles(pool)
  await setJobProgress(deps, job.id, 8, 'preparing')

  // 1) Clear derived data; preserve user-confirmed taxonomy/cards/relations.
  await withTransaction(pool, async (client) => {
    const locked = await client.query<{ id: string; deleted_at: Date | null; current_version_id: string | null }>(
      'SELECT id, deleted_at, current_version_id FROM documents WHERE id = $1 FOR UPDATE',
      [docId],
    )
    const row = locked.rows[0]
    if (!row) throw new JobCanceledError('文档已不存在')
    if (row.deleted_at) throw new JobCanceledError('文档已移入回收站')
    if (row.current_version_id !== versionId) throw new JobCanceledError('文档已更新，当前任务已过期')
    // Old chunks (any version) + cascaded embeddings; user cards keep chunk_id=null; relations lose evidence.
    await client.query('DELETE FROM document_chunks WHERE document_id = $1', [docId])
    await client.query('DELETE FROM document_entity_mentions WHERE document_id = $1', [docId])
    await client.query("DELETE FROM relations WHERE origin = 'ai' AND confirmed = false AND evidence_document_id = $1", [docId])
    await client.query("DELETE FROM knowledge_cards WHERE document_id = $1 AND origin = 'ai'", [docId])
    await client.query("DELETE FROM document_collections WHERE document_id = $1 AND origin = 'ai' AND confirmed = false", [docId])
    await client.query("DELETE FROM document_tags WHERE document_id = $1 AND origin = 'ai' AND confirmed = false", [docId])
    await client.query(
      `UPDATE documents SET processing_status = 'processing', ai_status = $2, embedding_status = $3,
         processing_error = NULL, parse_warnings = '[]'::jsonb, ai_error = NULL, embedding_error = NULL,
         chunk_count = 0, page_count = NULL, language = NULL,
         summary = NULL, key_points = NULL, keywords = NULL, terms = NULL, key_data = NULL,
         analysis_model = NULL, analyzed_at = NULL, ai_metadata = NULL
       WHERE id = $1`,
      [docId, roles.chat ? 'pending' : 'not_configured', roles.embedding ? 'pending' : 'not_configured'],
    )
  })

  // 2) Read the immutable original of the current version.
  const object = await queryOne<{ storage_key: string }>(
    pool,
    `SELECT fo.storage_key FROM document_versions dv JOIN file_objects fo ON fo.id = dv.file_object_id WHERE dv.id = $1`,
    [versionId],
  )
  if (!object) {
    await failParse(deps, docId, '原始文件记录缺失，无法处理', [])
    throw new AppError('CONFLICT', '原始文件记录缺失，无法处理')
  }
  let buffer: Buffer
  try {
    buffer = await storage.getBuffer(object.storage_key)
  } catch (error) {
    if (error instanceof StorageNotFoundError) {
      await failParse(deps, docId, '原始文件缺失，无法处理', [])
      throw new AppError('CONFLICT', '原始文件缺失，无法处理')
    }
    throw error
  }

  // 3) Parse.
  await setJobProgress(deps, job.id, 18, 'parsing')
  let parsed: ParsedDocument
  try {
    parsed = await ai.parseDocument(buffer, {
      extension: doc.extension,
      mimeType: doc.mime_type,
      filename: doc.original_filename,
      ocrCacheDir: config.ocrCacheDir,
    })
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : '文档解析失败'
    await failParse(deps, docId, message, [])
    throw error
  }
  const warnings = asStringArray(parsed.warnings)
  const hasText = parsed.blocks.some((block) => typeof block.text === 'string' && block.text.trim() !== '')
  if (!hasText) {
    const message = warnings.length > 0 ? warnings.join('；') : '未能从文档中提取到文本内容（可能是扫描件、加密文件或空文档）'
    await failParse(deps, docId, message, warnings)
    throw new DocumentParseFailure('NO_TEXT', clampError(message))
  }

  // 4) Chunk.
  await setJobProgress(deps, job.id, 35, 'chunking')
  let chunks
  try {
    chunks = await ai.chunkDocument(parsed)
  } catch (error) {
    const message = `文本分块失败：${safeErrorMessage(error, 300)}`
    await failParse(deps, docId, message, warnings)
    throw error
  }
  if (chunks.length === 0) {
    const message = '未能生成文本片段（文档内容为空或过短）'
    await failParse(deps, docId, message, warnings)
    throw new DocumentParseFailure('NO_CHUNKS', message)
  }

  // 5) Persist chunks (only the current version's chunks are searchable).
  await withTransaction(pool, async (client) => {
    const locked = await client.query<{ id: string; deleted_at: Date | null; current_version_id: string | null }>(
      'SELECT id, deleted_at, current_version_id FROM documents WHERE id = $1 FOR UPDATE',
      [docId],
    )
    const row = locked.rows[0]
    if (!row) throw new JobCanceledError('文档已不存在')
    if (row.deleted_at) throw new JobCanceledError('文档已移入回收站')
    if (row.current_version_id !== versionId) throw new JobCanceledError('文档已更新，当前任务已过期')
    await client.query('DELETE FROM document_chunks WHERE document_id = $1', [docId])
    for (const chunk of chunks) {
      await client.query(
        `INSERT INTO document_chunks (id, document_id, version_id, chunk_index, content, token_count, char_start, char_end, locator, heading_path, content_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
        [
          randomUUID(),
          docId,
          versionId,
          chunk.chunkIndex,
          chunk.content,
          chunk.tokenCount,
          chunk.charStart,
          chunk.charEnd,
          JSON.stringify(chunk.locator ?? {}),
          chunk.headingPath,
          chunk.contentHash,
        ],
      )
    }
    const pageCount = parsed.pageCount ?? parsed.slideCount ?? null
    await client.query(
      `UPDATE documents SET chunk_count = $2, page_count = $3, language = $4, parse_warnings = $5::jsonb WHERE id = $1`,
      [docId, chunks.length, pageCount, parsed.language, JSON.stringify(warnings)],
    )
  })

  // 6) Embeddings + AI extraction (independent; run both even if the first fails).
  const aiChunks = await loadAiChunks(deps, docId, versionId)
  let firstError: unknown = null
  await setJobProgress(deps, job.id, 55, 'embedding')
  try {
    await runEmbeddings(deps, job, docId, versionId, aiChunks, false)
  } catch (error) {
    if (error instanceof JobCanceledError) {
      await recomputeDocumentStatus(deps, docId)
      throw error
    }
    firstError = error
  }
  await setJobProgress(deps, job.id, 75, 'ai')
  try {
    await runAiExtraction(deps, job, docId, versionId, aiChunks, false)
  } catch (error) {
    if (error instanceof JobCanceledError) {
      await recomputeDocumentStatus(deps, docId)
      throw error
    }
    if (!firstError) firstError = error
  }
  await recomputeDocumentStatus(deps, docId)
  await setJobProgress(deps, job.id, 95, 'finalizing')
  if (firstError) throw firstError
}

async function failParse(deps: WorkerDeps, docId: string, message: string, warnings: string[]): Promise<void> {
  const roles = await getConfiguredRoles(deps.pool)
  await deps.pool.query(
    `UPDATE documents SET processing_status = 'failed', processing_error = $2, parse_warnings = $3::jsonb,
       chunk_count = 0, page_count = NULL, language = NULL, ai_status = $4, embedding_status = $5,
       ai_error = NULL, embedding_error = NULL
     WHERE id = $1`,
    [docId, clampError(message), JSON.stringify(warnings), roles.chat ? 'skipped' : 'not_configured', roles.embedding ? 'skipped' : 'not_configured'],
  )
}

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------

async function runEmbeddings(
  deps: WorkerDeps,
  job: ClaimedJob,
  docId: string,
  versionId: string,
  chunks: AiChunk[],
  explicit: boolean,
): Promise<void> {
  const { pool, config, ai, runtimeLog } = deps
  let model: ActiveModel | null
  try {
    model = await getActiveModel(pool, config, 'embedding')
  } catch (error) {
    const message = isAppError(error) ? error.message : '读取 Embedding 模型配置失败'
    await pool.query(`UPDATE documents SET embedding_status = 'failed', embedding_error = $2 WHERE id = $1`, [docId, clampError(message)])
    throw error
  }
  if (!model) {
    if (explicit) {
      await pool.query(`UPDATE documents SET embedding_status = 'not_configured', embedding_error = $2 WHERE id = $1`, [docId, '未配置 Embedding 模型'])
      throw new AppError('NO_EMBEDDING_MODEL')
    }
    await pool.query(`UPDATE documents SET embedding_status = 'not_configured', embedding_error = NULL WHERE id = $1`, [docId])
    return
  }
  if (model.isExternal && !(await getExternalAiConsent(pool))) {
    if (explicit) {
      await pool.query(`UPDATE documents SET embedding_status = 'skipped', embedding_error = $2 WHERE id = $1`, [docId, '未开启外部 AI 同意'])
      throw new AppError('EXTERNAL_AI_CONSENT_REQUIRED')
    }
    await pool.query(`UPDATE documents SET embedding_status = 'skipped', embedding_error = NULL WHERE id = $1`, [docId])
    return
  }
  await pool.query(`UPDATE documents SET embedding_status = 'processing', embedding_error = NULL WHERE id = $1`, [docId])
  const totalChars = chunks.reduce((sum, chunk) => sum + chunk.content.length, 0)
  if (model.isExternal) {
    await writeAudit(
      pool,
      { action: 'ai.external_call', entityType: 'document', entityId: docId, metadata: { task: 'embedding.index', provider: model.provider, model: model.model, chunks: chunks.length, chars: totalChars } },
      runtimeLog,
    )
  }
  try {
    const batchSize = 16
    const vectors: { chunkId: string; contentHash: string; vector: number[] }[] = []
    let dimensions = 0
    for (let offset = 0; offset < chunks.length; offset += batchSize) {
      const batch = chunks.slice(offset, offset + batchSize)
      const result = await ai.embedTexts(model, batch.map((chunk) => chunk.content), 'document')
      if (dimensions !== 0 && result.dimensions !== dimensions) {
        throw AiCallError.provider('Embedding 维度在批次间不一致')
      }
      dimensions = result.dimensions
      if (result.embeddings.length !== batch.length) throw AiCallError.provider('Embedding 返回数量与输入不一致')
      for (let index = 0; index < batch.length; index += 1) {
        const chunk = batch[index]
        const vector = result.embeddings[index]
        if (!chunk || !vector || vector.length !== dimensions || vector.some((value) => !Number.isFinite(value))) {
          throw AiCallError.provider('Embedding 服务返回了无效向量')
        }
        vectors.push({ chunkId: chunk.id, contentHash: chunk.content_hash, vector })
      }
    }
    await withTransaction(pool, async (client) => {
      const locked = await client.query<{ deleted_at: Date | null; current_version_id: string | null }>(
        'SELECT deleted_at, current_version_id FROM documents WHERE id = $1 FOR UPDATE',
        [docId],
      )
      if (!locked.rows[0]) throw new JobCanceledError('文档已不存在')
      if (locked.rows[0].deleted_at) throw new JobCanceledError('文档已移入回收站')
      if (locked.rows[0].current_version_id !== versionId) throw new JobCanceledError('文档已更新，当前任务已过期')
      await client.query('DELETE FROM embeddings WHERE model_config_id = $1 AND chunk_id = ANY($2::uuid[])', [
        model!.id,
        vectors.map((item) => item.chunkId),
      ])
      for (const item of vectors) {
        await client.query(
          `INSERT INTO embeddings (id, chunk_id, model_config_id, embedding, dimensions, content_hash)
           VALUES ($1, $2, $3, $4::vector, $5, $6)`,
          [randomUUID(), item.chunkId, model!.id, `[${item.vector.join(',')}]`, dimensions, item.contentHash],
        )
      }
    })
    await pool.query(`UPDATE documents SET embedding_status = 'ready', embedding_error = NULL WHERE id = $1`, [docId])
  } catch (error) {
    if (error instanceof JobCanceledError) throw error
    const message = isAppError(error) ? error.message : safeErrorMessage(error, 400)
    await pool.query(`UPDATE documents SET embedding_status = 'failed', embedding_error = $2 WHERE id = $1`, [docId, clampError(message)])
    throw error
  }
}

// ---------------------------------------------------------------------------
// AI extraction
// ---------------------------------------------------------------------------

async function collectionOptions(pool: WorkerDeps['pool']): Promise<{ id: string; name: string; path: string }[]> {
  const rows = await queryRows<{ id: string; name: string; parent_id: string | null }>(
    pool,
    'SELECT id, name, parent_id FROM collections ORDER BY sort_order ASC, lower(name) ASC',
  )
  const byId = new Map(rows.map((row) => [row.id, row]))
  const pathOf = (row: { id: string; name: string; parent_id: string | null }): string => {
    const parts: string[] = [row.name]
    let parentId = row.parent_id
    const seen = new Set<string>([row.id])
    while (parentId && !seen.has(parentId)) {
      const parent = byId.get(parentId)
      if (!parent) break
      seen.add(parentId)
      parts.unshift(parent.name)
      parentId = parent.parent_id
    }
    return parts.join(' / ')
  }
  return rows.map((row) => ({ id: row.id, name: row.name, path: pathOf(row) }))
}

async function runAiExtraction(
  deps: WorkerDeps,
  job: ClaimedJob,
  docId: string,
  versionId: string,
  chunks: AiChunk[],
  explicit: boolean,
): Promise<void> {
  const { pool, config, ai, runtimeLog } = deps
  await pool.query(`UPDATE documents SET ai_status = 'pending', ai_error = NULL WHERE id = $1`, [docId])
  let model: ActiveModel | null
  try {
    model = await getActiveModel(pool, config, 'chat')
  } catch (error) {
    const message = isAppError(error) ? error.message : '读取对话模型配置失败'
    await pool.query(`UPDATE documents SET ai_status = 'failed', ai_error = $2 WHERE id = $1`, [docId, clampError(message)])
    throw error
  }
  if (!model) {
    if (explicit) {
      await pool.query(`UPDATE documents SET ai_status = 'not_configured', ai_error = $2 WHERE id = $1`, [docId, '未配置对话模型'])
      throw new AppError('NO_CHAT_MODEL')
    }
    await pool.query(`UPDATE documents SET ai_status = 'not_configured', ai_error = NULL WHERE id = $1`, [docId])
    return
  }
  if (model.isExternal && !(await getExternalAiConsent(pool))) {
    if (explicit) {
      await pool.query(`UPDATE documents SET ai_status = 'skipped', ai_error = $2 WHERE id = $1`, [docId, '未开启外部 AI 同意（externalAiConsent）'])
      throw new AppError('EXTERNAL_AI_CONSENT_REQUIRED')
    }
    await pool.query(`UPDATE documents SET ai_status = 'skipped', ai_error = NULL WHERE id = $1`, [docId])
    return
  }
  await pool.query(`UPDATE documents SET ai_status = 'processing' WHERE id = $1`, [docId])
  const doc = await getDocumentRow(pool, docId)
  if (!doc || doc.deleted_at) throw new JobCanceledError('文档已移入回收站')
  const totalChars = chunks.reduce((sum, chunk) => sum + chunk.content.length, 0)
  if (model.isExternal) {
    await writeAudit(
      pool,
      { action: 'ai.external_call', entityType: 'document', entityId: docId, metadata: { task: 'extraction', provider: model.provider, model: model.model, chunks: chunks.length, chars: totalChars } },
      runtimeLog,
    )
  }
  try {
    const [collections, tagRows] = await Promise.all([collectionOptions(pool), queryRows<{ name: string }>(pool, 'SELECT name FROM tags ORDER BY lower(name) ASC')])
    const result = await ai.extractKnowledge(model, {
      title: doc.title,
      chunks: chunks.map((chunk) => ({ chunkId: chunk.id, content: chunk.content, locator: chunk.locator ?? undefined, headingPath: chunk.heading_path })),
      collections,
      existingTags: tagRows.map((row) => row.name),
    })
    await applyExtractionResult(deps, docId, versionId, chunks, result, model)
  } catch (error) {
    if (error instanceof JobCanceledError) throw error
    const message = isAppError(error) ? error.message : safeErrorMessage(error, 500)
    await pool.query(`UPDATE documents SET ai_status = 'failed', ai_error = $2 WHERE id = $1`, [docId, clampError(message)])
    throw error
  }
}

async function applyExtractionResult(
  deps: WorkerDeps,
  docId: string,
  versionId: string,
  chunks: AiChunk[],
  result: ExtractionResult,
  model: ActiveModel,
): Promise<void> {
  const { pool } = deps
  const validChunkIds = new Set(chunks.map((chunk) => chunk.id))
  const validSource = (ids: unknown): string[] =>
    Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === 'string' && validChunkIds.has(id)))] : []

  await withTransaction(pool, async (client) => {
    const locked = await client.query<{ id: string; deleted_at: Date | null; current_version_id: string | null }>(
      'SELECT id, deleted_at, current_version_id FROM documents WHERE id = $1 FOR UPDATE',
      [docId],
    )
    const row = locked.rows[0]
    if (!row) throw new JobCanceledError('文档已不存在')
    if (row.deleted_at) throw new JobCanceledError('文档已移入回收站')
    if (row.current_version_id !== versionId) throw new JobCanceledError('文档已更新，当前任务已过期')

    // Replace only AI-owned, unconfirmed rows. User-confirmed data stays untouched.
    await client.query("DELETE FROM knowledge_cards WHERE document_id = $1 AND origin = 'ai'", [docId])
    await client.query("DELETE FROM document_collections WHERE document_id = $1 AND origin = 'ai' AND confirmed = false", [docId])
    await client.query("DELETE FROM document_tags WHERE document_id = $1 AND origin = 'ai' AND confirmed = false", [docId])
    await client.query('DELETE FROM document_entity_mentions WHERE document_id = $1', [docId])
    await client.query("DELETE FROM relations WHERE origin = 'ai' AND confirmed = false AND evidence_document_id = $1", [docId])

    // --- Analysis fields ---
    const keyPoints = (result.keyPoints ?? [])
      .map((item) => {
        const text = typeof item?.text === 'string' ? item.text.trim() : ''
        return text ? { text, sourceChunkIds: validSource(item.sourceChunkIds) } : null
      })
      .filter((item): item is { text: string; sourceChunkIds: string[] } => Boolean(item))
      .slice(0, 20)
    const keywords = [...new Set((result.keywords ?? []).filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean))].slice(0, 30)
    const terms = (result.terms ?? [])
      .map((item) => {
        const term = typeof item?.term === 'string' ? item.term.trim() : ''
        if (!term) return null
        return { term, explanation: typeof item.explanation === 'string' ? item.explanation.trim() : '', sourceChunkIds: validSource(item.sourceChunkIds) }
      })
      .filter((item): item is { term: string; explanation: string; sourceChunkIds: string[] } => Boolean(item))
      .slice(0, 40)
    const keyData = (result.keyData ?? [])
      .map((item) => {
        const label = typeof item?.label === 'string' ? item.label.trim() : ''
        const value = typeof item?.value === 'string' ? item.value.trim() : ''
        if (!label || !value) return null
        return {
          label,
          value,
          ...(typeof item.evidence === 'string' && item.evidence.trim() ? { evidence: item.evidence.trim() } : {}),
          sourceChunkIds: validSource(item.sourceChunkIds),
        }
      })
      .filter((item): item is { label: string; value: string; evidence?: string; sourceChunkIds: string[] } => Boolean(item))
      .slice(0, 40)
    const summary = typeof result.summary === 'string' ? result.summary.trim() : ''
    await client.query(
      `UPDATE documents SET summary = $2, key_points = $3::jsonb, keywords = $4::jsonb, terms = $5::jsonb, key_data = $6::jsonb,
         analysis_model = $7, analyzed_at = now(), ai_metadata = $8::jsonb, ai_status = 'ready', ai_error = NULL
       WHERE id = $1`,
      [
        docId,
        summary || null,
        JSON.stringify(keyPoints),
        JSON.stringify(keywords),
        JSON.stringify(terms),
        JSON.stringify(keyData),
        result.model || model.model,
        JSON.stringify({
          provider: model.provider,
          model: result.model || model.model,
          usage: result.usage ?? null,
          warnings: result.warnings ?? [],
          batches: result.batches ?? 1,
          language: result.language ?? null,
        }),
      ],
    )

    // --- Categories (only existing collections; never overwrite user-confirmed) ---
    const collectionRows = await queryRows<{ id: string }>(client, 'SELECT id FROM collections')
    const validCollections = new Set(collectionRows.map((item) => item.id))
    const categoryIds = new Set<string>()
    for (const category of (result.categories ?? []).slice(0, 8)) {
      const collectionId = category?.collectionId
      if (typeof collectionId === 'string' && validCollections.has(collectionId)) categoryIds.add(collectionId)
    }
    for (const collectionId of categoryIds) {
      const confidence = (result.categories ?? []).find((item) => item?.collectionId === collectionId)?.confidence
      await client.query(
        `INSERT INTO document_collections (document_id, collection_id, origin, confirmed, confidence)
         VALUES ($1, $2, 'ai', false, $3::real) ON CONFLICT (document_id, collection_id) DO NOTHING`,
        [docId, collectionId, typeof confidence === 'number' && Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : null],
      )
    }

    // --- Tags (create missing AI tags; never overwrite confirmed relations) ---
    const tagNames: string[] = []
    const seenTags = new Set<string>()
    for (const raw of (result.tags ?? []).slice(0, 20)) {
      if (typeof raw !== 'string') continue
      const display = normalizeDisplayName(raw).slice(0, 60)
      const normalized = normalizeTagName(display)
      if (!display || !normalized || seenTags.has(normalized)) continue
      seenTags.add(normalized)
      tagNames.push(display)
    }
    for (const tagName of tagNames) {
      const normalized = normalizeTagName(tagName)
      await client.query(
        `INSERT INTO tags (id, name, normalized_name) VALUES ($1, $2, $3) ON CONFLICT (normalized_name) DO NOTHING`,
        [randomUUID(), tagName, normalized],
      )
      const tagRow = await queryOne<{ id: string }>(client, 'SELECT id FROM tags WHERE normalized_name = $1', [normalized])
      if (tagRow) {
        await client.query(
          `INSERT INTO document_tags (document_id, tag_id, origin, confirmed) VALUES ($1, $2, 'ai', false)
           ON CONFLICT (document_id, tag_id) DO NOTHING`,
          [docId, tagRow.id],
        )
      }
    }

    // --- Cards (AI suggestions; due immediately; preserve user cards) ---
    for (const card of (result.cards ?? []).slice(0, 10)) {
      const front = typeof card?.front === 'string' ? card.front.trim() : ''
      const back = typeof card?.back === 'string' ? card.back.trim() : ''
      if (!front || !back) continue
      const sourceChunkIds = validSource(card.sourceChunkIds)
      const sourceQuote = typeof card.sourceQuote === 'string' && card.sourceQuote.trim() ? card.sourceQuote.trim().slice(0, 1000) : null
      const questionType = typeof card.questionType === 'string' && card.questionType.trim() ? card.questionType.trim().slice(0, 40) : 'qa'
      await client.query(
        `INSERT INTO knowledge_cards (id, document_id, chunk_id, front, back, question_type, origin, source_quote, due_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'ai', $7, now())`,
        [randomUUID(), docId, sourceChunkIds[0] ?? null, front.slice(0, 2000), back.slice(0, 5000), questionType, sourceQuote],
      )
    }

    // --- Entities + mentions ---
    const entityIdByName = new Map<string, string>()
    for (const entity of (result.entities ?? []).slice(0, 40)) {
      const name = typeof entity?.name === 'string' ? normalizeDisplayName(entity.name).slice(0, 120) : ''
      const entityType = typeof entity?.entityType === 'string' ? normalizeDisplayName(entity.entityType).slice(0, 60) : ''
      if (!name || !entityType) continue
      const normalized = normalizeEntityName(name)
      const description = typeof entity.description === 'string' && entity.description.trim() ? entity.description.trim().slice(0, 2000) : null
      const aliases = Array.isArray(entity.aliases)
        ? [...new Set(entity.aliases.filter((item): item is string => typeof item === 'string').map((item) => normalizeDisplayName(item)).filter((item) => item && normalizeEntityName(item) !== normalized))].slice(0, 20)
        : []
      const existing = await queryOne<{ id: string; origin: string; confirmed: boolean; aliases: unknown; description: string | null }>(
        client,
        'SELECT id, origin, confirmed, aliases, description FROM entities WHERE normalized_name = $1 AND entity_type = $2 FOR UPDATE',
        [normalized, entityType],
      )
      let entityId: string
      if (!existing) {
        entityId = randomUUID()
        await client.query(
          `INSERT INTO entities (id, name, normalized_name, entity_type, description, aliases, origin, confirmed)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'ai', false)`,
          [entityId, name, normalized, entityType, description, JSON.stringify(aliases)],
        )
      } else {
        entityId = existing.id
        // AI may refine only its own unconfirmed rows; user-owned/confirmed entities are left untouched.
        if (existing.origin === 'ai' && !existing.confirmed) {
          const existingAliases = Array.isArray(existing.aliases) ? existing.aliases.filter((item): item is string => typeof item === 'string') : []
          const mergedAliases = [...new Set([...existingAliases, ...aliases])].slice(0, 20)
          await client.query(
            'UPDATE entities SET description = COALESCE($2, description), aliases = $3::jsonb WHERE id = $1',
            [entityId, description, JSON.stringify(mergedAliases)],
          )
        }
      }
      if (!entityIdByName.has(normalized)) entityIdByName.set(normalized, entityId)
      await client.query(
        'INSERT INTO document_entity_mentions (document_id, entity_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [docId, entityId],
      )
    }

    // --- Relations (AI unconfirmed only; never overwrite user-confirmed relations) ---
    for (const relation of (result.relations ?? []).slice(0, 80)) {
      const sourceName = typeof relation?.source === 'string' ? normalizeEntityName(relation.source) : ''
      const targetName = typeof relation?.target === 'string' ? normalizeEntityName(relation.target) : ''
      const relationType = typeof relation?.relationType === 'string' ? normalizeDisplayName(relation.relationType).slice(0, 80) : ''
      if (!sourceName || !targetName || !relationType || sourceName === targetName) continue
      const sourceId = entityIdByName.get(sourceName)
      const targetId = entityIdByName.get(targetName)
      if (!sourceId || !targetId || sourceId === targetId) continue
      const evidenceChunkId = validSource(relation.sourceChunkIds)[0] ?? null
      const confidence = typeof relation.confidence === 'number' && Number.isFinite(relation.confidence) ? Math.max(0, Math.min(1, relation.confidence)) : null
      await client.query(
        `INSERT INTO relations (id, source_entity_id, target_entity_id, relation_type, evidence_chunk_id, evidence_document_id, confidence, origin, confirmed)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ai', false)
         ON CONFLICT (source_entity_id, target_entity_id, relation_type) DO UPDATE SET
           evidence_chunk_id = COALESCE(EXCLUDED.evidence_chunk_id, relations.evidence_chunk_id),
           evidence_document_id = COALESCE(EXCLUDED.evidence_document_id, relations.evidence_document_id),
           confidence = COALESCE(EXCLUDED.confidence, relations.confidence)
         WHERE relations.origin = 'ai' AND relations.confirmed = false`,
        [randomUUID(), sourceId, targetId, relationType, evidenceChunkId, docId, confidence],
      )
    }
  })
}

// ---------------------------------------------------------------------------
// Standalone modes
// ---------------------------------------------------------------------------

async function runAiOnly(deps: WorkerDeps, job: ClaimedJob): Promise<void> {
  const { pool } = deps
  const doc = await loadJobDocument(deps, job)
  const docId = doc.id
  const versionId = doc.current_version_id
  await setJobProgress(deps, job.id, 15, 'ai')
  const chunks = await loadAiChunks(deps, docId, versionId)
  if (chunks.length === 0) {
    await pool.query(`UPDATE documents SET ai_status = 'skipped', ai_error = $2 WHERE id = $1`, [docId, '尚未解析出文本片段，请先执行完整处理'])
    await recomputeDocumentStatus(deps, docId)
    throw new AppError('CONFLICT', '文档尚未解析出文本，请先执行完整处理')
  }
  try {
    await runAiExtraction(deps, job, docId, versionId, chunks, true)
  } catch (error) {
    await recomputeDocumentStatus(deps, docId)
    throw error
  }
  await recomputeDocumentStatus(deps, docId)
  await setJobProgress(deps, job.id, 95, 'finalizing')
}

async function runEmbeddingOnly(deps: WorkerDeps, job: ClaimedJob): Promise<void> {
  const { pool } = deps
  const doc = await loadJobDocument(deps, job)
  const docId = doc.id
  const versionId = doc.current_version_id
  await setJobProgress(deps, job.id, 15, 'embedding')
  const chunks = await loadAiChunks(deps, docId, versionId)
  if (chunks.length === 0) {
    await pool.query(`UPDATE documents SET embedding_status = 'skipped', embedding_error = $2 WHERE id = $1`, [docId, '尚未解析出文本片段，请先执行完整处理'])
    await recomputeDocumentStatus(deps, docId)
    throw new AppError('CONFLICT', '文档尚未解析出文本，请先执行完整处理')
  }
  try {
    await runEmbeddings(deps, job, docId, versionId, chunks, true)
  } catch (error) {
    await recomputeDocumentStatus(deps, docId)
    throw error
  }
  await recomputeDocumentStatus(deps, docId)
  await setJobProgress(deps, job.id, 95, 'finalizing')
}

/** Process one claimed document job. Throws on failure; the worker decides retry/fail. */
export async function processDocumentJob(deps: WorkerDeps, job: ClaimedJob): Promise<void> {
  if (job.type === 'ingest') await runIngest(deps, job)
  else if (job.type === 'ai') await runAiOnly(deps, job)
  else if (job.type === 'embedding') await runEmbeddingOnly(deps, job)
  else throw new AppError('VALIDATION_ERROR', '不支持的任务类型')
}

/** Requeue/fail jobs left 'running' by a crashed process (older than 30 minutes). */
export async function recoverStaleJobs(deps: WorkerDeps): Promise<number> {
  const { pool, runtimeLog } = deps
  const stale = await queryRows<{ id: string; document_id: string | null; type: string; attempts: number; max_attempts: number }>(
    pool,
    `SELECT id, document_id, type, attempts, max_attempts FROM processing_jobs
     WHERE status = 'running' AND locked_at < now() - interval '30 minutes' FOR UPDATE SKIP LOCKED`,
  )
  let recovered = 0
  for (const job of stale) {
    if (job.attempts < job.max_attempts) {
      await pool.query(
        `UPDATE processing_jobs SET status = 'queued', run_after = now(), error = COALESCE(error, '进程中断，任务重新排队'),
           locked_at = NULL, locked_by = NULL, started_at = NULL, progress = 0, stage = 'requeued' WHERE id = $1`,
        [job.id],
      )
    } else {
      await pool.query(
        `UPDATE processing_jobs SET status = 'failed', finished_at = now(), error = COALESCE(error, '进程中断，任务未能完成'),
           locked_at = NULL, locked_by = NULL, stage = 'failed' WHERE id = $1`,
        [job.id],
      )
      if (job.type === 'ingest' && job.document_id) {
        await pool.query(
          `UPDATE documents SET processing_status = 'failed', processing_error = COALESCE(processing_error, '处理任务因进程中断失败，请重试') WHERE id = $1 AND processing_status IN ('queued', 'processing')`,
          [job.document_id],
        )
      }
    }
    recovered += 1
  }
  if (recovered > 0) runtimeLog.warn('worker.recovered_stale_jobs', { count: recovered })
  return recovered
}
