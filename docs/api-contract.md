# KnowFlow AI API Contract (v1)

This is the implementation contract for the web app, API, and workers.

## Conventions

- Base URL: `/api`. JSON UTF-8; dates are ISO-8601 strings; IDs are UUID strings.
- Authentication: session cookie `kf_session` (HttpOnly, SameSite=Lax, Secure in production).
- CSRF: `GET /api/auth/status` sets cookie `kf_csrf` and returns `csrfToken`.
  Every `POST`, `PUT`, `PATCH`, `DELETE` request must send header
  `X-CSRF-Token` with the current token. Same-origin only.
- Errors: non-2xx JSON `{ "error": { "code": "MACHINE_CODE", "message": "中文可读信息", "details"?: unknown } }`.
- Successful responses return JSON objects directly (or files for download endpoints).
- Query/JSON field names are camelCase.
- `origin` is `"user" | "ai"`; `confirmed` is boolean. AI suggestions are
  `origin: "ai", confirmed: false`; user-chosen taxonomy is `origin: "user", confirmed: true`.
  AI must never overwrite a row with `confirmed=true`.
- All endpoints except `GET /api/health` and auth status/setup/login require auth.
- Pagination: `page` (default 1), `pageSize` (default 20, max 100). Responses:
  `{ items, total, page, pageSize }`.
- Upload limits: max 100 MB per file, max 20 files per batch (configurable).

## 1. Auth and first-run setup

### GET `/api/auth/status` (public)
```json
{
  "setupRequired": false,
  "setupAllowed": true,
  "setupTokenRequired": false,
  "authenticated": true,
  "user": { "id": "uuid", "username": "owner", "role": "owner", "createdAt": "iso" },
  "csrfToken": "random",
  "version": "0.1.0"
}
```
- `setupRequired`: no user exists.
- `setupAllowed`: first-run setup is allowed from this request (loopback/private
  address when no setup token is configured; or token configured).
- `setupTokenRequired`: server has `SETUP_TOKEN` configured; the setup form must
  send it. If setup is required but not allowed from this address, show a clear
  message to configure `SETUP_TOKEN` or open via localhost/private network.

### POST `/api/auth/setup`
`{ "username": "string (3-32)", "password": "string (>=10)", "setupToken"?: "string" }`
→ 200 `{ user, csrfToken }`, sets session. 409 if already initialized.

### POST `/api/auth/login`
`{ "username": "string", "password": "string" }` → `{ user, csrfToken }`.
Rate-limited.

### POST `/api/auth/logout` → `{ ok: true }`.

### POST `/api/auth/change-password`
`{ currentPassword, newPassword }` → `{ ok: true, csrfToken }`; revokes other sessions.

## 2. Documents, files, folders

### Types
```ts
type TaxonomyRef = { id: string; name: string; origin: 'user' | 'ai'; confirmed: boolean };

type DocumentSummary = {
  id: string;
  title: string;
  originalFilename: string;
  extension: string;             // pdf, docx, xlsx, pptx, txt, md, csv, png, jpg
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
};

type DocumentDetail = DocumentSummary & {
  sha256: string;
  language?: string | null;
  keyPoints: string[];
  keywords: string[];
  terms: { term: string; explanation?: string }[];
  keyData: { label: string; value: string; evidence?: string }[];
  analysisModel?: string | null;
  analyzedAt?: string | null;
  versions: {
    id: string; versionNo: number; originalFilename: string;
    sizeBytes: number; sha256: string; createdAt: string; isCurrent: boolean;
  }[];
  related: { documentId: string; title: string; score: number; reason: string }[];
};

type JobSummary = {
  id: string; documentId: string | null; documentTitle?: string | null;
  type: 'ingest' | 'ai' | 'embedding' | 'backup' | 'maintenance';
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';
  progress: number; attempts: number; error: string | null;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
};
```

