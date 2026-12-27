-- KnowFlow AI schema 0002: immutable content-addressed objects, documents,
-- versions, extracted chunks and document taxonomy relations.

CREATE TABLE file_objects (
  id uuid PRIMARY KEY,
  sha256 text NOT NULL UNIQUE,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  mime_type text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id uuid PRIMARY KEY,
  folder_id uuid REFERENCES folders(id) ON DELETE SET NULL,
  title text NOT NULL,
  original_filename text NOT NULL,
  extension text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 text NOT NULL,
  file_object_id uuid NOT NULL REFERENCES file_objects(id) ON DELETE RESTRICT,
  -- Current version (FK added below after document_versions exists).
  current_version_id uuid,
  source text NOT NULL DEFAULT 'upload',
  language text,
  page_count integer,
  chunk_count integer NOT NULL DEFAULT 0,
  -- AI analysis (derived; cleared on re-ingest, never user-confirmed taxonomy).
  summary text,
  key_points jsonb,
  keywords jsonb,
  terms jsonb,
  key_data jsonb,
  analysis_model text,
  analyzed_at timestamptz,
  ai_metadata jsonb,
  -- Processing bookkeeping. ai_error / embedding_error / parse_warnings let the
  -- worker recompute processing_status after partial failures.
  processing_status text NOT NULL DEFAULT 'queued'
    CHECK (processing_status IN ('queued', 'processing', 'ready', 'partial', 'failed')),
  ai_status text NOT NULL DEFAULT 'not_configured'
    CHECK (ai_status IN ('not_configured', 'pending', 'processing', 'ready', 'failed', 'skipped')),
  embedding_status text NOT NULL DEFAULT 'not_configured'
    CHECK (embedding_status IN ('not_configured', 'pending', 'processing', 'ready', 'failed', 'skipped')),
  processing_error text,
  parse_warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  ai_error text,
  embedding_error text,
  imported_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX documents_deleted_imported_idx ON documents (deleted_at, imported_at DESC);
CREATE INDEX documents_deleted_updated_idx ON documents (deleted_at, updated_at DESC);
CREATE INDEX documents_folder_id_idx ON documents (folder_id);
CREATE INDEX documents_file_object_id_idx ON documents (file_object_id);
CREATE INDEX documents_current_version_id_idx ON documents (current_version_id);
CREATE INDEX documents_processing_status_idx ON documents (processing_status);
CREATE INDEX documents_extension_idx ON documents (extension);
-- Dedupe lookup: active (non-trashed) documents by content hash.
CREATE INDEX documents_sha256_active_idx ON documents (sha256) WHERE deleted_at IS NULL;
CREATE INDEX documents_title_trgm_idx ON documents USING gin (title gin_trgm_ops);
CREATE INDEX documents_original_filename_trgm_idx ON documents USING gin (original_filename gin_trgm_ops);
CREATE INDEX documents_summary_trgm_idx ON documents USING gin (summary gin_trgm_ops);

CREATE TABLE document_versions (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_no integer NOT NULL CHECK (version_no >= 1),
  file_object_id uuid NOT NULL REFERENCES file_objects(id) ON DELETE RESTRICT,
  original_filename text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 text NOT NULL,
  mime_type text NOT NULL,
  is_current boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_no)
);

CREATE INDEX document_versions_document_idx ON document_versions (document_id);
CREATE INDEX document_versions_file_object_idx ON document_versions (file_object_id);
CREATE UNIQUE INDEX document_versions_one_current ON document_versions (document_id) WHERE is_current;

ALTER TABLE documents
  ADD CONSTRAINT documents_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;

ALTER TABLE processing_jobs
  ADD CONSTRAINT processing_jobs_document_fk
  FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE;

-- Extracted text chunks for each version. Only chunks of the document's
-- current version are searched/previewed; old versions keep their file only.
CREATE TABLE document_chunks (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  content text NOT NULL,
  token_count integer NOT NULL DEFAULT 0,
  char_start integer NOT NULL DEFAULT 0,
  char_end integer NOT NULL DEFAULT 0,
  locator jsonb NOT NULL DEFAULT '{}'::jsonb,
  heading_path text,
  content_hash text NOT NULL,
  search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (version_id, chunk_index)
);

CREATE INDEX document_chunks_document_id_idx ON document_chunks (document_id);
CREATE INDEX document_chunks_version_id_idx ON document_chunks (version_id);
CREATE INDEX document_chunks_content_trgm_idx ON document_chunks USING gin (content gin_trgm_ops);
CREATE INDEX document_chunks_search_vector_idx ON document_chunks USING gin (search_vector);

-- Document <-> collection relations. AI suggestions are origin='ai',
-- confirmed=false; user choices are origin='user', confirmed=true.
CREATE TABLE document_collections (
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  collection_id uuid NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  origin text NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'ai')),
  confirmed boolean NOT NULL DEFAULT false,
  confidence real,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, collection_id)
);

CREATE INDEX document_collections_collection_id_idx ON document_collections (collection_id);
CREATE INDEX document_collections_confirmed_idx ON document_collections (collection_id) WHERE confirmed;

-- Document <-> tag relations. Same origin/confirmed semantics as above.
CREATE TABLE document_tags (
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  tag_id uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  origin text NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'ai')),
  confirmed boolean NOT NULL DEFAULT false,
  confidence real,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, tag_id)
);

CREATE INDEX document_tags_tag_id_idx ON document_tags (tag_id);
CREATE INDEX document_tags_confirmed_idx ON document_tags (tag_id) WHERE confirmed;

CREATE TRIGGER documents_set_updated_at BEFORE UPDATE ON documents
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER document_collections_set_updated_at BEFORE UPDATE ON document_collections
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER document_tags_set_updated_at BEFORE UPDATE ON document_tags
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
