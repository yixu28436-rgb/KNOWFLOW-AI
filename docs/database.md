# Database Design

KnowFlow AI uses **PostgreSQL 16** with the **pgvector** (0.6+) and **pg_trgm** extensions.
The reference implementation manages schema changes through numbered SQL migrations in
`packages/database/migrations/` and typed access/queries via Drizzle ORM plus parameterized
`pg` queries where needed.

The database stores metadata, extracted text, chunks, vectors, taxonomy, AI-derived
knowledge, conversations/citations, review data and operational records. **Original files
are not stored in PostgreSQL**; they live in immutable content-addressed object storage
(see [architecture.md](architecture.md)).

## Tables (28 application tables + `schema_migrations`)

### Identity, settings and audit

| Table | Purpose |
| --- | --- |
| `users` | Single-owner account: username, Argon2id password hash, role, timestamps. Username unique case-insensitively. |
| `sessions` | Server-side sessions: token hash, CSRF hash, user agent/IP metadata, expiry and last-seen. Cascades on user delete. |
| `app_settings` | Key/value JSON settings: e.g. external AI consent, backup configuration. No API keys here. |
| `audit_logs` | Security/operational audit metadata: action, entity type/ID, small metadata, timestamp. Never document text, prompts or keys. |
| `search_history` | Recent search queries/mode (never results); user can clear. |
| `schema_migrations` | Applied migration version, name, checksum, timestamp. |

### Documents, files and parsing

| Table | Purpose |
| --- | --- |
| `folders` | Multi-level virtual folders (self-referencing parent), unique name per parent. Used for file organization; separate from knowledge categories. |
| `file_objects` | Content-addressed original object: SHA-256, size, MIME, storage key. Dedupe/reuse; immutable. |
| `documents` | Current document metadata/record: title, original filename, extension/MIME, folder, source, imported/updated timestamps, SHA-256, size, current file object/version, soft-delete timestamp; AI fields (summary, key_points, keywords, terms, key_data, analysis_model, analyzed_at, ai_metadata); status fields (`processing_status`, `ai_status`, `embedding_status`), errors and parse warnings. |
| `document_versions` | Version history: version number, file object, original filename, size, SHA-256, MIME, current flag. One current version per document (partial unique index). Older versions are retained. |
| `document_chunks` | Parsed/chunked content: chunk index, content, token count, char offsets, locator JSONB (page/slide/sheet/row/line/paragraph/heading), heading path, content hash, optional `tsvector` for Latin full-text. Unique (version, chunk index). |

When a document is re-parsed/re-processed, chunks/embeddings and AI-suggested derived data
are rebuilt for the active version; original files and old versions remain untouched.

### Knowledge taxonomy

| Table | Purpose |
| --- | --- |
| `collections` | Hierarchical knowledge categories (multi-level, self-referencing), name/description/system flag/order. 27 preset categories (5 roots + 22 children) seeded idempotently; users can add/edit. |
| `document_collections` | Many-to-many document categories with `origin` (`user`/`ai`), `confirmed` and optional confidence. Unique per pair. |
| `tags` | Normalized tag names (unique). |
| `document_tags` | Many-to-many document tags with `origin`, `confirmed`, confidence. Unique per pair. |

AI may add `origin='ai', confirmed=false` rows; user confirmation sets
`origin='user', confirmed=true`. AI code must never update/delete confirmed rows.

### AI-derived knowledge and relationships

| Table | Purpose |
| --- | --- |
| `knowledge_cards` | Review cards: front/back, question type, origin, source chunk/quote, due date, interval, repetitions, lapses, ease factor, suspension, timestamps. Cascades with document. |
| `entities` | Knowledge-graph entities: name, normalized name, type, description, aliases JSONB, origin, confirmed. Trigram-indexed name. |
| `relations` | Entity-to-entity relations: type, evidence chunk/document, confidence, origin, confirmed. Cascades when entities are deleted. |
| `document_entity_mentions` | Document ↔ entity links produced by extraction; cascades with document/entity. |
| `review_plans`, `review_plan_collections` | Study plans with a daily limit and category scope (many-to-many). |
| `review_logs` | Per-review SM-2 result: rating, timestamps, interval, ease, repetitions, lapses, due date. |

Related documents can be computed from shared entities/vectors and returned by the
document detail service; they are not a separate materialized table in v0.1.

### Retrieval and conversations

| Table | Purpose |
| --- | --- |
| `embeddings` | Per-chunk vector for a model config: `vector` column (variable dimensions), dimensions, content hash, timestamps. Unique (chunk, model config). Cascades with chunk/model deletion. |
| `conversations` | Chat conversations: title, mode (`qa`/`compare`), timestamps. |
| `messages` | User/assistant messages: content, metadata JSON (facts/inferences/insufficient/model/usage), timestamps; ordered per conversation. |
| `citations` | Server-verified citations per message: marker, document, chunk, quote, locator, verified flag, rank. Only validated chunk-backed citations are stored. |

