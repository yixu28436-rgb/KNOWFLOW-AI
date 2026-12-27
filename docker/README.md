# KnowFlow AI — Deployment (Docker Compose & local install)

This directory contains the production container setup and the nginx config.
For local development see the root `README.md`/`docs/development.md`; a short
non-Docker install is also included at the bottom of this file.

> **Verification status (important).** This project was built on an Android
> proot device without a Docker daemon, so the images and the running stack are
> **not** verified there. What *was* verified locally:
> - `docker compose config` for `docker-compose.yml` (passes; ports, env and
>   dependencies resolve). The optional S3 override is valid YAML and its
>   interpolation/requirements were reviewed, but merging both files with
>   `docker compose -f docker-compose.yml -f docker/docker-compose.s3.yml config`
>   crashes the Go runtime in this proot (signal 23 / traceback unwind) — run
>   that check on a Docker host; CI's docker job does not use the override;
> - `nginx -t` for `docker/nginx.conf`, plus a local functional run of the
>   nginx server block (SPA fallback, `no-store` shell, immutable assets,
>   security headers/CSP, `/api` proxy with `Host`/`X-Forwarded-*`, gzip,
>   `/healthz`). The proot cannot spawn nginx workers, so that run used a
>   temporary `master_process off` main config; the Docker image is unaffected;
> - `node --check` / static review of the healthcheck and smoke scripts; fixture
>   and unit/integration tests on the host;
> - the browser E2E suite against the built web + API + PostgreSQL (49/49,
>   15 screenshots) and the backup/restore DR CLI test (31/31 checks) — see
>   `tests/e2e/README.md`; these do **not** exercise nginx or containers.
>
> **Not verified locally:** `docker build` (base image pull, native module
> prebuilt binaries for linux/amd64 + linux/arm64, pnpm install inside Docker),
> `docker compose up`, the non-root nginx image, MinIO profile, HTTPS reverse
> proxy. CI (`.github/workflows/ci.yml`, job **docker**) builds both images,
> boots the real stack and runs `scripts/e2e/docker-smoke.mjs` through nginx;
> the **e2e** job runs the browser suite and the backup DR test
> (`scripts/e2e/backup-dr.mjs`). Run those jobs (or `docker compose up` on a
> Docker host) before treating deployment as verified.

---

## 1. Architecture

```
browser / PWA
   │ HTTP(S) :8080 (published on 127.0.0.1 by default)
   ▼
web   nginx-unprivileged (non-root), serves apps/web/dist, SPA fallback,
      gzip, CSP/security headers, proxies /api/* → api:8787
   │ compose network "knowflow"
   ▼
api   Node 24 running apps/api/src/server.ts directly (native TypeScript; no
      tsx/esbuild, no API build step). Fastify API + in-process job worker.
      Auto-migrates + seeds on boot (AUTO_MIGRATE=true). Not published.
   │
   ├── postgres  pgvector/pgvector:pg16 (no published port), volume pgdata
   └── /data     originals, backups, logs, caches, OCR models — volume appdata
```

Images: `knowflow-ai-api:local`, `knowflow-ai-web:local` (built locally, never
pushed). Everything needed at runtime is in the images; secrets are injected
from `.env` at run time and are **not** baked into the images (`.dockerignore`
excludes `.env*`, `storage`, `tests`, `node_modules`, build outputs).

## 2. Quick start (Docker host)

Requirements: Docker Engine 24+ with Compose v2; ~2 GB RAM free (more if local
embeddings/OCR are used); outbound network only if you configure external AI
providers or want local model/OCR downloads.

```bash
git clone <your-repo> KnowFlow-AI && cd KnowFlow-AI     # or use your checkout
node scripts/setup-env.mjs        # generates .env with strong random secrets + SETUP_TOKEN
docker compose up -d --build
# → http://localhost:8080
```

`scripts/setup-env.mjs` refuses to overwrite an existing `.env`, generates
`POSTGRES_PASSWORD` (URL-safe), `APP_ENCRYPTION_KEY` (32-byte base64),
`SESSION_SECRET` (64 hex), `SETUP_TOKEN`, and prints the one-time setup token.
Use it for first-run setup in the browser (or open `http://127.0.0.1:8080` and
enter the token when the setup form shows the "初始化令牌" field).

Prefer writing `.env` by hand? Copy `.env.example` and fill in at least
`POSTGRES_PASSWORD`, `APP_ENCRYPTION_KEY`, `SESSION_SECRET`. Compose refuses to
start without them. `.env` is gitignored and mode `0600` when generated.

### Setup token & first-run rules

