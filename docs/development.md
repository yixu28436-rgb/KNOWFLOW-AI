# Development Guide

This guide is for contributors running KnowFlow AI from source. User setup instructions
are in [installation.md](installation.md); architecture is in [architecture.md](architecture.md).

## Prerequisites

- **Node.js 24** (required — the API runs TypeScript through Node's native type stripping).
- **pnpm 11** (`corepack enable && corepack prepare pnpm@11.28.5 --activate`, or install pnpm).
- **PostgreSQL 16** with `pgvector` (0.6+) and `pg_trgm` extensions.
- Git, and optionally Docker for container testing.
- No `tsx`/`esbuild` is required for the backend; Vite 8 builds the web frontend.

## First local setup

```bash
git clone https://github.com/yixu28436-rgb/KnowFlow-AI.git
cd KnowFlow-AI
pnpm install
```

### Database

Using a local PostgreSQL 16 superuser:

```sql
CREATE ROLE knowflow LOGIN PASSWORD 'choose-a-strong-password';
CREATE DATABASE knowflow OWNER knowflow;
CREATE DATABASE knowflow_test OWNER knowflow;   -- integration tests
CREATE DATABASE knowflow_e2e OWNER knowflow;    -- browser E2E (optional)

\c knowflow
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
\c knowflow_test
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
\c knowflow_e2e
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
```

The app role does not need to be a superuser once extensions exist.

### Environment

```bash
cp .env.example .env
# fill DATABASE_URL, TEST_DATABASE_URL, APP_ENCRYPTION_KEY, SESSION_SECRET
# or generate random secrets:
node scripts/setup-env.mjs --out .env   # edit DATABASE_URLs for your local DB afterwards
```

Never commit `.env`. `APP_ENCRYPTION_KEY` must be 32 random bytes base64; losing/changing
it makes existing stored AI API keys undecryptable. `SETUP_TOKEN` is optional locally:
without it, first-run setup is limited to loopback/private addresses; with it, the token
is required in the setup form.

### Migrate, seed, run

```bash
pnpm db:migrate     # numbered SQL migrations; idempotent
pnpm db:seed        # 27 preset categories + built-in local embedding model; idempotent

pnpm dev            # API 127.0.0.1:8787 + web 127.0.0.1:5173 (Vite proxies /api)
# or separately:
pnpm --filter @knowflow/api start    # node apps/api/src/server.ts
pnpm --filter @knowflow/web dev

# production-style single port (after building web):
pnpm build
SERVE_WEB=true pnpm --filter @knowflow/api start   # http://127.0.0.1:8787
```

Docker runtime can auto-run migrations/seeds with `AUTO_MIGRATE=true` (set in compose);
for local runs use the explicit commands above. The API loads `.env` from the repository
root without overriding already-set environment variables.

## Runtime constraints (important)

The initial build was done inside an Android proot environment where the esbuild native
binary hangs and Docker is unavailable. To keep the app runnable there and simplify the
container, we intentionally run backend TypeScript with Node 24's native type stripping:

- All relative imports in backend/packages **must** include `.ts` extensions.
- Use `import type` / `export type` for type-only imports.
- Do not use `enum`, `namespace`, parameter properties or other non-erasable syntax.
- `tsconfig.base.json` enables `verbatimModuleSyntax`, `erasableSyntaxOnly` and
  `allowImportingTsExtensions` to enforce this during `tsc --noEmit`.
- Fenced frontend TSX/JSX is built by Vite 8 (Rolldown/Oxc); tests run through Vitest 5.
- Do **not** invoke `tsx`, esbuild CLI, or install packages requiring the esbuild binary.
- Prefer Node 24's built-in `node --test` for simple scripts/tests if Vitest is not needed.

Do not "fix" this by adding a transpiler without updating scripts, Dockerfiles, CI and
this documentation.

## Scripts and workspace

| Command | Purpose |
| --- | --- |
| `pnpm dev` | API (watch) + Vite web dev server |
| `pnpm --filter @knowflow/api start` | API only (use `SERVE_WEB=true` for built web) |
| `pnpm build` | Typecheck + build web (Vite → `apps/web/dist`) |
| `pnpm typecheck` | `tsc --noEmit` in every workspace package |
| `pnpm test` | Unit/component tests across workspace packages |
| `pnpm --filter @knowflow/api test:integration` | API integration tests against `TEST_DATABASE_URL` |
| `pnpm db:migrate` / `pnpm db:seed` | Database migrations / idempotent seed |
| `pnpm setup:env` | Generate `.env` (Node script) |
| `pnpm exec playwright test -c tests/e2e/playwright.config.ts` | Browser E2E (once installed/runnable) |

New dependencies belong in the relevant package's `package.json` (root only for shared
tooling). The lockfile is committed. Avoid duplicate dependency copies and review license
compatibility (project license: AGPL-3.0-only).

## Database changes

- Migrations are numbered SQL files in `packages/database/migrations/`; the runner in
  `packages/database/src/migrate.ts` applies them in order and records them.
- Never modify an applied migration. Add a new one.
- Test both a fresh database and an upgrade where practical; tests use
  `TEST_DATABASE_URL`, never the dev database.
- Seeds must be idempotent (27 collections, built-in local embedding model). AI-created
  data is user content; do not seed demo documents/cards.
- Originals are immutable. AI rows use `origin='ai', confirmed=false`; user-confirmed
  taxonomy/relations must never be updated by AI code paths.
