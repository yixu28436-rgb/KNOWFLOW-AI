import type { APIRequestContext } from '@playwright/test';
import { baseURL } from './env';

/**
 * Thin API client used by E2E tests for setup/verification and for cases where
 * an API-level assertion is more precise than the UI. It uses the browser
 * context's cookies (page.request shares them with the page) and handles CSRF
 * the same way the SPA does: GET /api/auth/status → X-CSRF-Token on mutations.
 */

export interface TaxonomyRef {
  id: string;
  name: string;
  origin: 'user' | 'ai';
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
  processingStatus: 'queued' | 'processing' | 'ready' | 'partial' | 'failed';
  aiStatus: 'not_configured' | 'pending' | 'processing' | 'ready' | 'failed' | 'skipped';
  processingError?: string | null;
  summary?: string | null;
  pageCount?: number | null;
  chunkCount: number;
  collections: TaxonomyRef[];
  tags: TaxonomyRef[];
}

export interface DocumentDetail extends DocumentSummary {
  sha256: string;
  keyPoints: string[];
  keywords: string[];
  terms: { term: string; explanation?: string }[];
  keyData: { label: string; value: string; evidence?: string }[];
  versions: {
    id: string;
    versionNo: number;
    originalFilename: string;
    sizeBytes: number;
    sha256: string;
    createdAt: string;
    isCurrent: boolean;
  }[];
  related: { documentId: string; title: string; score: number; reason: string }[];
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  documentCount: number;
}

export interface Collection {
  id: string;
  name: string;
  parentId: string | null;
  documentCount: number;
  isSystem: boolean;
}

export interface Tag {
  id: string;
  name: string;
  documentCount: number;
}

export interface ModelConfig {
  id: string;
  role: 'chat' | 'embedding';
  provider: string;
  label: string;
  baseUrl: string | null;
  model: string;
  isExternal: boolean;
  hasApiKey: boolean;
  isDefault: boolean;
  enabled: boolean;
  isBuiltin?: boolean;
}

export interface JobSummary {
  id: string;
  documentId: string | null;
  type: string;
  status: string;
  progress: number;
  attempts: number;
  error: string | null;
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
}

export interface Conversation {
  id: string;
  title: string;
  mode: 'qa' | 'compare';
  messageCount?: number;
}

export interface Citation {
  id: string;
  marker: string;
  documentId: string;
  documentTitle: string;
  chunkId: string;
  quote: string;
  locator: Record<string, unknown> | null;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  metadata: Record<string, unknown> | null;
  citations: Citation[];
  createdAt: string;
}

export interface ConversationDetail extends Conversation {
  messages: Message[];
}

export interface ApiResult<T = unknown> {
  status: number;
  ok: boolean;
  data: T;
  text: string;
}

export interface ApiFailure {
  status: number;
  code: string | null;
  message: string | null;
  data: unknown;
}

export type Query = Record<string, string | number | boolean | null | undefined>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function errorEnvelope(data: unknown): { code: string | null; message: string | null } {
  if (isRecord(data) && isRecord(data.error)) {
    return {
      code: typeof data.error.code === 'string' ? data.error.code : null,
      message: typeof data.error.message === 'string' ? data.error.message : null,
    };
  }
  return { code: null, message: null };
}

export class KnowFlowApi {
  private csrfToken: string | null = null;

  constructor(private readonly request: APIRequestContext) {}

  /** GET /api/auth/status: always returns the current CSRF token + sets the cookie. */
  async refreshCsrf(): Promise<string> {
    const res = await this.request.get('/api/auth/status');
    if (!res.ok()) throw new Error(`GET /api/auth/status → HTTP ${res.status()}`);
    const body = (await res.json()) as { csrfToken?: unknown };
    if (typeof body.csrfToken !== 'string' || body.csrfToken.length === 0) {
      throw new Error('GET /api/auth/status did not return a csrfToken');
    }
    this.csrfToken = body.csrfToken;
    return body.csrfToken;
  }

  private async csrf(): Promise<string> {
    return this.csrfToken ?? (await this.refreshCsrf());
  }