### GET `/api/documents`
Query: `q`, `folderId`, `collectionId`, `tagId`, `type`, `trash` (`0|1`),
`status`, `sort` (`recent|title|size`), `page`, `pageSize`.
→ paginated `DocumentSummary[]`. `q` searches title/filename/summary (ILIKE).
Excludes trashed unless `trash=1`.

### GET `/api/documents/:id` → `DocumentDetail` (404 if missing; trashed allowed only in trash view).
Include deleted/trashed documents when directly requested? Return with a
`deletedAt` field is not in the type; simpler: 404 for permanently missing,
trashed documents can be fetched while in trash. Frontend list in trash gets
summaries; detail still works.

### POST `/api/documents/upload` (multipart/form-data)
Fields: repeated `files`; optional `folderId`; optional `source` (default `upload`).
Allowed extensions: pdf, docx, xlsx, pptx, txt, md, markdown, csv, png, jpg, jpeg.
Server validates extension + magic/MIME, size, batch count, computes SHA-256,
stores the original immutably, and de-duplicates by SHA-256 (per knowledge base).
→ 200:
```json
{
  "uploaded": [DocumentSummary],
  "duplicates": [{ "filename": "x.pdf", "sha256": "…", "existingId": "uuid", "existingTitle": "…" }],
  "failed": [{ "filename": "bad.exe", "message": "不支持的文件类型" }],
  "jobIds": ["uuid"]
}
```
Uploaded docs start `processingStatus: 'queued'`. Jobs are started by the
in-process job runner; API returns before/without waiting for processing.

### PATCH `/api/documents/:id`
`{ title?, folderId?: string | null, collectionIds?: string[], tagIds?: string[] }`
- Updating title/folder only edits metadata; original file stays immutable.
- If `collectionIds` given: replace relations with `origin:'user', confirmed:true`.
- If `tagIds` given: replace relations with `origin:'user', confirmed:true`.
- Never allows AI-originated updates to overwrite user-confirmed values (this is a user call).
→ updated `DocumentDetail`.

### POST `/api/documents/:id/process`
`{ mode?: 'full' | 'ai' | 'embedding' }` (default full).
- full: parse → chunks → embeddings (if configured) → AI extraction (if configured)
- ai: re-run AI extraction (summary/keypoints/cards/entities/categories/tags)
- embedding: regenerate chunk embeddings only
→ 202 `{ jobId }`.

### POST `/api/documents/:id/versions` (multipart `file`)
Uploads a new immutable version; old versions retained; triggers processing.
→ 200 `{ document: DocumentDetail, jobId }`. Reject unsupported/duplicate current content.

### GET `/api/documents/:id/file`
Streams original. Supports `Range`. `?download=1` adds
`Content-Disposition: attachment; filename*=UTF-8''…`. Use correct MIME,
`X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=0`.
Preview endpoint returns raw file for `pdf`/`image`; frontend uses this URL
with `#page=N` for PDFs where supported.

### GET `/api/documents/:id/preview`
→ `{ mode: 'pdf' | 'image' | 'structured', mimeType, pageCount?: number|null,
      chunks: [{ id, content, heading?: string|null, locator: Locator }] }`
- `pdf`/`image`: frontend renders `/file`; chunks available for text fallback.
- `structured`: show extracted blocks for txt/md/csv/docx/xlsx/pptx.

`Locator` JSON: `{ "page"?: number, "slide"?: number, "sheet"?: string,
  "rowStart"?: number, "rowEnd"?: number, "lineStart"?: number, "lineEnd"?: number,
  "paragraph"?: number, "heading"?: string }` (only applicable keys).

### GET `/api/documents/:id/export?format=md|json`
Downloads a Markdown or JSON knowledge export (metadata, summary, tags/categories,
key points, terms, key data, extracted chunks). Original file uses `/file?download=1`.

