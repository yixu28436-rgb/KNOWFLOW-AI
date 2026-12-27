# Installation and Deployment

KnowFlow AI v0.1.0 runs as a self-hosted web app:

- **Server**: Node.js 24 + PostgreSQL 16 (pgvector, pg_trgm), or Docker Compose.
- **Clients**: modern desktop/tablet/mobile browsers; the app is an installable PWA.
- **Not required**: DeepSeek Harness, any specific AI provider, cloud services, or a paid subscription.

Choose **Docker Compose** for most Windows/macOS/Linux installations, or **native Node.js** if you prefer to manage the database/process yourself. For development setup see [development.md](development.md).

---

## 1. Requirements

| Deployment | Requirements |
| --- | --- |
| Docker (recommended) | Docker Engine/Desktop with Compose v2; ~2 GB free disk plus space for documents and models; Node 24 **or** bash+openssl (to generate `.env`); a modern browser |
| Native | Node.js 24, pnpm 11, PostgreSQL 16 with `pgvector` 0.6+ and `pg_trgm`; ~2 GB free disk; 2 GB RAM minimum (4 GB recommended, especially with local embeddings/OCR) |
| Server-side AI | Optional: API key for DeepSeek/OpenAI-compatible service, or a reachable Ollama instance. Built-in local embeddings work offline after the model is downloaded. |
| Devices | Chrome/Edge/Firefox/Safari recent versions. PWA install on Android/iPad requires HTTPS (or localhost). |

Ports used by default: web `8080` (Docker, bound to `127.0.0.1`), API `8787` (local native only; internal in Docker), PostgreSQL `5432` (internal only in Docker).

---

## 2. Docker Compose installation

### 2.1 Get the code

```bash
git clone https://github.com/yixu28436-rgb/KnowFlow-AI.git
cd KnowFlow-AI
```

If you received a source archive instead, extract it and `cd` into the directory containing `docker-compose.yml`.

### 2.2 Generate `.env`

```bash
# With Node 24 (recommended):
node scripts/setup-env.mjs

# Or without Node (needs bash + openssl):
bash scripts/setup-env.sh
```

The scripts refuse to overwrite an existing `.env`. They generate:

- `POSTGRES_PASSWORD` — strong database password (also embedded in the local DB URL);
- `APP_ENCRYPTION_KEY` — random 32-byte key for encrypting AI API keys;
- `SESSION_SECRET` — session signing secret;
- `SETUP_TOKEN` — one-time first-run setup token (printed once on the terminal).

Keep `.env` private (mode 0600 is set by the scripts). Back it up separately from data backups, or at least keep `APP_ENCRYPTION_KEY` safe: without it, stored AI keys cannot be decrypted after a restore. If you prefer to fill secrets manually, copy `.env.example` to `.env` and generate values with `openssl rand`.

Optional keys (see `.env.example`): `PUBLIC_WEB_ORIGIN` (for an HTTPS reverse proxy hostname), `SETUP_TOKEN` (set for remote/initial setup; can be removed after setup), `LOCAL_EMBEDDING_ENABLED`, `MAX_UPLOAD_MB`, `MAX_BATCH_FILES`, `NPM_REGISTRY`, and S3 settings.

