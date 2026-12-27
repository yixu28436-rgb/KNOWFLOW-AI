/**
 * Search: keyword (title/filename ILIKE + chunk substring/trigram + tsvector),
 * semantic (pgvector cosine over the active embedding model) and hybrid
 * (RRF fusion + explicit heuristic rerank). Also exposes term-based retrieval
 * used by RAG so natural-language questions find relevant chunks when only
 * lexical search is available.
 *
 * Results always carry a source locator when the hit is a chunk. `total` for
 * keyword mode is exact; for semantic/hybrid it is the size of the fused
 * candidate pool (capped at 200).
 */
import { AppError, isAppError, validationError } from '../errors.ts'
import { ilikePattern, parseUuidParam, toIso } from '../http.ts'
import { queryOne, queryRows } from '@knowflow/database'
import type { Queryable } from '@knowflow/database'
import type { Locator, SearchMode, SearchResponse, SearchResult } from '@knowflow/shared'
import { ALLOWED_EXTENSIONS, EXTENSION_ALIASES, RRF_K } from '@knowflow/shared'
import type { ApiContext } from '../context.ts'
import { getActiveModel } from './models.ts'
import { getExternalAiConsent } from './settings.ts'
import { AiCallError } from '../ai/errors.ts'

export type SearchFilters = {
  type?: string
  collectionId?: string
  tagId?: string
  folderId?: string
  from?: string
  to?: string
  documentIds?: string[]
}

export type SearchParams = SearchFilters & {
  q: string
  mode: SearchMode
  limit: number
  offset: number
}

export type SearchContext = Pick<ApiContext, 'config' | 'pool' | 'ai' | 'runtimeLog'>

export type ScoredHit = { result: SearchResult; raw: number }

export type RagHit = {
  chunkId: string
  documentId: string
  documentTitle: string
  content: string
  locator: Locator | null
  headingPath: string | null
  score: number
  matchedBy: 'keyword' | 'semantic' | 'hybrid'
}

type FilterState = { clauses: string[]; values: unknown[]; add: (value: unknown) => string }

function normalizeTypeFilter(type: string | undefined): string | undefined {
  if (!type) return undefined
  const raw = type.trim().toLowerCase()
  const mapped = EXTENSION_ALIASES[raw] ?? raw
  if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(mapped)) {
    throw validationError('type 参数不合法', [{ path: 'type', message: '不支持的文件类型' }])
  }
  return mapped
}

function parseDateBoundary(value: string, end: boolean): Date {
  const trimmed = value.trim()
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
  const parsed = new Date(dateOnly ? `${trimmed}T00:00:00.000Z` : trimmed)
  if (Number.isNaN(parsed.getTime())) {
    throw validationError('日期筛选参数不合法', [{ path: end ? 'to' : 'from', message: '日期格式不合法' }])
  }
  if (end) {
    // Inclusive end bound: date-only -> next midnight; datetime -> +1ms.
    return new Date(parsed.getTime() + (dateOnly ? 86_400_000 : 1))
  }
  return parsed
}

/** Build the shared document filters (active docs, type, folder, taxonomy, dates, doc ids). */
function createFilters(filters: SearchFilters, alias = 'd'): FilterState {
  const state: FilterState = {
    clauses: [`${alias}.deleted_at IS NULL`],
    values: [],
    add(value: unknown) {
      this.values.push(value)
      return `$${this.values.length}`
    },
  }
  const type = normalizeTypeFilter(filters.type)
  if (type) state.clauses.push(`${alias}.extension = ${state.add(type)}`)
  if (filters.folderId) state.clauses.push(`${alias}.folder_id = ${state.add(parseUuidParam(filters.folderId, 'folderId'))}`)
  if (filters.collectionId) {
    state.clauses.push(
      `EXISTS (SELECT 1 FROM document_collections dc WHERE dc.document_id = ${alias}.id AND dc.collection_id = ${state.add(
        parseUuidParam(filters.collectionId, 'collectionId'),
      )} AND dc.confirmed)`,
    )
  }
  if (filters.tagId) {
    state.clauses.push(
      `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${alias}.id AND dt.tag_id = ${state.add(
        parseUuidParam(filters.tagId, 'tagId'),
      )} AND dt.confirmed)`,
    )
  }
  if (filters.from) state.clauses.push(`${alias}.imported_at >= ${state.add(parseDateBoundary(filters.from, false))}`)
  if (filters.to) state.clauses.push(`${alias}.imported_at < ${state.add(parseDateBoundary(filters.to, true))}`)
  if (filters.documentIds && filters.documentIds.length > 0) {
    state.clauses.push(`${alias}.id = ANY(${state.add(filters.documentIds)}::uuid[])`)
  }
  return state
}