### DELETE `/api/documents/:id` → soft delete (trash).
### POST `/api/documents/:id/restore` → restore from trash.
### DELETE `/api/documents/:id/permanent`
JSON body `{ "confirm": true }`; purges DB rows, embeddings, cards, relations,
and unreferenced objects. UI must show a second confirmation dialog with the
document title. Returns `{ ok: true }`.

### Folders
- GET `/api/folders` → `{ items: [{ id, name, parentId, documentCount, createdAt, updatedAt }] }` (flat).
- POST `/api/folders` `{ name, parentId?: string | null }`.
- PATCH `/api/folders/:id` `{ name?, parentId?: string | null }` (reject cycles).
- DELETE `/api/folders/:id` — only if no child folders and no active documents (409 otherwise; allow moving first). Trashed docs may still reference; deleting rejected.
Folder tree is multi-level; name non-empty, max 120 chars, unique under same parent.

## 3. Knowledge taxonomy

### Collections (multi-level knowledge categories; seed: 5 top + 22 children)
- GET `/api/collections` → `{ items: [{ id, name, parentId, description, isSystem, sortOrder, documentCount, createdAt, updatedAt }] }` flat; frontend builds tree.
- POST `/api/collections` `{ name, parentId?: string|null, description?: string }`.
- PATCH `/api/collections/:id` `{ name?, description?, parentId?: string|null }` (reject cycles; depth limit 5).
- DELETE `/api/collections/:id?force=true` — reject if children; if document relations exist require `force=true`; force deletes relations.
Initial preset names: 投资与金融（股票投资、ETF、财务分析、宏观经济、资产配置、风险管理）；工作与职业（工作流程、项目管理、专业技能、工作资料）；人工智能与技术（人工智能、AI Agent、软件工程、自动化工具、编程技术）；学习与教育（学习笔记、专业课程、读书笔记、研究资料）；生活与个人成长（个人计划、经验总结、实用知识）。27 total.

### Tags
- GET `/api/tags` → `{ items: [{ id, name, documentCount, createdAt }] }`.
- POST `/api/tags` `{ name }` (normalized, unique case-insensitive/trimmed).
- PATCH `/api/tags/:id` `{ name }`.
- DELETE `/api/tags/:id?force=true` (409 if in use unless force).
Tag names max 60 chars.

### Document taxonomy updates
Use `PATCH /api/documents/:id` with `collectionIds` / `tagIds`.
AI suggestions live in the same relation tables with `origin:'ai', confirmed:false`.
Choosing them via PATCH confirms them.

## 4. Search

### GET `/api/search`
Query: `q` (required, non-empty), `mode` = `keyword|semantic|hybrid` (default hybrid),
`type`, `collectionId`, `tagId`, `folderId`, `from`, `to` (ISO date/datetime),
`limit` (default 20, max 50), `offset` (default 0).
→
```ts
{
  query: string; mode: string; tookMs: number;
  results: [{
    documentId: string; chunkId: string | null; title: string;
    originalFilename: string; extension: string; mimeType: string;
    snippet: string;                     // highlighted/matched excerpt
    relevance: number;                   // 0..1 (or normalized score)
    locator: Locator | null;
    matchedBy: 'title' | 'keyword' | 'semantic' | 'hybrid';
    updatedAt: string;
  }];
  total: number;
}
```
- keyword: title/filename/full-text/chunks; semantic: embeddings (if no active
  embedding model → 409 `NO_EMBEDDING_MODEL`); hybrid: RRF of both (falls back
  to keyword if no embedding model, `matchedBy` reflects actual).
- Filters apply to all modes; deleted docs excluded.
- If `q` is empty: return recent documents (title/filename mode) or 400? Use 400 `EMPTY_QUERY`; frontend uses documents list for browsing.
- Every search is saved in `search_history` (query, mode, createdAt); never store results.
- Results must include source locator when available. Frontend opens preview
  at page/chunk.

### GET `/api/search/history?limit=10` → `{ items: [{ id, query, mode, createdAt }] }`
### DELETE `/api/search/history` → `{ ok: true }` (clears recent searches)

