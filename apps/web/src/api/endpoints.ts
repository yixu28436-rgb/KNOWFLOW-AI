/**
 * Typed endpoint functions for docs/api-contract.md.
 * Every URL here is relative to the `/api` prefix handled by `client.ts`.
 */
import { apiPath, apiRequest, buildQuery, getCsrfToken, uploadForm } from './client';
import type {
  AppSettings,
  AuditItem,
  AuthPayload,
  AuthStatus,
  BackupConfig,
  BackupRecord,
  BackupRestoreResult,
  Card,
  CardCreateInput,
  CardListParams,
  Collection,
  Conversation,
  ConversationDetail,
  DocumentDetail,
  DocumentListParams,
  DocumentSummary,
  DueResponse,
  Entity,
  EntityInput,
  Folder,
  GraphParams,
  GraphResponse,
  JobListParams,
  JobSummary,
  KnowledgeStats,
  LogItem,
  Message,
  ModelConfig,
  ModelCreateInput,
  ModelTestResult,
  ModelUpdateInput,
  OverviewStats,
  Paginated,
  PlanInput,
  PreviewResponse,
  PublicHealth,
  Rating,
  Relation,
  RelationInput,
  RelationUpdateInput,
  ReviewPlan,
  ReviewResult,
  ReviewStats,
  SearchHistoryItem,
  SearchParams,
  SearchResponse,
  SendMessageResponse,
  SystemHealth,
  Tag,
  UploadResponse,
  WeeklySummary,
} from './types';

export interface OkResponse {
  ok?: boolean;
}

const enc = encodeURIComponent;

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

export interface SetupInput {
  username: string;
  password: string;
  setupToken?: string;
}

export interface LoginInput {
  username: string;
  password: string;
}

export const authApi = {
  status: (): Promise<AuthStatus> => apiRequest<AuthStatus>('/auth/status', { skipAuthHandler: true }),
  setup: (input: SetupInput): Promise<AuthPayload> =>
    apiRequest<AuthPayload>('/auth/setup', { method: 'POST', json: input, skipAuthHandler: true }),
  login: (input: LoginInput): Promise<AuthPayload> =>
    apiRequest<AuthPayload>('/auth/login', { method: 'POST', json: input, skipAuthHandler: true }),
  logout: (): Promise<OkResponse> => apiRequest<OkResponse>('/auth/logout', { method: 'POST' }),
  changePassword: (input: { currentPassword: string; newPassword: string }): Promise<{ ok: boolean; csrfToken: string }> =>
    apiRequest<{ ok: boolean; csrfToken: string }>('/auth/change-password', { method: 'POST', json: input }),
};

/* ------------------------------------------------------------------ */
/* Documents                                                           */
/* ------------------------------------------------------------------ */

export interface DocumentUpdateInput {
  title?: string;
  folderId?: string | null;
  collectionIds?: string[];
  tagIds?: string[];
}

export interface UploadDocumentsOptions {
  folderId?: string | null;
  source?: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export const documentsApi = {
  list: (params: DocumentListParams = {}): Promise<Paginated<DocumentSummary>> =>
    apiRequest<Paginated<DocumentSummary>>(`/documents${buildQuery({ ...params })}`),
  get: (id: string): Promise<DocumentDetail> => apiRequest<DocumentDetail>(`/documents/${enc(id)}`),
  upload: (files: File[], options: UploadDocumentsOptions = {}): Promise<UploadResponse> => {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    if (options.folderId) form.append('folderId', options.folderId);
    if (options.source) form.append('source', options.source);
    return uploadForm<UploadResponse>('/documents/upload', form, {
      onProgress: options.onProgress,
      signal: options.signal,
    });
  },
  update: (id: string, input: DocumentUpdateInput): Promise<DocumentDetail> =>
    apiRequest<DocumentDetail>(`/documents/${enc(id)}`, { method: 'PATCH', json: input }),
  process: (id: string, mode: 'full' | 'ai' | 'embedding' = 'full'): Promise<{ jobId: string }> =>
    apiRequest<{ jobId: string }>(`/documents/${enc(id)}/process`, { method: 'POST', json: { mode } }),
  uploadVersion: (id: string, file: File): Promise<{ document: DocumentDetail; jobId: string }> => {
    const form = new FormData();
    form.append('file', file, file.name);
    return uploadForm<{ document: DocumentDetail; jobId: string }>(`/documents/${enc(id)}/versions`, form);
  },
  preview: (id: string): Promise<PreviewResponse> => apiRequest<PreviewResponse>(`/documents/${enc(id)}/preview`),
  trash: (id: string): Promise<OkResponse> => apiRequest<OkResponse>(`/documents/${enc(id)}`, { method: 'DELETE' }),
  restore: (id: string): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/documents/${enc(id)}/restore`, { method: 'POST' }),
  permanentDelete: (id: string): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/documents/${enc(id)}/permanent`, { method: 'DELETE', json: { confirm: true } }),
  fileUrl: (id: string, options: { download?: boolean } = {}): string =>
    apiPath(`/documents/${enc(id)}/file${options.download ? '?download=1' : ''}`),
  exportUrl: (id: string, format: 'md' | 'json'): string =>
    apiPath(`/documents/${enc(id)}/export?format=${format}`),
};

