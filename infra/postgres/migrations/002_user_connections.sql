CREATE TABLE IF NOT EXISTS user_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('github', 'google', 'linkedin')),
  status TEXT NOT NULL CHECK (status IN ('connected', 'revoked', 'expired', 'error')),
  external_account_id TEXT NOT NULL,
  external_account_login TEXT NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  access_token_ciphertext TEXT NOT NULL,
  refresh_token_ciphertext TEXT,
  token_expires_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform, external_account_id)
);

CREATE TABLE IF NOT EXISTS oauth_connection_states (
  state TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('github', 'google', 'linkedin')),
  redirect_after TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_connections_user_platform_status
  ON user_connections(user_id, platform, status);

CREATE INDEX IF NOT EXISTS idx_oauth_connection_states_expires
  ON oauth_connection_states(expires_at)
  WHERE consumed_at IS NULL;

DROP TRIGGER IF EXISTS set_user_connections_updated_at ON user_connections;
CREATE TRIGGER set_user_connections_updated_at
BEFORE UPDATE ON user_connections
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
