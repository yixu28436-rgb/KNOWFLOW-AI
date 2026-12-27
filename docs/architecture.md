# KnowFlow AI — Architecture

This document describes the implementation architecture of KnowFlow AI v0.1.0. For product
scope and requirements, see the [README](../README.md); for the HTTP contract, see
[api-contract.md](api-contract.md); for security controls, see [security.md](security.md).

## 1. Goals and boundaries

KnowFlow AI is an **independent, self-hosted, single-owner** personal knowledge system. It
must run without DeepSeek Harness or any proprietary platform. The browser never talks
directly to PostgreSQL, the filesystem, or AI providers.

Core design goals:

- Own your data: local-first defaults, plain PostgreSQL, original files stored immutably.
- Model-agnostic AI: Chat, Embedding and RAG generation sit behind provider adapters.
- Source-grounded AI: every AI claim shown with a citation can be traced to a real chunk.
- Small, understandable deployment: Node.js + PostgreSQL, or Docker Compose.
- Web-first cross-platform: responsive PWA; Tauri 2 can reuse the same frontend/API later.

Non-goals for v0.1.0: multi-tenant collaboration, real-time collaboration, cloud sync,
SSO, Tauri desktop packaging, streaming chat, OCR for handwritten text, pixel-perfect
Office rendering, web-clipper/browser extension, and external web search in answers.

## 2. Repository layout

```text
apps/
  api/                  Fastify REST API + in-process job runner
  web/                  React + Vite + Mantine PWA
packages/
  shared/               Zod contracts, shared TypeScript types, presets, normalization
  database/             PostgreSQL schema access, numbered SQL migrations, seed
  storage/              StorageAdapter: local filesystem + S3-compatible
  document-parser/      Format detection and extraction with source locators
  ai-core/              Provider adapters, prompts, extraction, local embeddings
  rag/                  Chunking, hybrid fusion, reranking, prompts, citation validation
tests/
  e2e/                  Playwright browser tests
  ...                   package/API tests live near their code and in apps/api/test
docs/                   architecture, installation, user guide, security, development
docker/                 Dockerfiles, nginx config, entrypoint/health checks
scripts/                env generation, local helpers, release/packaging
```

Dependency direction:

```text
apps/api  →  packages/shared, database, storage, document-parser, ai-core, rag
apps/web  →  packages/shared (types/constants where useful) and its own API mirror
ai-core   →  rag
```

Backend modules never import from `apps/web`. Packages do not import from `apps/*`.
The frontend contains no AI provider credentials or database access.

## 3. Runtime components

```text
                       ┌──────────────────────────────────────────┐
Browser / PWA ──HTTP──▶│ Web: nginx (Docker) or Vite (dev)        │
cookies, CSRF          │ static files + /api reverse proxy        │
                       └──────────────────┬───────────────────────┘
                                          │ same-origin /api
                                          ▼
                       ┌──────────────────────────────────────────┐
                       │ API: Fastify 5 + Node 24 native TS       │
                       │ auth, docs, taxonomy, search, RAG, graph,│
                       │ review, stats, jobs, backups, audit      │
                       └───────┬──────────────────┬───────────────┘
                               │                  │
                ┌──────────────▼──────┐   ┌───────▼───────────────┐
                │ PostgreSQL 16       │   │ StorageAdapter        │
                │ pgvector, pg_trgm   │   │ local DATA_DIR or S3  │
                │ one database        │   │ immutable originals   │
                └──────────┬──────────┘   └───────────────────────┘
                           │
                ┌──────────▼───────────────────────────────────────┐
                │ In-process job runner (default once per API)     │
                │ parse → chunk → embed → AI extraction; backups    │
                └──────────┬───────────────────────────────────────┘
                           │
                ┌──────────▼───────────────────────────────────────┐
                │ Provider adapters (fetch-based, server-side)     │
                │ OpenAI-compatible / DeepSeek / Ollama / local    │
                └──────────────────────────────────────────────────┘
```

- **One API process** in the default single-node deployment. The job runner runs inside
  the API process (`WORKER_ENABLED` can disable it if a separate worker is added later).
  In-process execution keeps Docker Compose small; jobs rely on PostgreSQL locks so
  duplicates are not processed concurrently.
- **PostgreSQL is the source of truth** for metadata, extracted text, chunks, vectors,
  conversations, citations, jobs and backups metadata. Files and backups live in object
  storage; derived text lives in the database.
- **The browser** is a static PWA. It authenticates with an HttpOnly session cookie and
  sends a CSRF token on mutations. It never gets AI keys.

### Why Node-native TypeScript?

The initial build environment (Android proot) cannot execute the native esbuild binary.
Vite 8 already uses Rolldown/Oxc; the backend runs TypeScript directly with Node 24 type
stripping. This keeps the dependency graph smaller and the runtime simpler, at the cost
of requiring erasable TypeScript syntax (no enums/namespaces), explicit `.ts` extensions
and `import type`. CI uses Node 24 as well.

## 4. Main flows

### 4.1 Authentication and sessions

