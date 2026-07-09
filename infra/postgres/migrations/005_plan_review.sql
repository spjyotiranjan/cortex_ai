ALTER TABLE generated_plans
  DROP CONSTRAINT IF EXISTS generated_plans_status_check;

ALTER TABLE generated_plans
  ADD CONSTRAINT generated_plans_status_check
  CHECK (status IN ('generated', 'rejected', 'approved', 'superseded', 'cancelled'));

ALTER TABLE generated_plans
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rejected_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by TEXT REFERENCES app_users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
  ADD COLUMN IF NOT EXISTS approval_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_generated_plans_run_id
  ON generated_plans(run_id);

CREATE INDEX IF NOT EXISTS idx_generated_plans_conversation_version
  ON generated_plans(conversation_id, version DESC);
