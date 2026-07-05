CREATE TABLE IF NOT EXISTS app_users (
  id TEXT PRIMARY KEY,
  primary_email TEXT NOT NULL,
  primary_email_normalized TEXT NOT NULL UNIQUE,
  display_name TEXT,
  avatar_url TEXT,
  primary_auth_provider TEXT NOT NULL CHECK (primary_auth_provider IN ('credentials', 'github', 'google', 'linkedin', 'legacy')),
  email_verified BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_provider_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'google', 'linkedin')),
  provider_account_id TEXT NOT NULL,
  provider_account_login TEXT NOT NULL,
  provider_email TEXT,
  provider_email_normalized TEXT,
  provider_email_verified BOOLEAN NOT NULL DEFAULT false,
  scopes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  disconnected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_account_id)
);

CREATE TABLE IF NOT EXISTS user_password_credentials (
  user_id TEXT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  password_iterations INTEGER NOT NULL CHECK (password_iterations > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO app_users (
  id,
  primary_email,
  primary_email_normalized,
  display_name,
  primary_auth_provider,
  email_verified
)
SELECT
  legacy_users.user_id,
  'legacy+' || md5(legacy_users.user_id) || '@local.cortex.ai',
  'legacy+' || md5(legacy_users.user_id) || '@local.cortex.ai',
  legacy_users.user_id,
  'legacy',
  false
FROM (
  SELECT DISTINCT user_id FROM saga_runs
  UNION
  SELECT DISTINCT user_id FROM user_connections
  UNION
  SELECT DISTINCT user_id FROM oauth_connection_states
) AS legacy_users
ON CONFLICT (primary_email_normalized) DO NOTHING;

WITH ranked_connections AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY platform, external_account_id
      ORDER BY updated_at DESC, created_at DESC, id DESC
    ) AS duplicate_rank
  FROM user_connections
  WHERE status = 'connected'
)
UPDATE user_connections
SET
  status = 'revoked',
  metadata = metadata || jsonb_build_object(
    'revokedByMigration',
    '003_auth_identity',
    'revokedReason',
    'duplicate_provider_account'
  )
WHERE id IN (
  SELECT id
  FROM ranked_connections
  WHERE duplicate_rank > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_connections_connected_provider_account
  ON user_connections(platform, external_account_id)
  WHERE status = 'connected';

CREATE INDEX IF NOT EXISTS idx_app_users_primary_email_normalized
  ON app_users(primary_email_normalized);

CREATE INDEX IF NOT EXISTS idx_auth_provider_accounts_user
  ON auth_provider_accounts(user_id, provider);

CREATE INDEX IF NOT EXISTS idx_auth_provider_accounts_provider_email
  ON auth_provider_accounts(provider_email_normalized)
  WHERE provider_email_normalized IS NOT NULL;

DROP TRIGGER IF EXISTS set_app_users_updated_at ON app_users;
CREATE TRIGGER set_app_users_updated_at
BEFORE UPDATE ON app_users
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_auth_provider_accounts_updated_at ON auth_provider_accounts;
CREATE TRIGGER set_auth_provider_accounts_updated_at
BEFORE UPDATE ON auth_provider_accounts
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS set_user_password_credentials_updated_at ON user_password_credentials;
CREATE TRIGGER set_user_password_credentials_updated_at
BEFORE UPDATE ON user_password_credentials
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