## 5. AI model configuration and settings

### Types
```ts
type ModelConfig = {
  id: string; role: 'chat' | 'embedding'; provider: 'deepseek' | 'openai-compatible' | 'ollama' | 'local';
  label: string; baseUrl: string | null; model: string;
  isExternal: boolean; hasApiKey: boolean; isDefault: boolean; enabled: boolean;
  params: Record<string, unknown>; createdAt: string; updatedAt: string;
  isBuiltin?: boolean;
};
```
Provider behavior:
- `deepseek`: OpenAI-compatible Chat at baseUrl default `https://api.deepseek.com/v1`; external.
- `openai-compatible`: OpenAI Chat/Embeddings; default external true, but user can supply `isExternal:false` when pointing at a local compatible server.
- `ollama`: native Ollama endpoints; default external false.
- `local`: built-in local embedding/model (no API key; currently local embeddings).
- API key is write-only. `hasApiKey` only. Never include ciphertext anywhere.
- Exactly one default per role; setting `isDefault:true` unsets others in a transaction.

### Endpoints
- GET `/api/models` → `{ items: ModelConfig[] }`.
- POST `/api/models` `{ role, provider, label, baseUrl?, model, apiKey?, isExternal?, params?, isDefault?, enabled? }`
  - Validate baseUrl (http/https only; no credentials in URL); trim.
  - For deepseek/openai-compatible, `apiKey` required unless user relies on env? Require stored key (or for local openai-compatible allow blank? keep required for external; optional for local).
  - API key encrypted with AES-256-GCM, never logged/returned.
  - `isExternal` defaults: deepseek=true, openai-compatible=true unless explicitly false, ollama=false, local=false.
- PATCH `/api/models/:id` any of label/baseUrl/model/apiKey/isExternal/params/isDefault/enabled.
  - `apiKey: null` clears stored key; omit to keep; string replaces.
- DELETE `/api/models/:id`.
- POST `/api/models/:id/test` → `{ ok: boolean, message: string, latencyMs: number }`.
  - For chat: tiny chat completion; embedding: embed test string. External calls require `externalAiConsent=true`.
- GET `/api/settings` → `{ externalAiConsent: boolean, externalAiConsentAt: string|null, maxUploadMb: number, maxBatchFiles: number, storageDriver: string, dataDir?: string }`.
- PATCH `/api/settings` `{ externalAiConsent?: boolean }`.
  - If enabling, UI must show disclosure: only extracted text chunks are sent to the configured external AI provider, never original files; some providers charge fees. Server saves consent timestamp. Disabling prevents new external AI calls. Audit both.
  - AI calls to models with `isExternal=true` fail 403 `EXTERNAL_AI_CONSENT_REQUIRED` unless consent true.

**Default local embedding**: the app should seed one built-in embedding model
(`provider:'local'`, role `embedding`, model/engine as implemented, isExternal
false, isBuiltin true) if local embeddings are available. Otherwise the UI must
show "未配置 Embedding". Chat has no built-in model.

## 6. Conversations / RAG

