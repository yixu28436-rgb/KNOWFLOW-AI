-- KnowFlow AI — PostgreSQL extensions.
--
-- Mounted into /docker-entrypoint-initdb.d for the pgvector/pgvector:pg16
-- container. It runs ONCE, as POSTGRES_USER (a superuser), on a fresh data
-- volume, against POSTGRES_DB, before the API starts.
--
-- The database "knowflow" role in some deployments is not a superuser, and
-- CREATE EXTENSION then fails ("permission denied"). Creating the extensions
-- here (superuser) avoids that. The API's migrations also use
-- CREATE EXTENSION IF NOT EXISTS, so an existing volume is harmless.
--
-- Note: init scripts do not re-run on an existing pgdata volume. If you change
-- POSTGRES_DB or restore an old volume, create the extensions manually as a
-- superuser:
--   docker compose exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
--     -c 'CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;'
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
