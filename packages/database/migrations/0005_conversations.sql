-- KnowFlow AI schema 0005: RAG conversations, messages and server-validated
-- citations. Only validated citations referencing supplied chunks are stored.

CREATE TABLE conversations (
  id uuid PRIMARY KEY,
  title text NOT NULL DEFAULT '新对话',
  mode text NOT NULL DEFAULT 'qa' CHECK (mode IN ('qa', 'compare')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX conversations_updated_at_idx ON conversations (updated_at DESC);

CREATE TABLE messages (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX messages_conversation_idx ON messages (conversation_id, created_at, id);

CREATE TABLE citations (
  id uuid PRIMARY KEY,
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_id uuid REFERENCES document_chunks(id) ON DELETE SET NULL,
  marker text NOT NULL,
  quote text NOT NULL,
  locator jsonb,
  verified boolean NOT NULL DEFAULT true,
  rank integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX citations_message_id_idx ON citations (message_id);
CREATE INDEX citations_document_id_idx ON citations (document_id);
CREATE INDEX citations_chunk_id_idx ON citations (chunk_id);

CREATE TRIGGER conversations_set_updated_at BEFORE UPDATE ON conversations
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