// ---------------------------------------------------------------------------
// Snippets & terms
// ---------------------------------------------------------------------------

const CJK_STOP_CHARS = '的了是在和与及有吗呢什么怎如何哪些哪为否可以请我你他她它我们你们他们这个那个这些那些一下关于多少'
const CJK_STOP_TERMS = new Set([
  '什么',
  '怎么',
  '如何',
  '哪些',
  '哪个',
  '为什么',
  '是否',
  '可以',
  '我们',
  '你们',
  '他们',
  '这个',
  '那个',
  '这些',
  '那些',
  '一下',
  '关于',
  '多少',
  '以及',
  '或者',
  '但是',
  '因为',
  '所以',
  '如果',
  '然后',
  '一个',
  '有没有',
])
const EN_STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'was', 'were', 'be', 'been', 'it', 'this', 'that',
  'with', 'as', 'by', 'at', 'from', 'what', 'how', 'why', 'which', 'who', 'do', 'does', 'did', 'can', 'could', 'should', 'would',
  'about', 'into', 'than', 'then', 'there', 'their', 'its', 'my', 'me', 'i', 'you', 'we', 'they',
])

/**
 * Extract meaningful terms from a natural-language question for lexical
 * retrieval: Latin words (len >= 2) and CJK sub-segments/bigrams with common
 * function words removed. Deterministic; max 14 terms.
 */
export function extractQueryTerms(query: string): string[] {
  const terms: string[] = []
  const seen = new Set<string>()
  const addTerm = (term: string): void => {
    const value = term.trim().toLowerCase()
    if (value.length < 2 || seen.has(value) || terms.length >= 14) return
    if (CJK_STOP_TERMS.has(value) || EN_STOP_WORDS.has(value)) return
    seen.add(value)
    terms.push(value)
  }
  const lower = query.normalize('NFKC').toLowerCase()
  // Latin / digit runs.
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9._-]{1,}/g)) addTerm(match[0])
  // CJK runs: split on stop characters, then take full sub-segment + bigrams.
  for (const match of lower.matchAll(/[\u3400-\u9fff]+/g)) {
    const run = match[0]
    let buffer = ''
    const flush = (): void => {
      if (!buffer) return
      if (buffer.length <= 2) addTerm(buffer)
      else {
        addTerm(buffer)
        for (let i = 0; i < buffer.length - 1; i += 1) {
          const bigram = buffer.slice(i, i + 2)
          if (![...bigram].every((char) => CJK_STOP_CHARS.includes(char))) addTerm(bigram)
        }
      }
      buffer = ''
    }
    for (const char of run) {
      if (CJK_STOP_CHARS.includes(char)) flush()
      else buffer += char
    }
    flush()
  }
  return terms
}

/** Plain-text excerpt around the first match (no HTML; frontend may highlight). */
export function makeSnippet(content: string, query: string, maxLength = 180): string {
  const clean = content.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const lower = clean.toLowerCase()
  const needle = query.trim().toLowerCase()
  let index = -1
  if (needle) {
    index = lower.indexOf(needle)
    if (index < 0) {
      for (const term of extractQueryTerms(query)) {
        const found = lower.indexOf(term)
        if (found >= 0) {
          index = found
          break
        }
      }
    }
  }
  let start = index < 0 ? 0 : Math.max(0, index - Math.floor(maxLength / 3))
  let end = Math.min(clean.length, start + maxLength)
  if (end - start < maxLength && start > 0) start = Math.max(0, end - maxLength)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return `${prefix}${clean.slice(start, end)}${suffix}`
}

