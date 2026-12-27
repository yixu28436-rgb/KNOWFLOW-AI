# Releasing and Publishing (Maintainer Guide)

> **Important:** Creating a public GitHub repository, pushing the code, publishing Docker
> images, and creating a GitHub Release require the repository owner's explicit approval.
> The initial development environment had no account-level GitHub credentials for a new
> repository. Do not publish without confirmation and without the checks below.

## Current repository state (v0.1.0)

- Local Git repository: `/root/DSH output1/KnowFlow-AI`
- `main`: reserved for user-reviewed releases (currently only the repository bootstrap and
  docs; no feature merge has been made).
- `develop`: reviewed feature history for v0.1.0.
- Feature/fix branches: `feature/*`, `fix/*`.
- Old plugin repository `yixu28436-rgb/Personal-knowledge-hub` (MIT, DeepSeek Harness
  Cordis plugin) is separate and is **not** the KnowFlow AI product. Do not push KnowFlow
  AI there.
- Existing local SSH deploy key `~/.ssh/pkh_deploy_ed25519` is scoped to the old plugin
  repository; it cannot create or push to a new repository.
- See [test-report.md](test-report.md) for what was actually verified in the build
  environment and what was not (Docker runtime, live external AI providers, physical
  multi-device testing).

## Before any public release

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
5. **Docker**: build both images and run `docker compose up -d` on a Docker host or CI;
   run the smoke checks in [docker/README.md](../docker/README.md). The initial Android
   proot environment could only validate compose/nginx statically — never label Docker
   runtime "verified" without an actual build/run.
6. **Real AI provider**: optionally verify one configured provider with the user's own
   key/local Ollama. Do not commit keys. Mock provider tests are not live-provider
   verification; state this clearly.
7. **Release archive**: create a clean archive from the reviewed commit (exclude `.git`,
   `node_modules`, `.env`, `storage` data, test artifacts), record its SHA-256, and check
   the contents. Keep the generation script/release checklist in the release notes.

## GitHub repository creation (requires owner action)

Recommended new repository: `KnowFlow-AI` under the owner's account
(`yixu28436-rgb`), initially **private** until the owner approves public release.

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
3. Tag `v0.1.0` on the reviewed `main` commit:
   ```bash
   git tag -a v0.1.0 -m "KnowFlow AI v0.1.0"
   git push origin v0.1.0
   ```
4. Create a GitHub Release from the tag with notes derived from [CHANGELOG.md](../CHANGELOG.md),
   attach the source archive and its SHA-256. Do not attach user data/backups.
5. Optional: publish Docker images (e.g., GHCR) only after reviewing supply-chain,
   licensing and image contents; never bake `.env` or user data. Record image digests in
   release notes if published.

## Post-release

- Confirm the README install commands work from a clean clone (Docker and native).
- Monitor issues/security advisories; keep dependencies updated via Dependabot/weekly
  review.
- Keep backups of the repository and release assets according to your own policy.
- Remove development credentials/secrets from any temporary shared locations; rotate if
  exposed.
- Update `CHANGELOG.md`, this guide, and `test-report.md` for each release.

## Rollback

- Application code can be reverted to the previous tag; database migrations are forward-
  only. If a rollback crosses a migration, restore the pre-upgrade application backup into
  a matching version (see [backup-restore.md](backup-restore.md)). Docker image tags/rollback
  should be pinned in release notes.