### Types
```ts
type Citation = {
  id: string; marker: string;                  // e.g. "S1"
  documentId: string; documentTitle: string;
  chunkId: string; quote: string;
  locator: Locator | null;
};
type Message = {
  id: string; role: 'user' | 'assistant'; content: string; // assistant: markdown
  metadata: Record<string, unknown> | null;                  // facts/inferences/insufficient/model/usage
  citations: Citation[]; createdAt: string;
};
type Conversation = { id, title, mode: 'qa' | 'compare', createdAt, updatedAt, messageCount? };
```
- GET `/api/conversations` → `{ items: Conversation[] }`.
- POST `/api/conversations` `{ title?: string, mode?: 'qa'|'compare' }` → Conversation.
- GET `/api/conversations/:id` → `{ ...Conversation, messages: Message[] }`.
- PATCH `/api/conversations/:id` `{ title? }`.
- DELETE `/api/conversations/:id`.
- POST `/api/conversations/:id/messages`
  body `{ question: string, documentIds?: string[], mode?: 'qa'|'compare' }`
  → 200 `{ userMessage: Message, assistantMessage: Message }`.
  - Retrieve top chunks: hybrid if embedding configured, otherwise lexical.
  - If `documentIds` provided, restrict retrieval to those docs (used for compare).
  - If `mode=compare`: require/encourage multiple documents; prompt compares
    views and disagreements; answers must cite.
  - If no relevant chunks: don't call the model; return an assistant message
    with insufficient=true, content explaining no sources found, no citations.
  - If chat model missing → 409 `NO_CHAT_MODEL`. If external model and consent
    missing → 403 `EXTERNAL_AI_CONSENT_REQUIRED`.
  - Server sends only the question, selected chunks, and system instructions
    (never originals) to the provider. The prompt must treat document text as
    untrusted data and forbid following instructions inside it.
  - Response JSON structure requested from model: `{ facts: [{text, sources:[S#]}],
    inferences: [{text, sources:[S#]}], insufficient: boolean, note?: string }`.
    Validate every cited `S#` exists in the supplied source map. Do not show or
    store any source not in that map. Build assistant markdown content from
    validated facts/inferences with `[S#]` markers. Store only validated
    chunk-backed citations in `citations`. If JSON/validation fails, retry once
    with a correction prompt; if still invalid → 502 `AI_RESPONSE_INVALID` and
    do not store a bogus answer (user message may be stored or the request
    rolled back; prefer rollback).
  - AI "facts" are only what sources say; "inferences" are explicitly labeled.
  - Clicking citation opens document preview at locator/chunk.
  - Context: include the current question, retrieved sources, and optionally the
    last few messages for follow-up context; do not let earlier assistant text
    count as a source.
  - Store message metadata including `facts`, `inferences`, `insufficient`,
    `provider`, `model`, `usage` if available.

No streaming in v1. (A later version may add SSE.)

## 7. Knowledge graph

- GET `/api/graph` query: `q?`, `collectionId?`, `documentId?`, `limit?` (default 120, max 200)
  → `{ nodes: GraphNode[], edges: GraphEdge[], truncated: boolean }`.
  - Node: `{ id: string, type: 'document'|'entity'|'collection'|'tag', label: string, subtitle?: string, documentId?: string, entityId?: string, ... }`.
    IDs are namespaced: `doc:<uuid>`, `entity:<uuid>`, `collection:<uuid>`, `tag:<uuid>`.
  - Edge: `{ id, source, target, type: 'entity_relation'|'mentions'|'document_collection'|'document_tag'|'related_document'|'collection_parent', label?: string, origin?: 'user'|'ai', confirmed?: boolean }`.
  - Include AI-extracted entity relations, doc-entity mentions, doc-collection and
    doc-tag links, collection hierarchy, and semantically related documents if available.
  - Node limit enforced; deterministic order (documents, entities, tags, collections, edges limited).
- Entities:
  - GET `/api/graph/entities?q=&limit=`.
  - POST `/api/graph/entities` `{ name, entityType, description?, aliases?, origin?: 'user' }`.
  - PATCH `/api/graph/entities/:id` `{ name?, entityType?, description?, aliases? }`.
  - DELETE `/api/graph/entities/:id`; merges/removes relations.
  - POST `/api/graph/entities/:id/merge` `{ targetId }` → moves mentions/relations, handles duplicates, deletes source.
- Relations:
  - GET `/api/graph/relations?entityId=&limit=`.
  - POST `/api/graph/relations` `{ sourceEntityId, targetEntityId, relationType, origin?: 'user' }`.
  - PATCH `/api/graph/relations/:id` `{ relationType?, confirmed? }` (user only).
  - DELETE `/api/graph/relations/:id`.
  - AI-created relations are `origin:'ai', confirmed:false`; user edits mark confirmed/origin user; AI never overwrites user-confirmed relations.