- If `SETUP_TOKEN` is set, first-run setup requires that token from **any**
  address. The token is only checked until the owner account exists; after
  that it is unused (remove it from `.env` if you like).
- If `SETUP_TOKEN` is empty, setup is allowed only from loopback/private
  addresses. With the default `127.0.0.1:8080` binding, opening the app on the
  Docker host itself is allowed. Setting an empty token while publishing the
  app to a LAN/public address would block setup — configure a token instead.
- `setup-env.mjs` sets a token by default. Replace it with `--no-token` if you
  only ever initialize from localhost and prefer not to handle a token.
- Never initialize a public instance without HTTPS (`SETUP_TOKEN` travels in
  the request body). Complete setup before exposing the host.

### Configuration reference

Compose reads the repo-root `.env` automatically. `docker-compose.yml` builds the
API `DATABASE_URL` from `POSTGRES_USER`/`POSTGRES_PASSWORD`/`POSTGRES_DB` (it does
**not** reuse the host `127.0.0.1` URL from local dev), sets `NODE_ENV=production`,
`HOST=0.0.0.0`, `PORT=8787`, `DATA_DIR=/data`, `SERVE_WEB=false`, `TRUST_PROXY=true`
and `WEB_ORIGIN=http://localhost:8080`.

| Variable | Compose default | Notes |
| --- | --- | --- |
| `POSTGRES_USER` / `POSTGRES_DB` | `knowflow` / `knowflow` | Used for the DB, the API URL and `pg_isready`. |
| `POSTGRES_PASSWORD` | **required** | Must be URL-safe (the API URL embeds it). `setup-env.mjs` generates a safe base64url value. If you use reserved characters, percent-encode them or edit the API `DATABASE_URL` in an override. |
| `APP_ENCRYPTION_KEY` | **required** | 32-byte base64. Encrypts stored AI API keys. **Keep a copy outside the server.** Losing it means re-entering AI keys; changing it makes existing encrypted keys unusable (the app reports them as unusable rather than crashing). |
| `SESSION_SECRET` | **required** | ≥16 chars; signs session/CSRF hashes. Changing it logs everyone out. |
| `SETUP_TOKEN` | generated by `setup-env.mjs` | Optional; see above. |
| `WEB_PORT` | `8080` | Published as `127.0.0.1:${WEB_PORT}:8080`. |
| `PUBLIC_WEB_ORIGIN` | `http://localhost:8080` | Passed as `WEB_ORIGIN` for Origin checks. Same-host origins are always allowed; set this if you front KnowFlow with another hostname (e.g. `https://knowledge.example.com`). |
| `LOCAL_EMBEDDING_ENABLED` | `true` | Seed the built-in local embedding model. Set `false` to skip it (no semantic search/hybrid embeddings; keyword search still works, and the first ingest is much lighter). |
| `STORAGE_DRIVER` / `S3_*` | `local` / empty | Forwarded to the API. See S3 section. |
| `MAX_UPLOAD_MB` / `MAX_BATCH_FILES` | `100` / `20` | Enforced by the API. nginx allows request bodies up to 512 MB — raise `client_max_body_size` in `docker/nginx.conf` if you routinely upload many near-limit files in one batch. |
| `LOG_LEVEL` | `info` | API/Pino log level. |
| `NODE_IMAGE` / `NGINX_IMAGE` / `PNPM_VERSION` / `NPM_REGISTRY` | see Dockerfiles | Build-time overrides; e.g. `NPM_REGISTRY=https://registry.npmmirror.com` for a mirror. |
| `WORKER_CONCURRENCY` | `2` | Background ingest/AI/backup workers inside the API container. |

The web API's `TRUST_PROXY=true` makes client IP and protocol come from nginx's
`X-Forwarded-For` / `X-Forwarded-Proto`; nginx forwards `Host $http_host`,
`X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host`. `WEB_ORIGIN` is a
comma-separated allow-list for Origin checks; same-host origins are allowed
regardless, which is why `http://127.0.0.1:8080` also works with the default
`http://localhost:8080` value.

## 3. Data, backups and restore

Volumes:
- `pgdata` → PostgreSQL data directory (`/var/lib/postgresql/data`).
- `appdata` → `/data` in the API: `objects/` originals (content-addressed),
  `backups/`, `logs/`, `tmp/`, `models/` (local embedding + OCR caches).

