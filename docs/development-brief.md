# KnowFlow AI — Development Brief (Team)

Read first:
1. `/sdcard/Download/DSH-Go/KnowFlow-AI-Phase0-Report-20261227.md` — product requirements and Phase 0 context (Chinese).
2. `docs/api-contract.md` — binding HTTP/JSON contract and behavior.
3. This brief — environment constraints, ownership, and v1 decisions.

## Current state (as of 2026-12-27)

- Workspace: `/root/DSH output1/KnowFlow-AI`, Git branch `develop`. Do **not** commit; the Lead owns Git commits. (`main` is reserved for user-reviewed releases.)
- PostgreSQL 16.16 is **running** at `127.0.0.1:5432`. Databases `knowflow` and `knowflow_test`, role `knowflow`, extensions `vector` 0.6.0 and `pg_trgm` 1.6 enabled. Connection URL is in `.env` (never print or commit it).
- Node 24.22.1, pnpm 11.28.5. Dependencies are installed (1000 packages). No Docker, no browser yet. No site/API code has been written yet.
- Local environment is an Android proot ("tawcroot") with quirks. **PostgreSQL is running via a local compatibility shim**; do not restart/install/delete PostgreSQL, and do not touch `/tmp/pgcompat`. Use TCP `127.0.0.1:5432` and the app user, not OS socket auth.
- Git branch currently `develop`. Old project `/root/DSH output1/personal-knowledge-hub` must not be modified.

## CRITICAL runtime constraints

- **Do not use tsx, esbuild CLI, or the esbuild native binary.** The esbuild Go binary hangs indefinitely in this proot. `tsx` was removed from the project for that reason.
- Run TypeScript with **Node 24's native type stripping**: `node src/server.ts`, `node --watch src/server.ts`, `node --test ...`.
  - Relative imports **must include the `.ts` extension** (`import { x } from './foo.ts'`).
  - Use `import type` / `export type` for all type-only imports.
  - No TS `enum`, `namespace`, parameter properties, or other non-erasable syntax. Use union types and plain objects. This is enforced by `erasableSyntaxOnly` and `verbatimModuleSyntax` in `tsconfig.base.json`.
  - Workspace packages export `./src/index.ts`; importing `@knowflow/shared` from Node works (verified).
- `tsc --noEmit` via `pnpm --filter <pkg> typecheck` is the type gate.
- **Vite 8 uses Rolldown/Oxc, not esbuild** and builds fine. Vitest 5 works. Frontend uses Vite 8; do not invoke esbuild.
- Do not run root-wide `pnpm install` concurrently with other work. If you need a new dependency, tell the Lead (with package + version + why); the Lead will install it. Do not edit root `package.json`/`pnpm-lock.yaml`.
- pnpm build approvals live in `pnpm-workspace.yaml` (`allowBuilds`). Do not change them.
- DB/scripts must load `.env` explicitly. Use `process.loadEnvFile` if needed; packages may run with cwd = their own directory. `.env` is at repo root and is gitignored.
- No root `tsx` binary; no TypeScript build step for backend. API production runs via `node apps/api/src/server.ts` (Node 24 native TS) — acceptable for this project.

## v1 implementation decisions