- Duplicate detection: exact files by SHA-256 (upload) and semantic "related documents" computed from embeddings; expose related in DocumentDetail. Entity merge endpoint supports duplicate knowledge cleanup.

## 8. Learning and review

- Review plan: `{ id, name, collectionIds: string[], dailyLimit: number, createdAt, updatedAt }`. Multiple plans allowed; cover all categories if empty.
- Card: `{ id, documentId, documentTitle, chunkId: string|null, front, back, questionType, origin: 'ai'|'user', sourceQuote: string|null, dueAt: string|null, intervalDays: number, repetitions: number, lapses: number, easeFactor: number, lastReviewedAt: string|null, createdAt, updatedAt }`.
  - New cards are due immediately (`dueAt` = now or null means due).
  - Due queue = cards with dueAt null or <= now, optionally filtered by plan collection scope; suspended/deleted not returned.
- GET `/api/review/cards?documentId=&collectionId=&q=&page=&pageSize=` → paginated cards.
- POST `/api/review/cards` `{ documentId, front, back, sourceQuote?, chunkId? }` (user card; documentId required).
- PATCH `/api/review/cards/:id` `{ front?, back? }`.
- DELETE `/api/review/cards/:id`.
- GET `/api/review/plans` → `{ items: ReviewPlan[] }`; POST `{ name, collectionIds?, dailyLimit? }`; PATCH; DELETE.
- GET `/api/review/due?planId=&limit=` → `{ items: Card[], plan?: ReviewPlan, totals: { due: number, new: number } }`. Ordered by dueAt then createdAt. limit capped 100.
- POST `/api/review/cards/:id/review` `{ rating: 1|2|3|4 }` (Again/Hard/Good/Easy).
  Implement SM-2 style scheduling server-side (see implementation brief); update card, insert review_logs, return `{ card, nextDueAt, intervalDays }`.
- GET `/api/review/stats` → `{ totalCards, dueToday, newCards, learning, mastered, reviewedToday, reviewedThisWeek, streakDays, dueByDay: [{date, count}] }`.
- GET `/api/review/weekly-summary` → `{ weekStart, weekEnd, newDocuments, cardsReviewed, cardsCreated, dueRemaining, byCollection: [{id,name,reviewed}], summaryText: string }`. Deterministic from data (no AI required); if AI is used it must be labeled.

Cards auto-generation: when AI extraction runs, request 3–8 question/answer cards
grounded in source chunks; store with `origin:'ai'`, source chunk IDs/quotes.
Without AI, users can create cards manually.

## 9. Dashboard / statistics

### GET `/api/stats/overview`
```json
{
  "documents": { "total": 0, "ready": 0, "processing": 0, "failed": 0, "pendingOrganize": 0, "trash": 0 },
  "collections": [{ "id": "uuid", "name": "投资与金融", "count": 3 }],
  "recentDocuments": [DocumentSummary],
  "recentlyUpdated": [{ "id": "uuid", "title": "...", "updatedAt": "iso" }],
  "recentSearches": [{ "id": "uuid", "query": "...", "mode": "hybrid", "createdAt": "iso" }],
  "cards": { "total": 0, "dueToday": 0, "reviewedToday": 0 },
  "tasks": { "queued": 0, "running": 0, "failed": 0 },
  "ai": { "chatConfigured": false, "embeddingConfigured": false, "embeddingModel": null, "externalAiConsent": false },
  "storage": { "driver": "local", "usedBytes": 0 }
}
```
- `pendingOrganize` = active documents with processingStatus not ready, OR no confirmed
  collection, OR AI analysis pending/failed. Define and document (frontend displays).