// ---------------------------------------------------------------------------
// Keyword candidates
// ---------------------------------------------------------------------------

type TitleHitRow = {
  document_id: string
  title: string
  original_filename: string
  extension: string
  mime_type: string
  updated_at: Date | string
  summary: string | null
}

type ChunkHitRow = {
  chunk_id: string
  document_id: string
  content: string
  locator: Locator | null
  heading_path: string | null
  chunk_index: number
  title: string
  original_filename: string
  extension: string
  mime_type: string
  updated_at: Date | string
  ilike_hit: boolean
}

function titleScore(title: string, filename: string, q: string): number {
  const titleLower = title.toLowerCase()
  const qLower = q.trim().toLowerCase()
  const fileLower = filename.toLowerCase()
  if (titleLower === qLower) return 1
  if (titleLower.startsWith(qLower)) return 0.95
  if (titleLower.includes(qLower)) return 0.9
  if (fileLower.includes(qLower)) return 0.85
  return 0.8
}

/**
 * Keyword search. Returns the top `fetchLimit` hits (title-only hits and chunk
 * hits merged by raw score) plus the exact total number of hits and the
 * pending `total` pagination count.
 */
async function keywordCandidates(
  db: Queryable,
  params: SearchFilters & { q: string },
  fetchLimit: number,
): Promise<{ items: ScoredHit[]; total: number }> {
  const q = params.q.trim()
  const pattern = ilikePattern(q)

  // --- Title/filename hits (only for documents without a matching chunk) ---
  const titleFilter = createFilters(params)
  const titlePat = titleFilter.add(pattern)
  const titleQ = titleFilter.add(q)
  const titleWhere = [
    ...titleFilter.clauses,
    `(d.title ILIKE ${titlePat} OR d.original_filename ILIKE ${titlePat})`,
    `NOT EXISTS (SELECT 1 FROM document_chunks c2 WHERE c2.document_id = d.id AND c2.version_id = d.current_version_id
       AND (c2.content ILIKE ${titlePat} OR c2.search_vector @@ plainto_tsquery('simple', ${titleQ})))`,
  ].join(' AND ')
  const titleCountRow = await queryOne<{ count: string }>(db, `SELECT count(*)::text AS count FROM documents d WHERE ${titleWhere}`, titleFilter.values)
  const titleTotal = Number(titleCountRow?.count ?? 0)
  const titleLimitPlaceholder = titleFilter.add(fetchLimit)
  const titleRows = await queryRows<TitleHitRow & { rank_exact: number; rank_pat: number }>(
    db,
    `SELECT d.id AS document_id, d.title, d.original_filename, d.extension, d.mime_type, d.updated_at, d.summary,
            CASE WHEN lower(d.title) = lower(${titleQ}) THEN 1 ELSE 0 END AS rank_exact,
            CASE WHEN d.title ILIKE ${titlePat} THEN 1 ELSE 0 END AS rank_pat
     FROM documents d WHERE ${titleWhere}
     ORDER BY rank_exact DESC, rank_pat DESC, d.imported_at DESC, d.id DESC
     LIMIT ${titleLimitPlaceholder}`,
    titleFilter.values,
  )

  // --- Chunk hits (current version only) ------------------------------------
  const chunkFilter = createFilters(params)
  const chunkPat = chunkFilter.add(pattern)
  const chunkQ = chunkFilter.add(q)
  const chunkWhere = [
    ...chunkFilter.clauses,
    'c.version_id = d.current_version_id',
    `(c.content ILIKE ${chunkPat} OR c.search_vector @@ plainto_tsquery('simple', ${chunkQ}))`,
  ].join(' AND ')
  const chunkCountRow = await queryOne<{ count: string }>(
    db,
    `SELECT count(*)::text AS count FROM document_chunks c JOIN documents d ON d.id = c.document_id WHERE ${chunkWhere}`,
    chunkFilter.values,
  )
  const chunkTotal = Number(chunkCountRow?.count ?? 0)
  const chunkLimitPlaceholder = chunkFilter.add(fetchLimit)
  const chunkRows = await queryRows<ChunkHitRow>(
    db,
    `SELECT c.id AS chunk_id, c.document_id, c.content, c.locator, c.heading_path, c.chunk_index,
            d.title, d.original_filename, d.extension, d.mime_type, d.updated_at,
            (c.content ILIKE ${chunkPat}) AS ilike_hit
     FROM document_chunks c JOIN documents d ON d.id = c.document_id
     WHERE ${chunkWhere}
     ORDER BY (c.content ILIKE ${chunkPat}) DESC,
              ts_rank(c.search_vector, plainto_tsquery('simple', ${chunkQ})) DESC,
              d.updated_at DESC, c.chunk_index ASC, c.id ASC
     LIMIT ${chunkLimitPlaceholder}`,
    chunkFilter.values,
  )

  const hits: ScoredHit[] = []
  for (const row of titleRows) {
    const raw = titleScore(row.title, row.original_filename, q)
    const snippet = row.summary ? `${row.title} — ${makeSnippet(row.summary, q, 140)}` : row.title
    hits.push({
      raw,
      result: {
        documentId: row.document_id,
        chunkId: null,
        title: row.title,
        originalFilename: row.original_filename,
        extension: row.extension,
        mimeType: row.mime_type,
        snippet,
        relevance: raw,
        locator: null,
        matchedBy: 'title',
        updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
      },
    })
  }
  for (const row of chunkRows) {
    const raw = row.ilike_hit ? 0.8 : 0.65
    hits.push({
      raw,
      result: {
        documentId: row.document_id,
        chunkId: row.chunk_id,
        title: row.title,
        originalFilename: row.original_filename,
        extension: row.extension,
        mimeType: row.mime_type,
        snippet: makeSnippet(row.content, q, 180),
        relevance: raw,
        locator: row.locator ?? {},
        matchedBy: 'keyword',
        updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
      },
    })
  }
  hits.sort((a, b) => b.raw - a.raw || a.result.documentId.localeCompare(b.result.documentId) || (a.result.chunkId ?? '').localeCompare(b.result.chunkId ?? ''))
  return { items: hits.slice(0, fetchLimit), total: titleTotal + chunkTotal }
}

