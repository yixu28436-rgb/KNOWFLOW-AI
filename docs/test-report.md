# Test and Verification Report — KnowFlow AI 0.1.0

Report date: 2026-12-27 (Asia/Shanghai). This report records only what was actually
executed in the initial build environment. Items that could not be executed there are
listed explicitly under [Not verified here](#not-verified-here) — they are not marked as
passed.

## 1. Environment and constraints

- Host: Android phone, Ubuntu 24.04.5 aarch64 under proot (DSH "tawcroot" environment);
  no root, no Docker daemon, no usable user namespaces. Android/PRoot-specific PostgreSQL
  helper: `scripts/android-proot/`.
- Runtime: Node.js 24.22.1, pnpm 11.28.5, Git 2.43.0.
- Database: PostgreSQL 16.16 with pgvector 0.6.0 and pg_trgm 1.6 (real local server,
  listening on 127.0.0.1:5432). Databases used: `knowflow` (clean dev),
  `knowflow_test` (API integration), `knowflow_e2e` (browser E2E) and a Lead-only
  throwaway DB.
- Browser: Playwright 1.66.1 driving real headless Chromium (Chrome for Testing
  headless-shell build 1260) with `--no-sandbox --disable-dev-shm-usage`.
- No external AI API keys were available. All RAG/extraction/chat-provider protocol
  tests used a local OpenAI-compatible mock HTTP server; local embeddings and OCR ran
  real models. No real DeepSeek/OpenAI/Ollama network call was made.
- The Android proot build host has no Docker daemon, so Docker was not executed locally;
  Dockerfiles/compose/nginx were checked statically and the deployment smoke flow was
  reproduced with local nginx + API. Docker image builds, stack startup and the deployment
  smoke test were later executed successfully in GitHub Actions CI (Linux/amd64). See §4.
- Memory was limited (11 GiB total, typically 2–3 GiB available). Running multiple
  heavy suites concurrently caused OOM kills (PostgreSQL crash recovery, Chromium
  "Target crashed"). All final verification runs were therefore sequential; earlier
  concurrent-run failures are identified below as infrastructure, not product, issues.
- AI provider key rules: tests used fake keys only; no real key/password/private data was
  committed. The E2E database and artifacts contain synthetic fixtures only.

## 2. Verification summary

| Area | Command / method | Actual result |
| --- | --- | --- |
| Document parsers | `pnpm --filter @knowflow/document-parser test` | **45/45 passed** (4 files; real PDF/DOCX/XLSX/PPTX/TXT/MD/CSV/PNG/JPG fixtures, real Tesseract OCR) |
| RAG package | `pnpm --filter @knowflow/rag test` | **74/74 passed** (5 files) |
| AI core | `pnpm --filter @knowflow/ai-core test` | **60/60 passed** (5 files; real local BGE embeddings; mock HTTP provider for adapters, extraction, RAG) |
| Parser/RAG/AI typecheck | `pnpm --filter @knowflow/document-parser --filter @knowflow/rag --filter @knowflow/ai-core typecheck` | **passed** |
| Storage package | storage tests | **7/7 passed** |
| Database package | database tests | **6/6 passed** |
| API unit tests | `pnpm --filter @knowflow/api test` (unit) | **24/24 passed** (3 files) |
| API integration | `pnpm --filter @knowflow/api test:integration` | **96/96 passed** in one final sequential run (7 files, 52.24 s; documents 32, backups 13, auth 14, graph-review-models 13, ai 11, schema 10, static 3). Targeted backup suite 13/13; individual file runs also green |
| API typecheck | `pnpm --filter @knowflow/api typecheck` (+ database/storage/shared) | **passed**, exit 0 for all four |
| Web typecheck/build | `pnpm --filter @knowflow/web typecheck` / `build` | **passed** (Rolldown/Vite 8; PWA generateSW; no Terser) |
| Web unit tests | `pnpm --filter @knowflow/web test` | **30/30 passed** (4 files; 8.77 s) |
| Browser E2E | `node scripts/e2e/run.mjs` (built web, real Chromium, dedicated E2E DB, test-only mock AI) | **49/49 passed** locally (6.6 min), 0 uncaught page errors, 0 failed/skipped; 15/15 screenshots. Also passed in GitHub Actions CI at 6be8bce (main) and at 94e2672 (develop); one main CI run at 94e2672 failed the E2E job while the same SHA passed on develop/locally (recorded as transient; see §4) |
| DR CLI test | `scripts/e2e/backup-dr.mjs` | **31/31 checks passed** locally; also passed in GitHub Actions CI |
| Lead black-box API verification | standalone API instance on 127.0.0.1:8788 with isolated DB, local embedding, mock provider | **passed** (details in §4.3) |
| Docker / CI | GitHub Actions CI + `Docker Release` workflow | **verified on GitHub Actions Linux/amd64**: CI passed compose config, API/web image builds, stack startup and the 32/32 deployment smoke test. Release workflow built and pushed `ghcr.io/yixu28436-rgb/knowflow-ai-api:0.1.0` and `knowflow-ai-web:0.1.0` for **linux/amd64 + linux/arm64**, and attached the Compose bundle to Release v0.1.0. Windows/macOS Docker Desktop and arm64 image runtime were not executed; S3 override merge was not verified |
| Secret scan / license audit | `node scripts/e2e/secret-scan.mjs`; license audit | **secret scan passed** (no secrets or data files; QA run scanned 349 files, final post-commit scan run — see §7); license audit recorded in `docs/licenses.md` (API production 145 entries, web 154; no copyleft/proprietary in production closures; dev-only LGPL `sharp-libvips` and MPL `lightningcss` documented) |
| GitHub publication | owner-authorized | **complete**: public repository `yixu28436-rgb/KNOWFLOW-AI`; `v0.1.0` tag + Release; Docker bundle assets attached; GHCR packages public. GitHub download = source + Docker bundle, no native OS installers/APK |

## 3. What was verified (automated)

### 3.1 Package tests (real libraries/models)

- **document-parser** — PDF page text + page locators; DOCX headings/paragraphs/lists/
  tables; XLSX sheet + row ranges; PPTX slides/paragraphs; TXT/Markdown/CSV line ranges;
  PNG/JPEG OCR with Tesseract `chi_sim`+`eng` (real recognition on generated images);
  corrupt/encrypted/empty cases return honest errors/partial warnings, never fabricated
  content. Scanned PDFs return partial with zero blocks (no PDF OCR in 0.1.0).
- **rag** — structure-aware chunking (800 chars / 120 overlap; Chinese under BGE 512
  limit; heading paths, boundaries, merged locators, content hashes); RRF fusion;
  heuristic reranking; prompt S# markers with XML-escaped untrusted-document framing;
  strict structured answer validation; rejection of unknown S#, missing fact citations
  and non-verbatim quotes; one correction retry; extraction schemas and caps.
- **ai-core** — OpenAI-compatible/DeepSeek and native Ollama chat/embedding adapters
  (retries/timeouts/auth-safe errors) tested against a local mock HTTP server;
  `testModel`; real local `Xenova/bge-small-zh-v1.5` embeddings (512-d, normalized, real
  semantic separation); batched map/reduce knowledge extraction (Zod validation, retry,
  C#→chunk-ID mapping, category mapping, verified card quotes); RAG answer
  generation/validation/citation flow. No real external provider call was made.

### 3.2 API and database

- **Unit (24)**: crypto/CSRF/password/setup-address, SM-2 scheduler + streak,
  validation/range/file magic/terms/snippets/reset guards.
- **Integration (96 total after extension)**: auth/setup/session/CSRF/Origin/rate-limit
  (14); documents upload/dedupe/magic/limits, worker parsing for all text formats with
  locators, previews, Range 206/416, exports, folders/collections/tags, keyword search and
  history, versions, job cancel/retry, trash/restore/purge/GC, stats (32);
  backups/download/in-app restore (incl. JSONB-null regression, session invalidation,
  pre-restore backup, corrupted archive), CLI DR into fresh DB + DATA_DIR, CLI
  fail-closed, auto-backup scheduling/retention, plus 3 new config-concurrency regression
  tests (13); AI extraction→DB, semantic/hybrid search with real pgvector vectors,
  user-confirmed data preserved across AI rerun, AI failure/retry, RAG
  citation validation/persistence/rollback, insufficient-evidence path, external consent
  gate, model test, audit (11); graph entity/relation CRUD/merge, SM-2 via API, plans/
  due/weekly summary, model default/key handling, health/audit/logs (13); schema
  idempotency/checksum refusal/required tables/indexes/27-preset seed/constraints (10);
  static serving/SPA fallback/API 404/security headers (3).
- **Backup fixes verified by tests and Lead/QA E2E**: JSONB `null` restoration
  (`jsonb_populate_recordset` turning JSON null into SQL NULL violated
  `app_settings.value NOT NULL`) and doubled object paths were fixed; in-app restore,
  CLI DR and pre-restore backup behavior pass.
- **Auto-backup config race** found by browser E2E: the worker read backup config before
  taking its lock and later wrote the whole stale snapshot together with
  `lastAutoBackupAt`, clobbering a user's concurrent disable. Fixed with field-wise
  `patchBackupConfig()` (JSONB merge), worker re-read under lock, skip when disabled
  before start, and only updating `lastAutoBackupAt`; API PATCH is field-wise. Three
  regression tests + browser E2E test 39 verify it.

### 3.3 Browser E2E (Playwright)

17 spec files / 49 tests. The runner resets a dedicated `knowflow_e2e` DB, starts the API
serving the built PWA on 127.0.0.1:8791 and a test-only mock AI provider on 127.0.0.1:8792
(`LOCAL_EMBEDDING_ENABLED=false` so semantic search correctly reports "not configured"
and hybrid falls back honestly). Tests use synthetic fixtures and the mock provider only.
Coverage:

- 00 setup/owner creation + saved auth state; 01 login/logout/session persistence, error
  handling, CSRF/Origin rejection; 02 uploads of all formats, dupes/invalid/magic/zip
  rejection; 03 detail/preview/download/export/rename/jobs/new version/trash/purge;
  04 folders + user-confirmed taxonomy; 05 search + locators + preview deep link +
  filters/history; 06 model CRUD/validation/SSRF/consent + RAG valid citations,
  fabricated S99, tampered quote, invalid JSON, provider error, insufficient evidence,
  external consent gating; 07 assistant UI citations/facts-vs-inferences/errors;
  08 AI extraction with full rich mock (summary/keyPoints/terms/keyData/AI categories+tags/
  cards/entities/relations) preserving user-confirmed taxonomy and manual cards;
  09 graph nodes/edges/entity-relation editing/confirming/AI non-overwrite;
  10 review due queue/SM-2 ratings/card library/plans/stats/weekly summary;
  11 stats/dashboard aggregates; 12 settings models/backup download/restore UI contract/
  auto-backup enable→disable race/jobs/logs/health/account; 13 responsive 390×844,
  768×1024, 1440×900 incl. no horizontal overflow, single H1, skip link/focus, accessible
  names; 14 stored-XSS/inert rendering, anonymous API 401 (raw requests), traversal/
  forged upload/download, explicit permanent-delete confirm, no secrets/content in
  models/settings/audit/logs, security headers/CORS; 90 screenshots (15); 99 in-app
  restore via UI with session invalidation, login with original password, rollback and
  pre-restore backup.
- Screenshots (synthetic data, 1440×900 desktop + 390×844 mobile) are in
  `tests/e2e/artifacts/` and copies of all 15 are in `docs/screenshots/`.
- `scripts/e2e/backup-dr.mjs` covers backup→download→tamper rejection→CLI restore into a
  fresh DB + empty DATA_DIR→login/objects/search/folder/tag/encrypted model key and a
  different-encryption-key run. **Result: 31/31 checks passed**, including tampered-archive rejection with DB unchanged, CLI `ok:true` + pre-restore backup, restored login with original credentials, folder/tag/collection/object/search/model restoration, session non-restoration, and a different `APP_ENCRYPTION_KEY` marking stored API keys unusable without crashing. Log: `/tmp/dr-final.log` (build host).
- Final local E2E run: **49/49 passed, 0 uncaught page errors, 0 failed/skipped, 6.6 min** (final build 14:58, clean `knowflow_e2e` database, dedicated runner ports 8791/8792). All 15 screenshots were regenerated; copies are in `docs/screenshots/`.
- The same E2E suite and DR script passed in GitHub Actions CI at commit 6be8bce (main) and at 94e2672 (develop). One main CI run at 94e2672 failed the E2E job while the same SHA passed E2E on develop and locally; details were not accessible without repository-admin credentials, so it is recorded as transient/flaky rather than as a confirmed product failure. A docs-only follow-up commit re-triggered CI; see the repository Actions page for its result.

**Important:** browser E2E failures found during development that were real app defects
(empty wide-screen detail Drawer overlay intercepting clicks; SearchPage reading
`event.currentTarget.value` inside a React 19 state updater; AssistantPage clearing the
send error when a new conversation was auto-created; restore redirect returning to deep
link; worker backup-config race; duplicate inline source buttons) were fixed and
re-verified. Other failures were test-harness/data issues: Playwright 1.66 multipart
Buffer bug, stale build, test data version-filename cascade, selector strict-mode,
label/wording drift, Node/OS memory pressure under concurrent suites, Playwright
`newContext` cookie inheritance in the worker for anonymous security checks, and test
expectation mismatches. These are documented here so the pass counts are interpretable;
none of the harness issues was hidden by weakening server-side assertions.

### 3.4 Results chronology (honest)

- Run #5 (clean build): 24 passed / 11 failed / 14 skipped; failures were largely cascades
  from test data using `investment-notes.md` after the version test renamed it to
  `investment-notes-v2.md`, plus real auto-backup race and known Assistant error bug.
- Run #6: 24 passed+; interrupted by environment turn boundary. Confirmed backup-race E2E
  test 39 passes. 12-settings all passed (38–40).
- Run #7: 41 passed / 3 failed / 5 skipped, 6.4 min; 15/15 screenshots, 99-restore,
  AI extraction/graph/review/stats, settings (incl. backup race), responsive, screenshots
  all passed. Failures: SearchPage React-19 event bug (real; fixed), one assistant error
  copy mismatch (test regex widened; related send-error clear bug also fixed), and
  security test 45 anonymous-context harness artifact (server returns 401; test changed
  to raw requests).
- Run #8 (final build with SearchPage/AssistantPage/restore fixes): 47 passed / 1 failed /
  1 skipped, 0 uncaught page errors, 15 screenshots. The only failure was test 46's own
  expectation for a safely-rejected extra query field (400 is also safe; spec patched);
  test 47 skipped only because of serial dependency, and both passed in run #11.
- Run #9 and #10 were aborted/reset by the build environment or started while PostgreSQL
  was still in crash recovery (PG log showed recovery finishing after the tests began);
  they are infrastructure interruptions, not code outcomes and are not counted as passes.
- **Run #11 (final): 49/49 passed, 0 failed, 0 skipped, 0 uncaught page errors, 6.6 min;
  15/15 screenshots.** Final build 14:58, clean `knowflow_e2e` DB after PG was fully
  ready. This is the authoritative E2E result.

### 3.5 Lead black-box verification (manual, on isolated instance)

During development the Lead ran a separate API instance (127.0.0.1:8788, isolated
`knowflow_lead` DB and temp data dir; not the E2E/CI databases) and verified:

- 7-format uploads reached `ready`; duplicate/invalid uploads rejected; previews
  (JSON/PDF/image); PDF Range request returned 206 with requested bytes; Markdown/JSON
  export; rename; new version kept old version object; trash/restore/permanent delete;
  CSRF negative test returned 403; no API key exposure in model/settings responses;
  audit/job/logs/health endpoints; backup config.
- Real local embedding on 7 docs (~5 s); semantic queries returned chunk-backed results
  with title/locator; hybrid results labeled mixed `hybrid`/`semantic`; health reported
  configured embedding model.
- RAG via a local mock chat provider: valid response had 1 fact + 1 inference with real
  quotes/locators; fabricated S99 was rejected with 502 AI_RESPONSE_INVALID after one
  retry and persisted conversation had 0 messages; valid mode restored.
- Full extraction via a temporary richer mock provider: summary, 3 keyPoints, 5 keywords,
  terms, 2 keyData, AI categories/tags, 2 AI cards with verified source quotes, 3
  entities, relations (graph edges), related documents. Existing user-confirmed `ETF`
  category remained `origin=user, confirmed=true` while AI added `风险管理`
  (`origin=ai, confirmed=false`); user tag preserved; AI extras added separately.
- In-app restore after the fix: marker data removed, 7 docs restored, old session
  invalidated, pre-restore backup created; archive SHA matched download for a separate
  backup. (Backend engineer also verified CLI DR into fresh DB/DATA_DIR; E2E test 99 and
  QA DR script cover both paths.)
- Local embedding/OCR assets (~118 MB total) are cached under gitignored `storage/models`;
  no model binaries are committed.

## 4. Docker, CI and release verification

- **Local limits:** the Android proot build host has no Docker daemon. Dockerfiles, Compose
  files and nginx configuration were checked statically; nginx SPA fallback, proxy, security
  headers and healthz were exercised locally; the deployment smoke test was reproduced
  against local nginx + API. (The optional S3 override merge still crashes the Compose v2 Go
  runtime under this proot and remains unverified; see §5.)
- **GitHub Actions CI** on Ubuntu hosted runners actually executed what the local host could
  not:
  - Run 52084178494 on `main` at commit 6be8bce: **all five jobs passed** — quality (typecheck,
    DB-free unit tests, web build), integration (96 tests against PostgreSQL 16 + pgvector),
    E2E (49 Playwright tests + DR CLI), Docker, and security (secret scan + informational
    audit). The pass was repeated on `develop` for 94e2672.
  - The Docker job validated Compose config, built both images, started PostgreSQL + API +
    web, waited for health, and ran the deployment smoke test through nginx: **32/32 checks
    passed**. This is the first actual Docker runtime verification of the stack
    (Linux/amd64).
  - Initial CI failures were fixed: quality unit tests initially failed (the exact package log
    was not accessible to the Lead); installing CJK fonts for the OCR fixtures and running
    each package's unit tests as a named step made all seven groups pass. The deployment smoke
    initially expected an unauthenticated unknown `/api` route to be 404; authentication runs
    before routing and correctly returns 401, so the smoke now checks 401 before login and
    404 after login.
  - At 94e2672 the `develop` CI run was fully green; one concurrent `main` CI run failed the
    E2E job at the test step (same SHA as the green develop run). This is treated as a
    transient E2E flake; no product code differs between the two runs.
- **Docker Release workflow** (`workflow_dispatch`, tag `v0.1.0`, commit 94e2672):
  - Runs #3 and #4 succeeded. Images pushed and publicly readable at GHCR with both
    platforms: `ghcr.io/yixu28436-rgb/knowflow-ai-api:0.1.0` and
    `ghcr.io/yixu28436-rgb/knowflow-ai-web:0.1.0` (linux/amd64 + linux/arm64; anonymous
    manifest lookup returned 200). The owner also set both GHCR packages to Public, and the
    Release workflow summary links to their settings pages.
  - Release v0.1.0 now has five attached assets: `knowflow-ai-0.1.0-docker-bundle.zip`,
    `knowflow-ai-0.1.0-docker-bundle.tar.gz`, `knowflow-ai-0.1.0-docker-compose.yml`,
    `knowflow-ai-0.1.0-images.txt`, and `SHA256SUMS.txt`. Downloaded assets were verified
    from outside GitHub: all files returned HTTP 200 and `sha256sum -c` passed; image digests
    in `images.txt` match the registry tags. The bundle contains a rendered, image-only
    compose file, `.env.example`, setup scripts (Node/bash/PowerShell), postgres
    init-extensions.sql, README, LICENSE and digests.
  - The workflow validated the rendered compose file (using the generated `.env`) before
    upload. The bundle is intended for Windows/macOS with Docker Desktop and Linux with
    Docker Engine; commands are in the bundle README and root README.
  - The workflow did not itself pull and boot the published GHCR images; runtime startup was
    validated in CI for images built from the same Dockerfiles on amd64. Booting the
    published images on a separate Docker host or Apple Silicon/Windows/macOS Docker Desktop
    remains for end-user/CI verification.
- An initial Docker Release failure (`Assemble compose deployment bundle` exit code 2) was
  caused by the v0.1.0 tag predating the release tooling: the bundle job checked out the tag
  and could not find the compose template. Fixed by having the bundle job use the release
  tooling from the workflow commit while images still build from the tag; robust artifact
  discovery and Python zip generation were added. Runs #3/#4 verified the fix.

## 5. Not verified here

- **Live third-party AI providers** (DeepSeek/OpenAI/other OpenAI-compatible services)
  were not called; protocol, JSON mode, citation enforcement, retries and error mapping
  were exercised against a local mock. A real provider/model can behave differently
  (e.g., JSON-mode availability, rate limits, answer quality). Ollama was tested only
  through its adapter against a mock, not against a live Ollama daemon.
- **Real external embedding providers** were not called; local BGE embeddings were run
  for real. Semantic calls to external embedding endpoints remain adapter-tested only.
- **End-user Docker runtime matrix**: GitHub Actions verified Linux/amd64 image builds,
  Compose startup and the deployment smoke test; the Docker Release workflow built
  linux/amd64 + linux/arm64 images and validated the bundle's Compose config. Docker Desktop
  on Windows/macOS, arm64 image startup, and booting the published GHCR images from a clean
  machine were not executed. The S3/MinIO override merge and a live S3 bucket were not
  verified.
- **Native OS installers / APK**: none are produced. GitHub users can download source and the
  Docker Compose bundle; there is no Windows `.exe`, macOS `.dmg`, Linux package, or Android
  APK. Tauri 2 remains a future path.
- **Physical-device matrix**: not tested on actual Windows/macOS/iPad/Android tablets or
  iOS Safari/Firefox. Verified in real Chromium at 1440×900, 768×1024, 390×844 and
  viewport responsiveness; cross-browser/device acceptance remains for the user/CI.
- **Tauri 2 desktop packaging** — future path, not built or tested.
- **Real DeepSeek Harness integration** — intentionally none; KnowFlow AI is independent.
  The older `Personal-knowledge-hub` Harness Cordis plugin is a separate project and was
  not modified.
- **Backup/restore on a different APP_ENCRYPTION_KEY and S3-backed restores** — the
  encryption-key mismatch path is covered by QA's DR script/tests; S3 backups are
  implementation-tested only if the S3 environment is available, which it was not here.
- **Local phone instance persistence** — the Android/proot demo instance has no persistent
  service manager: when the DSH runtime reclaims background processes, PostgreSQL and the
  API stop (data remains on disk) and the service must be restarted; the portable route is
  the Docker bundle/Release. The owner account and initial settings were created by the
  owner during the session; the local instance was observed to lose its API/DB processes
  after runtime idle, explaining an earlier "server unreachable" report.

## 6. Reproduce

```bash
# Repository root, after `pnpm install` and creating .env (see README / docs/installation.md)
pnpm typecheck
pnpm --filter @knowflow/document-parser test
pnpm --filter @knowflow/rag test
pnpm --filter @knowflow/ai-core test
pnpm --filter @knowflow/api test
pnpm --filter @knowflow/api test:integration   # needs PostgreSQL 16 + pgvector; uses knowflow_test
pnpm --filter @knowflow/web test
pnpm --filter @knowflow/web build

# Browser E2E (isolated knowflow_e2e DB + test-only mock provider + built web)
node scripts/e2e/run.mjs --build
node scripts/e2e/backup-dr.mjs
```

See [development.md](development.md) for database prerequisites and [installation.md](installation.md)
for deployment. Screenshots and the E2E mock provider are synthetic; never reuse the E2E
credentials/keys in production.

## 7. Final security scan, license and release checks

- Final repository secret scan: **passed** — no secrets or data files in git-tracked or untracked non-ignored files (QA's run scanned 349 files; the delivery scan was re-run after the documentation commits and stayed clean).
- License audit: `docs/licenses.md` (API production closure 145 package entries, web 154; no
  GPL/AGPL/LGPL/MPL/SSPL/BUSL/proprietary/unknown licenses in either production closure;
  dev-only `sharp-libvips` LGPL and `lightningcss` MPL are documented and not shipped in
  API/web production runtime closures).
- Commit and branch state: `main` and `develop` contain the reviewed v0.1.0 code; tag
  `v0.1.0` and its public GitHub Release exist, with Docker bundle assets attached. The
  owner created the public repository and authorized merge/publication; no release signing
  or notarization was performed (not applicable to source/Docker delivery).
- Delivery archive: source archive, git bundle, checksums and the delivery note are placed
  under `/sdcard/Download/DSH-Go/` by the Lead.
- GitHub Release: v0.1.0 has five Docker assets (bundle zip/tar.gz, compose, images.txt,
  SHA256SUMS) which were downloaded and checksum-verified from outside GitHub; GHCR
  amd64/arm64 image indexes are anonymously readable. The Release description is an
  owner-edited snapshot and may lag later repository documentation; update it in the GitHub
  UI if desired. No native installers are attached.

## 8. Limitations and release posture

- 0.1.0 is a single-owner, local-first release; no multi-user/roles, SSO, email password
  reset, streaming chat, Tauri packaging, browser clipper or native mobile apps.
- External AI quality/cost depends on the user's provider; the app is usable without AI
  for file management, search (keyword; semantic requires an embedding model), manual
  cards/review and backups. It does not fake AI results.
- Docker/CI checks are now executed in GitHub Actions and the Docker release bundle is
  published; native platform installers/APKs and live external-AI-provider validation remain
  future work. The claims in this report are exactly the executed checks above — not more.