### 2.3 Start

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:8080/api/health
```

The first build downloads Node/nginx/PostgreSQL images and installs npm dependencies; allow several minutes. The API waits for PostgreSQL, then (with `AUTO_MIGRATE=true`) applies migrations/seeds automatically. `docker compose ps` should show the API and web healthy and PostgreSQL healthy (it has no host port).

Open **<http://localhost:8080>**.

### 2.3b Prebuilt release bundle (no local build)

The v0.1.0 GitHub Release includes a Docker bundle with prebuilt `linux/amd64`/`linux/arm64`
images, a composed `docker-compose.yml`, setup scripts and checksums. Download
`knowflow-ai-0.1.0-docker-bundle.zip`/`.tar.gz` from
<https://github.com/yixu28436-rgb/KNOWFLOW-AI/releases/tag/v0.1.0>, extract it, then run the
setup script (`powershell -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1` on Windows
or `bash scripts/setup-env.sh` on macOS/Linux) and `docker compose up -d`. The two GHCR
packages are Public; if pulling fails with unauthorized, the package visibility/owner step
described in the bundle README must be applied. No local Node build is required for this path.

### 2.4 First-run setup

On a clean database, the app shows an initialization screen:

1. Enter the **setup token** printed by `setup-env.mjs/.sh` (or the one you set).
2. Choose the local owner username and a strong password (≥ 10 characters).
3. After creating the owner you are logged in and can start uploading documents.

If you started without a token in a context that is not loopback/private, setup is refused for safety; set `SETUP_TOKEN` in `.env`, restart with `docker compose up -d`, and retry. After setup, you may remove `SETUP_TOKEN` if you want (restart for it to take effect) — the endpoint is no longer allowed once an owner exists.

> If you lose both the owner password and all sessions, there is no email reset flow (self-hosted, no outbound mail). Recovery requires operator access to the database. Keep your owner password safe. See the troubleshooting section.

### 2.5 Smoke checks

```bash
# API health through nginx
curl -fsS http://127.0.0.1:8080/api/health
# Container logs (secrets and document text are not logged)
docker compose logs -f api
# Data is in named volumes
docker volume ls | grep knowflow
```

Local AI embedding model files are downloaded on first use into the `appdata` volume (`/data/models`). If you do not configure a Chat model, file management, search, manual review cards, and settings still work; AI extraction/question-answering shows a clear "not configured" state.

---

## 3. Daily operation

### Start / stop / logs

```bash
docker compose up -d          # start (if already built)
docker compose down           # stop containers; data volumes are kept
docker compose logs -f api    # follow API logs
docker compose restart api    # restart API only
```

`docker compose down -v` **deletes the data volumes** (PostgreSQL + originals + backups + model cache). Use only when you intentionally want to wipe everything, and only after an off-site backup.

### Updates

1. Create/download a backup in **设置 → 数据备份** (and keep a copy off the server).
2. Pull the new version:
   ```bash
   git pull
   docker compose up -d --build
   ```
3. The API applies new forward migrations automatically. Check `/api/health` and the app.
4. Schema migrations are forward-only; for a rollback restore the pre-upgrade backup. Keep the previous source version/image tag if you need to roll back application code.

### Backups

- In-app: **设置 → 数据备份** for manual backup, download, restore, automatic interval/retention.
- Backups contain private data and encrypted API keys. Download them to an encrypted/private location; do not commit them or store them in a public cloud folder.
- **Disaster recovery** (lost DB/volume): download backups regularly. A fresh instance must be able to import that archive — see the restore instructions in [docker/README.md](../docker/README.md) / [CHANGELOG](../CHANGELOG.md) for the exact command supported by this version. `docker/README.md` also covers volume-level backups as a fallback.
- Docker volume snapshots (`pgdata`, `appdata`) can be taken while the stack is stopped for full-system backups; the app-level backup is still recommended for portability.

### Configuration changes

Edit `.env`, then `docker compose up -d` to apply. `APP_ENCRYPTION_KEY` changes require re-entering AI API keys (old ciphertext becomes unreadable). `PUBLIC_WEB_ORIGIN`/HTTPS changes should be paired with a reverse proxy; see below.

---

## 4. Access from tablets/phones and HTTPS

The default compose file publishes the web port only on `127.0.0.1:8080` so that a fresh install is not exposed to the network. For access from an iPad/Android tablet/another computer, put an HTTPS reverse proxy in front:

- **Caddy** (example, host-level):
  ```caddyfile
  knowflow.example.com {
      reverse_proxy 127.0.0.1:8080
  }
  ```
  Point DNS at the server, allow ports 80/443, then set in `.env`:
  ```
  PUBLIC_WEB_ORIGIN=https://knowflow.example.com
  ```
  and `docker compose up -d`. The compose API service trusts the proxy and uses the public origin for cookie/Origin handling. Keep the web port loopback-only.
- **Nginx/Traefik** work similarly: forward `/` to `127.0.0.1:8080`, preserve `Host` and `X-Forwarded-Proto`, and set `PUBLIC_WEB_ORIGIN` to the external URL.
- **No public domain?** Use a private DNS name/Tailscale or a local CA (e.g. Caddy `tls internal`) and install the CA certificate on client devices. Browsers only offer PWA install/secure APIs over HTTPS (localhost is also a secure context). Without HTTPS, use plain browser access over LAN; treat it as insecure.
- Do **not** expose the API container or PostgreSQL directly. Do not port-forward the raw `8080` port to the internet without TLS and access control.
- Session cookies become `Secure` on HTTPS; CSRF/Origin checks use the public origin. If you use a different hostname, update `PUBLIC_WEB_ORIGIN`. PWA install: open the app in Chrome/Edge (Android/desktop) or Safari (iPad/iPhone; Share → Add to Home Screen) over HTTPS.

The default compose `127.0.0.1` binding can be changed for a trusted LAN-only experiment (e.g. `0.0.0.0:8080:8080`), but that exposes login/setup over plain HTTP. Use HTTPS in real use.

---

## 5. Native installation (Linux)

macOS/Windows users can use Docker Desktop; the instructions below target Ubuntu 24.04/Debian-family Linux. You can adapt paths/package names for other distributions.

### 5.1 Install prerequisites

```bash
sudo apt-get update
sudo apt-get install -y postgresql-16 postgresql-16-pgvector \
  postgresql-client-16 git curl ca-certificates