// ---------------------------------------------------------------------------
// Semantic candidates
// ---------------------------------------------------------------------------

type SemanticRow = {
  chunk_id: string
  document_id: string
  content: string
  locator: Locator | null
  heading_path: string | null
  chunk_index: number
  title: string
  original_filename: string
  extension: string
  mime_type: string
  updated_at: Date | string
  similarity: number
}

async function queryEmbedding(ctx: SearchContext, query: string): Promise<{ vector: number[]; modelId: string } | null> {
  const model = await getActiveModel(ctx.pool, ctx.config, 'embedding')
  if (!model) return null
  if (model.isExternal && !(await getExternalAiConsent(ctx.pool))) return null
  const embedded = await ctx.ai.embedTexts(model, [query], 'query')
  const vector = embedded.embeddings[0]
  if (!vector || vector.length === 0 || vector.some((value) => !Number.isFinite(value))) {
    throw AiCallError.provider('Embedding 服务返回了无效向量')
  }
  return { vector, modelId: model.id }
}

async function semanticRawHits(
  ctx: SearchContext,
  params: SearchFilters & { q: string },
  fetchLimit: number,
): Promise<{ items: ScoredHit[]; rawRows: SemanticRow[] }> {
  const embedded = await queryEmbedding(ctx, params.q)
  if (!embedded) throw new AppError('NO_EMBEDDING_MODEL')
  const dims = embedded.vector.length
  const filter = createFilters(params)
  const vecPlaceholder = filter.add(`[${embedded.vector.join(',')}]`)
  const modelPlaceholder = filter.add(embedded.modelId)
  const dimsPlaceholder = filter.add(dims)
  const where = [
    ...filter.clauses,
    'c.version_id = d.current_version_id',
    `e.model_config_id = ${modelPlaceholder}`,
    `e.dimensions = ${dimsPlaceholder}`,
  ].join(' AND ')
  const limitPlaceholder = filter.add(fetchLimit)
  const rows = await queryRows<SemanticRow>(
    ctx.pool,
    `SELECT c.id AS chunk_id, c.document_id, c.content, c.locator, c.heading_path, c.chunk_index,
            d.title, d.original_filename, d.extension, d.mime_type, d.updated_at,
            1 - (e.embedding <=> ${vecPlaceholder}::vector) AS similarity
     FROM embeddings e
     JOIN document_chunks c ON c.id = e.chunk_id
     JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id AND d.deleted_at IS NULL
     WHERE ${where}
     ORDER BY e.embedding <=> ${vecPlaceholder}::vector ASC, c.chunk_index ASC, c.id ASC
     LIMIT ${limitPlaceholder}`,
    filter.values,
  )
  const items: ScoredHit[] = rows.map((row) => {
    const similarity = Math.max(0, Math.min(1, Number(row.similarity) || 0))
    return {
      raw: similarity,
      result: {
        documentId: row.document_id,
        chunkId: row.chunk_id,
        title: row.title,
        originalFilename: row.original_filename,
        extension: row.extension,
        mimeType: row.mime_type,
        snippet: makeSnippet(row.content, params.q, 180),
        relevance: Math.round(similarity * 10000) / 10000,
        locator: row.locator ?? {},
        matchedBy: 'semantic' as const,
        updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
      },
    }
  })
  return { items, rawRows: rows }
}