/* ------------------------------------------------------------------ */
/* Folders                                                             */
/* ------------------------------------------------------------------ */

export interface FolderCreateInput {
  name: string;
  parentId?: string | null;
}

export interface FolderUpdateInput {
  name?: string;
  parentId?: string | null;
}

export const foldersApi = {
  list: (): Promise<{ items: Folder[] }> => apiRequest<{ items: Folder[] }>('/folders'),
  create: (input: FolderCreateInput): Promise<Folder> => apiRequest<Folder>('/folders', { method: 'POST', json: input }),
  update: (id: string, input: FolderUpdateInput): Promise<Folder> =>
    apiRequest<Folder>(`/folders/${enc(id)}`, { method: 'PATCH', json: input }),
  remove: (id: string): Promise<OkResponse> => apiRequest<OkResponse>(`/folders/${enc(id)}`, { method: 'DELETE' }),
};

/* ------------------------------------------------------------------ */
/* Collections & tags                                                  */
/* ------------------------------------------------------------------ */

export interface CollectionCreateInput {
  name: string;
  parentId?: string | null;
  description?: string;
}

export interface CollectionUpdateInput {
  name?: string;
  description?: string;
  parentId?: string | null;
}

export const collectionsApi = {
  list: (): Promise<{ items: Collection[] }> => apiRequest<{ items: Collection[] }>('/collections'),
  create: (input: CollectionCreateInput): Promise<Collection> =>
    apiRequest<Collection>('/collections', { method: 'POST', json: input }),
  update: (id: string, input: CollectionUpdateInput): Promise<Collection> =>
    apiRequest<Collection>(`/collections/${enc(id)}`, { method: 'PATCH', json: input }),
  remove: (id: string, force = false): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/collections/${enc(id)}${force ? '?force=true' : ''}`, { method: 'DELETE' }),
};

export const tagsApi = {
  list: (): Promise<{ items: Tag[] }> => apiRequest<{ items: Tag[] }>('/tags'),
  create: (input: { name: string }): Promise<Tag> => apiRequest<Tag>('/tags', { method: 'POST', json: input }),
  update: (id: string, input: { name: string }): Promise<Tag> =>
    apiRequest<Tag>(`/tags/${enc(id)}`, { method: 'PATCH', json: input }),
  remove: (id: string, force = false): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/tags/${enc(id)}${force ? '?force=true' : ''}`, { method: 'DELETE' }),
};

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export const searchApi = {
  search: (params: SearchParams): Promise<SearchResponse> =>
    apiRequest<SearchResponse>(`/search${buildQuery({ ...params })}`),
  history: (limit = 10): Promise<{ items: SearchHistoryItem[] }> =>
    apiRequest<{ items: SearchHistoryItem[] }>(`/search/history${buildQuery({ limit })}`),
  clearHistory: (): Promise<OkResponse> => apiRequest<OkResponse>('/search/history', { method: 'DELETE' }),
};

/* ------------------------------------------------------------------ */
/* Models & settings                                                   */
/* ------------------------------------------------------------------ */

export const modelsApi = {
  list: (): Promise<{ items: ModelConfig[] }> => apiRequest<{ items: ModelConfig[] }>('/models'),
  create: (input: ModelCreateInput): Promise<ModelConfig> =>
    apiRequest<ModelConfig>('/models', { method: 'POST', json: input }),
  update: (id: string, input: ModelUpdateInput): Promise<ModelConfig> =>
    apiRequest<ModelConfig>(`/models/${enc(id)}`, { method: 'PATCH', json: input }),
  remove: (id: string): Promise<OkResponse> => apiRequest<OkResponse>(`/models/${enc(id)}`, { method: 'DELETE' }),
  test: (id: string): Promise<ModelTestResult> =>
    apiRequest<ModelTestResult>(`/models/${enc(id)}/test`, { method: 'POST' }),
};

