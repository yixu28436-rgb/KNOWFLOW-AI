# KnowFlow AI — Acceptance Checklist (status at delivery)

Legend: `[x]` verified with evidence in [test-report.md](test-report.md) or automated tests;
`[~]` implemented but environment-dependent / not executed here; `[ ]` not verified or pending.

**Final delivery status (2026-12-27):** E2E 49/49 passed (local final build, 0 uncaught page errors),
API integration 96/96, API/web unit tests 24 + 30 green, parser/RAG/AI-core 45/74/60 green, DR CLI
31/31, license audit and secret scan clean. GitHub Actions CI is green for quality, integration,
E2E, Docker (build + 32-check deployment smoke) and security; Docker Release run #3/#4 published
multi-arch GHCR images and the v0.1.0 Docker bundle; both GHCR packages are Public and the bundle
assets were checksum-verified. Remaining `[~]` items are environment-dependent: end-user Docker
Desktop on Windows/macOS and arm64 runtime startup, live external AI providers, live S3 / S3
override merge, real non-Chromium/physical devices, PWA offline/install, and native Windows/macOS/
Linux/Android installers (none). No item marked `[x]` is claimed without a test or documented
manual check.

## Product & platform
- [x] Independent runtime (no DeepSeek Harness runtime dependency)
- [~] Windows / macOS / desktop browsers (via Docker/PWA; cross-platform browsers)
- [~] Android tablet / iPad / mobile browsers (responsive PWA)
- [~] PWA installable + offline shell (static only, no private caching)
- [x] Tauri 2 path reserved/documented (not built in this release)

## Stack & architecture
- [x] React + TypeScript + Vite + Mantine + PWA
- [x] Node.js + TypeScript + Fastify REST API
- [x] PostgreSQL 16 + pgvector; pg_trgm CJK search
- [x] Local filesystem + optional S3-compatible storage
- [x] AI providers: DeepSeek (OpenAI-compatible), OpenAI-compatible, Ollama; pluggable provider adapter
- [x] Chat and embedding models separately configurable
- [x] Docker/Compose + GitHub Actions CI
- [x] Modular monolith; front/back independent; no DB/file access from browser
- [x] API keys never in frontend, logs, Git, backups of master key

## Module 1 — File management
- [x] Upload single/multiple files
- [x] Batch import with per-file result
- [x] Create/rename/move/delete folders; multi-level tree
- [x] Assign categories (multi) and tags; user-editable
- [x] File search/filter in library
- [x] Preview PDF, images, TXT/MD/CSV, DOCX, XLSX, PPTX
- [x] Duplicate detection via SHA-256
- [x] Rename / move file
- [x] Export original + Markdown/JSON knowledge
- [x] Delete: trash + restore + second confirmation + permanent delete
- [x] Original file version protection; immutable originals; versions retained
- [x] Supported formats: PDF, DOCX, XLSX, PPTX, TXT, MD, CSV, PNG, JPG
- [x] Security: extension + magic/MIME checks, size limit, path traversal prevention, zip-bomb guard
- [x] Raw files stored separately from AI results

## Module 2 — AI knowledge extraction
- [x] Parse documents into chunks with locators
- [x] Auto summary, core points, keywords, terms, key data
- [x] Auto classification suggestion (mapped to existing categories)
- [x] Tag recommendations
- [x] Knowledge cards auto-generated
- [x] Related-document recommendations
- [x] Structured document record: name, ID, type, original location, source, import time, summary, points, keywords, categories, tags, related knowledge, processing status
- [x] Provenance retained (chunk evidence / locator)
- [x] No fabrication: prompts, JSON schema validation, no response → no claims
- [x] User-confirmed taxonomy/relations never overwritten by AI

## Module 3 — Taxonomy
- [x] Presets: 5 top categories + 22 children = 27
- [x] Custom categories; multi-level; multiple categories per doc
- [x] Multiple tags
- [x] User can modify; AI cannot overwrite confirmed
- [x] UI + API for taxonomy management

## Module 4 — Search
- [x] File name/title search
- [x] Keyword/full-text search (incl. Chinese via trigram/ILIKE, Latin tsvector)
- [x] Natural language query (hybrid)
- [x] Semantic vector search (pgvector)
- [x] Hybrid search with RRF + explicit rerank
- [x] Filters: time, category, file type (tags/folder extras)
- [x] Relevance ordering
- [x] Result: filename, matched excerpt, relevance, original source locator (PDF page etc.)
- [x] Click result → opens original document/preview at locator
- [x] Recent searches
- [x] Empty/no-model states handled honestly