- Use UUIDs, foreign keys and indexes; cascade only clearly derived data. Document new
  tables in [database.md](database.md).

## API conventions

- Contract: [api-contract.md](api-contract.md). Update contract + frontend + backend
  together for any shape change.
- Validate all input with Zod. Never interpolate user input into SQL; use parameters and
  known identifiers.
- Errors use `{ error: { code, message, details? } }`; keep 401/403/404/409/413/429/502
  semantics. Do not leak stack traces or SQL in production.
- Auth: session cookie + CSRF header on mutations; `GET /api/auth/status` issues the CSRF
  token. Setup is loopback/private or token-protected. Rate-limit auth endpoints.
- Logging: Pino with redaction. Never log document text, prompts, AI responses, API keys,
  cookies, authorization headers or DB URLs. Audit rows are metadata-only.
- Uploads: stream, validate extension/MIME/magic, enforce size/batch limits and zip-bomb
  bounds, store hashed keys only. Never trust filenames as paths.
- AI: provider calls only from the server; external consent required for `isExternal`
  models; only chunks/question are sent; validate structured output and citations;
  no model call when no retrieval sources; don't mark AI ready unless a real model ran.
- RAG citations: only server-verified chunk IDs/quotes become citations. Mock output in
  tests must not bypass validation.

## Frontend conventions

- All data from real API endpoints; no static demo data or dead buttons. Unavailable
  features show clear states. Use the shared API client (`credentials: include`, CSRF
  handling, 401 notification).
- Mantine 9 + custom theme; responsive breakpoints for desktop/tablet/mobile; Chinese
  default; accessible labels/focus/keyboard; no external CDN/fonts.
- Markdown from AI is sanitized (`react-markdown` + `rehype-sanitize`); never inject raw
  HTML from documents or models.
- PWA service worker caches only static assets; `/api/**` must stay NetworkOnly.
- Document previews: PDF via authenticated file URL with page fragment; images via
  authenticated URL; structured chunks for text/Office. Never embed user content in
  service worker caches.

## Testing

- Unit tests: parsers (all formats with synthetic fixtures), chunking/locators, RRF and
  citation validation, extraction JSON validation, SM-2 scheduling, backup/restore
  manifest logic, storage path rules, encryption/CSRF helpers.
- Integration tests: API + real PostgreSQL (`TEST_DATABASE_URL`) + temporary `DATA_DIR`;
  auth, upload, dedupe, versions, trash/purge, file preview/range, taxonomy, search,
  models/key encryption/consent, graph, review, backups/restore, jobs.
- AI provider tests use a local HTTP mock; real provider calls are manual and require user
  keys. Never put real API keys in tests or CI.
- E2E: Playwright with Chromium; QA uses `knowflow_e2e`. Browser downloads can be done
  with `pnpm exec playwright install chromium`; on Android proot use launch args
  `--no-sandbox --disable-dev-shm-usage`.
- Docker was verified in GitHub Actions CI (image builds, stack startup and deployment smoke
  on Linux/amd64); the initial Android proot build environment cannot run Docker. Docker
  Desktop on Windows/macOS and arm64 runtime startup remain host-specific checks — report
  honestly and never fake container results.
- Test results and environment limitations are recorded in [test-report.md](test-report.md).

## Security review checklist for changes

- New endpoint authenticated? Rate-limited where appropriate? CSRF handled by the shared
  mutation hook? Inputs validated? Path/SQL safe?
- New external network call disclosed/consented and limited to required text?
- New file ingestion bounded and validated, never executed? No user filename in paths?
- New AI write path never overwrites user-confirmed data? Output validated and cited?
- New log/audit line free of contents and secrets?
- New dependency license/maintenance reviewed? Any secrets/fixtures added? Gitignore correct?
- UI change uses sanitized Markdown and avoids raw HTML; no private data cached.

## Git and release

- Branch from `develop`: `feature/<scope>` / `fix/<issue>`. Commit focused changes; do
  not commit `.env`, data, backups, local model caches, generated test artifacts.
- PRs need: description, tests actually run, security/privacy impact, screenshots for UI.
- Merge to `main` requires maintainer review. Public repository creation, releases and
  package/image publication require explicit maintainer/user approval.
- Release checks: typecheck, tests, build, E2E (where runnable), secret scan, license
  audit, dependency audit, version/CHANGELOG, clean archive, checksum.
- Never commit or publish user data. Keep `.env.example` accurate and secrets out of Git.

## Android proot appendix (initial build environment only)

The source tree includes `scripts/android-proot/` because the initial development was
done on an Android phone via DSH's proot environment. There, normal PostgreSQL cannot
start: tawcroot fakes uid 0, chown is unavailable, and SysV `shmget` is blocked. The
helper compiles a local LD_PRELOAD shim, initializes/starts PostgreSQL 16, creates
role/databases/extensions and logs to `/tmp/knowflow-postgres.log`:

```bash
node scripts/android-proot/start-postgres.mjs
```

This is **not** part of Docker/normal installs. It needs `gcc`, PostgreSQL 16 and
`postgresql-16-pgvector` from apt. Do not copy this mechanism into production; use a
normal PostgreSQL server there. The helper never prints DB passwords. The esbuild hang is
also specific to this environment (Vite 8 + Node 24 native TS avoid it).

If a session's background PostgreSQL stops, run the helper again; it is idempotent. Data
is in `/var/lib/postgresql/16/main` by default (override with `ANDROID_PG_DATA`). Stop with
`node scripts/android-proot/stop-postgres.mjs`.