function normalizeScored(items: ScoredHit[], total: number, page: { offset: number; limit: number }): { results: SearchResult[]; total: number } {
  const max = items.reduce((current, item) => Math.max(current, item.raw), 0)
  const sorted = [...items].sort((a, b) => b.raw - a.raw || a.result.documentId.localeCompare(b.result.documentId))
  const pageItems = sorted.slice(page.offset, page.offset + page.limit).map((item) => ({
    ...item.result,
    relevance: max > 0 ? Math.round((item.raw / max) * 10000) / 10000 : 0,
  }))
  return { results: pageItems, total }
}

// ---------------------------------------------------------------------------
// Hybrid fusion (RRF + heuristic rerank)
// ---------------------------------------------------------------------------

type FusionEntry = {
  result: SearchResult
  rrf: number
  lexical: boolean
  semantic: boolean
  titleMatch: boolean
  similarity: number
}

function fuseHybrid(lexical: ScoredHit[], semantic: ScoredHit[], q: string): SearchResult[] {
  const entries = new Map<string, FusionEntry>()
  const keyOf = (result: SearchResult): string => (result.chunkId ? `chunk:${result.chunkId}` : `doc:${result.documentId}`)
  lexical.forEach((hit, index) => {
    const key = keyOf(hit.result)
    const existing = entries.get(key)
    const rrf = 1 / (RRF_K + index + 1)
    if (existing) {
      existing.rrf += rrf
      existing.lexical = true
    } else {
      entries.set(key, {
        result: hit.result,
        rrf,
        lexical: true,
        semantic: false,
        titleMatch: hit.result.matchedBy === 'title',
        similarity: 0,
      })
    }
  })
  semantic.forEach((hit, index) => {
    const key = keyOf(hit.result)
    const rrf = 1 / (RRF_K + index + 1)
    const existing = entries.get(key)
    if (existing) {
      existing.rrf += rrf
      existing.semantic = true
      existing.similarity = Math.max(existing.similarity, hit.raw)
    } else {
      entries.set(key, {
        result: hit.result,
        rrf,
        lexical: false,
        semantic: true,
        titleMatch: false,
        similarity: hit.raw,
      })
    }
  })
  const qLower = q.trim().toLowerCase()
  const reranked = [...entries.values()].map((entry) => {
    const title = entry.result.title.toLowerCase()
    const snippet = entry.result.snippet.toLowerCase()
    // Explicit heuristic rerank: title/phrase hits and semantic similarity get a small boost on top of RRF.
    const boost =
      (title.includes(qLower) ? 0.6 : 0) +
      (title.startsWith(qLower) ? 0.25 : 0) +
      (snippet.includes(qLower) ? 0.35 : 0) +
      entry.similarity * 0.4
    const score = entry.rrf * 1000 + boost
    let matchedBy: SearchResult['matchedBy']
    if (entry.lexical && entry.semantic) matchedBy = 'hybrid'
    else if (entry.lexical) matchedBy = entry.titleMatch ? 'title' : 'keyword'
    else matchedBy = 'semantic'
    return { entry, score, matchedBy }
  })
  const max = reranked.reduce((current, item) => Math.max(current, item.score), 0)
  return reranked
    .sort((a, b) => b.score - a.score || a.entry.result.documentId.localeCompare(b.entry.result.documentId) || (a.entry.result.chunkId ?? '').localeCompare(b.entry.result.chunkId ?? ''))
    .map((item) => ({
      ...item.entry.result,
      matchedBy: item.matchedBy,
      relevance: max > 0 ? Math.round((item.score / max) * 10000) / 10000 : 0,
    }))
}