**Application backups (recommended):** Settings → 备份 creates an app-level
tar.gz (database data JSON + originals + manifest/checksums, no sessions, no
encryption master key, no `.env`) in `appdata/backups`; download it from the
UI/API (`GET /api/backups/:id/download`) and keep a copy off the host. Restore
from Settings checks the manifest/checksums, creates a pre-restore backup, then
restores; sessions are invalidated, so you log in again. AI keys stay encrypted
in the backup but remain encrypted under the *current* `APP_ENCRYPTION_KEY` —
restoring on a host with a different key requires re-entering keys. Test a
restore on a throwaway instance before relying on it.

**Disaster recovery after losing the database/data volume (or on a fresh host):**
The portable path is the downloaded backup archive plus the restore CLI
(`apps/api/src/cli/restore-backup.ts`), which needs no running API/session and
works on a fresh database. Full details and safety notes:
[`docs/backup-restore.md`](../docs/backup-restore.md).

1. Keep `.env` (all secrets, including `APP_ENCRYPTION_KEY`) and at least one
   downloaded backup archive somewhere safe and separate from the host.
2. Make sure the database exists. If `pgdata` was lost, start a fresh Postgres
   and let it initialize: `docker compose up -d postgres` (extensions are
   created by `docker/postgres/init-extensions.sql` on a fresh volume).
3. Stop app containers that could write: `docker compose stop api web`.
4. Restore the archive into the target DB + `appdata` volume in a one-off API
   container (same env and volumes as the API):
   ```bash
   docker compose run --rm \
     -v "$PWD/backups:/restore:ro" \
     api node apps/api/src/cli/restore-backup.ts /restore/knowflow-backup-YYYYMMDD-HHMMSS.tar.gz --confirm
   ```
   The CLI runs pending migrations, validates the manifest/checksums, creates a
   pre-restore backup in `appdata/backups`, writes originals/DB rows, and clears
   sessions/jobs. Explicit env only; no API process needs to be running.
5. Start the app again: `docker compose up -d`; log in with the **original**
   owner credentials (sessions are not backed up). Verify documents, search,
   graph/review data, backups and model settings. If `.env`'s
   `APP_ENCRYPTION_KEY` differs from the one used when the backup was made, AI
   API keys are reported unusable and must be re-entered; other data restores.
6. Keep the downloaded archive's SHA-256 (shown in the backup list) and the
   pre-restore backup until verification is complete. Never restore an archive
   from an untrusted source.

The same procedure applies to local/native installs: stop the API, run
`node apps/api/src/cli/restore-backup.ts <archive> --confirm` from the repo
root with `.env` pointing at the target DB/`DATA_DIR`, then start the API.
The restore test in `scripts/e2e/backup-dr.mjs` exercises exactly this flow
(backup → download → wipe DB → fresh empty DATA_DIR → CLI restore → login and
verify data/keys, including a different-key run and a tampered-archive
rejection). It runs in CI after the Playwright suite.

There is no need to `pg_dump` for normal backups; however, a host-level volume
backup is still useful before upgrades:
```bash
# stop writes for a consistent snapshot (optional but recommended)
docker compose stop api web
docker run --rm -v knowflow-ai_appdata:/data -v "$PWD":/backup alpine \
  tar czf /backup/appdata-$(date +%F).tar.gz -C /data .
docker run --rm -v knowflow-ai_pgdata:/var/lib/postgresql/data -v "$PWD":/backup alpine \
  tar czf /backup/pgdata-$(date +%F).tar.gz -C /var/lib/postgresql/data .
docker compose start api web
```
(Volume names are `<compose project>_<volume>`; the project name is
`knowflow-ai` here.) Note that a raw `pgdata` copy is only consistent when
PostgreSQL is stopped or quiesced; application backups are the portable route.

## 4. Upgrades and operations

```bash
# 1. Take/keep a recent backup (application backup + optionally volume snapshot)
git pull                      # or update the checkout
docker compose build          # rebuild images from the new sources
docker compose up -d          # recreates changed services; API auto-migrates
docker compose ps             # all services healthy
curl -fsS http://127.0.0.1:8080/api/health
```
- Migrations are forward-only and run on API boot (`AUTO_MIGRATE=true`); the
  runner is serialized with an advisory lock and checksums applied migrations.
  Back up before major upgrades. To run explicitly:
  `docker compose run --rm api node packages/database/src/seed.ts`
  (seed runs pending migrations; it is idempotent) or set
  `AUTO_MIGRATE=false` and run `docker compose run --rm api node packages/database/src/migrate.ts`.
- Health: `api` healthcheck runs `/usr/local/bin/knowflow-healthcheck.mjs`
  (`GET /api/health` must be HTTP 200 with `status=ok` and `database=ok`);
  `web` checks `http://127.0.0.1:8080/healthz`; Postgres uses `pg_isready`.
  `docker compose ps` shows these states; web waits for the API to be healthy.