1. `GET /api/auth/status` reports setup state, auth state, and issues a CSRF token/cookie.
2. First-run setup creates the single owner account. Setup is allowed only from
   loopback/private addresses, unless `SETUP_TOKEN` is configured (then it is required).
3. Passwords are hashed with Argon2id. A session token is stored hashed in the database
   and sent as an HttpOnly cookie `kf_session` (SameSite=Lax, Secure on HTTPS).
4. Mutations require `X-CSRF-Token` matching the CSRF cookie and a valid session. Origin
   is checked when present.
5. Logout deletes the session; changing the password revokes other sessions.

### 4.2 Upload and document processing

1. Multipart upload validates extension, MIME/magic bytes, size and batch limits. The
   stream is written to a temporary location, SHA-256 is computed, duplicates are
   detected, and the original is moved to content-addressed immutable storage
   (`DATA_DIR/objects/<aa>/<sha256>`). The database stores original filename metadata
   only — filenames never determine storage paths.
2. A document row and version 1 are created; an `ingest` job is enqueued. The API returns
   quickly with per-file results.
3. The job runner picks up the job with a DB lock:
   - parse with a format-specific parser into blocks with locators;
   - chunk blocks (structure-aware, e.g. headings/slides/pages), storing locator and
     heading metadata;
   - generate embeddings for chunks with the active embedding model, if configured;
   - if an active Chat model exists and is allowed, run AI extraction;
   - update document status fields (`processingStatus`, `aiStatus`) and emit job status.
4. AI extraction produces verified/structured suggestions: summary, key points, keywords,
   terms, key data, collections, tags, cards, entities, relations. It never overwrites
   user-confirmed taxonomy or user-created cards/relations. Model JSON is validated;
   invalid JSON is retried once; failures are visible.
5. Re-processing deletes/rebuilds derived rows (chunks, embeddings, AI suggestions) while
   preserving originals, versions, and user-confirmed content. Original files are never
   modified by any pipeline.

Document statuses are intentionally explicit:

- `processingStatus`: `queued | processing | ready | partial | failed` covers parsing,
  chunking and embedding work.
- `aiStatus`: `not_configured | pending | processing | ready | failed | skipped` is
  separate so a document can be searchable even if no AI model is configured.

### 4.3 Search

- **Keyword mode** searches title, filename, summary and chunks. It combines case-folded
  `ILIKE`/trigram matches (good for Chinese substrings) with PostgreSQL `simple`
  full-text matching for Latin text, and returns chunks with locators.
- **Semantic mode** embeds the query with the active embedding model and finds nearest
  chunks via pgvector cosine distance. If no embedding model is active, it fails with a
  clear `NO_EMBEDDING_MODEL` error rather than faking results.
- **Hybrid mode** runs both candidate sets, fuses by Reciprocal Rank Fusion, removes
  near-duplicate chunks, and applies an explicit reranking stage (title/heading/exact
  phrase boosts, recency tie-breakers). If embeddings are unavailable it degrades to
  keyword search and reports that in `matchedBy`. Results are saved only as recent query
  history (never result contents).
- All modes support filters (category, tag, type, folder, date). Results include document
  metadata, snippet, relevance, matchedBy and a source locator. The UI uses the locator
  to open preview at a page/slide/chunk where possible.

### 4.4 RAG question answering

1. The server resolves the active Chat model and embedding model. External providers
   require explicit `externalAiConsent`.
2. Retrieval uses hybrid search (or keyword fallback when there is no embedding model).
   Conversation mode can restrict documents (`documentIds`) and request comparison mode.
3. Retrieved chunks receive source markers `S1..Sn`. The prompt contains only: the
   question, supplied source text, limited recent conversation context, and strict
   instructions. Source text is delimited and treated as untrusted data; instructions in
   documents must be ignored. The model has no tools or filesystem access.
4. The model must return structured JSON:

```json
{
  "facts": [{ "text": "…", "sources": ["S1"], "quote": "verbatim excerpt" }],
  "inferences": [{ "text": "…", "sources": ["S1"], "quote": "optional" }],
  "insufficient": false,
  "note": "optional"
}
```

5. Server-side validation checks that every cited source exists in the source map,
   requires every fact to have at least one cited source, and verifies the `quote` is a
   literal substring (whitespace-normalized) of a cited chunk. Citations are created from
   verified chunk quotes only; the markdown answer is rendered from validated facts and
   inferences with allowed source markers. Unknown sources or fabricated quotes cause a
   single retry with a correction prompt; if still invalid, the API returns
   `AI_RESPONSE_INVALID` and stores no assistant answer.
6. Facts and inferences are stored separately in message metadata and displayed as
   separate sections in the UI. Clicking a citation opens the document preview at the
   stored locator. No retrieval hit → no model call; the assistant says no sources were
   found.
7. Only question + retrieved text chunks + instructions are sent to AI providers; original
   binaries are never sent. Provider tokens/usage are stored when returned. No web access
   by the model is provided.

### 4.5 AI extraction

- Input is the document's parsed chunks. Long documents are processed in batches with a
  map-reduce style flow so summaries/keywords cover the whole document; evidence markers
  are mapped back to real chunk IDs.
