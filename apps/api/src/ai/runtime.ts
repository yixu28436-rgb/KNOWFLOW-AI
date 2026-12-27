/**
 * Concrete AI runtime: adapts @knowflow/document-parser, @knowflow/rag and
 * @knowflow/ai-core to the API's AiRuntime boundary.
 *
 * The rag/ai-core imports are dynamic + cached so the API can boot and serve
 * non-AI features even while those workspace packages are being built; once
 * they exist, the same code uses them. Errors are translated into sanitized
 * Chinese messages (never API keys/prompts).
 */
import { parseDocument as parserParse } from '@knowflow/document-parser'
import { LOCAL_EMBEDDING_MODEL as SHARED_LOCAL_EMBEDDING } from '@knowflow/shared'
import { AppError, safeErrorMessage } from '../errors.ts'
import { AiCallError } from './errors.ts'
import type {
  ActiveModel,
  AiRuntime,
  EmbedResult,
  ExtractionInput,
  ExtractionResult,
  ModelTestOutput,
  ParseOptions,
  ParsedChunk,
  ParsedDocument,
  RagAnswerInput,
  RagAnswerOutput,
  RagCitationOutput,
} from './types.ts'

/** Error raised when the document parser rejects a file (non-retryable). */
export class DocumentParseFailure extends Error {
  readonly code: string
  readonly retryable = false

  constructor(code: string, message: string) {
    super(message)
    this.name = 'DocumentParseFailure'
    this.code = code
  }
}

type ProviderConfig = {
  provider: ActiveModel['provider']
  baseUrl: string | null
  model: string
  apiKey: string | null
  isExternal: boolean
  params: Record<string, unknown>
}

type ChatProviderLike = { kind?: string; provider?: string; model?: string }
type EmbeddingProviderLike = { kind?: string; provider?: string; model?: string }

type AiCoreModule = {
  LOCAL_EMBEDDING_MODEL?: { id?: string }
  createChatProvider: (config: ProviderConfig) => ChatProviderLike
  createEmbeddingProvider: (config: ProviderConfig) => EmbeddingProviderLike
  testModel: (provider: ChatProviderLike | EmbeddingProviderLike) => Promise<{ ok: boolean; message: string; latencyMs: number }>
  extractKnowledge: (input: Record<string, unknown>) => Promise<ExtractionResult>
  generateRagAnswer: (input: Record<string, unknown>) => Promise<{
    answer: {
      facts?: { text: string; sources?: string[]; quote?: string }[]
      inferences?: { text: string; sources?: string[]; quote?: string }[]
      insufficient?: boolean
      note?: string
    }
    citations?: {
      marker: string
      chunkId: string
      documentId: string
      documentTitle?: string
      quote: string
      locator?: unknown
      quoteDerived?: boolean
    }[]
    markdown?: string
    model?: string
    usage?: Record<string, unknown> | null
    attempts?: number
  }>
}

type RagModule = {
  chunkDocument: (doc: unknown, options?: Record<string, unknown>) => ParsedChunk[]
}

const AI_CORE_SPECIFIER = '@knowflow/ai-core'
const RAG_SPECIFIER = '@knowflow/rag'

let aiCorePromise: Promise<AiCoreModule> | null = null
let ragPromise: Promise<RagModule> | null = null

async function loadAiCore(): Promise<AiCoreModule> {
  if (!aiCorePromise) {
    aiCorePromise = import(AI_CORE_SPECIFIER)
      .then((mod) => mod as unknown as AiCoreModule)
      .catch(() => {
        aiCorePromise = null
        throw AiCallError.provider('AI 模块尚未就绪或加载失败，请稍后重试', false)
      })
  }
  return aiCorePromise
}

async function loadRag(): Promise<RagModule> {
  if (!ragPromise) {
    ragPromise = import(RAG_SPECIFIER)
      .then((mod) => mod as unknown as RagModule)
      .catch(() => {
        ragPromise = null
        throw AiCallError.provider('文本分块模块尚未就绪，请稍后重试', false)
      })
  }
  return ragPromise
}

