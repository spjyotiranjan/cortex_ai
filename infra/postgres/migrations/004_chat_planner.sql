CREATE TABLE IF NOT EXISTS chat_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  intent TEXT CHECK (intent IN ('answer', 'execution_plan', 'clarification', 'unsupported')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS generated_plans (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES saga_runs(id) ON DELETE SET NULL,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  status TEXT NOT NULL CHECK (status IN ('generated', 'rejected', 'approved', 'superseded')),
  plan JSONB NOT NULL,
  summary TEXT NOT NULL,
  model TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS planner_audit_records (
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES chat_conversations(id) ON DELETE SET NULL,
  message_id TEXT REFERENCES chat_messages(id) ON DELETE SET NULL,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  intent TEXT NOT NULL CHECK (intent IN ('answer', 'execution_plan', 'clarification', 'unsupported')),
  provider TEXT NOT NULL,
  model TEXT,
  prompt_hash TEXT,
  response_status TEXT NOT NULL CHECK (response_status IN ('ok', 'fallback', 'validation_failed', 'provider_error', 'unsupported')),
  rejection_reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_chat_conversations_user_updated
  ON chat_conversations(user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation_created
  ON chat_messages(conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_generated_plans_user_status
  ON generated_plans(user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_planner_audit_user_created
  ON planner_audit_records(user_id, created_at DESC);

DROP TRIGGER IF EXISTS set_chat_conversations_updated_at ON chat_conversations;
CREATE TRIGGER set_chat_conversations_updated_at
BEFORE UPDATE ON chat_conversations
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_generated_plans_updated_at ON generated_plans;
CREATE TRIGGER set_generated_plans_updated_at
BEFORE UPDATE ON generated_plans
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