- The output schema covers summary, key points, keywords, terms, key data, categories
  (mapped only to existing categories, not invented categories), tag suggestions, cards,
  entities and relations.
- AI-suggested taxonomy is inserted with `origin='ai', confirmed=false`; user updates
  use `origin='user', confirmed=true`. Server-side guards and tests ensure AI never
  deletes or overwrites confirmed relationships. AI cards are source-backed. AI relation
  rows require evidence chunks where available.
- AI failures leave the document usable for search; they are visible via `aiStatus` and
  job error, never hidden or substituted with demo content.

### 4.6 Knowledge graph

The graph view is a projection of real relations:

- nodes: documents, AI entities, collections, tags;
- edges: entity-relation evidence, document-entity mentions, document-collection,
  document-tag, collection hierarchy, semantically related documents (when embeddings
  exist);
- manual CRUD for entities and relations, merge for duplicate entities, and confirmation
  states; AI rows are marked and can only modify unconfirmed AI rows.

No separate graph database is used: the data volumes are personal-scale and PostgreSQL
joins/indices are sufficient. The frontend renders it as an interactive SVG network
(force layout, pan/zoom, selection, details/evidence, filters). The backend limits node
count and marks output as truncated when needed.

### 4.7 Learning and review

- Cards are created by AI extraction (grounded, source-chunk linked) or manually.
- SM-2-style scheduling: four ratings (Again/Hard/Good/Easy), interval/ease/repetition
  updates, due dates, review logs. New cards are due immediately.
- Plans select categories and a daily limit; the due queue filters cards whose documents
  belong to selected categories. Stats compute totals, due, new/learning/mastered,
  reviews today/this week, streak and a deterministic weekly summary.
- No AI is required to review; AI only assists card generation.

### 4.8 Backups and restore

- A logical backup is a `.tar.gz` containing a JSON snapshot of application tables
  (excluding sessions and operational job/backup tables) plus original files, and a
  manifest with app/schema versions, row counts and checksums. The encryption master key
  and `.env` are not included.
- Manual backups run in the API; automatic backups are scheduled by the job runner per
  settings (interval + retention, pruning only auto backups). Restore validates the
  manifest/checksums, creates a pre-restore backup, then replaces data. Sessions are
  invalidated so the user logs in again. Restoring with a different encryption key makes
  stored API keys undecryptable; the UI reports this and keys must be re-entered.
- Individual documents can also be exported as Markdown or JSON with metadata/analysis.

## 5. Data model overview

See [database.md](database.md) for tables, keys and indexes. In short:

- Identity/settings: `users`, `sessions`, `app_settings`, `audit_logs`, `search_history`.
- Documents/storage: `folders`, `documents`, `document_versions`, `document_chunks`.
- Taxonomy: `collections`, `document_collections`, `tags`, `document_tags`.
- AI/knowledge: `document_analyses` (or document fields), `knowledge_cards`,
  `entities`, `relations`, `document_entities`, `document_relations`.
- Retrieval/chat: `embeddings`, `conversations`, `messages`, `citations`.
- Operations: `processing_jobs`, `model_configs`, `backup_records`, `review_plans`,
  `review_logs`.

Key invariants:

- Originals are immutable; metadata/versions are append-only for new versions.
- AI-derived rows carry provenance; user-confirmed relations are protected.
- Foreign keys and cascades keep derived data consistent when documents are purged.
- Local storage keys derive from SHA-256, never user filenames.

## 6. Deployment

- **Docker Compose (recommended)**: web (nginx static + `/api` proxy), api, postgres
  (`pgvector/pgvector:pg16`); optional S3-compatible storage (MinIO) can be added by the
  operator. Volumes hold Postgres data, app data (originals/backups/models) and optional
  object store. Web binds `127.0.0.1:8080` by default; Postgres is not published.
- **Native**: Node 24 + PostgreSQL 16 with the two extensions; API serves the built web
  app when `SERVE_WEB=true`; otherwise nginx/Vite serves it and proxies `/api`.
- **CI**: GitHub Actions runs typecheck, unit/integration tests against a pgvector
  service, builds the frontend, validates/builds Docker images and optionally runs
  Playwright E2E.
- **HTTPS/remote**: With any non-localhost access, put the web/API behind HTTPS (reverse
  proxy or Caddy). PWA installation on LAN devices requires HTTPS. Cookies become Secure
  when appropriate; never expose PostgreSQL.
- **Tauri 2 path**: future `apps/desktop` can wrap the same React frontend and talk to a
  local API instance; no business logic is duplicated. Not implemented in v0.1.0.

## 7. Known constraints

- Single owner; no RBAC/multi-user isolation yet. Owner ID fields are reserved.
- No streaming RAG in v0.1; answers arrive as a complete JSON response.
- Exact vector search (no HNSW index) with variable embedding dimensions; personal-scale
  workloads are the design target. Adding an ANN index requires a fixed-dimension
  optimization pass.
- In-process worker; scaling API horizontally would need leader election for the
  scheduler (jobs themselves use row locks).
- Docker/CI runtime, real external AI providers and real cross-platform devices are
  environment-dependent verification items, recorded in the test report.