- **Single-owner local-first app.** One user account, first-run setup. First-run setup is allowed from loopback/private addresses when `SETUP_TOKEN` is unset; when `SETUP_TOKEN` is set it must be supplied. Never allow setup from a public address without token. Remove/ignore token for local `.env` (currently unset).
- **CSRF**: cookie + `X-CSRF-Token` header on every mutating request; see contract. `GET /api/auth/status` always issues/returns the current CSRF token and cookie.
- **Session**: server-side sessions stored hashed in DB; HttpOnly cookie `kf_session`; 30 days; Secure when `NODE_ENV=production` or request is HTTPS. Password hashing Argon2id via `@node-rs/argon2` (it is installed; verify it imports — build is allowed).
- **Job runner**: v1 runs inside the API process (started from `server.ts` unless `WORKER_ENABLED=false`), isolated in `apps/api/src/jobs/`. Do not add a separate service. Poll DB queue with `FOR UPDATE SKIP LOCKED`, retries, status updates. This keeps deployment simple; Docker Compose needs api + web + postgres.
- **Worker pipeline**: upload → job `ingest`: parse → chunk → embeddings → AI extraction (if configured). Job statuses and document statuses per contract. Must be idempotent per document (delete old chunks/embeddings/cards/AI suggestions before re-creating; preserve user-confirmed data). Never mark AI features ready without a real model call; if no model configured, set `aiStatus='not_configured'` and leave AI fields null.
- **Originals**: store under `DATA_DIR/objects/<sha256[0:2]>/<sha256>` with original filename only in DB, not as path. No original modification. SHA-256 dedupe per active document. Version table for new versions. Use local storage adapter + optional S3 adapter.
- **Backups**: application-level JSON + tar.gz, not pg_dump. See API contract. Implement manual, auto (worker), download, config, validate + restore with pre-restore backup. Exclude `sessions`; invalidate sessions on restore is acceptable (user re-logs in). Keep model encrypted keys in backup but not the encryption master key. Test with local DB.
- **Embeddings**: evaluate local embeddings with `@huggingface/transformers` (Chinese-friendly small model, e.g. BGE-small-zh / multilingual-e5). Must be real semantic embeddings. If feasible on this device, make it a built-in `provider:'local'` model and seed it; otherwise report exactly why and no built-in seed. Also implement OpenAI-compatible/Ollama embedding adapters. pgvector column should support variable dimensions (unconstrained `vector`) with model identity; exact cosine search is fine for v1. Do not fake embeddings with hashes.
- **Chat extraction**: DeepSeek/OpenAI-compatible/Ollama. No model is configured by default; tests use a local stub. Do not read any Harness credentials or user API keys from outside the app. No external network call without configured model + external consent.
- **External AI consent**: app setting `externalAiConsent` (default false) stored in DB. Models marked external cannot be called until true. UI disclosure + audit. Local providers (ollama/local) don't need consent. Original files never sent to AI; only chunks/question.
- **Search**: lexical = title/filename ILIKE + chunk substring/trigram and simple tsvector; semantic = pgvector cosine; hybrid = RRF + explicit heuristic rerank. Locators always included. No embedding model → semantic mode 409; hybrid degrades to lexical. Use query embedding caching optionally; keep under timeout.
- **AI extraction** (see report): summary, core points, keywords, terms, key data, categories (map to existing collections), tags (create AI tags as needed), knowledge cards, entities/relation triples. Structured JSON, validated with Zod; retry once. Evidence chunk IDs supplied. AI suggestions use `origin='ai', confirmed=false`; user-confirmed rows (`confirmed=true`) must never be overwritten/deleted by AI. For long docs, map-reduce/batching. Keep prompts in `packages/ai-core` so they can be tested.
- **RAG**: hybrid retrieval → RRF/rerank → local context with S# markers → chat JSON → validate citations against supplied source map → build assistant markdown and citations; facts vs inferences separate. If no results, don't call model. No fake sources. Persist messages/citations/metadata. Compare mode with selected docs. No streaming in v1. Implement retries and clear errors. Use keyword-only fallback if no embedding model. Include only retrieved chunks, never originals. Prompt treats document content as untrusted data.
- **Graph**: include documents, AI entities, tags, collections and edges per contract; manual entity/relation CRUD; AI never overwrites confirmed user relations. SVG/force visualization is frontend's job; backend supplies graph data. `document_relations` (related docs) may be computed/stored for DocumentDetail.
- **Review**: SM-2-style intervals; rating 1–4 = Again/Hard/Good/Easy. New cards due immediately. Plans filter by collections. Stats and deterministic weekly summary. AI-generated cards are origin `ai`, source-backed. Manual card CRUD.
- **Stats**: real SQL counts; no fake/demo data. `pendingOrganize` definition documented in code. Empty DB shows zeros.
- **Logs/audit**: audit_logs for actions; `/api/system/logs` may be an alias for redacted audit + job events; never log content, prompts, API keys, cookies, DB URLs.
- **File formats**: pdf, docx, xlsx, pptx, txt, md, csv, png, jpg/jpeg. Parsing per contract. Accept PDF/DOCX/XLSX/PPTX even if no text (e.g. scanned/encrypted) with clear status/error. Images: local OCR with Tesseract.js (English + Simplified Chinese; language data caching/caveats documented); if OCR unavailable mark partial/failed honestly. Use page/slide/sheet/line locators.
- **UI**: Chinese default; responsive desktop/tablet/mobile; Mantine 9; 10 nav items; visual polish matters but functionality first. No fake data/buttons. All pages connected to real API. PWA manifest + service worker (static shell only; never cache API responses or private content). Must handle loading/empty/error states, auth/setup, 401 redirect, CSRF. Use the contract; `GET /api/auth/status` first. API base `/api`. Vite dev server proxy `/api` → `http://127.0.0.1:8787`. Production: API can serve `apps/web/dist` when `SERVE_WEB=true`.
- **AI keys**: encrypt AES-256-GCM with `APP_ENCRYPTION_KEY` (base64 32 bytes). Do not log. Key never returned. Use AAD maybe model id; keep decrypt path consistent. If key changes, decryption should fail gracefully and mark key unusable, not crash.
- **Image/file content security**: MIME/magic allowlist, size/batch limits, no path traversal, zip bomb checks, sanitized markdown rendering, CSP, no CDN.
- **Tauri 2**: out of scope for this build.
- **No GitHub actions/credentials**: do not push or publish anything. Local only.

