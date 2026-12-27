/**
 * API response types shared by the backend and the web client.
 * These mirror docs/api-contract.md; additive optional fields are marked.
 */
import type {
  AiStatus,
  JobStatus,
  JobType,
  ModelProvider,
  ModelRole,
  ProcessingStatus,
  SearchMode,
} from './constants.ts'
import type { ErrorCode } from './errors.ts'

export type Origin = 'user' | 'ai'

export type Locator = {
  page?: number
  slide?: number
  sheet?: string
  rowStart?: number
  rowEnd?: number
  lineStart?: number
  lineEnd?: number
  paragraph?: number
  heading?: string
}

export type TaxonomyRef = {
  id: string
  name: string
  origin: Origin
  confirmed: boolean
}

export type User = {
  id: string
  username: string
  role: 'owner'
  createdAt: string
}

export type AuthStatus = {
  setupRequired: boolean
  setupAllowed: boolean
  setupTokenRequired: boolean
  authenticated: boolean
  user: User | null
  csrfToken: string
  version: string
}

export type ApiError = {
  error: {
    code: ErrorCode
    message: string
    details?: unknown
  }
}

export type Paginated<T> = {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export type PaginationQuery = {
  page?: number
  pageSize?: number
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export type DocumentSummary = {
  id: string
  title: string
  originalFilename: string
  extension: string
  mimeType: string
  sizeBytes: number
  folderId: string | null
  folderName: string | null
  source: string
  importedAt: string
  updatedAt: string
  processingStatus: ProcessingStatus
  aiStatus: AiStatus
  processingError?: string | null
  summary?: string | null
  pageCount?: number | null
  chunkCount: number
  collections: TaxonomyRef[]
  tags: TaxonomyRef[]
  /** Additive: set for trashed documents. */
  deletedAt?: string | null
}

export type DocumentTerm = { term: string; explanation?: string }
export type DocumentKeyData = { label: string; value: string; evidence?: string }

export type DocumentVersion = {
  id: string
  versionNo: number
  originalFilename: string
  sizeBytes: number
  sha256: string
  createdAt: string
  isCurrent: boolean
}

export type RelatedDocument = {
  documentId: string
  title: string
  score: number
  reason: string
}

export type DocumentDetail = DocumentSummary & {
  sha256: string
  language?: string | null
  keyPoints: string[]
  keywords: string[]
  terms: DocumentTerm[]
  keyData: DocumentKeyData[]
  analysisModel?: string | null
  analyzedAt?: string | null
  versions: DocumentVersion[]
  related: RelatedDocument[]
}

export type UploadResponse = {
  uploaded: DocumentSummary[]
  duplicates: { filename: string; sha256: string; existingId: string; existingTitle: string }[]
  failed: { filename: string; message: string }[]
  jobIds: string[]
}

export type DocumentPreviewChunk = {
  id: string
  content: string
  heading?: string | null
  locator: Locator
}

export type DocumentPreview = {
  mode: 'pdf' | 'image' | 'structured'
  mimeType: string
  pageCount?: number | null
  chunks: DocumentPreviewChunk[]
}

export type JobSummary = {
  id: string
  documentId: string | null
  documentTitle?: string | null
  type: JobType
  status: JobStatus
  progress: number
  attempts: number
  error: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
}

// ---------------------------------------------------------------------------
// Folders and taxonomy
// ---------------------------------------------------------------------------

export type Folder = {
  id: string
  name: string
  parentId: string | null
  documentCount: number
  createdAt: string
  updatedAt: string
}

export type Collection = {
  id: string
  name: string
  parentId: string | null
  description: string
  isSystem: boolean
  sortOrder: number
  documentCount: number
  createdAt: string
  updatedAt: string
}

export type Tag = {
  id: string
  name: string
  documentCount: number
  createdAt: string
}

export type TagListResponse = { items: Tag[] }

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export type SearchResult = {
  documentId: string
  chunkId: string | null
  title: string
  originalFilename: string
  extension: string
  mimeType: string
  snippet: string
  relevance: number
  locator: Locator | null
  matchedBy: 'title' | 'keyword' | 'semantic' | 'hybrid'
  updatedAt: string
}

export type SearchResponse = {
  query: string
  mode: SearchMode
  tookMs: number
  results: SearchResult[]
  total: number
}

export type SearchHistoryItem = {
  id: string
  query: string
  mode: string
  createdAt: string
}

// ---------------------------------------------------------------------------
// Models and settings
// ---------------------------------------------------------------------------

export type ModelConfig = {
  id: string
  role: ModelRole
  provider: ModelProvider
  label: string
  baseUrl: string | null
  model: string
  isExternal: boolean
  hasApiKey: boolean
  isDefault: boolean
  enabled: boolean
  params: Record<string, unknown>
  createdAt: string
  updatedAt: string
  isBuiltin?: boolean
  /** Additive: ciphertext exists but cannot be decrypted with the current master key. */
  keyUnusable?: boolean
}

export type ModelTestResult = { ok: boolean; message: string; latencyMs: number }

export type SettingsResponse = {
  externalAiConsent: boolean
  externalAiConsentAt: string | null
  maxUploadMb: number
  maxBatchFiles: number
  storageDriver: string
  dataDir?: string
}

// ---------------------------------------------------------------------------
// Conversations / RAG
// ---------------------------------------------------------------------------

export type Citation = {
  id: string
  marker: string
  documentId: string
  documentTitle: string
  chunkId: string
  quote: string
  locator: Locator | null
}

export type RagFact = { text: string; sources: string[]; quote?: string }

export type MessageMetadata = {
  facts?: RagFact[]
  inferences?: RagFact[]
  insufficient?: boolean
  note?: string
  provider?: string | null
  model?: string | null
  usage?: Record<string, unknown> | null
  mode?: 'qa' | 'compare'
  citations?: number
} & Record<string, unknown>

export type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
  metadata: MessageMetadata | null
  citations: Citation[]
  createdAt: string
}

export type Conversation = {
  id: string
  title: string
  mode: 'qa' | 'compare'
  createdAt: string
  updatedAt: string
  messageCount?: number
}

export type ConversationDetail = Conversation & { messages: Message[] }

export type SendMessageResponse = {
  userMessage: Message
  assistantMessage: Message
}

// ---------------------------------------------------------------------------
// Knowledge graph
// ---------------------------------------------------------------------------

export type Entity = {
  id: string
  name: string
  entityType: string
  description: string | null
  aliases: string[]
  origin: Origin
  confirmed: boolean
  mentionCount?: number
  createdAt: string
  updatedAt: string
}

export type Relation = {
  id: string
  sourceEntityId: string
  targetEntityId: string
  relationType: string
  sourceEntityName?: string
  targetEntityName?: string
  evidenceChunkId: string | null
  evidenceDocumentId?: string | null
  /** Additive: chunk excerpt backing the relation. */
  evidence?: string | null
  /** Additive alias of evidenceChunkId (frontend convenience). */
  chunkId?: string | null
  origin: Origin
  confirmed: boolean
  confidence?: number | null
  createdAt: string
  updatedAt: string
}

export type GraphNode = {
  id: string
  type: 'document' | 'entity' | 'collection' | 'tag'
  label: string
  subtitle?: string
  documentId?: string
  entityId?: string
  collectionId?: string
  tagId?: string
}

export type GraphEdge = {
  id: string
  source: string
  target: string
  type:
    | 'entity_relation'
    | 'mentions'
    | 'document_collection'
    | 'document_tag'
    | 'related_document'
    | 'collection_parent'
  label?: string
  origin?: Origin
  confirmed?: boolean
  score?: number
}

export type GraphResponse = {
  nodes: GraphNode[]
  edges: GraphEdge[]
  truncated: boolean
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

export type ReviewPlan = {
  id: string
  name: string
  collectionIds: string[]
  dailyLimit: number
  createdAt: string
  updatedAt: string
}

export type Card = {
  id: string
  documentId: string
  documentTitle: string
  chunkId: string | null
  front: string
  back: string
  questionType: string
  origin: Origin
  sourceQuote: string | null
  dueAt: string | null
  intervalDays: number
  repetitions: number
  lapses: number
  easeFactor: number
  lastReviewedAt: string | null
  createdAt: string
  updatedAt: string
}

export type ReviewRating = 1 | 2 | 3 | 4

export type ReviewResult = {
  card: Card
  nextDueAt: string
  intervalDays: number
}

export type DueQueueResponse = {
  items: Card[]
  plan?: ReviewPlan
  totals: { due: number; new: number }
}

export type ReviewStats = {
  totalCards: number
  dueToday: number
  newCards: number
  learning: number
  mastered: number
  reviewedToday: number
  reviewedThisWeek: number
  streakDays: number
  dueByDay: { date: string; count: number }[]
}

export type WeeklySummary = {
  weekStart: string
  weekEnd: string
  newDocuments: number
  cardsReviewed: number
  cardsCreated: number
  dueRemaining: number
  byCollection: { id: string; name: string; reviewed: number }[]
  summaryText: string
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

export type StatsOverview = {
  documents: {
    total: number
    ready: number
    processing: number
    failed: number
    pendingOrganize: number
    trash: number
  }
  collections: { id: string; name: string; count: number }[]
  recentDocuments: DocumentSummary[]
  recentlyUpdated: { id: string; title: string; updatedAt: string }[]
  recentSearches: SearchHistoryItem[]
  cards: { total: number; dueToday: number; reviewedToday: number }
  tasks: { queued: number; running: number; failed: number }
  ai: {
    chatConfigured: boolean
    embeddingConfigured: boolean
    embeddingModel: string | null
    externalAiConsent: boolean
  }
  storage: { driver: string; usedBytes: number }
}

export type StatsKnowledge = {
  byType: { type: string; count: number }[]
  byCollection: { id: string; name: string; count: number; parentId?: string | null }[]
  importsByMonth: { month: string; count: number }[]
  cards: { total: number; due: number; reviewedThisWeek: number }
  topTags: { id: string; name: string; count: number }[]
  totalSizeBytes: number
}

// ---------------------------------------------------------------------------
// Backups / system
// ---------------------------------------------------------------------------

export type BackupRecord = {
  id: string
  kind: 'manual' | 'auto'
  status: 'running' | 'completed' | 'failed'
  filename: string | null
  sizeBytes: number | null
  sha256: string | null
  note: string | null
  error: string | null
  createdAt: string
  completedAt: string | null
}

export type BackupConfig = {
  enabled: boolean
  intervalHours: number
  retentionCount: number
  lastAutoBackupAt: string | null
}

export type RestoreResponse = {
  ok: true
  restoredFrom: { backupId: string; filename: string; createdAt: string }
  preRestoreBackupId: string
}

export type AuditLogItem = {
  id: string
  action: string
  entityType: string | null
  entityId: string | null
  metadata: Record<string, unknown>
  createdAt: string
}

export type RuntimeLogItem = {
  id: string
  level: 'info' | 'warn' | 'error'
  message: string
  createdAt: string
}

export type HealthResponse = {
  status: 'ok' | 'degraded'
  database: 'ok' | 'error'
  version: string
  time: string
}

export type SystemHealth = {
  status: 'ok' | 'degraded'
  version: string
  uptimeSec: number
  database: { ok: boolean; latencyMs: number }
  storage: { ok: boolean; driver: string; writable: boolean }
  queue: { queued: number; running: number; failed: number }
  ai: { chatConfigured: boolean; embeddingConfigured: boolean; externalAiConsent: boolean }
  memory: { rssBytes: number; heapUsedBytes: number }
}

export type ErrorCodeName = ErrorCode
