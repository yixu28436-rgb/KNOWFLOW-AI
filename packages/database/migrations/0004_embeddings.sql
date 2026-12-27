-- KnowFlow AI schema 0004: chunk embeddings isolated per embedding model.
-- The vector column is unconstrained so models with different dimensions can
-- coexist; exact cosine search is used at personal scale.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE embeddings (
  id uuid PRIMARY KEY,
  chunk_id uuid NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,
  model_config_id uuid NOT NULL REFERENCES model_configs(id) ON DELETE CASCADE,
  embedding vector NOT NULL,
  dimensions integer NOT NULL CHECK (dimensions > 0),
  content_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (chunk_id, model_config_id)
);

CREATE INDEX embeddings_model_config_id_idx ON embeddings (model_config_id);
CREATE INDEX embeddings_chunk_id_idx ON embeddings (chunk_id);
