# KnowFlow AI API (`@knowflow/api`)

Fastify 5 + PostgreSQL 16 (pgvector, pg_trgm) backend for KnowFlow AI. Runs on
Node 24's native TypeScript execution — **no build step, no tsx/esbuild**.

```bash
# from the repo root (loads repo-root .env when present; env vars win)
node apps/api/src/server.ts          # or: pnpm --filter @knowflow/api start
# default: http://127.0.0.1:8787, worker runs in-process
```

The HTTP/JSON contract is `docs/api-contract.md`; this file documents runtime
behavior, environment, data safety and test operation.

## Environment

Secrets are never logged or returned. `.env` at the repo root is optional
(containers pass env vars); explicit environment variables override it.

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` enables HSTS and Secure cookies for non-loopback hosts |
| `HOST` / `PORT` | `127.0.0.1` / `8787` | |
| `WEB_ORIGIN` | `http://localhost:5173` | comma-separated allowed browser origins (same-host origins always allowed) |
| `TRUST_PROXY` | `false` | set `true` behind nginx so IP/protocol/rate-limit use `X-Forwarded-*` |
| `DATABASE_URL` | — | required (PostgreSQL 16 + `vector` + `pg_trgm`; extensions must already exist) |
| `APP_ENCRYPTION_KEY` | — | 32-byte base64 master key for AES-256-GCM model API keys. Never stored in DB/backups; losing it makes saved keys unusable (`keyUnusable:true`) |
| `SESSION_SECRET` | — | ≥16 chars; HMAC key for session/CSRF token hashes |
| `SETUP_TOKEN` | empty | when set, first-run setup requires it; when empty, setup is only allowed from loopback/private addresses |
| `DATA_DIR` | `./storage` | relative to repo root; dirs `objects/ backups/ logs/ tmp/ models/` (0700, files 0600) |
| `STORAGE_DRIVER` | `local` | `local` or `s3`; S3 uses `S3_ENDPOINT/REGION/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY/FORCE_PATH_STYLE` |
| `SERVE_WEB` / `WEB_DIST_DIR` | `false` / `apps/web/dist` | serve the built PWA with SPA fallback |
| `AUTO_MIGRATE` | `true` | on boot run migrations + idempotent seed (presets, settings, builtin local embedding row) |
| `WORKER_ENABLED` / `WORKER_CONCURRENCY` / `WORKER_POLL_MS` | `true` / `2` / `1000` | in-process job worker |
| `LOCAL_EMBEDDING_ENABLED` | `true` | seed the builtin `local` embedding model once (cache under `DATA_DIR/models`); `false` skips seeding (useful for E2E). Deleting the row is not undone by later boots |
| `APP_TIMEZONE` | `Asia/Shanghai` | pinned per DB session; review day/week boundaries and date grouping use it |
| `MAX_UPLOAD_MB` / `MAX_BATCH_FILES` | `100` / `20` | |
| `RATE_LIMIT_DISABLED` | `false` | **ignored in production**; auth routes limit 20 per 5 min per IP (`AUTH_RATE_LIMIT_MAX`) |
| `LOG_LEVEL` | `info` | pino; request logging is disabled; only explicit redacted events are logged |

First boot on an empty database: `AUTO_MIGRATE=true` creates the schema
(`packages/database/migrations/NNNN_*.sql`), seeds 27 preset collections with
stable UUIDs, default settings and the builtin `Xenova/bge-small-zh-v1.5`
embedding model. `AUTO_MIGRATE=false` skips this (useful for tests).

## Security model (summary)

- Single owner account; Argon2id passwords (min 10 chars); server-side sessions
  stored as HMAC hashes; cookie `kf_session` HttpOnly/SameSite=Lax/30d, Secure
  over HTTPS (and in production on non-loopback hosts; loopback HTTP stays usable).
- CSRF: `kf_csrf` cookie + `X-CSRF-Token` header on every `POST/PUT/PATCH/DELETE`
  (including setup/login). Tokens rotate on setup/login/change-password. When
  authenticated the token is also bound to the session. `Origin`, if present,
  must be same-host or a configured `WEB_ORIGIN`.
- API keys are AES-256-GCM encrypted (`v1.<iv>.<tag>.<ciphertext>`, AAD fixed);
  responses expose only `hasApiKey` / `keyUnusable`. External providers require
  `externalAiConsent=true` (403 `EXTERNAL_AI_CONSENT_REQUIRED` otherwise);
  external calls are audited with metadata only (provider/model/chunk counts/chars).
- Uploads: extension allowlist + magic bytes; OOXML ZIP guards (entry count,
  uncompressed size, compression ratio, required parts); size/batch limits;
  content-addressed keys (`objects/<sha[0:2]>/<sha256>`), never user filenames;
  SHA-256 dedupe across active documents.
- Audit/logs never contain document text, prompts, API keys, cookies or bodies.
  `/api/system/logs` is an in-memory ring buffer of redacted event lines.
