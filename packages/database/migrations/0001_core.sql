-- KnowFlow AI schema 0001: extensions, auth, settings, audit, folders/taxonomy,
-- model configs, processing jobs queue, backup records and search history.
-- Safe to run on PostgreSQL 16 with pgvector + pg_trgm available.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Keep updated_at fresh for all tables that have the column.
CREATE OR REPLACE FUNCTION knowflow_set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Single-owner account & server-side sessions
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id uuid PRIMARY KEY,
  username text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Usernames are unique case-insensitively.
CREATE UNIQUE INDEX users_username_lower_unique ON users (lower(username));

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  csrf_hash text NOT NULL,
  user_agent text,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

-- ---------------------------------------------------------------------------
-- Settings, audit, search history
-- ---------------------------------------------------------------------------

CREATE TABLE app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text,
  entity_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_logs_created_at_idx ON audit_logs (created_at DESC);
CREATE INDEX audit_logs_action_idx ON audit_logs (action);

CREATE TABLE search_history (
  id uuid PRIMARY KEY,
  query text NOT NULL,
  mode text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX search_history_created_at_idx ON search_history (created_at DESC);

-- ---------------------------------------------------------------------------
-- File-manager folders (multi-level tree, single parent)
-- ---------------------------------------------------------------------------

CREATE TABLE folders (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  parent_id uuid REFERENCES folders(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Sentinel UUID keeps the uniqueness rule working for root folders (NULL parent).
CREATE UNIQUE INDEX folders_parent_name_unique
  ON folders (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
CREATE INDEX folders_parent_id_idx ON folders (parent_id);

-- ---------------------------------------------------------------------------
-- Knowledge taxonomy: collections (multi-level, seeded) and tags
-- ---------------------------------------------------------------------------

CREATE TABLE collections (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  parent_id uuid REFERENCES collections(id) ON DELETE RESTRICT,
  description text NOT NULL DEFAULT '',
  is_system boolean NOT NULL DEFAULT false,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX collections_parent_name_unique
  ON collections (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
CREATE INDEX collections_parent_id_idx ON collections (parent_id);
CREATE INDEX collections_sort_order_idx ON collections (sort_order, name);

CREATE TABLE tags (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  normalized_name text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- AI model configuration (API keys stored only as AES-256-GCM ciphertext)
-- ---------------------------------------------------------------------------

CREATE TABLE model_configs (
  id uuid PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('chat', 'embedding')),
  provider text NOT NULL CHECK (provider IN ('deepseek', 'openai-compatible', 'ollama', 'local')),
  label text NOT NULL,
  base_url text,
  model text NOT NULL,
  api_key_ciphertext text,
  key_version integer NOT NULL DEFAULT 1,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_external boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  is_builtin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Exactly one default model per role.
CREATE UNIQUE INDEX model_configs_default_per_role ON model_configs (role) WHERE is_default;
CREATE INDEX model_configs_role_idx ON model_configs (role);

-- ---------------------------------------------------------------------------
-- In-process job queue (claimed with FOR UPDATE SKIP LOCKED)
-- document_id FK is added in 0002 once documents exists.
-- ---------------------------------------------------------------------------

CREATE TABLE processing_jobs (
  id uuid PRIMARY KEY,
  document_id uuid,
  type text NOT NULL CHECK (type IN ('ingest', 'ai', 'embedding', 'backup', 'maintenance')),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  stage text,
  error text,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX processing_jobs_queue_idx ON processing_jobs (status, run_after, created_at);
CREATE INDEX processing_jobs_document_idx ON processing_jobs (document_id);
CREATE INDEX processing_jobs_created_at_idx ON processing_jobs (created_at DESC);
-- At most one active (queued/running) job per document. Backups have no document.
CREATE UNIQUE INDEX processing_jobs_active_document_unique
  ON processing_jobs (document_id) WHERE status IN ('queued', 'running') AND document_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Backup records (the backup files themselves live under DATA_DIR/backups)
-- ---------------------------------------------------------------------------

CREATE TABLE backup_records (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('manual', 'auto')),
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  filename text,
  storage_path text,
  size_bytes bigint,
  sha256 text,
  note text,
  error text,
  app_version text,
  schema_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX backup_records_created_at_idx ON backup_records (created_at DESC);
CREATE INDEX backup_records_kind_idx ON backup_records (kind, created_at DESC);

-- updated_at triggers
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER app_settings_set_updated_at BEFORE UPDATE ON app_settings
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER folders_set_updated_at BEFORE UPDATE ON folders
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER collections_set_updated_at BEFORE UPDATE ON collections
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER tags_set_updated_at BEFORE UPDATE ON tags
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER model_configs_set_updated_at BEFORE UPDATE ON model_configs
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER processing_jobs_set_updated_at BEFORE UPDATE ON processing_jobs
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