# Node.js 24 + pnpm 11 (e.g. via NodeSource/your package manager or corepack)
node --version   # must be v24.x
pnpm --version   # v11.x
```

For local builds you also need build tools (`gcc`, `make`, Python 3) if native modules lack prebuilt binaries for your platform (`apt-get install -y build-essential python3`).

### 5.2 Prepare PostgreSQL

```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE knowflow LOGIN PASSWORD 'CHANGE_ME_STRONG';
CREATE DATABASE knowflow OWNER knowflow;
\c knowflow
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
SQL
```

Create `knowflow_test`/`knowflow_e2e` the same way only if you plan to run tests/E2E. Extensions must be created by a superuser; the app role does not need superuser rights.

### 5.3 Clone, configure, build

```bash
git clone https://github.com/yixu28436-rgb/KnowFlow-AI.git
cd KnowFlow-AI
pnpm install

cp .env.example .env
# Set DATABASE_URL=postgresql://knowflow:...@127.0.0.1:5432/knowflow
# Set APP_ENCRYPTION_KEY / SESSION_SECRET (or generate with setup-env.mjs first, then edit URLs)
# Optional: SETUP_TOKEN=... for first-run setup protection
pnpm db:migrate
pnpm db:seed
pnpm build
```

`pnpm db:seed` inserts the 27 preset categories and the built-in local embedding model; it is idempotent.

### 5.4 Run

Option A — API serves the built PWA on one port (no nginx needed):

```bash
# .env: SERVE_WEB=true (or pass inline)
SERVE_WEB=true node apps/api/src/server.ts
# open http://127.0.0.1:8787
```

Option B — nginx/Caddy serves `apps/web/dist` and proxies `/api` to `127.0.0.1:8787`; run:

```bash
node apps/api/src/server.ts
```

Optionally run under systemd (adapt paths/user). Example:

```ini
# /etc/systemd/system/knowflow.service
[Unit]
Description=KnowFlow AI API
After=network.target postgresql.service

[Service]
Type=simple
User=knowflow
WorkingDirectory=/opt/KnowFlow-AI
EnvironmentFile=/opt/KnowFlow-AI/.env
ExecStart=/usr/bin/node apps/api/src/server.ts
Restart=on-failure
RestartSec=3
# Hardening (adjust to your environment)
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/opt/KnowFlow-AI/storage