// ---------------------------------------------------------------------------
// Public search
// ---------------------------------------------------------------------------

/** Execute one search. Returns the actual mode used (hybrid may fall back to keyword). */
export async function runSearch(ctx: SearchContext, params: SearchParams): Promise<{ response: SearchResponse; actualMode: SearchMode }> {
  const started = Date.now()
  const q = params.q.trim()
  const base = { query: q }
  const filters: SearchFilters = {
    type: params.type,
    collectionId: params.collectionId,
    tagId: params.tagId,
    folderId: params.folderId,
    from: params.from,
    to: params.to,
    documentIds: params.documentIds,
  }
  const page = { offset: params.offset, limit: params.limit }

  const runKeyword = async (): Promise<{ response: SearchResponse; actualMode: SearchMode }> => {
    const { items, total } = await keywordCandidates(ctx.pool, { ...filters, q }, params.offset + params.limit)
    const { results, total: totalCount } = normalizeScored(items, total, page)
    return {
      response: { ...base, mode: 'keyword', tookMs: Date.now() - started, results: clampTotal(results), total: totalCount },
      actualMode: 'keyword',
    }
  }

  if (params.mode === 'keyword') return runKeyword()

  if (params.mode === 'semantic') {
    const { items } = await semanticRawHits(ctx, { ...filters, q }, Math.min(200, params.offset + params.limit + 50))
    const { results, total } = normalizeScored(items, items.length, page)
    return { response: { ...base, mode: 'semantic', tookMs: Date.now() - started, results: clampTotal(results), total }, actualMode: 'semantic' }
  }

  // hybrid: require an embedding model + consent; otherwise degrade to keyword.
  let embeddingReady = false
  try {
    const model = await getActiveModel(ctx.pool, ctx.config, 'embedding')
    if (model && (!model.isExternal || (await getExternalAiConsent(ctx.pool)))) embeddingReady = true
  } catch {
    embeddingReady = false
  }
  if (!embeddingReady) {
    const fallback = await runKeyword()
    ctx.runtimeLog.info('search.hybrid_fallback', { reason: 'embedding_unavailable' })
    return { response: { ...fallback.response, tookMs: Date.now() - started }, actualMode: 'keyword' }
  }
  try {
    const [lexical, semantic] = await Promise.all([
      keywordCandidates(ctx.pool, { ...filters, q }, 60),
      semanticRawHits(ctx, { ...filters, q }, 60),
    ])
    const fused = fuseHybrid(lexical.items, semantic.items, q)
    const results = clampTotal(fused.slice(params.offset, params.offset + params.limit))
    return {
      response: { ...base, mode: 'hybrid', tookMs: Date.now() - started, results, total: fused.length },
      actualMode: 'hybrid',
    }
  } catch (error) {
    if (isAppError(error) && ['AI_PROVIDER_ERROR', 'MODEL_KEY_UNUSABLE', 'EXTERNAL_AI_CONSENT_REQUIRED', 'NO_EMBEDDING_MODEL'].includes(error.code)) {
      ctx.runtimeLog.warn('search.hybrid_fallback', { reason: error.code })
      const fallback = await runKeyword()
      return { response: { ...fallback.response, tookMs: Date.now() - started }, actualMode: 'keyword' }
    }
    throw error
  }
}

