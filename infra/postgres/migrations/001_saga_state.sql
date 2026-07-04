CREATE TABLE IF NOT EXISTS saga_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  command TEXT NOT NULL,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL CHECK (
    status IN (
      'PENDING',
      'PLANNING',
      'PLAN_FAILED',
      'READY',
      'RUNNING',
      'PARTIALLY_COMPLETE_RETRYING',
      'WAITING_FOR_USER',
      'COMPLETED',
      'FAILED',
      'CANCELLED'
    )
  ),
  plan JSONB,
  last_error JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS saga_steps (
  run_id TEXT NOT NULL REFERENCES saga_runs(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  step_order INTEGER NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('github', 'linkedin', 'google', 'system')),
  action TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN (
      'PENDING',
      'QUEUED',
      'RUNNING',
      'RETRY_SCHEDULED',
      'WAITING_FOR_AUTH',
      'WAITING_FOR_USER',
      'COMPLETED',
      'FAILED',
      'SKIPPED'
    )
  ),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  depends_on TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  idempotency_key TEXT NOT NULL,
  input JSONB NOT NULL DEFAULT '{}'::jsonb,
  output JSONB,
  error JSONB,
  retry_policy JSONB NOT NULL,
  next_retry_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, id),
  UNIQUE (idempotency_key)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES saga_runs(id) ON DELETE CASCADE,
  step_id TEXT,
  scope TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'completed', 'failed')),
  request_hash TEXT,
  response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (run_id, step_id) REFERENCES saga_steps(run_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS platform_artifacts (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES saga_runs(id) ON DELETE CASCADE,
  step_id TEXT,
  platform TEXT NOT NULL CHECK (platform IN ('github', 'linkedin', 'google', 'system')),
  artifact_type TEXT NOT NULL,
  external_id TEXT NOT NULL,
  url TEXT,
  idempotency_key TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (run_id, step_id) REFERENCES saga_steps(run_id, id) ON DELETE CASCADE,
  UNIQUE (run_id, platform, artifact_type, external_id)
);

CREATE TABLE IF NOT EXISTS outbox_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES saga_runs(id) ON DELETE CASCADE,
  step_id TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  FOREIGN KEY (run_id, step_id) REFERENCES saga_steps(run_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES saga_runs(id) ON DELETE CASCADE,
  step_id TEXT,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'system',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (run_id, step_id) REFERENCES saga_steps(run_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_saga_runs_status ON saga_runs(status);
CREATE INDEX IF NOT EXISTS idx_saga_steps_run_status ON saga_steps(run_id, status);
CREATE INDEX IF NOT EXISTS idx_saga_steps_next_retry ON saga_steps(next_retry_at) WHERE next_retry_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_platform_artifacts_run ON platform_artifacts(run_id);
CREATE INDEX IF NOT EXISTS idx_outbox_events_unpublished ON outbox_events(id) WHERE published_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_audit_logs_run ON audit_logs(run_id, created_at);

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS set_saga_runs_updated_at ON saga_runs;
CREATE TRIGGER set_saga_runs_updated_at
BEFORE UPDATE ON saga_runs
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_saga_steps_updated_at ON saga_steps;
CREATE TRIGGER set_saga_steps_updated_at
BEFORE UPDATE ON saga_steps
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_idempotency_keys_updated_at ON idempotency_keys;
CREATE TRIGGER set_idempotency_keys_updated_at
BEFORE UPDATE ON idempotency_keys
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_platform_artifacts_updated_at ON platform_artifacts;
CREATE TRIGGER set_platform_artifacts_updated_at
BEFORE UPDATE ON platform_artifacts
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
