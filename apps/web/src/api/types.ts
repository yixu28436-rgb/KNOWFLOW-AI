/**
 * TypeScript mirror of docs/api-contract.md (v1).
 * Field names are camelCase and match the API exactly. A handful of additive
 * optional fields (confirmed with the backend) are marked as such.
 */

export type Origin = 'user' | 'ai';

export interface User {
  id: string;
  username: string;
  role: string;
  createdAt: string;
}

export interface AuthStatus {
  setupRequired: boolean;
  setupAllowed: boolean;
  setupTokenRequired: boolean;
  authenticated: boolean;
  user: User | null;
  csrfToken: string;
  version: string;
}

export interface AuthPayload {
  user: User;
  csrfToken: string;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/* ------------------------------------------------------------------ */
/* Documents                                                           */
/* ------------------------------------------------------------------ */

export type ProcessingStatus = 'queued' | 'processing' | 'ready' | 'partial' | 'failed';
export type AiStatus = 'not_configured' | 'pending' | 'processing' | 'ready' | 'failed' | 'skipped';

export interface TaxonomyRef {
  id: string;
  name: string;
  origin: Origin;
  confirmed: boolean;
}

export interface DocumentSummary {
  id: string;
  title: string;
  originalFilename: string;
  extension: string;
  mimeType: string;
  sizeBytes: number;
  folderId: string | null;
  folderName: string | null;
  source: string;
  importedAt: string;
  updatedAt: string;
  processingStatus: ProcessingStatus;
  aiStatus: AiStatus;
  processingError?: string | null;
  summary?: string | null;
  pageCount?: number | null;
  chunkCount: number;
  collections: TaxonomyRef[];
  tags: TaxonomyRef[];
  /** Additive: present on trash=1 listing. */
  deletedAt?: string | null;
}

export interface DocumentVersion {
  id: string;
  versionNo: number;
  originalFilename: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  isCurrent: boolean;
}

export interface KeyDataItem {
  label: string;
  value: string;
  evidence?: string;
}

export interface TermItem {
  term: string;
  explanation?: string;
}

export interface RelatedDocument {
  documentId: string;
  title: string;
  score: number;
  reason: string;
}

export interface DocumentDetail extends DocumentSummary {
  sha256: string;
  language?: string | null;
  keyPoints: string[];
  keywords: string[];
  terms: TermItem[];
  keyData: KeyDataItem[];
  analysisModel?: string | null;
  analyzedAt?: string | null;
  versions: DocumentVersion[];
  related: RelatedDocument[];
}

export interface Locator {
  page?: number;
  slide?: number;
  sheet?: string;
  rowStart?: number;
  rowEnd?: number;
  lineStart?: number;
  lineEnd?: number;
  paragraph?: number;
  heading?: string;
}

export interface PreviewChunk {
  id: string;
  content: string;
  heading: string | null;
  locator: Locator;
}

export interface PreviewResponse {
  mode: 'pdf' | 'image' | 'structured';
  mimeType: string;
  pageCount?: number | null;
  chunks: PreviewChunk[];
}

export interface UploadDuplicate {
  filename: string;
  sha256: string;
  existingId: string;
  existingTitle: string;
}

export interface UploadFailure {
  filename: string;
  message: string;
}

export interface UploadResponse {
  uploaded: DocumentSummary[];
  duplicates: UploadDuplicate[];
  failed: UploadFailure[];
  jobIds: string[];
}

export interface DocumentListParams {
  q?: string;
  folderId?: string;
  collectionId?: string;
  tagId?: string;
  type?: string;
  trash?: 0 | 1;
  status?: string;
  sort?: 'recent' | 'title' | 'size';
  page?: number;
  pageSize?: number;
}

/* ------------------------------------------------------------------ */
/* Folders / taxonomy                                                  */
/* ------------------------------------------------------------------ */

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  documentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Collection {
  id: string;
  name: string;
  parentId: string | null;
  description: string | null;
  isSystem: boolean;
  sortOrder: number;
  documentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Tag {
  id: string;
  name: string;
  documentCount: number;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export type SearchMode = 'keyword' | 'semantic' | 'hybrid';
export type MatchedBy = 'title' | 'keyword' | 'semantic' | 'hybrid';

export interface SearchResult {
  documentId: string;
  chunkId: string | null;
  title: string;
  originalFilename: string;
  extension: string;
  mimeType: string;
  snippet: string;
  relevance: number;
  locator: Locator | null;
  matchedBy: MatchedBy;
  updatedAt: string;
}

export interface SearchResponse {
  query: string;
  mode: string;
  tookMs: number;
  results: SearchResult[];
  total: number;
}

export interface SearchHistoryItem {
  id: string;
  query: string;
  mode: string;
  createdAt: string;
}

export interface SearchParams {
  q: string;
  mode?: SearchMode;
  type?: string;
  collectionId?: string;
  tagId?: string;
  folderId?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

/* ------------------------------------------------------------------ */
/* Models / settings                                                   */
/* ------------------------------------------------------------------ */

export type ModelRole = 'chat' | 'embedding';
export type ModelProvider = 'deepseek' | 'openai-compatible' | 'ollama' | 'local';

export interface ModelConfig {
  id: string;
  role: ModelRole;
  provider: ModelProvider;
  label: string;
  baseUrl: string | null;
  model: string;
  isExternal: boolean;
  hasApiKey: boolean;
  isDefault: boolean;
  enabled: boolean;
  params: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  isBuiltin?: boolean;
}

export interface ModelTestResult {
  ok: boolean;
  message: string;
  latencyMs: number;
}

export interface ModelCreateInput {
  role: ModelRole;
  provider: ModelProvider;
  label: string;
  baseUrl?: string | null;
  model: string;
  apiKey?: string;
  isExternal?: boolean;
  params?: Record<string, unknown>;
  isDefault?: boolean;
  enabled?: boolean;
}

export interface ModelUpdateInput {
  label?: string;
  baseUrl?: string | null;
  model?: string;
  /** Omit to keep the stored key; `null` clears it; a string replaces it. */
  apiKey?: string | null;
  isExternal?: boolean;
  params?: Record<string, unknown>;
  isDefault?: boolean;
  enabled?: boolean;
}

export interface AppSettings {
  externalAiConsent: boolean;
  externalAiConsentAt: string | null;
  maxUploadMb: number;
  maxBatchFiles: number;
  storageDriver: string;
  dataDir?: string;
}

/* ------------------------------------------------------------------ */
/* Conversations / RAG                                                 */
/* ------------------------------------------------------------------ */

export interface Citation {
  id: string;
  marker: string;
  documentId: string;
  documentTitle: string;
  chunkId: string;
  quote: string;
  locator: Locator | null;
}

export interface AnswerPoint {
  text: string;
  sources?: string[];
}

export interface MessageMetadata {
  facts?: AnswerPoint[];
  inferences?: AnswerPoint[];
  insufficient?: boolean;
  note?: string;
  provider?: string;
  model?: string;
  usage?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  metadata: MessageMetadata | null;
  citations: Citation[];
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  mode: 'qa' | 'compare';
  createdAt: string;
  updatedAt: string;
  messageCount?: number;
}

export interface ConversationDetail extends Conversation {
  messages: Message[];
}

export interface SendMessageResponse {
  userMessage: Message;
  assistantMessage: Message;
}

/* ------------------------------------------------------------------ */
/* Graph                                                               */
/* ------------------------------------------------------------------ */

export type GraphNodeType = 'document' | 'entity' | 'collection' | 'tag';
export type GraphEdgeType =
  | 'entity_relation'
  | 'mentions'
  | 'document_collection'
  | 'document_tag'
  | 'related_document'
  | 'collection_parent';

export interface GraphNode {
  id: string;
  type: GraphNodeType;
  label: string;
  subtitle?: string;
  documentId?: string;
  entityId?: string;
  collectionId?: string;
  tagId?: string;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: GraphEdgeType;
  label?: string;
  origin?: Origin;
  confirmed?: boolean;
}

export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
}

export interface GraphParams {
  q?: string;
  collectionId?: string;
  documentId?: string;
  limit?: number;
}

export interface Entity {
  id: string;
  name: string;
  entityType: string;
  description?: string | null;
  aliases?: string[] | null;
  origin?: Origin;
  confirmed?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface EntityInput {
  name: string;
  entityType: string;
  description?: string;
  aliases?: string[];
}

export interface Relation {
  id: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  /** Additive display helpers the API may include. */
  sourceEntityName?: string | null;
  targetEntityName?: string | null;
  evidenceChunkId?: string | null;
  /** Additive alias of evidenceChunkId (backend convenience). */
  chunkId?: string | null;
  /** Additive: document that owns the evidence chunk. */
  evidenceDocumentId?: string | null;
  /** Additive: chunk excerpt backing the relation. */
  evidence?: string | null;
  /** Kept for defensive compatibility with alternate payloads. */
  documentId?: string | null;
  confidence?: number | null;
  origin?: Origin;
  confirmed?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface RelationInput {
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  origin?: 'user';
}

export interface RelationUpdateInput {
  relationType?: string;
  confirmed?: boolean;
}

/* ------------------------------------------------------------------ */
/* Review                                                              */
/* ------------------------------------------------------------------ */

export interface ReviewPlan {
  id: string;
  name: string;
  collectionIds: string[];
  dailyLimit: number;
  createdAt: string;
  updatedAt: string;
}

export interface Card {
  id: string;
  documentId: string;
  documentTitle: string;
  chunkId: string | null;
  front: string;
  back: string;
  questionType: string;
  origin: 'ai' | 'user';
  sourceQuote: string | null;
  dueAt: string | null;
  intervalDays: number;
  repetitions: number;
  lapses: number;
  easeFactor: number;
  lastReviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DueResponse {
  items: Card[];
  plan?: ReviewPlan;
  totals: { due: number; new: number };
}

export interface ReviewStats {
  totalCards: number;
  dueToday: number;
  newCards: number;
  learning: number;
  mastered: number;
  reviewedToday: number;
  reviewedThisWeek: number;
  streakDays: number;
  dueByDay: { date: string; count: number }[];
}

export interface WeeklySummary {
  weekStart: string;
  weekEnd: string;
  newDocuments: number;
  cardsReviewed: number;
  cardsCreated: number;
  dueRemaining: number;
  byCollection: { id: string; name: string; reviewed: number }[];
  summaryText: string;
}

export type Rating = 1 | 2 | 3 | 4;

export interface ReviewResult {
  card: Card;
  nextDueAt: string;
  intervalDays: number;
}

export interface CardListParams {
  documentId?: string;
  collectionId?: string;
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface CardCreateInput {
  documentId: string;
  front: string;
  back: string;
  sourceQuote?: string;
  chunkId?: string;
}

export interface PlanInput {
  name: string;
  collectionIds?: string[];
  dailyLimit?: number;
}

/* ------------------------------------------------------------------ */
/* Stats                                                               */
/* ------------------------------------------------------------------ */

export interface OverviewStats {
  documents: { total: number; ready: number; processing: number; failed: number; pendingOrganize: number; trash: number };
  collections: { id: string; name: string; count: number }[];
  recentDocuments: DocumentSummary[];
  recentlyUpdated: { id: string; title: string; updatedAt: string }[];
  recentSearches: { id: string; query: string; mode: string; createdAt: string }[];
  cards: { total: number; dueToday: number; reviewedToday: number };
  tasks: { queued: number; running: number; failed: number };
  ai: {
    chatConfigured: boolean;
    embeddingConfigured: boolean;
    embeddingModel: string | null;
    externalAiConsent: boolean;
  };
  storage: { driver: string; usedBytes: number };
}

export interface KnowledgeStats {
  byType: { type: string; count: number }[];
  byCollection: { id: string; name: string; count: number }[];
  importsByMonth: { month: string; count: number }[];
  cards: { total: number; due: number; reviewedThisWeek: number };
  topTags: { id: string; name: string; count: number }[];
  totalSizeBytes: number;
}

/* ------------------------------------------------------------------ */
/* Jobs / system / backups                                             */
/* ------------------------------------------------------------------ */

export type JobType = 'ingest' | 'ai' | 'embedding' | 'backup' | 'maintenance';
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';

export interface JobSummary {
  id: string;
  documentId: string | null;
  documentTitle?: string | null;
  type: JobType;
  status: JobStatus;
  progress: number;
  attempts: number;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface JobListParams {
  status?: string;
  documentId?: string;
  type?: string;
  limit?: number;
}

export interface PublicHealth {
  status: 'ok' | 'degraded';
  database: 'ok' | 'error';
  version: string;
  time: string;
}

export interface SystemHealth {
  status: 'ok' | 'degraded';
  version: string;
  uptimeSec: number;
  database: { ok: boolean; latencyMs: number };
  storage: { ok: boolean; driver: string; writable: boolean };
  queue: { queued: number; running: number; failed: number };
  ai: { chatConfigured: boolean; embeddingConfigured: boolean; externalAiConsent: boolean };
  memory: { rssBytes: number; heapUsedBytes: number };
}

export interface AuditItem {
  id: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  metadata: unknown;
  createdAt: string;
}

export interface LogItem {
  id: string;
  level: string;
  message: string;
  createdAt: string;
}

export interface BackupRecord {
  id: string;
  kind: 'manual' | 'auto';
  status: 'running' | 'completed' | 'failed';
  filename: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  note: string | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface BackupConfig {
  enabled: boolean;
  intervalHours: number;
  retentionCount: number;
  lastAutoBackupAt: string | null;
}

export interface BackupRestoreResult {
  ok: true;
  restoredFrom: string;
  preRestoreBackupId: string;
}
