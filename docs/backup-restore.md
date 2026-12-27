# Backup and Restore

KnowFlow AI has two restore paths:

1. **In-app restore** (running instance): Settings → Data & Backup → choose a backup → confirm `RESTORE`. The server validates the archive, creates a pre-restore backup, applies the data, and invalidates sessions. You log in again.
2. **Disaster-recovery CLI** (fresh database/volume or no running API): restore a downloaded `.tar.gz` archive into a target database/data directory with `apps/api/src/cli/restore-backup.ts`.

Backups contain **private knowledge data** plus encrypted AI API keys. Treat every archive as sensitive; never commit it, attach it to a public issue or upload it to an untrusted service. The encryption master key (`APP_ENCRYPTION_KEY`) is **not** in backups. Keep `.env`/the master key in a separate secure place; without it, encrypted AI keys cannot be recovered after restore (other content is unaffected; re-enter the keys).

## What a backup contains

- `manifest.json`: format/version, app and schema versions, applied migration checksums,
  creation time, row counts per table, object list with sizes/checksums, and the
  `excludedTables` list.
- `data.json`: a JSON snapshot of the application tables (24 tables in v0.1): users
  (password hashes), app_settings, model_configs (with encrypted API keys), folders,
  collections, tags, file_objects, documents, document_versions, document_chunks,
  document_collections, document_tags, document_entity_mentions, embeddings,
  knowledge_cards, review_plans, review_plan_collections, review_logs, entities,
  relations, conversations, messages, citations, search_history.
  **Excluded:** `sessions`, `processing_jobs`, `backup_records`, `audit_logs`.
- `objects/<aa>/<sha256>`: original files by content hash (included for local storage;
  S3 restore behavior is documented in the relevant release notes/implementation).
- The master encryption key and `.env` are never included.

Restoring with a **different** `APP_ENCRYPTION_KEY` makes stored AI API keys undecryptable. The UI/CLI reports this; re-enter the keys in Settings. User data, documents and embeddings are restored normally.

## In-app restore

1. Create/keep a current backup: Settings → Backup → manual backup. Download the archive off the host as well.
2. Select the backup record → Restore; type `RESTORE` when prompted.
3. The API validates manifest/checksums, creates a pre-restore backup, restores DB rows and object files, invalidates sessions and clears operational jobs.
4. Log in again. Check documents, search, graph, and AI model settings (keys may be unusable if the master key changed).
5. Keep the pre-restore backup until you have verified the restored data.

Risks: restore overwrites current data (the pre-restore snapshot is your fallback); do not run restores concurrently with uploads, processing or backups. For a large instance, stop the web/API and worker activity first.

## Disaster recovery (CLI)

Use this when the database/volume is lost or the instance is not running. It can restore into a fresh database after migrations; it does not require a logged-in session.

### Local/native installation

Prerequisites: the same source version, `.env` with target `DATABASE_URL`/`DATA_DIR`/`APP_ENCRYPTION_KEY`, PostgreSQL 16 with `vector`/`pg_trgm` extensions (create the empty database + extensions first), dependencies installed. Keep the downloaded backup archive.

```bash
# Stop the KnowFlow API process first (no writes during restore).
# From the repository root:
node apps/api/src/cli/restore-backup.ts /path/to/knowflow-backup-YYYYMMDD-HHMMSS.tar.gz --confirm
```

The CLI:
- runs pending migrations on the target database (works on a fresh empty DB);
- validates the archive (manifest, schema parity, object checksums);
- creates a pre-restore backup of the current target state in `DATA_DIR/backups`;
- writes restored objects and replaces DB rows; clears sessions/jobs;
- prints a JSON summary and the pre-restore backup ID.

Start the API again after it completes. `--confirm` is mandatory. Without it the CLI refuses to run. Do not manually edit/extract the archive; do not restore an archive from an untrusted source.

If the target database is completely gone:
1. Create an empty database with the same name and owner and apply `CREATE EXTENSION vector; CREATE EXTENSION pg_trgm;` as a superuser (see [installation.md](installation.md)).
2. Ensure `.env` still has the same `APP_ENCRYPTION_KEY`/`SESSION_SECRET` and `DATA_DIR`.
3. Run the CLI with `--confirm`.
4. Restart the API and log in with the restored owner account.

If also the application data directory was lost, restore objects via the CLI as above; it reads objects from the archive. Model cache (`DATA_DIR/models`) is not in backups and will be re-downloaded on demand. If the whole server is gone, install KnowFlow AI again (same version), point `.env` at a fresh database/data dir, then run the CLI with your off-site archive.

### Docker Compose

1. Put the backup archive somewhere readable by the container (e.g. `./backups/` on the host).
2. Stop app containers that could write: `docker compose stop api web` (keep PostgreSQL available; if the pgdata volume is lost, start a fresh Postgres first with `docker compose up -d postgres` and wait for healthy).
3. Run the CLI in a one-off API container sharing the app data volume:
   ```bash
   docker compose run --rm \
     -v "$PWD/backups:/restore:ro" \
     api node apps/api/src/cli/restore-backup.ts /restore/knowflow-backup-YYYYMMDD-HHMMSS.tar.gz --confirm
   ```
   This uses the compose `api` environment (`DATABASE_URL` built from `POSTGRES_*`, same `appdata:/data`, `APP_ENCRYPTION_KEY`). The archive is mounted read-only.
4. After success, `docker compose up -d`; open the app and log in again.
5. Remove the temporary `/restore` mount usage if desired. Keep the pre-restore backup and off-site archive.

If you lost the entire `appdata` volume, restore into the new volume with the CLI (objects are in the archive); the model cache and OCR language data are rebuilt/downloaded. If the encryption key in `.env` changed from the one used when the backup was made, API keys must be re-entered; other data still restores.

### Safety notes

- Do not run the CLI while an API process is actively serving writes to the same database/data directory. Stop it first.
- Do not run two restores concurrently.
- Verify the archive's SHA-256 against the value saved when you downloaded it.
- Do not delete the pre-restore backup until verification is complete.
- Restored archives may contain old model configs/keys; review them after restore. Audit logs/operation history may not be included in backups (check the manifest for the exact table list in your version).
- Database-level/volume snapshots (`pgdata` + `appdata`) are a complementary full-system backup for host loss; restore those only to a compatible version. The application-level backup/CLI is the portable path.

## Automatic backups

Settings → Backup → automatic backup config: enable, interval hours (1–168), retention count (1–50). The worker creates backups under `DATA_DIR/backups`; retention prunes only automatic backups, never manual ones. Download important backups off the server. Auto backup failure is visible in jobs/records.

## Backing up the master key and `.env`

Store `APP_ENCRYPTION_KEY` (and ideally the whole `.env`) in a separate password manager/secure offline location from backups. If the key is lost, API keys cannot be decrypted after restore; if `.env` is lost, generate a new one but note that the old DB password/credentials and encrypted keys require recovery/re-entry. Never publish `.env` or backups.

## Verification

The restore path (in-app and CLI) is tested against real PostgreSQL in the test suite; see [test-report.md](test-report.md) for what was actually exercised, including any unverified provider/environment conditions. Tests use synthetic data and archives only.
