# KnowFlow AI — Docker release bundle

This bundle runs the prebuilt KnowFlow AI images on **Windows, macOS and Linux** with Docker
Desktop or Docker Engine. It does **not** contain a Windows `.exe`, a macOS `.dmg`, an
Android `.apk`, or the source build toolchain. It is the Docker distribution attached to a
GitHub Release.

The images are built and published by the repository's
[`Docker Release` workflow](https://github.com/yixu28436-rgb/KNOWFLOW-AI/actions/workflows/docker-release.yml)
and are stored in the GitHub Container Registry (GHCR). The bundle's `docker-compose.yml`
references the immutable versioned images; `images.txt` also records their digests.

## Requirements

- Docker Desktop for Windows/macOS (WSL2 backend recommended on Windows), or Docker Engine
  24+ with Compose v2 on Linux. `docker compose version` must work.
- About 1–2 GB of free disk space for images + database + app data.
- Network access to `ghcr.io` and Docker Hub (`pgvector/pgvector:pg16`).
- The images must be publicly readable on GHCR. Public repositories do **not** automatically
  make their container packages public. If `docker compose up -d` reports `unauthorized` or
  `denied` while pulling:
  - Open the repository owner's **Packages** page in GitHub.
  - For **both** `knowflow-ai-api` and `knowflow-ai-web`: **Package settings → Danger Zone →
    Change visibility → Public**.
  - Alternatively, the repository owner can authenticate with `docker login ghcr.io` using a
    token that has `read:packages`; this bundle is intended for anonymous public pulls.

## 1. Start on Windows (PowerShell)

Extract the bundle to a folder, open PowerShell in that folder, then:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\setup-env.ps1
docker compose up -d
```

`setup-env.ps1` uses Docker to run the bundle's `.env` generator (`node scripts/setup-env.mjs`
inside `node:24-bookworm-slim`, pulled once). If you already have Node.js 24 installed, you
can use `node scripts/setup-env.mjs` directly instead.

## 1. Start on macOS or Linux

```bash
cd knowflow-ai-<version>-docker
bash scripts/setup-env.sh           # needs openssl
# or, with Node.js 24 installed:
# node scripts/setup-env.mjs
docker compose up -d
```

The setup script prints a **one-time setup token**. Keep it for the first-run setup.

## 2. Open and verify

- Open **http://localhost:8080**.
- On a fresh installation, the first-run page asks for the setup token printed above; then
  create your local administrator account.
- Check the stack:

```bash
docker compose ps
curl http://127.0.0.1:8080/api/health
# {"status":"ok","database":"ok","version":"0.1.0",...}
```

- Configure your AI provider later under **Settings → AI models** (DeepSeek / OpenAI-compatible
  / Ollama). No API key is baked into the images or the bundle. The built-in local embedding
  model is downloaded on first use and cached in the `appdata` volume.
- Stop the app without deleting your data: `docker compose down`. Start it again with
  `docker compose up -d`.

## Data and backups

All state is in named Docker volumes:

- `postgres` database data (documents metadata, chunks, embeddings, users, settings);
- `appdata` — original files, AI-derived data, logs, model cache and application backups.

`docker compose down` keeps the volumes. **`docker compose down -v` deletes the data** — do not
run it unless you want a clean instance; back up first.

Create a backup in **Settings → Backups** and download the archive. For disaster recovery
into a fresh instance, follow the repository's
[Backup and restore guide](https://github.com/yixu28436-rgb/KNOWFLOW-AI/blob/main/docs/backup-restore.md)
and the CLI command in `apps/api/README.md`.

## Updating

1. Create and download a backup.
2. Download/extract the newer release bundle and replace this folder's files, keeping your
   `.env` (and any local edits).
3. In the extracted folder run:

```bash
docker compose pull
docker compose up -d
```

Back up the Docker volumes before large upgrades. Database migrations are forward-only.

## LAN / HTTPS / PWA

By default only `127.0.0.1:8080` is published. To use it from another device (iPad, phone,
another laptop), put an HTTPS reverse proxy in front and set `PUBLIC_WEB_ORIGIN` in `.env` to
the public origin (for example `https://knowflow.example.com`). Full instructions:
[docs/installation.md](https://github.com/yixu28436-rgb/KNOWFLOW-AI/blob/main/docs/installation.md)
and [docker/README.md](https://github.com/yixu28436-rgb/KNOWFLOW-AI/blob/main/docker/README.md).
Never expose the database port or plain HTTP beyond localhost.

## Notes and limitations

- This is still a **self-hosted PWA + server**, not a native desktop or mobile app. GitHub
  users download source/bundles and run them; there is no hosted KnowFlow service and no
  Android APK in this release.
- Docker runtime builds are validated by the repository's CI Docker job on Linux/amd64. The
  release workflow also attempts `linux/arm64` images for Apple Silicon; if your platform is
  not available in the release, use an amd64 machine/emulation or build from source.
- Real AI provider credentials are required for AI extraction/chat; nothing is preconfigured.
- AGPL-3.0-only. See `LICENSE` in the bundle and the repository for source and documentation.