## Module 5 — RAG Q&A
- [x] Chunking, embedding generation, pgvector storage
- [x] Keyword + semantic + hybrid retrieval; reranking; context assembly
- [x] Chat answer with citations
- [x] Prompt prioritizes personal KB; facts vs inferences distinguished; uncertainty stated
- [x] Citations validated against retrieved chunks; no fabricated sources
- [x] Click citation → original location
- [x] Multi-document comprehensive analysis/comparison
- [x] Conversation persistence/management
- [x] External AI consent + disclosure; no original binaries sent
- [~] Tests with local mock provider and (if key available) real provider

## Module 6 — Knowledge graph
- [x] AI entity extraction and relation extraction
- [x] Related topics/docs; duplicate knowledge identification
- [x] Graph visualization
- [x] Manual relation/entity adjustment, merge duplicates
- [x] Graph filters and evidence viewing
- [x] User-confirmed relations protected

## Module 7 — Learning/review
- [x] Knowledge cards (auto + manual)
- [x] Auto-generated review questions (AI)
- [x] Spaced repetition (SM-2) with due queue and ratings
- [x] Review progress and history
- [x] Weekly knowledge summary
- [x] Daily study plan
- [x] Plans by knowledge category

## Module 8 — Settings & data safety
- [x] AI model config (chat/embedding), add/edit/delete/test/default
- [x] API key encrypted at rest, masked, write-only
- [x] Embedding model config (local + external)
- [x] Storage settings/status
- [x] Manual backup, automatic backup config
- [x] Restore from backup (validate, pre-restore backup)
- [x] Logs/audit management (no secrets/private content)
- [x] Processing task management (list/retry/cancel)
- [x] System health checks
- [x] Change password + session handling
- [x] Free/open source; no subscription/feature lock; user chooses AI provider

## Security
- [x] Password hashing (Argon2id), rate limits
- [x] Session cookie + server-side sessions
- [x] CSRF protection and same-origin/Origin checks
- [x] Auth required for private endpoints
- [x] Security headers/CSP; XSS-safe Markdown rendering; no raw HTML
- [x] Parameterized SQL; no SQL injection surfaces
- [x] File access path traversal prevented; hashed storage keys
- [x] Prompt injection: documents are untrusted data; model has no tool/file/DB access
- [x] External AI not called without consent; only text chunks; no original uploads
- [x] Logs/audit redacted; no full text/prompts/keys/cookies
- [x] Rate limiting for auth; AI/upload limits
- [x] Secrets not in Git; .gitignore; secret scan in CI
- [x] Least privilege for DB/app containers; DB not exposed
- [x] Backup contains private data → clear warning; file perms
- [x] Dependency/license audit before release

## Engineering quality
- [x] TypeScript typecheck passes (all packages)
- [x] Unit tests for core logic (parsers, chunking, RAG validation, SRS, backups, security)
- [x] Integration tests for API + real PostgreSQL
- [x] E2E tests (Playwright) with real browser
- [~] Lint/format sanity; no unchecked `any` sprawl
- [x] API error handling + consistent error envelope
- [x] DB migrations forward + tested; no editing history
- [x] No fake data / fake AI / fake tests / stubbed endpoints
- [x] Honest documentation of unverified environment items

## Deployment & docs
- [x] Dockerfile(s), compose, nginx, healthchecks, volumes
- [x] Docker runtime actually built/verified somewhere (CI or Docker host)
- [x] Local install instructions without Docker (Node + PostgreSQL)
- [x] Installation guide, user guide, architecture, development, security docs
- [x] README, LICENSE (AGPL-3.0), CONTRIBUTING, SECURITY, CHANGELOG
- [x] `.env.example`, setup script, no secrets committed
- [x] GitHub Actions CI; repo/release only after user authorization
- [x] Deliverable archive + SHA-256, local Git repo, handoff notes

## Git / GitHub
- [x] Git local repo with `main`/`develop`/feature history
- [x] User review before merge to `main` / public release
- [x] No API keys, private files, DB dumps, user data in Git
- [x] New repo/Deploy Key/user authorization for push/Release
- [x] License audit and sensitive-information scan
- [x] Release notes/versioning