[Install]
WantedBy=multi-user.target
```

Use absolute paths that exist on your system; the storage directory must be writable by the service user (`DATA_DIR`). If you use `SERVE_WEB=true`, the `.env` for the service should include it. For first-run setup, either use a token (`SETUP_TOKEN`) or perform setup from localhost before exposing the service.

### 5.5 Verify and back up

- Open the web app, complete first-run setup, upload a test file.
- Set up manual/automatic backups in the UI and download one archive.
- Keep `.env` (especially `APP_ENCRYPTION_KEY`) separate from data backups.
- To uninstall: stop the API/remove the systemd unit; drop the databases and remove the data directory **only after** you have backups. Deleting the data directory is irreversible.

---

## 6. Storage configuration (local or S3-compatible)

Default: local filesystem under `DATA_DIR`:

```
DATA_DIR/
  objects/<sha256[0:2]>/<sha256>   # immutable originals
  backups/                         # backup archives
  models/                          # local embedding + OCR caches
  tmp/                             # temporary upload/processing files
  logs/                            # optional application logs
```

For S3-compatible storage, set in `.env` (compose already forwards these):

```
STORAGE_DRIVER=s3
S3_ENDPOINT=https://s3.example.com       # for MinIO: http://minio:9000 (compose network)
S3_REGION=us-east-1
S3_BUCKET=knowflow
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_FORCE_PATH_STYLE=true
```

Use a dedicated bucket with least-privilege credentials (object get/put/delete/list as required). Original files/databases still need backups; object storage must be included in your backup strategy. Docker Compose includes no MinIO by default; see `docker/README.md` for the optional setup and S3 verification status. If `STORAGE_DRIVER=local` and S3 variables are empty, they are ignored.

---

## 7. Upgrade, rollback, and data recovery

- **Before upgrade**: make a manual backup and download it off the server; keep a copy of `.env` and the encryption key.
- **Upgrade**: pull the new source, rebuild (`docker compose up -d --build` or `pnpm install && pnpm build`), restart. Migrations apply forward. Schema versions are recorded in the DB and backup manifest.
- **Rollback**: application code can be checked out to the previous tag/release; database migrations may not be backwards-compatible. If a rollback crosses a migration, restore the pre-upgrade backup into a matching version. Test restores on a copy first.
- **Restoring via UI**: select a backup record → restore → confirm `RESTORE`. The app creates a pre-restore backup, validates and applies data, and invalidates sessions; log in again. Model API keys encrypted with a different `APP_ENCRYPTION_KEY` become unusable and must be re-entered.
- **Disaster recovery after losing the database/volume**: use the off-site backup archive and the restore path documented in [docker/README.md](../docker/README.md) for this version. Keep the encryption master key; without it, encrypted AI keys cannot be recovered (other content can). Do not merge old and new databases manually.
- Never restore an archive from an untrusted source; it can contain arbitrary data and files.

---

## 8. AI service setup (after installation)

1. Open **系统设置 → 模型配置**.
2. Add a Chat model:
   - DeepSeek: provider DeepSeek, Base URL `https://api.deepseek.com/v1`, model as documented by DeepSeek, API key from your DeepSeek account.
   - OpenAI-compatible: provider OpenAI-compatible, base URL and model of your service (OpenAI, vLLM, LM Studio, LocalAI, etc.).
   - Ollama: provider Ollama, base URL e.g. `http://127.0.0.1:11434` or LAN host, model name.
3. Add an Embedding model (or use the built-in local model). DeepSeek's chat API is supported; do not assume it offers embeddings — use a separate embedding provider if you want semantic retrieval with DeepSeek chat. The built-in local embedding requires no API key and is Chinese-friendly; its model (~24 MB) downloads once (from hf-mirror by default in this build) and is cached in `DATA_DIR/models`.
4. If the provider is external, read the data-sharing disclosure and enable **external AI consent**; only text chunks + questions are sent, never original files. You can turn it off at any time.
5. Use **测试连接**; errors are shown without exposing keys.
6. Upload a test document and run **处理/重新分析**; AI extraction/API model availability is shown on the document and in system health.
7. For RAG, open **AI 知识助手**, ask a question grounded in your uploaded files, and click citations. Verify sources before relying on answers.

