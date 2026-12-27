# Releasing and Publishing (Maintainer Guide)

> **Important:** Repository creation, pushes, public visibility, Docker image publication and
> GitHub Releases are owner-authorized actions. For v0.1.0 the owner created the public
> repository, added the deploy key, approved merging to `main`, published the Release and
> set both GHCR packages public. Future releases and forks still need equivalent approval
> and the checks below.

## Current repository state (v0.1.0)

- Local Git repository: `/root/DSH output1/KnowFlow-AI`.
- GitHub repository: **https://github.com/yixu28436-rgb/KNOWFLOW-AI** (public).
- `main` and `develop`: reviewed v0.1.0 history; owner-approved merge to `main` and
  publication were completed. `main` is the default branch.
- `v0.1.0` tag and Release exist. Release assets: Docker compose bundle (zip/tar.gz),
  rendered compose, image digest list, SHA256SUMS, plus automatic source archives.
- GHCR: `ghcr.io/yixu28436-rgb/knowflow-ai-{api,web}:0.1.0` with `linux/amd64` and
  `linux/arm64`; both packages were set Public and anonymous manifest access was verified.
- New deploy key: `~/.ssh/knowflow_deploy_ed25519` (added by the owner to this repository
  with write access). The old `~/.ssh/pkh_deploy_ed25519` remains scoped to the old plugin
  repository.
- Old plugin repository `yixu28436-rgb/Personal-knowledge-hub` (MIT, DeepSeek Harness
  Cordis plugin) is separate and is **not** the KnowFlow AI product. Do not push KnowFlow
  AI there.
- See [test-report.md](test-report.md) for what was actually verified: local tests/E2E,
  GitHub Actions CI (quality, integration, E2E, Docker build + deployment smoke, security),
  Docker Release and GHCR; and what remains unverified (Docker Desktop Windows/macOS and
  arm64 runtime, live external AI providers, physical multi-device testing, S3 override).

## Before each future release

1. **User/maintainer review**: present the final diff, test report, delivery archive and
   known limitations. Obtain explicit approval to merge to `main` and create the public
   repository/Release.
2. **Secret and privacy scan**: run the repository's secret scanner and review results.
   Ensure no `.env`, API keys, database dumps, storage data, backups, model caches,
   screenshots with real user data, or test credentials are present in tracked files or
   history. `git status` must be clean.
3. **License audit**: re-run `pnpm licenses list --json` and the API/web production
   closures; update [licenses.md](licenses.md). Confirm AGPL-3.0-only compatibility and
   third-party notices.
4. **Tests**: run typecheck, package tests, backend integration tests with real
   PostgreSQL 16 + pgvector, web build, and Playwright E2E against the built app. Record
   actual results in [test-report.md](test-report.md). Re-verify backups/restore
   (in-app + CLI) and local embedding.
5. **Docker**: the CI `docker` job builds both images, starts the stack and runs the
   deployment smoke check (green for the v0.1.0 packaging commits). Re-run it for each
   release, and run `docker compose up -d` plus the smoke checks in
   [docker/README.md](../docker/README.md) on a Docker host if the Dockerfiles, Compose files
   or release workflow changed. The `Docker Release` workflow builds/pushes the multi-arch
   images and attaches the bundle; make any new GHCR packages Public.
6. **Real AI provider**: optionally verify one configured provider with the user's own
   key/local Ollama. Do not commit keys. Mock provider tests are not live-provider
   verification; state this clearly.
7. **Release archive**: create a clean archive from the reviewed commit (exclude `.git`,
   `node_modules`, `.env`, `storage` data, test artifacts), record its SHA-256, and check
   the contents. Keep the generation script/release checklist in the release notes.

## GitHub repository setup (completed for v0.1.0; steps for future forks)

For v0.1.0 the owner created `KNOWFLOW-AI` under `yixu28436-rgb`, added the deploy key, made
it public and published the Release. The historical/for-fork procedure is:

1. Owner creates an empty repository named `KnowFlow-AI` (no README/license generated,
   so there is no conflict with local history).
2. Owner adds a new **deploy key** (prefer a dedicated key, not the old plugin's key) with
   write access, or authenticates with GitHub CLI/SSH account access. Keys generated on
   the build device must have their public half added by the owner; private keys never
   leave the device or enter Git.
3. Configure the remote locally (example):
   ```bash
   git remote add origin git@github.com:<owner>/KnowFlow-AI.git
   # or: git remote set-url origin ...
   git push -u origin develop
   ```
   If a new deploy key is used, configure `git config core.sshCommand` for this repository
   only (not globally) and verify with `ssh -T git@github.com` that GitHub names the new
   repository.
4. Keep it private until approval. Once approved, either make it public or push `main`
   (after user review) as the default branch. Public visibility is an explicit owner
   action.
5. Do **not** push the old plugin repository, tags or release artifacts to the new
   repository accidentally. Verify `git remote -v` and branch/refs before pushing.

## Merge and tag workflow

1. Review `develop` against the test report and final diff.
2. Create a PR/merge from `develop` → `main` (or fast-forward after approval); require
   green CI.
3. Tag the reviewed commit (for v0.1.0 this was `v0.1.0`, tag commit `f15d4b2`):
   ```bash
   git tag -a v0.1.0 -m "KnowFlow AI v0.1.0"
   git push origin v0.1.0
   ```
4. Create a GitHub Release from the tag with notes derived from [CHANGELOG.md](../CHANGELOG.md).
   For v0.1.0 the owner created the Release and the `Docker Release` workflow later
   attached the Docker bundle; the Release description is an owner-editable snapshot and
   should be updated if the changelog changes. Do not attach user data/backups.
5. **Docker images / GHCR:** the `Docker Release` workflow builds `linux/amd64` +
   `linux/arm64` images, pushes them to GHCR, validates the compose bundle and uploads the
   zip/tar.gz bundle, rendered compose, image digest list and SHA256SUMS to the Release.
   GHCR packages start private: a repository owner must change each package's visibility to
   Public once (Packages → Package settings → Danger zone → Change visibility). For v0.1.0
   this was done and anonymous manifest access was verified.

## Post-release

- Confirm the README install commands work from a clean clone (Docker and native).
- Monitor issues/security advisories; keep dependencies updated via Dependabot/weekly
  review.
- Keep backups of the repository and release assets according to your own policy.
- Remove development credentials/secrets from any temporary shared locations; rotate if
  exposed.
- Verify the new Release assets and GHCR images from outside GitHub (anonymous pull /
  checksum) and update the Release description if it predates later docs. For v0.1.0 the
  owner-created Release description is the initial changelog snapshot; the repository
  README, CHANGELOG and test report now include the Docker/CI results.
- Update `CHANGELOG.md`, this guide, and `test-report.md` for each release.

## Rollback

- Application code can be reverted to the previous tag; database migrations are forward-
  only. If a rollback crosses a migration, restore the pre-upgrade application backup into
  a matching version (see [backup-restore.md](backup-restore.md)). Docker image tags/rollback
  should be pinned in release notes.