## Ownership and write scopes

| Member | Scope (do not write outside without coordinating) | Deliverables |
| --- | --- | --- |
| Lead | root config, docs, `.github`, `docker`, `scripts`, `tests/e2e`, final integration; may make targeted fixes anywhere after telling owner | scaffolding, final integration, backups? Docker/CI, packaging, docs, final QA, Git |
| backend-engineer | `packages/database`, `packages/storage`, `packages/shared`, `apps/api` | DB schema/migrations/seed, API/DB/storage/auth, all non-AI endpoints, AI endpoint integration, job runner, backups, tests |
| ai-engineer | `packages/document-parser`, `packages/ai-core`, `packages/rag` | parsers + fixtures/tests, provider adapters + prompts + extraction, chunking/rerank/citation validation, local embedding evaluation, tests |
| frontend-engineer | `apps/web` | complete React/Vite/Mantine PWA UI, all pages, API client, responsive/a11y, tests/build |
| qa-engineer (later) | `tests/e2e`, `docker`, `.github/workflows`, `docs` (coordinate with Lead) | real browser E2E, Docker/CI, docs, security/perf checks |

- Share interfaces early: AI engineer exports packages; backend imports them. Message each other + Lead with exact export signatures as soon as stable. If packages are not ready, backend should proceed with everything else.
- Do not edit `.env`, `pnpm-lock.yaml`, root `package.json`, or `pnpm-workspace.yaml`.
- Do not commit to Git, do not push, do not create GitHub repos, do not delete user files.
- Run typecheck + tests for your scope. Report real results; do not claim untested things. If something fails due to environment (e.g., esbuild), report it.
- Keep code modular, typed, commented where non-obvious, error-handled. No large `any`; prefer `unknown` + Zod. API validation everywhere. No dead code. No placeholder features presented as done.
- Focus first on a complete working vertical slice, then depth. Message the Lead when you have a stable milestone or blocker. If you need to stop, leave a concise handoff note in your final message and make sure the workspace is in a buildable state.

## Environment commands

```bash
cd "/root/DSH output1/KnowFlow-AI"
pnpm --filter @knowflow/<pkg> typecheck
pnpm --filter @knowflow/<pkg> test
node apps/api/src/server.ts        # after backend writes it
pnpm --filter @knowflow/web dev    # after frontend writes it
```

Useful:
- DB: `psql "$DATABASE_URL"` after sourcing `.env` (do not print secrets).
- API expected on `127.0.0.1:8787`; web dev on `127.0.0.1:5173`; never port `3080` (Harness).
- `curl` is installed; `jq` is installed. `strace` is installed but ptrace is restricted; `file` is not installed.
- Avoid commands that kill by broad pattern (`pkill -f ...`); they can kill your own shell. Killing process by exact PID / `pkill -x esbuild` is safe.

## Agent coordination

- Teammates: `backend-engineer`, `ai-engineer`, `frontend-engineer` (and later `qa-engineer`), Lead `lead`.
- Use `send_message` to coordinate; shared task board has tasks (claim yours if instructed).
- Report concise progress with: done / files / tests run / blocked / next.
- The Lead may send additional requirements/changes. The API contract is authoritative; if it must change, coordinate with Lead + frontend.