Keys are encrypted at rest and never returned by the API. They are not included in logs; the master encryption key is not in backups. External AI usage may incur provider fees; KnowFlow AI itself is free.

---

## 9. Troubleshooting

| Symptom | Checks |
| --- | --- |
| `docker compose up` fails for missing env | Run `node scripts/setup-env.mjs` or `bash scripts/setup-env.sh`; ensure required `POSTGRES_PASSWORD`, `APP_ENCRYPTION_KEY`, `SESSION_SECRET` are set in `.env`. |
| API never healthy / DB connection errors | `docker compose logs postgres api`; confirm the DB service is healthy; on a reused volume ensure extensions exist; `docker compose config` for env interpolation; verify `POSTGRES_PASSWORD` has no unescaped URL characters. |
| First-run setup refused | Set a `SETUP_TOKEN` in `.env`, restart, and use it; or access via localhost. Setup is not allowed from public addresses without a token. |
| Forgot owner password | v0.1.0 has no email/password reset flow. Keep the owner password and a secure backup of `.env` + data. With host/database access, a maintainer can perform an offline operator recovery; do not share DB access. |
| AI features disabled | Configure a Chat model and (for semantic search) an Embedding model; enable external consent for external providers. Check **系统健康** and test the model. |
| Local embedding fails/downloads | Check network access to the model host; the cache lives in `DATA_DIR/models` (`/data/models` in Docker). You can pre-warm or switch to an OpenAI-compatible/Ollama embedding endpoint. |
| Semantic search 409/no embedding | No active embedding model, or the local model failed to load. Check Settings → Models and system health; hybrid search falls back to keyword only. |
| Upload rejected | Check type allowlist, MIME/magic match, per-file size/batch limits, disk space; inspect the per-file error. Encrypted/corrupt Office/PDF files are rejected or marked partial. |
| OCR unavailable | The OCR language files (eng/chi_sim) may not be downloadable (offline) or the cache is missing; pre-warm or use hosted? OCR is local. Documents still show warnings; upload text-based versions if needed. |
| PWA can't be installed | Serve over HTTPS (or localhost) with a trusted certificate; service workers require a secure context. Update/reload after deploys. |
| Restore fails/invalid | Check archive checksum/manifest; ensure the app version and schema are compatible; do not extract/modify the archive; restore from a trusted source. Restore pre-creates a backup. |
| API key marked unusable after restore | The stored key was encrypted with a different `APP_ENCRYPTION_KEY`; re-enter the key in Settings. |
| Port conflicts | Change `WEB_PORT`/`PORT` (native); keep DSH/internal ports free; do not expose PostgreSQL. |
| Browser shows stale UI after update | Reload; PWA service worker updates automatically; clear site data for the origin if a stale shell persists. |

---

## 10. What is not covered here

- **Docker runtime verification**: GitHub Actions CI has built both images, started the stack and passed the deployment smoke test on Linux/amd64. The v0.1.0 release workflow built/pushed multi-arch images and attached the compose bundle. Docker Desktop on Windows/macOS, arm64 image startup and S3/MinIO override behavior have not been executed; see the test report for the exact matrix.
- **External AI providers**: behavior, pricing, rate limits and data policies depend on the provider; real provider testing requires your own API key. Automated tests use a local mock for protocol/citation validation and local embeddings for semantic search.
- **Tauri 2**: not part of v0.1.0; planned as an optional wrapper for a later version.
- **Real device testing** (Windows/macOS/iPad/Android tablets): use responsive browser testing plus your own device acceptance; report any device-specific issues.

For security details see [security.md](security.md); for day-to-day usage see [user-guide.md](user-guide.md); for verification evidence see [test-report.md](test-report.md).