- Logs: `docker compose logs -f api web` (no secrets should appear; report any
  leak as a bug). API logs are Pino JSON; audit/runtime logs are also visible in
  Settings → 日志.
- Ports: web is published only on `127.0.0.1:8080`; `api` and `postgres` have no
  published ports. To change, edit the `ports:` mapping (prefer keeping DB
  internal). The API is reachable from the host via the web proxy.
- Non-root: API runs as `node` (uid 1000) with only `/data` writable; nginx runs
  as the unprivileged `nginx` user (uid 101). Containers set
  `no-new-privileges`. A read-only root filesystem is not enabled by default;
  add `read_only: true` + `tmpfs: [/tmp]` per service if your policy requires
  it and test local embeddings/OCR caches first.
- Health endpoint via the proxy: `GET /api/health` (public, no secrets) works
  through nginx; `/api/system/health` requires login.

## 5. HTTPS, LAN access and PWA

The default publish is loopback-only HTTP, which is the safe default:
- `http://localhost:8080` and `http://127.0.0.1:8080` are secure contexts for
  the browser, so the PWA can be installed and the session works even though
  production cookies are `Secure` on non-loopback hosts.
- To use KnowFlow from a phone/tablet or another computer, put an **HTTPS**
  reverse proxy (Caddy, Traefik, nginx, …) in front of `127.0.0.1:8080` (or
  change the binding) and set `PUBLIC_WEB_ORIGIN=https://your.host`. Do not
  expose plain HTTP to a LAN: over plain HTTP on a non-loopback host the
  session cookie is `Secure` and will not persist, and PWA installation/service
  workers require HTTPS.
- Example Caddyfile (Caddy handles certificates):
  ```
  knowledge.example.com {
      encode zstd gzip
      header Strict-Transport-Security "max-age=31536000; includeSubDomains"
      reverse_proxy 127.0.0.1:8080
  }
  ```
  Then `PUBLIC_WEB_ORIGIN=https://knowledge.example.com` in `.env`,
  `docker compose up -d`, and open `https://knowledge.example.com`. Firewall
  8080 to loopback; expose only 80/443.
- Do **not** publish PostgreSQL. If you need DB access for maintenance, use
  `docker compose exec postgres psql ...` or a temporary SSH tunnel.
- Firewall the host, keep `.env` mode `0600`, use strong secrets, keep Docker
  and images updated, and enable `SETUP_TOKEN` if you must initialize remotely.
- PDF previews are served from `/api` under the app origin (allowed by CSP
  `frame-src 'self' blob:`); no third-party CDN/script/font is used, and the
  nginx CSP enforces `script-src 'self'`. If you customize the frontend and add
  inline scripts, update `docker/nginx-security-headers.conf` accordingly.

## 6. Optional S3 / MinIO

Originals can live in any S3-compatible store while the DB, backups and caches
stay local. For an external S3 (AWS/R2/…) set in `.env` and use the normal
compose file:

```
STORAGE_DRIVER=s3
S3_ENDPOINT=https://...        # omit for AWS default
S3_REGION=us-east-1
S3_BUCKET=knowflow
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_FORCE_PATH_STYLE=true       # usually needed for MinIO/path-style endpoints
```
`docker-compose.yml` forwards these variables to the API. For a self-hosted
MinIO, an optional override is included (not run in CI):

```bash
# .env: add strong MINIO_ROOT_USER / MINIO_ROOT_PASSWORD (≥8 chars)
docker compose -f docker-compose.yml -f docker/docker-compose.s3.yml --profile s3 up -d --build
```
It starts `minio` + a one-shot `minio-init` that creates bucket `knowflow`,
publishes the MinIO console only on `127.0.0.1:9001`, and points the API at
`http://minio:9000`. Backups/logs/caches remain in `appdata`. The override uses
moving `minio/*:latest` tags for convenience — pin release tags for production,
and verify bucket creation/storage health on your host. Do not enable both
`STORAGE_DRIVER=s3` in `.env` and the override with different settings.

## 7. Local installation without Docker

Node **24** (required; native TypeScript), pnpm **11.28.5**, PostgreSQL **16**
with the `vector` (pgvector) and `pg_trgm` extensions.