export const settingsApi = {
  get: (): Promise<AppSettings> => apiRequest<AppSettings>('/settings'),
  update: (input: { externalAiConsent?: boolean }): Promise<AppSettings> =>
    apiRequest<AppSettings>('/settings', { method: 'PATCH', json: input }),
};

/* ------------------------------------------------------------------ */
/* Conversations                                                       */
/* ------------------------------------------------------------------ */

export interface SendMessageInput {
  question: string;
  documentIds?: string[];
  mode?: 'qa' | 'compare';
}

export const conversationsApi = {
  list: (): Promise<{ items: Conversation[] }> => apiRequest<{ items: Conversation[] }>('/conversations'),
  create: (input: { title?: string; mode?: 'qa' | 'compare' } = {}): Promise<Conversation> =>
    apiRequest<Conversation>('/conversations', { method: 'POST', json: input }),
  get: (id: string): Promise<ConversationDetail> => apiRequest<ConversationDetail>(`/conversations/${enc(id)}`),
  update: (id: string, input: { title: string }): Promise<Conversation> =>
    apiRequest<Conversation>(`/conversations/${enc(id)}`, { method: 'PATCH', json: input }),
  remove: (id: string): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/conversations/${enc(id)}`, { method: 'DELETE' }),
  sendMessage: (id: string, input: SendMessageInput): Promise<SendMessageResponse> =>
    apiRequest<SendMessageResponse>(`/conversations/${enc(id)}/messages`, { method: 'POST', json: input }),
};

/* ------------------------------------------------------------------ */
/* Knowledge graph                                                     */
/* ------------------------------------------------------------------ */

export interface EntityUpdateInput {
  name?: string;
  entityType?: string;
  description?: string;
  aliases?: string[];
}

export const graphApi = {
  get: (params: GraphParams = {}): Promise<GraphResponse> =>
    apiRequest<GraphResponse>(`/graph${buildQuery({ ...params })}`),
  listEntities: (params: { q?: string; limit?: number } = {}): Promise<{ items: Entity[] }> =>
    apiRequest<{ items: Entity[] }>(`/graph/entities${buildQuery({ ...params })}`),
  createEntity: (input: EntityInput): Promise<Entity> =>
    apiRequest<Entity>('/graph/entities', { method: 'POST', json: { ...input, origin: 'user' } }),
  updateEntity: (id: string, input: EntityUpdateInput): Promise<Entity> =>
    apiRequest<Entity>(`/graph/entities/${enc(id)}`, { method: 'PATCH', json: input }),
  deleteEntity: (id: string): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/graph/entities/${enc(id)}`, { method: 'DELETE' }),
  mergeEntity: (id: string, targetId: string): Promise<{ ok: boolean; mergedIntoId?: string }> =>
    apiRequest<{ ok: boolean; mergedIntoId?: string }>(`/graph/entities/${enc(id)}/merge`, {
      method: 'POST',
      json: { targetId },
    }),
  listRelations: (params: { entityId?: string; limit?: number } = {}): Promise<{ items: Relation[] }> =>
    apiRequest<{ items: Relation[] }>(`/graph/relations${buildQuery({ ...params })}`),
  createRelation: (input: RelationInput): Promise<Relation> =>
    apiRequest<Relation>('/graph/relations', { method: 'POST', json: input }),
  updateRelation: (id: string, input: RelationUpdateInput): Promise<Relation> =>
    apiRequest<Relation>(`/graph/relations/${enc(id)}`, { method: 'PATCH', json: input }),
  deleteRelation: (id: string): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/graph/relations/${enc(id)}`, { method: 'DELETE' }),
};

/* ------------------------------------------------------------------ */
/* Review                                                              */
/* ------------------------------------------------------------------ */

export const reviewApi = {
  listCards: (params: CardListParams = {}): Promise<Paginated<Card>> =>
    apiRequest<Paginated<Card>>(`/review/cards${buildQuery({ ...params })}`),
  createCard: (input: CardCreateInput): Promise<Card> =>
    apiRequest<Card>('/review/cards', { method: 'POST', json: input }),
  updateCard: (id: string, input: { front?: string; back?: string }): Promise<Card> =>
    apiRequest<Card>(`/review/cards/${enc(id)}`, { method: 'PATCH', json: input }),
  deleteCard: (id: string): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/review/cards/${enc(id)}`, { method: 'DELETE' }),
  listPlans: (): Promise<{ items: ReviewPlan[] }> => apiRequest<{ items: ReviewPlan[] }>('/review/plans'),
  createPlan: (input: PlanInput): Promise<ReviewPlan> =>
    apiRequest<ReviewPlan>('/review/plans', { method: 'POST', json: input }),
  updatePlan: (id: string, input: PlanInput): Promise<ReviewPlan> =>
    apiRequest<ReviewPlan>(`/review/plans/${enc(id)}`, { method: 'PATCH', json: input }),
  deletePlan: (id: string): Promise<OkResponse> =>
    apiRequest<OkResponse>(`/review/plans/${enc(id)}`, { method: 'DELETE' }),
  due: (params: { planId?: string; limit?: number } = {}): Promise<DueResponse> =>
    apiRequest<DueResponse>(`/review/due${buildQuery({ ...params })}`),
  review: (cardId: string, rating: Rating): Promise<ReviewResult> =>
    apiRequest<ReviewResult>(`/review/cards/${enc(cardId)}/review`, { method: 'POST', json: { rating } }),
  stats: (): Promise<ReviewStats> => apiRequest<ReviewStats>('/review/stats'),
  weeklySummary: (): Promise<WeeklySummary> => apiRequest<WeeklySummary>('/review/weekly-summary'),
};

