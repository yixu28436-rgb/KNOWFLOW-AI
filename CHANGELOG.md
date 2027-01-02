# Changelog

All notable changes to KnowFlow AI are documented here. The project is licensed under
AGPL-3.0-only. This changelog follows a human-readable, Keep-a-Changelog-inspired format.

## [Unreleased]

### Added

- **HarmonyOS NEXT client (unreleased, source only)**: `apps/harmonyos/` adds an
  ArkTS/ArkUI + ArkWeb thin client for AppGallery with native privacy consent, server
  address validation and `/api/health` diagnostics, native file upload/download bridges,
  native back/refresh/settings controls, resource-driven light/dark colors, layered app
  icon and a written privacy policy plus AppGallery submission checklist. **Not yet
  compiled with DevEco/HarmonyOS SDK, not run on a HarmonyOS device, not signed and not
  submitted to AppGallery**; see `apps/harmonyos/README.md` for status.

## [0.1.0] — 2026-12-27

Initial open-source release. Self-hosted, single-owner, local-first personal knowledge
management with optional AI providers.

### Added

- **File center**: PDF, DOCX, XLSX, PPTX, TXT, Markdown, CSV, PNG, JPG imports; batch
  upload with per-file results; multi-level folders; per-document previews; source
  locators (PDF pages, slides, sheets/rows, heading/paragraph, line ranges); SHA-256
  duplicate detection; rename/move; immutable content-addressed originals; upload new
  versions with history; recycle bin, restore and confirmed permanent deletion;
  Markdown/JSON knowledge exports and original downloads; PDF Range requests.
- **Document parsing**: local parsers for all supported formats with structure-aware
  blocks and locators; local OCR for images via Tesseract.js (English + Simplified
  Chinese; cached language data); honest partial/failure statuses for corrupt, encrypted,
  scanned or unsupported inputs.
- **AI knowledge extraction**: summaries, key points, keywords, terms, key data,
  classification suggestions mapped to existing categories, tag recommendations,
  source-backed review cards, entities and relations; configurable OpenAI-compatible
  (DeepSeek/OpenAI etc.) and Ollama providers; map/reduce for long documents; JSON
  schema validation with one correction retry; provenance kept; user-confirmed
  categories/tags/cards/relations protected from AI overwrites.
- **Local Chinese embeddings**: built-in `Xenova/bge-small-zh-v1.5` (512-dim, cached
  under the data directory), plus OpenAI-compatible and Ollama embedding providers.
- **Knowledge classification**: 27 preset categories (5 roots, 22 children), custom
  multi-level categories, many-to-many document categories, multi-tags; AI suggestions
  tracked with origin/confirmed flags.
- **Search**: title/filename/keyword/full-text search (CJK trigram + Latin FTS),
  semantic search via pgvector, hybrid RRF + explicit reranking, filters by type,
  category, tag, folder and date, relevance ordering, matched excerpts and source
  locators; search history; graceful keyword fallback / clear errors when no embedding
  model is configured.
- **RAG assistant**: hybrid retrieval, per-source S# markers, structured
  facts/inferences/insufficient output, server-verified citations (source membership +
  verbatim quote checks; fabricated/malformed answers rejected and retried once),
  multi-document compare mode, persisted conversations/messages/citations, clickable
  citations, optional recent context; external providers require explicit consent.
- **Knowledge graph**: entity/relation and document-entity links, collection hierarchy,
  tags, document-collection/tag edges, semantic related-document hints; interactive SVG
  force graph with filters, details/evidence, entity/relation CRUD and entity merge;
  AI-confirmed vs user-confirmed provenance.
- **Learning and review**: AI-generated or manual flashcards, SM-2-style spaced
  repetition (Again/Hard/Good/Easy), due queue, per-category study plans with daily
  limits, review logs and stats, deterministic weekly summaries, daily plan.
- **Statistics**: dashboard overview (document totals/status, recent imports and
  updates, category stats, pending organize, recent searches, queue/AI status) and
  knowledge statistics (by type, category, import month, tags, review/card counts, total
  size) using real SQL aggregates.
- **System settings**: chat/embedding model CRUD with provider tests and defaults,
  AES-256-GCM-encrypted API keys (write-only, masked, never returned/logged), external
  AI consent, backup/restore configuration, in-app backup download/manual/auto backups
  with retention, disaster-recovery CLI for fresh-instance restores, job queue
  management (cancel/retry), audit/runtime log views, health checks, password change.