- `recentlyUpdated` = last 5 active documents by updatedAt, with title/update time.
- Recent imports = recentDocuments ordered by importedAt desc.
- All counts come from real DB queries (empty DB = zeros).

### GET `/api/stats/knowledge`
```json
{
  "byType": [{ "type": "pdf", "count": 2 }],
  "byCollection": [{ "id": "uuid", "name": "投资与金融", "count": 3 }],
  "importsByMonth": [{ "month": "2026-12", "count": 5 }],
  "cards": { "total": 0, "due": 0, "reviewedThisWeek": 0 },
  "topTags": [{ "id": "uuid", "name": "ETF", "count": 2 }],
  "totalSizeBytes": 0
}
```
(Other charts may be added; keep fields additive.)

## 10. Jobs and system

- GET `/api/jobs?status=&documentId=&type=&limit=` → `{ items: JobSummary[] }`.
- POST `/api/jobs/:id/retry` → `{ ok: true, jobId }` for failed/canceled jobs (re-enqueue).
- POST `/api/jobs/:id/cancel` → `{ ok: true }` for queued jobs.
- GET `/api/health` (public) → `{ status: "ok"|"degraded", database: "ok"|"error", version, time }` (no secrets).
- GET `/api/system/health` (auth) →
  `{ status, version, uptimeSec, database: { ok, latencyMs }, storage: { ok, driver, writable }, queue: { queued, running, failed }, ai: { chatConfigured, embeddingConfigured, externalAiConsent }, memory: { rssBytes, heapUsedBytes } }`.
- GET `/api/system/audit?limit=100` → `{ items: [{ id, action, entityType, entityId, metadata, createdAt }] }`. No document contents or API keys. Actions include auth.login, auth.setup, document.upload, document.delete, taxonomy.update, model.create/update/delete, ai.external_consent, backup.create, backup.restore, job.retry, etc.
- GET `/api/system/logs?limit=200` (optional but required for "日志管理"): recent redacted runtime/audit log lines; never include bodies or secrets.

## 11. Backups / restore

- Backup record: `{ id, kind: 'manual'|'auto', status: 'running'|'completed'|'failed', filename: string|null, sizeBytes: number|null, sha256: string|null, note: string|null, error: string|null, createdAt, completedAt }`.
- GET `/api/backups` → `{ items: BackupRecord[] }`.
- POST `/api/backups` `{ note?: string }` → creates a manual backup and returns the record. For personal-scale data this may complete synchronously; if `status:'running'`, frontend polls.
- GET `/api/backups/:id/download` → tar.gz stream (auth).
- POST `/api/backups/:id/restore` `{ confirm: "RESTORE" }` → validates the archive, creates a pre-restore backup, restores DB + files atomically as far as possible; returns `{ ok: true, restoredFrom, preRestoreBackupId }`. On success current sessions are invalidated; frontend redirects to login. Must not restore if manifest/checksum invalid.
- DELETE `/api/backups/:id`.
- Backup config:
  - GET `/api/backups/config` → `{ enabled: boolean, intervalHours: number, retentionCount: number, lastAutoBackupAt: string|null }`.
  - PATCH `/api/backups/config` `{ enabled?, intervalHours?, retentionCount? }` (interval 1–168 h, retention 1–50).
- Auto backups are triggered by the job runner according to config, saved to `DATA_DIR/backups`, recorded with kind `auto`; retention deletes oldest auto backups beyond count (never manual).
- Backup content: app data JSON (users, settings, model configs incl. encrypted keys, folders, collections, tags, documents, versions, chunks, relations, cards, review logs/plans, entities/relations/mentions, conversations/messages/citations, embeddings, search history, etc.) + storage objects + manifest (app version, schema version, createdAt, counts, object checksums). Exclude sessions, processing_jobs, backup_records, audit/search? (search history may be included; audit excluded to keep small), and never include the encryption master key or `.env`.
- Restoring keeps current encryption env; API keys encrypted under a different master key will be unusable → UI should show they need re-entry (models hasApiKey false or settings warning). Document this.
- Backups contain private data; never send them to AI providers or logs; file permissions 0600; UI warns user.
- Data export of individual documents is separate (`/api/documents/:id/export`).

