# KnowFlow AI — Acceptance Checklist (internal, updated at delivery)

Legend: `[ ]` not verified / pending, `[x]` verified with evidence, `[~]` implemented but environment-dependent/unverified. Evidence is recorded in final phase report and tests.

## Product & platform
- [ ] Independent runtime (no DeepSeek Harness runtime dependency)
- [ ] Windows / macOS / desktop browsers (via Docker/PWA; cross-platform browsers)
- [ ] Android tablet / iPad / mobile browsers (responsive PWA)
- [ ] PWA installable + offline shell (static only, no private caching)
- [ ] Tauri 2 path reserved/documented (not built in this release)

## Stack & architecture
- [ ] React + TypeScript + Vite + Mantine + PWA
- [ ] Node.js + TypeScript + Fastify REST API
- [ ] PostgreSQL 16 + pgvector; pg_trgm CJK search
- [ ] Local filesystem + optional S3-compatible storage
- [ ] AI providers: DeepSeek (OpenAI-compatible), OpenAI-compatible, Ollama; pluggable provider adapter
- [ ] Chat and embedding models separately configurable
- [ ] Docker/Compose + GitHub Actions CI
- [ ] Modular monolith; front/back independent; no DB/file access from browser
- [ ] API keys never in frontend, logs, Git, backups of master key

## Module 1 — File management
- [ ] Upload single/multiple files
- [ ] Batch import with per-file result
- [ ] Create/rename/move/delete folders; multi-level tree
- [ ] Assign categories (multi) and tags; user-editable
- [ ] File search/filter in library
- [ ] Preview PDF, images, TXT/MD/CSV, DOCX, XLSX, PPTX
- [ ] Duplicate detection via SHA-256
- [ ] Rename / move file
- [ ] Export original + Markdown/JSON knowledge
- [ ] Delete: trash + restore + second confirmation + permanent delete
- [ ] Original file version protection; immutable originals; versions retained
- [ ] Supported formats: PDF, DOCX, XLSX, PPTX, TXT, MD, CSV, PNG, JPG
- [ ] Security: extension + magic/MIME checks, size limit, path traversal prevention, zip-bomb guard
- [ ] Raw files stored separately from AI results

## Module 2 — AI knowledge extraction
- [ ] Parse documents into chunks with locators
- [ ] Auto summary, core points, keywords, terms, key data
- [ ] Auto classification suggestion (mapped to existing categories)
- [ ] Tag recommendations
- [ ] Knowledge cards auto-generated
- [ ] Related-document recommendations
- [ ] Structured document record: name, ID, type, original location, source, import time, summary, points, keywords, categories, tags, related knowledge, processing status
- [ ] Provenance retained (chunk evidence / locator)
- [ ] No fabrication: prompts, JSON schema validation, no response → no claims
- [ ] User-confirmed taxonomy/relations never overwritten by AI

## Module 3 — Taxonomy
- [ ] Presets: 5 top categories + 22 children = 27
- [ ] Custom categories; multi-level; multiple categories per doc
- [ ] Multiple tags
- [ ] User can modify; AI cannot overwrite confirmed
- [ ] UI + API for taxonomy management

## Module 4 — Search
- [ ] File name/title search
- [ ] Keyword/full-text search (incl. Chinese via trigram/ILIKE, Latin tsvector)
- [ ] Natural language query (hybrid)
- [ ] Semantic vector search (pgvector)
- [ ] Hybrid search with RRF + explicit rerank
- [ ] Filters: time, category, file type (tags/folder extras)
- [ ] Relevance ordering
- [ ] Result: filename, matched excerpt, relevance, original source locator (PDF page etc.)
- [ ] Click result → opens original document/preview at locator
- [ ] Recent searches
- [ ] Empty/no-model states handled honestly