- Helmet CSP allows self + data/blob for images/PDF iframes; `upgrade-insecure-requests`
  is intentionally off so local HTTP deployments work (use HTTPS + HSTS in production).

## Jobs / processing pipeline

- `processing_jobs` is the queue; claimed with `FOR UPDATE SKIP LOCKED`; partial
  unique index guarantees **one active (queued/running) job per document**
  (API returns 409 CONFLICT instead of stacking). Retries: max 3 attempts with
  2s/10s/30s backoff for transient failures; parse/config/validation errors are
  non-retryable. Stale `running` rows (>30 min) are recovered on worker start.
- `ingest`: clear derived data (chunks/embeddings/AI cards/unconfirmed AI
  taxonomy/mentions/unconfirmed AI relations) while **preserving user-confirmed
  taxonomy (`origin='user'`/`confirmed=true`), user-owned cards and confirmed/user
  relations** → parse (parser package) → chunk (rag package) → embeddings (if a
  default embedding model is active) → AI extraction (if a default chat model is
  active and external consent is satisfied) → statuses.
- `ai` / `embedding` modes re-run only that stage on the current chunks.
- Status semantics: parse failure → `failed` + clear `processingError`; empty
  text/scanned-without-text → `failed` (no fake readiness); embedding/AI failures
  → `partial` + `aiStatus`/`embeddingStatus='failed'` + `processingError`, with the
  previous AI analysis retained (AI re-runs replace unconfirmed data transactionally
  on success only). Missing model → `not_configured`; external model without
  consent → `skipped` (no error for full ingest; 403/409 for explicit modes/RAG).
- Graceful shutdown: `SIGINT/SIGTERM` stops claiming, waits for in-flight jobs,
  closes HTTP and the DB pool.

## Documents: versions, file streaming, export

- Originals are immutable per version (`document_versions` + `file_objects`);
  a new version adds a row and moves the current pointer. The old version's
  bytes/row are retained. Chunks are stored only for the current version (old
  chunks removed on ingest; old version files remain).
- `documents.originalFilename` (and `extension`, `mimeType`, `sizeBytes`) always
  describes the **current version** (consistent with `/file` bytes and
  `Content-Disposition`). `GET /api/documents/:id` exposes `versions[]` with each
  version's `originalFilename`, `sha256`, `isCurrent`.
- `GET /api/documents/:id/file` streams the current original with single-range
  `Range` support (206/416), `Content-Disposition` inline unless `?download=1`,
  `Cache-Control: private, max-age=0`, `X-Content-Type-Options: nosniff`.
- Trash → restore → permanent purge: soft delete cancels queued jobs; purge
  cascades derived rows and removes objects only when no document/version still
  references them. Trashed documents are excluded from lists/search/due queues.
- Export: `?format=md|json` downloads metadata, AI analysis and current chunks.

## Search and RAG

- Keyword: title/filename ILIKE + chunk ILIKE/trigram + simple tsvector
  (current version chunks only); title-only hits are emitted only when no chunk
  matches. `total` is exact. Semantic: pgvector cosine over the active embedding
  model (`409 NO_EMBEDDING_MODEL` when none). Hybrid: RRF (k=60) + explicit
  heuristic rerank (title/phrase/semantic boosts); if no embedding model/consent
  or the embedding call fails it degrades to keyword and reports
  `mode:'keyword'` (matchedBy reflects actual). Semantic/hybrid `total` is the
  candidate-pool size (≤200 / fused ≤120), not an exact count.
- Every successful search is stored in `search_history` (query/mode/time only;
  last 200 kept; clearable). Search filters `collectionId`/`tagId` use confirmed
  relations only. Dates: `from`/`to` compare against `imported_at` (date-only
  bounds are treated as UTC midnight; `to` inclusive).
- RAG: retrieve top chunks (term-based lexical + semantic, fused; lexical-only
  when embeddings unavailable/consent missing) restricted to `documentIds` when
  given. No sources ⇒ assistant message `insufficient:true`, **no model call**.
  Otherwise `generateRagAnswer` from `@knowflow/ai-core` (prompt + JSON validation
  + 1 correction retry); the API re-verifies every cited marker/chunk/doc/quote
  against its own source map before storing. Invalid output ⇒ 502
  `AI_RESPONSE_INVALID`, nothing stored (user message rolled back). Facts and
  inferences stay separate in message metadata; citations are server-built.
- Conversation history sent to the model is truncated; it is never a citable
  source. Originals are never sent to AI providers.

## Backups and restore

- Archive (`DATA_DIR/backups/knowflow-backup-<ts>-<kind>-<id8>.tar.gz`, 0600):
  `manifest.json` (format/version, app + schema version, applied migrations with
  checksums, counts, object checksums) + `data.json` (all app tables) +
  `objects/<sha[0:2]>/<sha256>` bytes. Excluded: `sessions`, `processing_jobs`,
  `backup_records`, `audit_logs`; `search_history` is included. The encryption
  master key, `.env` and any user data outside the DB/objects are never in the
  archive.
