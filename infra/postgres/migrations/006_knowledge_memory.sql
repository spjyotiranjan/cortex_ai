CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS knowledge_source_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (
    source_type IN (
      'conversation_message',
      'saga_run',
      'saga_step',
      'platform_artifact',
      'platform_snapshot',
      'user_correction',
      'resource_context'
    )
  ),
  source_id TEXT NOT NULL,
  platform TEXT CHECK (platform IN ('github', 'linkedin', 'google', 'system')),
  title TEXT NOT NULL,
  url TEXT,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  freshness_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, source_type, source_id)
);

CREATE TABLE IF NOT EXISTS user_memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  source_record_id TEXT NOT NULL REFERENCES knowledge_source_records(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (
    category IN (
      'preference',
      'professional_profile',
      'workflow_pattern',
      'milestone',
      'platform_fact',
      'correction',
      'general'
    )
  ),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted', 'merged')),
  content TEXT NOT NULL,
  summary TEXT NOT NULL,
  confidence NUMERIC(4, 3) NOT NULL DEFAULT 0.700 CHECK (confidence >= 0 AND confidence <= 1),
  content_hash TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, source_record_id, content_hash)
);

CREATE TABLE IF NOT EXISTS knowledge_entities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (
    entity_type IN (
      'user',
      'connected_account',
      'repository',
      'commit',
      'linkedin_post',
      'google_sheet_row',
      'saga_run',
      'saga_step',
      'artifact',
      'preference',
      'milestone'
    )
  ),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted', 'merged')),
  platform TEXT CHECK (platform IN ('github', 'linkedin', 'google', 'system')),
  name TEXT NOT NULL,
  normalized_key TEXT NOT NULL,
  summary TEXT NOT NULL,
  source_record_id TEXT REFERENCES knowledge_source_records(id) ON DELETE SET NULL,
  confidence NUMERIC(4, 3) NOT NULL DEFAULT 0.700 CHECK (confidence >= 0 AND confidence <= 1),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, entity_type, normalized_key)
);

CREATE TABLE IF NOT EXISTS knowledge_relations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  from_entity_id TEXT NOT NULL REFERENCES knowledge_entities(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  to_entity_id TEXT NOT NULL REFERENCES knowledge_entities(id) ON DELETE CASCADE,
  source_record_id TEXT REFERENCES knowledge_source_records(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted', 'merged')),
  confidence NUMERIC(4, 3) NOT NULL DEFAULT 0.700 CHECK (confidence >= 0 AND confidence <= 1),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, from_entity_id, relation_type, to_entity_id, source_record_id)
);

CREATE TABLE IF NOT EXISTS platform_metric_snapshots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('github', 'linkedin', 'google', 'system')),
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  metric_name TEXT NOT NULL,
  metric_value JSONB NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL,
  source_record_id TEXT REFERENCES knowledge_source_records(id) ON DELETE SET NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform, subject_type, subject_id, metric_name, captured_at)
);

CREATE TABLE IF NOT EXISTS memory_embeddings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('source_record', 'memory', 'knowledge_entity', 'platform_snapshot')),
  owner_id TEXT NOT NULL,
  embedding_model TEXT NOT NULL,
  dimensions INTEGER NOT NULL CHECK (dimensions > 0),
  content_hash TEXT NOT NULL,
  embedding vector(1536) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, owner_type, owner_id, embedding_model)
);

CREATE TABLE IF NOT EXISTS memory_audit_events (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  memory_id TEXT REFERENCES user_memories(id) ON DELETE SET NULL,
  source_record_id TEXT REFERENCES knowledge_source_records(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (
    event_type IN (
      'source_indexed',
      'memory_extracted',
      'memory_edited',
      'memory_disabled',
      'memory_deleted',
      'memory_merged',
      'memory_reindexed',
      'entity_indexed',
      'entity_edited',
      'entity_disabled',
      'entity_deleted',
      'entity_reindexed',
      'relation_indexed',
      'snapshot_indexed',
      'embedding_indexed',
      'embedding_skipped',
      'embedding_failed',
      'knowledge_retrieved'
    )
  ),
  actor TEXT NOT NULL DEFAULT 'system',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_knowledge_source_records_user_updated
  ON knowledge_source_records(user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_memories_user_status_updated
  ON user_memories(user_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_knowledge_entities_user_type_status
  ON knowledge_entities(user_id, entity_type, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_knowledge_relations_user_from
  ON knowledge_relations(user_id, from_entity_id, relation_type);

CREATE INDEX IF NOT EXISTS idx_platform_metric_snapshots_user_platform
  ON platform_metric_snapshots(user_id, platform, captured_at DESC);

CREATE INDEX IF NOT EXISTS idx_memory_embeddings_user_owner
  ON memory_embeddings(user_id, owner_type, owner_id);

CREATE INDEX IF NOT EXISTS idx_memory_embeddings_vector_cosine
  ON memory_embeddings USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);

CREATE INDEX IF NOT EXISTS idx_memory_audit_events_user_created
  ON memory_audit_events(user_id, created_at DESC);

DROP TRIGGER IF EXISTS set_knowledge_source_records_updated_at ON knowledge_source_records;
CREATE TRIGGER set_knowledge_source_records_updated_at
BEFORE UPDATE ON knowledge_source_records
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_user_memories_updated_at ON user_memories;
CREATE TRIGGER set_user_memories_updated_at
BEFORE UPDATE ON user_memories
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_knowledge_entities_updated_at ON knowledge_entities;
CREATE TRIGGER set_knowledge_entities_updated_at
BEFORE UPDATE ON knowledge_entities
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_knowledge_relations_updated_at ON knowledge_relations;
CREATE TRIGGER set_knowledge_relations_updated_at
BEFORE UPDATE ON knowledge_relations
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_memory_embeddings_updated_at ON memory_embeddings;
CREATE TRIGGER set_memory_embeddings_updated_at
BEFORE UPDATE ON memory_embeddings
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