- **Security**: single-owner setup with loopback/private restriction or one-time setup
  token; Argon2id; server-side sessions; HttpOnly/SameSite cookies; CSRF double-submit
  protection; Origin checks; rate limits; Helmet CSP/security headers; upload
  extension/MIME/magic validation, size/batch limits and zip-bomb guards; content-
  addressed storage with no user filenames in paths; parameterized SQL; sanitized
  Markdown rendering; prompt-injection defenses and untrusted-document framing; no
  telemetry; PWA service worker does not cache API/private data.
- **Interface**: Chinese-default responsive UI (desktop sidebar/main/detail, tablet and
  mobile drawers/full-screen detail), dark/light/system themes, 10 navigation sections,
  command shortcut for global search, loading/empty/error states, confirmations for
  destructive actions, PWA manifest/icons/service worker and install support.
- **Docker release distribution**: `Docker Release` GitHub Actions workflow builds and
  pushes `linux/amd64` + `linux/arm64` API/web images to GHCR, validates the rendered
  Compose bundle and attaches it (with setup scripts, README, digests and checksums) to the
  GitHub Release. The CI `docker` job builds the images and runs a 32-check deployment
  smoke test through nginx.
- **Deployment and docs**: Dockerfiles for API and web, non-root nginx web image,
  PostgreSQL 16 + pgvector compose setup with internal DB network and loopback web port,
  optional S3/MinIO compose override, health checks, `.env` generation scripts (Node and
  bash/OpenSSL), GitHub Actions CI (quality, integration with pgvector, E2E, Docker
  build/smoke, security scans), installation/user/architecture/database/security/
  development/backup/restore/test/license documentation, contributor/security/conduct
  files and issue/PR templates.
- **Testing**: 45 document-parser tests, 74 RAG tests, 60 ai-core tests, 7 storage and
  6 database tests, 24 API unit tests, backend integration suites (96 tests), 30 web
  unit tests, and a 49-test Playwright E2E suite (49/49 passed on the final build with a
  dedicated E2E database, test-only mock AI provider and 15 committed screenshots); DR
  CLI verification 31/31. GitHub Actions CI runs quality/integration/E2E/Docker/security
  checks green on the release packaging commits; the Docker Release workflow builds
  multi-arch images and attaches the Compose bundle to the Release. See
  [docs/test-report.md](docs/test-report.md) for exactly what was executed and what remains
  environment-dependent.

### Security fixes during development

- Backup restore initially failed for JSONB `null` values (`jsonb_populate_recordset`
  maps JSON null to SQL NULL; `app_settings.value` is NOT NULL) and object archive paths
  were doubled. Restore now uses column-aware JSONB insertion preserving JSON nulls and
  corrected object paths; covered by tests and verified by in-app restore and CLI
  disaster recovery. See docs/test-report.md.
- CI treats secret scanning, dependency audits and license checks as release gates
  (informational dependency audit may be reviewed before release).

### Known limitations / not included in 0.1.0

- Single-owner only; no multi-user roles, team sharing, SSO or email/password reset.
- Chat/RAG answers are non-streaming; the model must be user-configured. Automated tests
  cover real local embeddings and a mock OpenAI-compatible provider; **live third-party
  provider calls were not verified** in the build environment because no user API key was
  available. Provider-specific behavior/pricing is the user's responsibility.
- Docker images/Compose were validated by GitHub Actions CI on Linux/amd64 (image builds,
  Compose startup and the deployment smoke test) and multi-architecture images
  (linux/amd64 + linux/arm64) were published to GHCR with a Compose bundle for v0.1.0.
  Docker Desktop runtime on Windows/macOS and arm64 image startup were not directly
  exercised; S3/MinIO override merge and a live S3 bucket remain unverified.
- Cross-platform real-device verification (Windows/macOS/iPad/Android tablets) was not
  physically performed; Chromium desktop/mobile viewports and responsive layouts were
  tested. See test report.
- DOCX/PPTX previews are structured text rather than pixel-perfect Office rendering.
- Exact vector search only (variable model dimensions); no ANN index yet.
- Tauri 2 packaging is a future path and not part of this release.
- Built-in local embedding/OCR assets are downloaded at runtime (cached locally), not
  vendored in the repository.
- No external web search, browser clipper, mobile native apps, or real-time
  collaboration.
- The source repository (`yixu28436-rgb/KNOWFLOW-AI`) is public, `v0.1.0` is tagged and
  released, and the Docker bundle is attached. No native OS installers or APK are provided;
  the GitHub release description is an owner-editable snapshot and may lag later docs.

### Upgrade notes

- First public version; no earlier KnowFlow AI release to upgrade from.
- The separate repository `Personal-knowledge-hub` (a DeepSeek Harness Cordis plugin,
  MIT, SQLite) is not a predecessor installation and is not migrated by this release.

[0.1.0]: https://github.com/yixu28436-rgb/KNOWFLOW-AI/releases/tag/v0.1.0