- Manual backups (`POST /api/backups`) complete synchronously for personal-scale
  data and return the record at top level (`status` may be `running` for large
  data — poll `GET /api/backups`). Download is a raw tar.gz.
- Auto backups: `GET/PATCH /api/backups/config` (`enabled`, `intervalHours` 1–168,
  `retentionCount` 1–50). `lastAutoBackupAt=null` means "never attempted", so
  **enabling auto backup schedules the first backup immediately**; the interval
  is measured from the last attempt so failures do not hammer. Retention prunes
  oldest completed **auto** backups only, never manual records/files. A queued
  auto job whose config was disabled before it starts is skipped (job succeeds,
  no backup record, `lastAutoBackupAt` untouched).
- Config writes are **field-wise atomic merges** (`app_settings.value || patch`):
  the worker only ever writes `lastAutoBackupAt`, never a stale full config, so a
  concurrent user `PATCH` of `enabled`/interval/retention cannot be reverted
  (regression covered in `test/integration/backups.test.ts`).
- Restore (`POST /api/backups/:id/restore {confirm:"RESTORE"}`): validates the
  archive (manifest, schema-migration parity, every object checksum, data shape),
  creates a pre-restore safety backup, pauses the worker, writes objects, then
  replaces DB rows in one transaction. JSONB columns are inserted as raw JSON so
  JSON `null` values (e.g. `app_settings.external_ai_consent_at`) survive; SQL
  NULL and JSON null are both represented as JSON null in exports. Sessions and
  processing jobs are cleared (sessions are never restored ⇒ re-login). Backup
  records, audit logs and unreferenced objects already in storage are kept.
- **Disaster recovery (fresh instance / lost DB+volume)**: restore a downloaded
  archive without a running API or session:

  ```bash
  DATABASE_URL=postgresql://user:pass@host:5432/knowflow_target \
  DATA_DIR=/path/to/data APP_ENCRYPTION_KEY=... SESSION_SECRET=... \
  node apps/api/src/cli/restore-backup.ts /path/to/knowflow-backup-....tar.gz --confirm
  ```

  The CLI loads the repo-root `.env` if present (explicit env wins), runs pending
  migrations on the target DB (works on a truly fresh DB), validates the archive,
  writes a pre-restore backup under the target `DATA_DIR/backups`, restores
  objects + data and prints `{ok, restoredFrom, preRestoreBackupId}`. `--confirm`
  is mandatory. Restoring with a different `APP_ENCRYPTION_KEY` keeps data intact
  but saved model API keys become unusable (`hasApiKey:false, keyUnusable:true`);
  re-enter them in the UI.
- Backups contain private data: keep archives private, never send them to AI
  providers or logs.

## Tests

All tests use the real parser/rag/ai-core packages. AI tests use a local
OpenAI-compatible HTTP stub (`test/integration/ai-stub.ts`) — real HTTP, prompts,
JSON validation, retries and pgvector math, with simulated model weights; no
external network calls and no real API keys.

```bash
pnpm --filter @knowflow/api test               # DB-free unit tests (24)
pnpm --filter @knowflow/api test:integration   # real PostgreSQL, serial (96)

# packages/database schema/migration tests run as part of the API integration
# suite (test/integration/schema.test.ts); packages/database `test` is DB-free unit.
```

Integration requirements:
- `TEST_DATABASE_URL` (env or repo-root `.env`); the DB name **must contain
  `test` or `e2e`** — tests refuse to run otherwise (never the dev DB).
- PostgreSQL 16 with `vector` and `pg_trgm` **already created** (the `knowflow`
  role cannot recreate pgvector). Tests run migrations, then truncate all app
  tables (keeping `schema_migrations`/extensions) and reseed per file.
- `pnpm --filter @knowflow/api test:integration` runs files serially
  (`vitest.config.ts`, `fileParallelism: false`) because they share the DB.
- Clean a test/E2E DB's data (keeps schema + extensions):
  `ALLOW_DB_RESET=true DATABASE_URL=postgresql://…/knowflow_e2e node packages/database/src/reset.ts`.
- Each test file uses a fresh temp `DATA_DIR`; backups tests also exercise a CLI
  child process restoring into a fresh DB + fresh `DATA_DIR`.

## Notable limitations (v1)

- Single owner; no multi-user sharing/roles. No streaming chat (non-streaming
  JSON). No remote URL ingestion. No OCR for scanned PDFs (parser reports
  `partial`; images use Tesseract with on-demand language data).
- Rewriting `documents.originalFilename`/`extension` on a new version is by
  design (see above); search/list `q` matches the current filename/title/summary.
- Restore does not garbage-collect objects that were present before but are not
  in the backup; they are simply unreferenced.
- Semantic/hybrid search `total` is a candidate-pool size, not an exact count
  (keyword `total` is exact).
- Auto-backup scheduling runs only while an API process with the worker enabled
  is alive (in-process worker).
