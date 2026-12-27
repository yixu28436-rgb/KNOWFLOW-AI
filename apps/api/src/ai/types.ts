/**
 * Boundary types between the API and the AI packages (@knowflow/document-parser,
 * @knowflow/rag, @knowflow/ai-core). The concrete runtime lives in
 * `ai/runtime.ts`; route/service code depends only on this interface so the
 * rest of the backend stays testable.
 */
import type { Locator, ModelProvider, ModelRole } from '@knowflow/shared'

/** A model config with its decrypted API key (never logged or returned by the API). */
export type ActiveModel = {
  id: string
  role: ModelRole
  provider: ModelProvider
  label: string
  baseUrl: string | null
  model: string
  isExternal: boolean
  isBuiltin: boolean
  params: Record<string, unknown>
  apiKey: string | null
}

export type ParsedBlock = {
  index: number
  type: string
  text: string
  locator: Locator
  heading?: string
  headingLevel?: number
}

export type ParsedDocument = {
  format: string
  mimeType: string
  parser: string
  status: 'complete' | 'partial'
  title?: string
  language: string | null
  blocks: ParsedBlock[]
  text: string
  pageCount: number | null
  slideCount: number | null
  sheetNames: string[]
  warnings: string[]
  metadata: Record<string, unknown>
  stats: { blockCount: number; charCount: number }
}

export type ParsedChunk = {
  chunkIndex: number
  content: string
  locator: Locator
  headingPath: string | null
  charStart: number
  charEnd: number
  tokenCount: number
  contentHash: string
}

export type ParseOptions = {
  extension: string
  mimeType: string
  filename: string
  ocrCacheDir: string
}

export type ExtractionChunkInput = {
  chunkId: string
  content: string
  locator?: Locator
  headingPath?: string | null
}

export type ExtractionCollectionInput = {
  id: string
  name: string
  path?: string
}

export type ExtractionInput = {
  title?: string
  chunks: ExtractionChunkInput[]
  collections: ExtractionCollectionInput[]
  existingTags?: string[]
  maxCharsPerBatch?: number
  signal?: AbortSignal
}

export type ExtractionResult = {
  summary: string
  keyPoints: { text: string; sourceChunkIds: string[] }[]
  keywords: string[]
  terms: { term: string; explanation: string; sourceChunkIds: string[] }[]
  keyData: { label: string; value: string; evidence?: string; sourceChunkIds: string[] }[]
  categories: { collectionId: string; name: string; confidence: number; reason?: string }[]
  tags: string[]
  cards: {
    front: string
    back: string
    questionType: string
    sourceChunkIds: string[]
    sourceQuote?: string
  }[]
  entities: {
    name: string
    entityType: string
    description?: string
    aliases?: string[]
    sourceChunkIds: string[]
  }[]
  relations: {
    source: string
    target: string
    relationType: string
    evidence?: string
    sourceChunkIds: string[]
    confidence?: number
  }[]
  language: string | null
  model: string
  usage: Record<string, unknown> | null
  warnings: string[]
  batches: number
}

export type RagSourceInput = {
  marker: string
  chunkId: string
  documentId: string
  documentTitle: string
  content: string
  locator: Locator | null
  headingPath?: string | null
}

export type RagAnswerInput = {
  question: string
  sources: RagSourceInput[]
  mode: 'qa' | 'compare'
  history?: { role: 'user' | 'assistant'; content: string }[]
  signal?: AbortSignal
}

export type RagFactOutput = { text: string; sources: string[]; quote?: string }

export type RagAnswerStructured = {
  facts: RagFactOutput[]
  inferences: RagFactOutput[]
  insufficient: boolean
  note?: string
}

export type RagCitationOutput = {
  marker: string
  chunkId: string
  documentId: string
  documentTitle: string
  quote: string
  locator: Locator | null
}

export type RagAnswerOutput = {
  answer: RagAnswerStructured
  citations: RagCitationOutput[]
  markdown: string
  model: string
  usage: Record<string, unknown> | null
}

export type ModelTestOutput = { ok: boolean; message: string; latencyMs: number }

export type EmbedResult = {
  embeddings: number[][]
  dimensions: number
  model: string
  usage: Record<string, unknown> | null
}

/** Provider-agnostic AI runtime used by the API, worker and RAG routes. */
export interface AiRuntime {
  readonly localEmbeddingModelId: string
  parseDocument(buffer: Buffer, options: ParseOptions): Promise<ParsedDocument>
  chunkDocument(parsed: ParsedDocument): Promise<ParsedChunk[]>
  embedTexts(model: ActiveModel, texts: string[], purpose: 'query' | 'document'): Promise<EmbedResult>
  extractKnowledge(model: ActiveModel, input: ExtractionInput): Promise<ExtractionResult>
  generateAnswer(model: ActiveModel, input: RagAnswerInput): Promise<RagAnswerOutput>
  testModel(model: ActiveModel): Promise<ModelTestOutput>
}