/* ------------------------------------------------------------------ */
/* Stats, jobs, system, backups                                        */
/* ------------------------------------------------------------------ */

export const statsApi = {
  overview: (): Promise<OverviewStats> => apiRequest<OverviewStats>('/stats/overview'),
  knowledge: (): Promise<KnowledgeStats> => apiRequest<KnowledgeStats>('/stats/knowledge'),
};

export const jobsApi = {
  list: (params: JobListParams = {}): Promise<{ items: JobSummary[] }> =>
    apiRequest<{ items: JobSummary[] }>(`/jobs${buildQuery({ ...params })}`),
  retry: (id: string): Promise<{ ok: boolean; jobId?: string }> =>
    apiRequest<{ ok: boolean; jobId?: string }>(`/jobs/${enc(id)}/retry`, { method: 'POST' }),
  cancel: (id: string): Promise<OkResponse> => apiRequest<OkResponse>(`/jobs/${enc(id)}/cancel`, { method: 'POST' }),
};

export const systemApi = {
  health: (): Promise<PublicHealth> => apiRequest<PublicHealth>('/health', { skipAuthHandler: true }),
  systemHealth: (): Promise<SystemHealth> => apiRequest<SystemHealth>('/system/health'),
  audit: (limit = 100): Promise<{ items: AuditItem[] }> =>
    apiRequest<{ items: AuditItem[] }>(`/system/audit${buildQuery({ limit })}`),
  logs: (limit = 200): Promise<{ items: LogItem[] }> =>
    apiRequest<{ items: LogItem[] }>(`/system/logs${buildQuery({ limit })}`),
};

export const backupsApi = {
  list: (): Promise<{ items: BackupRecord[] }> => apiRequest<{ items: BackupRecord[] }>('/backups'),
  create: (input: { note?: string } = {}): Promise<BackupRecord> =>
    apiRequest<BackupRecord>('/backups', { method: 'POST', json: input }),
  restore: (id: string): Promise<BackupRestoreResult> =>
    apiRequest<BackupRestoreResult>(`/backups/${enc(id)}/restore`, { method: 'POST', json: { confirm: 'RESTORE' } }),
  remove: (id: string): Promise<OkResponse> => apiRequest<OkResponse>(`/backups/${enc(id)}`, { method: 'DELETE' }),
  getConfig: (): Promise<BackupConfig> => apiRequest<BackupConfig>('/backups/config'),
  updateConfig: (input: Partial<Pick<BackupConfig, 'enabled' | 'intervalHours' | 'retentionCount'>>): Promise<BackupConfig> =>
    apiRequest<BackupConfig>('/backups/config', { method: 'PATCH', json: input }),
  downloadUrl: (id: string): string => apiPath(`/backups/${enc(id)}/download`),
};

/** Exposed for tests / diagnostics: current in-memory CSRF token. */
export { getCsrfToken };
