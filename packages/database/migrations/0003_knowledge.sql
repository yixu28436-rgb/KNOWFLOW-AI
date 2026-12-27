-- KnowFlow AI schema 0003: knowledge cards, spaced-repetition review, review
-- plans/logs and the knowledge graph (entities, relations, mentions).

CREATE TABLE knowledge_cards (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_id uuid REFERENCES document_chunks(id) ON DELETE SET NULL,
  front text NOT NULL,
  back text NOT NULL,
  question_type text NOT NULL DEFAULT 'qa',
  -- 'ai' cards are suggestions that may be regenerated; anything the user
  -- creates or edits becomes 'user' and is never deleted/overwritten by AI.
  origin text NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'ai')),
  source_quote text,
  due_at timestamptz,
  interval_days integer NOT NULL DEFAULT 0 CHECK (interval_days >= 0),
  repetitions integer NOT NULL DEFAULT 0 CHECK (repetitions >= 0),
  lapses integer NOT NULL DEFAULT 0 CHECK (lapses >= 0),
  ease_factor real NOT NULL DEFAULT 2.5,
  last_reviewed_at timestamptz,
  suspended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX knowledge_cards_due_idx ON knowledge_cards (due_at) WHERE suspended = false;
CREATE INDEX knowledge_cards_document_id_idx ON knowledge_cards (document_id);
CREATE INDEX knowledge_cards_chunk_id_idx ON knowledge_cards (chunk_id);
CREATE INDEX knowledge_cards_origin_idx ON knowledge_cards (document_id, origin);
CREATE INDEX knowledge_cards_created_at_idx ON knowledge_cards (created_at DESC);

CREATE TABLE review_plans (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  daily_limit integer NOT NULL DEFAULT 20 CHECK (daily_limit BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE review_plan_collections (
  plan_id uuid NOT NULL REFERENCES review_plans(id) ON DELETE CASCADE,
  collection_id uuid NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  PRIMARY KEY (plan_id, collection_id)
);

CREATE INDEX review_plan_collections_collection_id_idx ON review_plan_collections (collection_id);

CREATE TABLE review_logs (
  id uuid PRIMARY KEY,
  card_id uuid NOT NULL REFERENCES knowledge_cards(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 4),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  interval_days integer NOT NULL,
  ease_factor real NOT NULL,
  repetitions integer NOT NULL,
  lapses integer NOT NULL,
  due_at timestamptz
);

CREATE INDEX review_logs_card_id_idx ON review_logs (card_id);
CREATE INDEX review_logs_reviewed_at_idx ON review_logs (reviewed_at DESC);

-- ---------------------------------------------------------------------------
-- Knowledge graph
-- ---------------------------------------------------------------------------

CREATE TABLE entities (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  normalized_name text NOT NULL,
  entity_type text NOT NULL,
  description text,
  aliases jsonb NOT NULL DEFAULT '[]'::jsonb,
  origin text NOT NULL DEFAULT 'ai' CHECK (origin IN ('user', 'ai')),
  confirmed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (normalized_name, entity_type)
);

CREATE INDEX entities_entity_type_idx ON entities (entity_type);
CREATE INDEX entities_name_trgm_idx ON entities USING gin (name gin_trgm_ops);

CREATE TABLE relations (
  id uuid PRIMARY KEY,
  source_entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  target_entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  relation_type text NOT NULL,
  evidence_chunk_id uuid REFERENCES document_chunks(id) ON DELETE SET NULL,
  -- Which document's extraction produced this relation; lets AI re-extraction
  -- replace only its own unconfirmed suggestions.
  evidence_document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  confidence real,
  origin text NOT NULL DEFAULT 'ai' CHECK (origin IN ('user', 'ai')),
  confirmed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT relations_no_self_loop CHECK (source_entity_id <> target_entity_id),
  UNIQUE (source_entity_id, target_entity_id, relation_type)
);

CREATE INDEX relations_target_entity_id_idx ON relations (target_entity_id);
CREATE INDEX relations_evidence_chunk_id_idx ON relations (evidence_chunk_id);
CREATE INDEX relations_evidence_document_id_idx ON relations (evidence_document_id);

CREATE TABLE document_entity_mentions (
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, entity_id)
);

CREATE INDEX document_entity_mentions_entity_id_idx ON document_entity_mentions (entity_id);

CREATE TRIGGER knowledge_cards_set_updated_at BEFORE UPDATE ON knowledge_cards
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER review_plans_set_updated_at BEFORE UPDATE ON review_plans
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER entities_set_updated_at BEFORE UPDATE ON entities
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
CREATE TRIGGER relations_set_updated_at BEFORE UPDATE ON relations
  FOR EACH ROW EXECUTE FUNCTION knowflow_set_updated_at();