const REASON_MESSAGES: Record<string, string> = {
  timeout: '请求超时',
  network: '网络连接失败',
  http: '服务返回错误',
  auth: '认证失败，请检查 API Key',
  rate_limit: '请求频率受限，请稍后重试',
  config: '模型配置有误',
  unsupported: '该服务不支持此能力',
  invalid_response: '服务返回格式异常',
}

/** Translate ai-core errors into sanitized, user-readable AI errors. */
export function translateAiError(error: unknown, fallback = 'AI 服务调用失败'): AiCallError | AppError {
  if (error instanceof AppError) return error
  if (error instanceof DocumentParseFailure) return new AiCallError('AI_PROVIDER_ERROR', error.message, false)
  const record = typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {}
  const code = typeof record.code === 'string' ? record.code : ''
  const reason = typeof record.reason === 'string' ? record.reason : ''
  if (code === 'AI_RESPONSE_INVALID') {
    return new AiCallError('AI_RESPONSE_INVALID', typeof record.message === 'string' && record.message ? record.message : 'AI 返回内容未通过校验', false)
  }
  if (code === 'AI_PROVIDER_ERROR' || reason) {
    const retryable = record.retryable !== false
    const label = REASON_MESSAGES[reason] ?? (typeof record.message === 'string' && record.message ? safeErrorMessage(error, 200) : fallback)
    return new AiCallError('AI_PROVIDER_ERROR', `${fallback}（${label}）`, retryable)
  }
  // Unknown errors: assume transient unless clearly a configuration problem.
  const message = safeErrorMessage(error, 200)
  return new AiCallError('AI_PROVIDER_ERROR', message ? `${fallback}：${message}` : fallback, true)
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export class DefaultAiRuntime implements AiRuntime {
  readonly localEmbeddingModelId: string
  private readonly modelsDir: string
  private readonly ocrCacheDir: string

  constructor(options: { modelsDir: string; ocrCacheDir: string }) {
    this.modelsDir = options.modelsDir
    this.ocrCacheDir = options.ocrCacheDir
    this.localEmbeddingModelId = SHARED_LOCAL_EMBEDDING.model
  }

  private providerConfig(model: ActiveModel): ProviderConfig {
    const params: Record<string, unknown> = { ...model.params }
    if (model.provider === 'local') params.cacheDir = this.modelsDir
    return {
      provider: model.provider,
      baseUrl: model.baseUrl,
      model: model.model,
      apiKey: model.apiKey,
      isExternal: model.isExternal,
      params,
    }
  }

  async parseDocument(buffer: Buffer, options: ParseOptions): Promise<ParsedDocument> {
    try {
      const parsed = await parserParse(buffer, {
        extension: options.extension,
        mimeType: options.mimeType,
        filename: options.filename,
        ocr: {
          enabled: true,
          cacheDir: options.ocrCacheDir,
          languages: ['chi_sim', 'eng'],
        },
      })
      return parsed as unknown as ParsedDocument
    } catch (error) {
      const record = typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : {}
      const isParseError = record.name === 'DocumentParseError' || typeof record.code === 'string'
      if (isParseError) {
        const code = typeof record.code === 'string' ? record.code : 'PARSE_FAILED'
        const message = typeof record.message === 'string' && record.message ? record.message : '文档解析失败'
        throw new DocumentParseFailure(code, message)
      }
      throw new DocumentParseFailure('PARSE_FAILED', `文档解析失败：${safeErrorMessage(error, 160)}`)
    }
  }

  async chunkDocument(parsed: ParsedDocument): Promise<ParsedChunk[]> {
    try {
      const rag = await loadRag()
      const chunks = rag.chunkDocument(parsed)
      return (Array.isArray(chunks) ? chunks : []).map((chunk) => ({
        chunkIndex: Number(chunk.chunkIndex) || 0,
        content: String(chunk.content ?? ''),
        locator: (chunk.locator ?? {}) as ParsedChunk['locator'],
        headingPath: chunk.headingPath ?? null,
        charStart: Number(chunk.charStart) || 0,
        charEnd: Number(chunk.charEnd) || 0,
        tokenCount: Number(chunk.tokenCount) || 0,
        contentHash: String(chunk.contentHash ?? ''),
      }))
    } catch (error) {
      throw translateAiError(error, '文本分块失败')
    }
  }

  async embedTexts(model: ActiveModel, texts: string[], purpose: 'query' | 'document'): Promise<EmbedResult> {
    try {
      const aiCore = await loadAiCore()
      const provider = aiCore.createEmbeddingProvider(this.providerConfig(model))
      const result = await (
        provider as unknown as {
          embed: (input: { input: string[]; purpose?: 'query' | 'document' }) => Promise<{
            embeddings: number[][]
            model?: string
            dimensions?: number
            usage?: Record<string, unknown> | null
          }>
        }
      ).embed({ input: texts, purpose })
      const embeddings = Array.isArray(result.embeddings) ? result.embeddings : []
      const dimensions = embeddings[0]?.length ?? result.dimensions ?? 0
      if (embeddings.length !== texts.length || dimensions <= 0) {
        throw AiCallError.provider('Embedding 服务返回的向量数量或维度不正确')
      }
      return {
        embeddings,
        dimensions,
        model: result.model ?? model.model,
        usage: result.usage ?? null,
      }
    } catch (error) {
      throw translateAiError(error, 'Embedding 服务调用失败')
    }
  }

  async extractKnowledge(model: ActiveModel, input: ExtractionInput): Promise<ExtractionResult> {
    try {
      const aiCore = await loadAiCore()
      const provider = aiCore.createChatProvider(this.providerConfig(model))
      const result = await aiCore.extractKnowledge({
        provider,
        title: input.title,
        chunks: input.chunks.map((chunk) => ({
          chunkId: chunk.chunkId,
          content: chunk.content,
          locator: chunk.locator,
          headingPath: chunk.headingPath,
        })),
        collections: input.collections,
        existingTags: input.existingTags,
        maxCharsPerBatch: input.maxCharsPerBatch,
        signal: input.signal,
      })
      if (!result || typeof result !== 'object') throw AiCallError.invalid('知识抽取返回为空')
      return {
        summary: typeof result.summary === 'string' ? result.summary : '',
        keyPoints: Array.isArray(result.keyPoints) ? result.keyPoints : [],
        keywords: Array.isArray(result.keywords) ? result.keywords : [],
        terms: Array.isArray(result.terms) ? result.terms : [],
        keyData: Array.isArray(result.keyData) ? result.keyData : [],
        categories: Array.isArray(result.categories) ? result.categories : [],
        tags: Array.isArray(result.tags) ? result.tags : [],
        cards: Array.isArray(result.cards) ? result.cards : [],
        entities: Array.isArray(result.entities) ? result.entities : [],
        relations: Array.isArray(result.relations) ? result.relations : [],
        language: result.language ?? null,
        model: result.model ?? model.model,
        usage: result.usage ?? null,
        warnings: Array.isArray(result.warnings) ? result.warnings : [],
        batches: Number(result.batches) || 1,
      } as ExtractionResult
    } catch (error) {
      throw translateAiError(error, 'AI 知识抽取失败')
    }
  }

  async generateAnswer(model: ActiveModel, input: RagAnswerInput): Promise<RagAnswerOutput> {
    try {
      const aiCore = await loadAiCore()
      const provider = aiCore.createChatProvider(this.providerConfig(model))
      const raw = await aiCore.generateRagAnswer({
        provider,
        question: input.question,
        sources: input.sources.map((source) => ({
          chunkId: source.chunkId,
          documentId: source.documentId,
          documentTitle: source.documentTitle,
          content: source.content,
          locator: source.locator,
          headingPath: source.headingPath ?? null,
        })),
        mode: input.mode,
        history: input.history,
        requireQuote: true,
        retryInvalid: true,
        signal: input.signal,
      })
      // --- Defense in depth: re-verify everything against our own source map ---
      const sourceByMarker = new Map(input.sources.map((source) => [source.marker, source]))
      const rawAnswer = raw.answer ?? {}
      const mapItems = (
        items: { text: string; sources?: string[]; quote?: string }[] | undefined,
        label: string,
      ): { text: string; sources: string[]; quote?: string }[] => {
        if (!Array.isArray(items)) return []
        return items.map((item) => {
          const text = typeof item.text === 'string' ? item.text.trim() : ''
          const sources = Array.isArray(item.sources) ? item.sources.filter((marker): marker is string => typeof marker === 'string') : []
          for (const marker of sources) {
            if (!sourceByMarker.has(marker)) throw AiCallError.invalid(`回答引用了不存在的来源（${label}）`)
          }
          if (!text || sources.length === 0) throw AiCallError.invalid(`回答条目缺少文本或来源（${label}）`)
          const out: { text: string; sources: string[]; quote?: string } = { text, sources: [...new Set(sources)] }
          if (typeof item.quote === 'string' && item.quote.trim()) out.quote = normalizeWhitespace(item.quote)
          return out
        })
      }
      const facts = mapItems(rawAnswer.facts, 'facts')
      const inferences = mapItems(rawAnswer.inferences, 'inferences')
      const insufficient = rawAnswer.insufficient === true
      if (!insufficient && facts.length === 0 && inferences.length === 0) {
        throw AiCallError.invalid('回答既非证据不足也没有任何已引用内容')
      }
      // Citations: only those backed by our source map with a verifiable quote.
      const citations: RagCitationOutput[] = []
      const seenCitation = new Set<string>()
      for (const citation of raw.citations ?? []) {
        const source = sourceByMarker.get(citation.marker)
        if (!source) throw AiCallError.invalid('引用来源不在本次提供的资料中')
        if (citation.chunkId !== source.chunkId || citation.documentId !== source.documentId) {
          throw AiCallError.invalid('引用与来源映射不一致')
        }
        const chunkNorm = normalizeWhitespace(source.content)
        let quote = normalizeWhitespace(typeof citation.quote === 'string' ? citation.quote : '')
        if (!quote) {
          quote = chunkNorm.slice(0, 240)
        }
        if (!quote || !chunkNorm.includes(quote)) throw AiCallError.invalid('引用引文未在原文片段中找到')
        const dedupeKey = `${citation.marker}|${source.chunkId}|${quote}`
        if (seenCitation.has(dedupeKey)) continue
        seenCitation.add(dedupeKey)
        citations.push({
          marker: citation.marker,
          chunkId: source.chunkId,
          documentId: source.documentId,
          documentTitle: source.documentTitle,
          quote,
          locator: source.locator ?? null,
        })
      }
      const markdown = typeof raw.markdown === 'string' ? raw.markdown : ''
      return {
        answer: {
          facts,
          inferences,
          insufficient,
          ...(typeof rawAnswer.note === 'string' && rawAnswer.note.trim() ? { note: rawAnswer.note.trim() } : {}),
        },
        citations,
        markdown,
        model: raw.model ?? model.model,
        usage: raw.usage ?? null,
      }
    } catch (error) {
      throw translateAiError(error, 'AI 问答失败')
    }
  }

  async testModel(model: ActiveModel): Promise<ModelTestOutput> {
    try {
      const aiCore = await loadAiCore()
      const config = this.providerConfig(model)
      const provider = model.role === 'embedding' ? aiCore.createEmbeddingProvider(config) : aiCore.createChatProvider(config)
      const result = await aiCore.testModel(provider)
      return {
        ok: result.ok === true,
        message: typeof result.message === 'string' ? result.message : result.ok ? '连接成功' : '连接失败',
        latencyMs: Number(result.latencyMs) || 0,
      }
    } catch (error) {
      const translated = translateAiError(error, '模型测试失败')
      return { ok: false, message: translated.message, latencyMs: 0 }
    }
  }
}

export function createAiRuntime(options: { modelsDir: string; ocrCacheDir: string }): AiRuntime {
  return new DefaultAiRuntime(options)
}
