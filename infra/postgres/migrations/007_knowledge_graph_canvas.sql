DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT conname
  INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'knowledge_source_records'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%source_type%';

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE knowledge_source_records DROP CONSTRAINT %I', constraint_name);
  END IF;

  ALTER TABLE knowledge_source_records
    ADD CONSTRAINT knowledge_source_records_source_type_check
    CHECK (
      source_type IN (
        'conversation_message',
        'saga_run',
        'saga_step',
        'platform_artifact',
        'platform_snapshot',
        'chat_conversation',
        'user_correction',
        'resource_context'
      )
    );
END $$;

DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT conname
  INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'knowledge_entities'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%entity_type%';

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE knowledge_entities DROP CONSTRAINT %I', constraint_name);
  END IF;

  ALTER TABLE knowledge_entities
    ADD CONSTRAINT knowledge_entities_entity_type_check
    CHECK (
      entity_type IN (
        'user',
        'connected_account',
        'repository',
        'commit',
        'linkedin_post',
        'google_sheet_row',
        'saga_run',
        'saga_step',
        'chat_conversation',
        'tool',
        'memory',
        'platform_snapshot',
        'connected_resource',
        'artifact',
        'preference',
        'milestone'
      )
    );
END $$;

CREATE INDEX IF NOT EXISTS idx_knowledge_entities_user_status_updated
  ON knowledge_entities(user_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_knowledge_entities_user_normalized
  ON knowledge_entities(user_id, normalized_key);

CREATE INDEX IF NOT EXISTS idx_knowledge_relations_user_to
  ON knowledge_relations(user_id, to_entity_id, relation_type);