Vector dimensions are not fixed in the schema so models can change; changing the active
embedding model requires regenerating embeddings under a new model config. Search uses
exact cosine ordering for personal-scale data; an ANN index can be added later if the
active model/dimension is fixed.

### Operations

| Table | Purpose |
| --- | --- |
| `processing_jobs` | DB-backed job queue: type (`ingest`/`ai`/`embedding`/`backup`/`maintenance`), status, progress, attempts/max, payload, stage, errors, run-after, lock owner/time, timestamps. Partial unique index prevents two active jobs per document. |
| `model_configs` | Chat/embedding provider configurations: role, provider, label, base URL, model, encrypted API key ciphertext, key version, params, external flag, enabled/default flags, builtin flag. One default per role (partial unique index). |
| `backup_records` | Manual/auto backup metadata: status, filename/path, size, SHA-256, note/error, app/schema versions, timestamps. |

## Relationships (simplified)

```text
folders ─┬─< folders
         └─< documents >── file_objects
                  │  └── current_version ──< document_versions >── file_objects
                  ├──< document_chunks >── embeddings >── model_configs
                  ├──< document_collections >── collections (self-parenting)
                  ├──< document_tags >── tags
                  ├──< knowledge_cards >── review_logs
                  ├──< document_entity_mentions >── entities
                  ├──< processing_jobs
                  └──< citations >── document_chunks ; messages >── conversations
relations ── entities (source/target) ; evidence chunk/document
review_plans ──< review_plan_collections >── collections
```

- Deleting a document cascades to its chunks, embeddings, cards, citations, versions and
  taxonomy links; originals are garbage-collected only when no object references remain.
- Recycle bin uses `documents.deleted_at`; permanent purge requires explicit API
  confirmation. Backups retain copies until their own retention.
- User confirmation protection is enforced in service logic (and covered by tests); the
  API never overwrites confirmed taxonomy/relations from AI.

## Indexes and invariants

- Primary keys: UUID (application/database generated), stable.
- Unique constraints: `file_objects(sha256)`, `users(lower(username))`, folder/collection
  name per parent, `document_versions` current version per document, tag normalized name,
  `embeddings(chunk_id, model_config_id)`, job active-document uniqueness, default model
  per role (partial), review plan collection pair, etc.
- Full-text/trigram GIN indexes on document title/original filename/summary, chunk content,
  chunk search vector and entity name.
- Query indexes: folder/document status/imported/updated, collection filters, job queue,
  due cards, review logs, citations, model role, audit timestamps.
- Foreign keys with cascade/restrict choices keep derived data consistent; `documents`
  references current version and versions reference documents (cycle handled in service
  deletion logic).
- Original files and versions are never overwritten by AI; new versions create new rows
  and objects. Rename/move updates metadata only.

## Migrations and seeds

- Files: `0001_core.sql` (identity/settings/audit/taxonomy/models/jobs/backups),
  `0002_documents.sql` (file objects/versions/documents/chunks), `0003_knowledge.sql`
  (cards/review/entities/relations/mentions), `0004_embeddings.sql`, `0005_conversations.sql`.
- Runner: `pnpm db:migrate` → `node packages/database/src/migrate.ts`; it applies pending
  migrations in order and records version/checksum. Never edit an applied migration; add
  a new numbered one. Docker runs it automatically when `AUTO_MIGRATE=true`.
- Seed: `pnpm db:seed` inserts 27 categories and the built-in local embedding model
  idempotently. It does not seed users, documents or demo content.
- Tests run against `TEST_DATABASE_URL` and never touch the dev database. QA/browser tests
  use a dedicated `knowflow_e2e` database.

## Backup/restore representation

Backups are application-level archives (`.tar.gz`) containing a JSON snapshot of the
application tables plus original object files and a manifest (app/schema versions, row
counts, checksums). The schema is not restored with `pg_dump`; rows and files are restored
through the backup/restore service in a controlled flow with a pre-restore backup.
Sessions and operational backup/job metadata are excluded; encrypted model keys are
included, the master encryption key is not. See [architecture.md](architecture.md) and
[installation.md](installation.md).

## Notes and limits

- The DB is designed for a **single owner**. Owner/user extension points are reserved, but
  no row-level multi-user isolation exists in v0.1.
- Exact vector search (no HNSW/IVFFlat index) is deliberate for variable model dimensions
  at personal scale; re-embedding is required when changing embedding models.
- Search history contains query text; treat the DB as private data. Backups and logs also
  require protection.
- This document reflects the v0.1 schema at delivery; the migrations and tests are the
  source of truth.