1. PostgreSQL: create a role + databases and enable extensions as a superuser:
   ```sql
   CREATE ROLE knowflow LOGIN PASSWORD '...';
   CREATE DATABASE knowflow OWNER knowflow;
   CREATE DATABASE knowflow_test OWNER knowflow;
   \c knowflow
   CREATE EXTENSION IF NOT EXISTS vector;
   CREATE EXTENSION IF NOT EXISTS pg_trgm;
   \c knowflow_test
   CREATE EXTENSION IF NOT EXISTS vector;
   CREATE EXTENSION IF NOT EXISTS pg_trgm;
   ```
   The app role does not need to be a superuser once extensions exist; the
   migrations still check for them. Docker does this automatically via
   `docker/postgres/init-extensions.sql` + a superuser owner.
2. Configure: `cp .env.example .env` then fill in `DATABASE_URL`,
   `TEST_DATABASE_URL`, `APP_ENCRYPTION_KEY`, `SESSION_SECRET` (or run
   `node scripts/setup-env.mjs --out .env` and edit the DB URLs — the generated
   `POSTGRES_*` values are also the defaults Compose uses).
3. Install and prepare:
   ```bash
   pnpm install --frozen-lockfile
   pnpm db:migrate && pnpm db:seed        # also happens automatically on API boot
   pnpm build                             # web → apps/web/dist
   ```
4. Run:
   - production-style single process: set `SERVE_WEB=true` in `.env` and
     `node apps/api/src/server.ts` (or `pnpm start`), then open
     `http://127.0.0.1:8787`. Put Caddy/nginx in front for HTTPS.
   - development: `pnpm dev` (API on 8787 + Vite on 5173 with `/api` proxy).
     Web/API are loopback-only by default (`HOST=127.0.0.1`).
5. Reverse proxy (production): use the same `/api` + SPA-fallback + security
   header setup as `docker/nginx.conf`, or simply run the web container. Set
   `WEB_ORIGIN` (comma-separated) to the public origin and `TRUST_PROXY=true`
   when behind a proxy.
6. Backup/restore: same application backup semantics as above. For a fully
   fresh DB/volume, stop the API and run the DR CLI from the repo root:
   `node apps/api/src/cli/restore-backup.ts <archive.tar.gz> --confirm` with
   `.env` pointing at the target DB/`DATA_DIR` (see
   [`docs/backup-restore.md`](../docs/backup-restore.md)). The master key
   (`APP_ENCRYPTION_KEY`) is never in backups — store it separately.

## 8. Verification checklist (for a Docker host)

```bash
docker compose config -q
docker compose build
docker compose up -d
docker compose ps                                   # all healthy
curl -fsS http://127.0.0.1:8080/api/health
curl -fsSI http://127.0.0.1:8080/library           # SPA fallback + CSP headers
node scripts/e2e/docker-smoke.mjs                  # setup, upload, ingest, download, backup through nginx
docker compose logs api web --tail=100
docker compose down                                 # keep volumes; add -v to wipe
```
Also confirm `docker compose port postgres` prints nothing (DB not published)
and complete a first-run setup in a browser, upload a PDF, run keyword search,
create/download a backup, and (on a throwaway stack) restore it. The same smoke
steps run in CI in the **docker** job; the Playwright browser suite runs in the
**e2e** job against an API + built web instance on a dedicated database.

## 9. Troubleshooting

- **API restarts / 502 from nginx:** `docker compose logs api` — usually a
  missing/invalid secret (`APP_ENCRYPTION_KEY` must decode to exactly 32
  bytes), an unreachable DB (check `postgres` health), or an invalid `WEB_ORIGIN`.
- **Setup blocked ("首次初始化暂不可用"):** you are not on loopback/private and
  `SETUP_TOKEN` is unset — set a token in `.env`, `docker compose up -d`, reload.
- **Login redirects straight back / session not kept from another device:**
  plain HTTP on a non-loopback host; use HTTPS and set `PUBLIC_WEB_ORIGIN`.
- **Uploads > 100 MB or big batches fail at nginx (413):** raise
  `client_max_body_size` in `docker/nginx.conf` and `MAX_UPLOAD_MB` /
  `MAX_BATCH_FILES` as needed (API limits remain authoritative).
- **Semantic search says no embedding model:** `LOCAL_EMBEDDING_ENABLED=false`
  or the local model was never seeded; configure an embedding provider in
  Settings → AI 模型, or enable the local model. Hybrid search falls back to
  keyword search; semantic-only requests return a clear error.
- **Local model/OCR downloads fail or are slow:** first run downloads models to
  `appdata/models`; ensure outbound network or pre-seed that volume. No fake
  embeddings/results are produced when the model is unavailable.
- **Restore after losing the DB volume:** use the DR CLI in §3 /
  [`docs/backup-restore.md`](../docs/backup-restore.md); keep `.env` and backup
  archives off the host. In-app restore only works while the database is intact.