  async send<T = unknown>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options: {
      data?: unknown;
      multipart?: Record<string, unknown>;
      headers?: Record<string, string>;
      omitCsrf?: boolean;
    } = {},
  ): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { Accept: 'application/json', ...(options.headers ?? {}) };
    if (method !== 'GET' && !options.omitCsrf) {
      headers['X-CSRF-Token'] = await this.csrf();
      headers.Origin = baseURL;
    }
    const res = await this.request.fetch(path, {
      method,
      headers,
      ...(options.multipart !== undefined ? { multipart: options.multipart as never } : {}),
      ...(options.data !== undefined ? { data: options.data } : {}),
      failOnStatusCode: false,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: res.status(), ok: res.ok(), data: data as T, text };
  }

  async get<T = unknown>(path: string, query?: Query): Promise<ApiResult<T>> {
    let full = path;
    if (query) {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        search.set(key, String(value));
      }
      const qs = search.toString();
      if (qs) full = `${path}${path.includes('?') ? '&' : '?'}${qs}`;
    }
    return this.send<T>('GET', full);
  }

  /** Assert a successful GET and return the parsed body. */
  async getOk<T = unknown>(path: string, query?: Query): Promise<T> {
    const result = await this.get<T>(path, query);
    if (!result.ok) {
      const { code, message } = errorEnvelope(result.data);
      throw new Error(`GET ${path} → HTTP ${result.status} ${code ?? ''} ${message ?? ''}`.trim());
    }
    return result.data;
  }

  async postOk<T = unknown>(path: string, data?: unknown): Promise<T> {
    const result = await this.send<T>('POST', path, { data });
    if (!result.ok) {
      const { code, message } = errorEnvelope(result.data);
      throw new Error(`POST ${path} → HTTP ${result.status} ${code ?? ''} ${message ?? ''}`.trim());
    }
    return result.data;
  }

  async patchOk<T = unknown>(path: string, data?: unknown): Promise<T> {
    const result = await this.send<T>('PATCH', path, { data });
    if (!result.ok) throw new Error(`PATCH ${path} → HTTP ${result.status} ${result.text.slice(0, 200)}`);
    return result.data;
  }

  async deleteOk<T = unknown>(path: string, data?: unknown): Promise<T> {
    const result = await this.send<T>('DELETE', path, { data });
    if (!result.ok) throw new Error(`DELETE ${path} → HTTP ${result.status} ${result.text.slice(0, 200)}`);
    return result.data;
  }

  /** Perform a request expected to fail; returns the parsed error envelope. */
  async expectFailure(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    expectedStatus: number | number[],
    options: { data?: unknown; headers?: Record<string, string>; omitCsrf?: boolean } = {},
  ): Promise<ApiFailure> {
    const result = await this.send<unknown>(method, path, options);
    const allowed = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
    if (!allowed.includes(result.status)) {
      throw new Error(
        `expected HTTP ${allowed.join('/')} for ${method} ${path}, got ${result.status}: ${result.text.slice(0, 300)}`,
      );
    }
    const { code, message } = errorEnvelope(result.data);
    return { status: result.status, code, message, data: result.data };
  }

  // ---- documents ------------------------------------------------------------
  async listDocuments(query: Query = {}): Promise<Paginated<DocumentSummary>> {
    return this.getOk<Paginated<DocumentSummary>>('/api/documents', query);
  }

  async document(id: string): Promise<DocumentDetail> {
    return this.getOk<DocumentDetail>(`/api/documents/${encodeURIComponent(id)}`);
  }

  /**
   * Find active documents by exact original filename. The document list `q`
   * only searches title/filename/summary (not chunk content), so fixtures are
   * located by their unique original filenames.
   */
  async documentsByFilename(filename: string, opts: { trash?: boolean } = {}): Promise<DocumentSummary[]> {
    const page = await this.listDocuments({ pageSize: 100, ...(opts.trash ? { trash: 1 } : {}) });
    return page.items.filter((doc) => doc.originalFilename === filename);
  }

  async documentByFilename(filename: string, opts: { trash?: boolean } = {}): Promise<DocumentDetail> {
    const docs = await this.documentsByFilename(filename, opts);
    if (docs.length === 0) throw new Error(`no document found with original filename "${filename}"`);
    return this.document(docs[0]!.id);
  }

  async waitForDocument(
    id: string,
    predicate: (doc: DocumentDetail) => boolean,
    { timeoutMs = 150_000, intervalMs = 500, label = 'document condition' } = {},
  ): Promise<DocumentDetail> {
    const deadline = Date.now() + timeoutMs;
    let last: DocumentDetail | null = null;
    while (Date.now() < deadline) {
      last = await this.document(id);
      if (predicate(last)) return last;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new Error(
      `timed out waiting for ${label} on document ${id}; last status=${last?.processingStatus} aiStatus=${last?.aiStatus} error=${last?.processingError ?? 'none'}`,
    );
  }

  async waitForTerminal(id: string, timeoutMs = 150_000): Promise<DocumentDetail> {
    return this.waitForDocument(id, (d) => ['ready', 'partial', 'failed'].includes(d.processingStatus), {
      timeoutMs,
      label: 'terminal processing status',
    });
  }

  async upload(
    files: { name: string; mimeType: string; buffer: Buffer }[],
    opts: { folderId?: string; source?: string } = {},
  ): Promise<{ status: number; data: unknown; text: string }> {
    // Playwright 1.66's APIRequestContext multipart helper throws
    // `stream4.on is not a function` for in-memory Buffer payloads in this
    // runtime (reproducible without the app), so use Node's native fetch +
    // FormData with the same cookie/CSRF/Origin contract as the browser.
    const csrf = await this.csrf();
    const state = await this.request.storageState();
    const cookie = state.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const form = new FormData();
    for (const file of files) {
      form.append('files', new Blob([file.buffer], { type: file.mimeType }), file.name);
    }
    if (opts.folderId) form.append('folderId', opts.folderId);
    if (opts.source) form.append('source', opts.source);
    const res = await fetch(`${baseURL}/api/documents/upload`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Cookie: cookie,
        'X-CSRF-Token': csrf,
        Origin: baseURL,
      },
      body: form,
      signal: AbortSignal.timeout(90_000),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: res.status, data, text };
  }

  async folders(): Promise<Folder[]> {
    return (await this.getOk<{ items: Folder[] }>('/api/folders')).items;
  }

  async collections(): Promise<Collection[]> {
    return (await this.getOk<{ items: Collection[] }>('/api/collections')).items;
  }

  async tags(): Promise<Tag[]> {
    return (await this.getOk<{ items: Tag[] }>('/api/tags')).items;
  }

  async models(): Promise<ModelConfig[]> {
    return (await this.getOk<{ items: ModelConfig[] }>('/api/models')).items;
  }

  async createFolder(name: string, parentId?: string | null): Promise<Folder> {
    return this.postOk<Folder>('/api/folders', { name, ...(parentId ? { parentId } : {}) });
  }

  async createTag(name: string): Promise<Tag> {
    return this.postOk<Tag>('/api/tags', { name });
  }

  async createModel(input: Record<string, unknown>): Promise<ModelConfig> {
    return this.postOk<ModelConfig>('/api/models', input);
  }

  async deleteModel(id: string): Promise<void> {
    await this.deleteOk(`/api/models/${encodeURIComponent(id)}`);
  }

  async settings(): Promise<Record<string, unknown>> {
    return this.getOk<Record<string, unknown>>('/api/settings');
  }

  async createConversation(title?: string, mode: 'qa' | 'compare' = 'qa'): Promise<Conversation> {
    return this.postOk<Conversation>('/api/conversations', { ...(title ? { title } : {}), mode });
  }

  async sendMessage(
    conversationId: string,
    question: string,
    opts: { documentIds?: string[]; mode?: 'qa' | 'compare' } = {},
  ): Promise<{ userMessage: Message; assistantMessage: Message }> {
    return this.postOk(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
      question,
      ...(opts.documentIds ? { documentIds: opts.documentIds } : {}),
      ...(opts.mode ? { mode: opts.mode } : {}),
    });
  }

  async conversation(id: string): Promise<ConversationDetail> {
    return this.getOk<ConversationDetail>(`/api/conversations/${encodeURIComponent(id)}`);
  }

  async backups(): Promise<BackupRecord[]> {
    return (await this.getOk<{ items: BackupRecord[] }>('/api/backups')).items;
  }

  async jobs(query: Query = {}): Promise<JobSummary[]> {
    return (await this.getOk<{ items: JobSummary[] }>('/api/jobs', query)).items;
  }

  /** Poll /api/jobs until the given job reaches a terminal status. */
  async waitForJob(
    jobId: string,
    { timeoutMs = 120_000, intervalMs = 400, label = 'job' } = {},
  ): Promise<JobSummary> {
    const deadline = Date.now() + timeoutMs;
    let last: JobSummary | null = null;
    while (Date.now() < deadline) {
      const items = await this.jobs({ limit: 100 });
      last = items.find((job) => job.id === jobId) ?? null;
      if (last && ['succeeded', 'failed', 'canceled'].includes(last.status)) return last;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new Error(
      `timed out waiting for ${label} ${jobId}; last status=${last?.status ?? 'not found'} error=${last?.error ?? 'none'}`,
    );
  }
}