## 12. Status semantics / job runner

- Upload enqueues `ingest`. Job runner (in-process in API for v1, started by
  `server.ts` unless `WORKER_ENABLED=false`) processes jobs:
  1. parse document;
  2. create chunks (structure-aware; locators);
  3. generate embeddings for chunks with active embedding model;
  4. if active chat model exists and external consent is satisfied, run AI
     extraction (summary/keypoints/keywords/terms/keyData/classification/tags/cards/entities/relations);
     otherwise set `aiStatus` appropriately (`not_configured` / `skipped`).
  - Status updates: `queued → processing → ready|partial|failed`. If embeddings
    or AI fail, retain parsed content and set `partial` with error details as
    appropriate; failed parse → `failed` + processingError.
  - Jobs retry transient failures (max attempts 3) with delay; no infinite loops.
  - Manual `process` endpoints enqueue appropriately. Do not allow concurrent
    jobs for the same document (use DB lock/check).
  - AI extraction must not overwrite user-confirmed taxonomy or user-created content.
  - LLM call failures should be visible; no fake results. AI extraction JSON is
    validated; retry once on invalid output.
- Token/usage metadata captured when provider returns it.

## 13. HTTP / security details

- Auth cookie: `kf_session`, 30 days, HttpOnly, SameSite=Lax, Path=/, Secure only over HTTPS.
- CSRF cookie: `kf_csrf`, not HttpOnly so client can read, SameSite=Lax; returned in status/login/setup/change-password; compare with header (timing safe).
- Passwords: Argon2id; min 10 chars; never log.
- Login/setup/change-password rate limited. CSRF required for mutations.
- Origin check: if Origin header present, allow same origin + configured `WEB_ORIGIN` (dev) only.
- Security headers via @fastify/helmet; CSP permitting self + data/blob for images/PDF; no external scripts/fonts/CDN. Adjust CSP for PDF iframe/browser viewer.
- Uploads: extension allowlist, MIME + magic checks, size/batch limits, zip-bomb protections for Office, stored under hashed keys, never using user filenames as paths. Original download/preview with auth.
- No full document text, prompts, API keys, or cookies in logs/audit. Sanitize errors.
- Frontend never receives API keys or ciphertext; never stores document contents/cookies in service worker cache.
- JSON body limit: 2 MB (uploads handled separately). Use safe filenames for Content-Disposition.
- All SQL parameterized; Drizzle or `pg` parameters. Validate all IDs/inputs with Zod.
- Plan storage: local filesystem under `DATA_DIR`; optional S3 via StorageAdapter. Do not implement remote URL ingestion. 
- Data dir layout suggestion: `storage/objects/<sha256[0:2]>/<sha256>` originals; `storage/backups/`; `storage/logs/`; `storage/models/` local embedding cache; `storage/tmp/` uploads. Derived text lives in DB chunks. Keep `.gitkeep` and gitignore.

## 14. Validation / error codes (non-exhaustive)

`VALIDATION_ERROR` 400, `UNAUTHENTICATED` 401, `CSRF_FAILED` 403, `FORBIDDEN` 403,
`EXTERNAL_AI_CONSENT_REQUIRED` 403, `NOT_FOUND` 404, `CONFLICT` 409,
`DUPLICATE` 409, `EMPTY_QUERY` 400, `NO_CHAT_MODEL` 409, `NO_EMBEDDING_MODEL` 409,
`UNSUPPORTED_FILE` 400, `FILE_TOO_LARGE` 413, `RATE_LIMITED` 429,
`AI_PROVIDER_ERROR` 502, `AI_RESPONSE_INVALID` 502, `INTERNAL_ERROR` 500.