function clampTotal(results: SearchResult[]): SearchResult[] {
  return results.map((result) => ({ ...result, relevance: Math.max(0, Math.min(1, result.relevance)) }))
}

// ---------------------------------------------------------------------------
// RAG retrieval
// ---------------------------------------------------------------------------

/**
 * Retrieve chunks for a natural-language question. Uses term-based lexical
 * retrieval plus semantic similarity (when an embedding model is usable and
 * external consent is granted), fused with RRF. Returns [] when nothing
 * relevant exists, so the caller can answer "insufficient" without calling
 * the chat model.
 */
export async function retrieveForRag(
  ctx: SearchContext,
  input: { question: string; documentIds?: string[]; limit?: number },
): Promise<RagHit[]> {
  const limit = input.limit ?? 8
  const filters: SearchFilters = {
    documentIds: input.documentIds && input.documentIds.length > 0 ? input.documentIds : undefined,
  }
  const question = input.question.trim()
  const terms = extractQueryTerms(question)
  const qLower = question.toLowerCase()

  type RagRow = {
    chunk_id: string
    document_id: string
    content: string
    locator: Locator | null
    heading_path: string | null
    chunk_index: number
    title: string
    raw: number
  }

  // --- Lexical (term OR matching) ---
  let lexical: RagRow[] = []
  if (terms.length > 0) {
    const filter = createFilters(filters)
    const phrasePlaceholder = filter.add(ilikePattern(question))
    const termPlaceholders = terms.map((term) => filter.add(ilikePattern(term)))
    const rawParts: string[] = [
      `CASE WHEN c.content ILIKE ${phrasePlaceholder} THEN 2.0 ELSE 0 END`,
      `CASE WHEN d.title ILIKE ${phrasePlaceholder} THEN 1.5 ELSE 0 END`,
    ]
    for (const placeholder of termPlaceholders) {
      rawParts.push(`CASE WHEN c.content ILIKE ${placeholder} THEN 1.0 ELSE 0 END`)
      rawParts.push(`CASE WHEN d.title ILIKE ${placeholder} THEN 0.5 ELSE 0 END`)
    }
    const rawExpr = `(${rawParts.join(' + ')})`
    const matchClauses: string[] = [`c.content ILIKE ${phrasePlaceholder}`, `d.title ILIKE ${phrasePlaceholder}`]
    for (const placeholder of termPlaceholders) {
      matchClauses.push(`c.content ILIKE ${placeholder}`, `d.title ILIKE ${placeholder}`)
    }
    const where = [...filter.clauses, 'c.version_id = d.current_version_id', `(${matchClauses.join(' OR ')})`].join(' AND ')
    const limitPlaceholder = filter.add(30)
    lexical = await queryRows<RagRow>(
      ctx.pool,
      `SELECT c.id AS chunk_id, c.document_id, c.content, c.locator, c.heading_path, c.chunk_index, d.title,
              ${rawExpr} AS raw
       FROM document_chunks c JOIN documents d ON d.id = c.document_id
       WHERE ${where}
       ORDER BY raw DESC, d.updated_at DESC, c.chunk_index ASC, c.id ASC
       LIMIT ${limitPlaceholder}`,
      filter.values,
    ).then((rows) => rows.filter((row) => Number(row.raw) >= 1))
  }

  // --- Semantic ---
  let semantic: SemanticRow[] | null = null
  try {
    const model = await getActiveModel(ctx.pool, ctx.config, 'embedding')
    if (model && (!model.isExternal || (await getExternalAiConsent(ctx.pool)))) {
      const embedded = await ctx.ai.embedTexts(model, [question], 'query')
      const vector = embedded.embeddings[0]
      if (vector && vector.length > 0 && vector.every((value) => Number.isFinite(value))) {
        const dims = vector.length
        const filter = createFilters(filters)
        const vecPlaceholder = filter.add(`[${vector.join(',')}]`)
        const modelPlaceholder = filter.add(model.id)
        const dimsPlaceholder = filter.add(dims)
        const limitPlaceholder = filter.add(16)
        const where = [
          ...filter.clauses,
          'c.version_id = d.current_version_id',
          `e.model_config_id = ${modelPlaceholder}`,
          `e.dimensions = ${dimsPlaceholder}`,
        ].join(' AND ')
        semantic = await queryRows<SemanticRow>(
          ctx.pool,
          `SELECT c.id AS chunk_id, c.document_id, c.content, c.locator, c.heading_path, c.chunk_index,
                  d.title, d.original_filename, d.extension, d.mime_type, d.updated_at,
                  1 - (e.embedding <=> ${vecPlaceholder}::vector) AS similarity
           FROM embeddings e
           JOIN document_chunks c ON c.id = e.chunk_id
           JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id AND d.deleted_at IS NULL
           WHERE ${where}
           ORDER BY e.embedding <=> ${vecPlaceholder}::vector ASC, c.chunk_index ASC
           LIMIT ${limitPlaceholder}`,
          filter.values,
        ).then((rows) => rows.filter((row) => Number(row.similarity) >= 0.28))
      }
    }
  } catch (error) {
    // Embedding unavailable/failed: RAG still works with lexical retrieval when possible.
    ctx.runtimeLog.warn('rag.semantic_unavailable', { reason: isAppError(error) ? error.code : 'embedding_error' })
    semantic = null
  }

  if (lexical.length === 0 && (!semantic || semantic.length === 0)) return []

  type Entry = { row: RagRow; rrf: number; lexical: boolean; semantic: boolean; similarity: number; phraseHit: boolean }
  const entries = new Map<string, Entry>()
  lexical.forEach((row, index) => {
    entries.set(row.chunk_id, {
      row,
      rrf: 1 / (RRF_K + index + 1),
      lexical: true,
      semantic: false,
      similarity: 0,
      phraseHit: row.content.toLowerCase().includes(qLower) || row.title.toLowerCase().includes(qLower),
    })
  })
  ;(semantic ?? []).forEach((row, index) => {
    const existing = entries.get(row.chunk_id)
    const rrf = 1 / (RRF_K + index + 1)
    const similarity = Math.max(0, Math.min(1, Number(row.similarity) || 0))
    if (existing) {
      existing.rrf += rrf
      existing.semantic = true
      existing.similarity = similarity
    } else {
      entries.set(row.chunk_id, {
        row: { ...row, raw: similarity },
        rrf,
        lexical: false,
        semantic: true,
        similarity,
        phraseHit: row.content.toLowerCase().includes(qLower) || row.title.toLowerCase().includes(qLower),
      })
    }
  })
  const reranked = [...entries.values()].map((entry) => {
    const score = entry.rrf * 1000 + (entry.phraseHit ? 0.8 : 0) + entry.similarity * 0.3 + (entry.lexical ? 0.1 : 0)
    return { entry, score }
  })
  reranked.sort((a, b) => b.score - a.score || a.entry.row.chunk_id.localeCompare(b.entry.row.chunk_id))
  const maxScore = reranked[0]?.score ?? 1
  return reranked.slice(0, limit).map(({ entry, score }) => {
    const matchedBy: RagHit['matchedBy'] = entry.lexical && entry.semantic ? 'hybrid' : entry.lexical ? 'keyword' : 'semantic'
    return {
      chunkId: entry.row.chunk_id,
      documentId: entry.row.document_id,
      documentTitle: entry.row.title,
      content: entry.row.content,
      locator: entry.row.locator ?? null,
      headingPath: entry.row.heading_path,
      score: Math.round((score / maxScore) * 10000) / 10000,
      matchedBy,
    }
  })
}