## Module 5 — RAG Q&A
- [ ] Chunking, embedding generation, pgvector storage
- [ ] Keyword + semantic + hybrid retrieval; reranking; context assembly
- [ ] Chat answer with citations
- [ ] Prompt prioritizes personal KB; facts vs inferences distinguished; uncertainty stated
- [ ] Citations validated against retrieved chunks; no fabricated sources
- [ ] Click citation → original location
- [ ] Multi-document comprehensive analysis/comparison
- [ ] Conversation persistence/management
- [ ] External AI consent + disclosure; no original binaries sent
- [ ] Tests with local mock provider and (if key available) real provider

## Module 6 — Knowledge graph
- [ ] AI entity extraction and relation extraction
- [ ] Related topics/docs; duplicate knowledge identification
- [ ] Graph visualization
- [ ] Manual relation/entity adjustment, merge duplicates
- [ ] Graph filters and evidence viewing
- [ ] User-confirmed relations protected

## Module 7 — Learning/review
- [ ] Knowledge cards (auto + manual)
- [ ] Auto-generated review questions (AI)
- [ ] Spaced repetition (SM-2) with due queue and ratings
- [ ] Review progress and history
- [ ] Weekly knowledge summary
- [ ] Daily study plan
- [ ] Plans by knowledge category

## Module 8 — Settings & data safety
- [ ] AI model config (chat/embedding), add/edit/delete/test/default
- [ ] API key encrypted at rest, masked, write-only
- [ ] Embedding model config (local + external)
- [ ] Storage settings/status
- [ ] Manual backup, automatic backup config
- [ ] Restore from backup (validate, pre-restore backup)
- [ ] Logs/audit management (no secrets/private content)
- [ ] Processing task management (list/retry/cancel)
- [ ] System health checks
- [ ] Change password + session handling
- [ ] Free/open source; no subscription/feature lock; user chooses AI provider

## Security
- [ ] Password hashing (Argon2id), rate limits
- [ ] Session cookie + server-side sessions
- [ ] CSRF protection and same-origin/Origin checks
- [ ] Auth required for private endpoints
- [ ] Security headers/CSP; XSS-safe Markdown rendering; no raw HTML
- [ ] Parameterized SQL; no SQL injection surfaces
- [ ] File access path traversal prevented; hashed storage keys
- [ ] Prompt injection: documents are untrusted data; model has no tool/file/DB access
- [ ] External AI not called without consent; only text chunks; no original uploads
- [ ] Logs/audit redacted; no full text/prompts/keys/cookies
- [ ] Rate limiting for auth; AI/upload limits
- [ ] Secrets not in Git; .gitignore; secret scan in CI
- [ ] Least privilege for DB/app containers; DB not exposed
- [ ] Backup contains private data → clear warning; file perms
- [ ] Dependency/license audit before release

## Engineering quality
- [ ] TypeScript typecheck passes (all packages)
- [ ] Unit tests for core logic (parsers, chunking, RAG validation, SRS, backups, security)
- [ ] Integration tests for API + real PostgreSQL
- [ ] E2E tests (Playwright) with real browser
- [ ] Lint/format sanity; no unchecked `any` sprawl
- [ ] API error handling + consistent error envelope
- [ ] DB migrations forward + tested; no editing history
- [ ] No fake data / fake AI / fake tests / stubbed endpoints
- [ ] Honest documentation of unverified environment items

## Deployment & docs
- [ ] Dockerfile(s), compose, nginx, healthchecks, volumes
- [ ] Docker runtime actually built/verified somewhere (CI or Docker host)
- [ ] Local install instructions without Docker (Node + PostgreSQL)
- [ ] Installation guide, user guide, architecture, development, security docs
- [ ] README, LICENSE (AGPL-3.0), CONTRIBUTING, SECURITY, CHANGELOG
- [ ] `.env.example`, setup script, no secrets committed
- [ ] GitHub Actions CI; repo/release only after user authorization
- [ ] Deliverable archive + SHA-256, local Git repo, handoff notes

## Git / GitHub
- [ ] Git local repo with `main`/`develop`/feature history
- [ ] User review before merge to `main` / public release
- [ ] No API keys, private files, DB dumps, user data in Git
- [ ] New repo/Deploy Key/user authorization for push/Release
- [ ] License audit and sensitive-information scan
- [ ] Release notes/versioning
