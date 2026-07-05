import { pbkdf2Sync, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { JsonValue } from "@cortex/shared";
import type { QueryResultRow } from "pg";
import type { Database, DatabaseClient } from "./database";
import { ConnectionRepository, type ConnectionPlatform } from "./connection-repository";

type JsonRecord = Record<string, JsonValue>;

export type AuthProvider = "credentials" | ConnectionPlatform;
export type OAuthAuthProvider = ConnectionPlatform;
export type PasswordMode = "sign-in" | "sign-up";

interface AppUserRow extends QueryResultRow {
  id: string;
  primary_email: string;
  primary_email_normalized: string;
  display_name: string | null;
  avatar_url: string | null;
  primary_auth_provider: AuthProvider | "legacy";
  email_verified: boolean;
  created_at: Date;
  updated_at: Date;
}

interface PasswordCredentialRow extends QueryResultRow {
  user_id: string;
  password_hash: string;
  password_salt: string;
  password_iterations: number;
}

interface ProviderAccountRow extends QueryResultRow {
  id: string;
  user_id: string;
  provider: OAuthAuthProvider;
  provider_account_id: string;
  provider_account_login: string;
  provider_email: string | null;
  provider_email_normalized: string | null;
  provider_email_verified: boolean;
  scopes: string[];
  metadata: JsonRecord;
  disconnected_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface AppUserRecord {
  id: string;
  primaryEmail: string;
  primaryEmailNormalized: string;
  displayName: string | null;
  avatarUrl: string | null;
  primaryAuthProvider: AuthProvider | "legacy";
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderSignInInput {
  provider: OAuthAuthProvider;
  providerAccountId: string;
  providerAccountLogin: string;
  providerEmail?: string | null;
  providerEmailVerified: boolean;
  displayName?: string | null;
  avatarUrl?: string | null;
  scopes?: string[];
  accessToken?: string | null;
  refreshToken?: string | null;
  tokenExpiresAt?: Date | null;
  metadata?: JsonRecord;
}

export interface PasswordSignInInput {
  email: string;
  password: string;
  mode: PasswordMode;
  displayName?: string | null;
}

export class AuthRepositoryError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const PASSWORD_ITERATIONS = 210_000;
const PASSWORD_KEY_LENGTH = 32;
const PASSWORD_DIGEST = "sha256";

export class AuthRepository {
  private readonly connectionRepository: ConnectionRepository;

  constructor(private readonly db: Database, connectionRepository?: ConnectionRepository) {
    this.connectionRepository = connectionRepository ?? new ConnectionRepository(db);
  }

  async getUserById(userId: string) {
    const result = await this.db.query<AppUserRow>("SELECT * FROM app_users WHERE id = $1", [userId]);
    return result.rows[0] ? mapUser(result.rows[0]) : null;
  }

  async getUserByPrimaryEmail(email: string) {
    const normalized = normalizeEmail(email);
    const result = await this.db.query<AppUserRow>("SELECT * FROM app_users WHERE primary_email_normalized = $1", [
      normalized
    ]);
    return result.rows[0] ? mapUser(result.rows[0]) : null;
  }

  async signInWithPassword(input: PasswordSignInInput) {
    const email = normalizeEmail(input.email);
    assertUsablePassword(input.password);

    return this.db.transaction(async (client) => {
      const existingUser = await selectUserByEmail(client, email);
      if (!existingUser) {
        if (input.mode !== "sign-up") {
          throw new AuthRepositoryError("invalid_credentials", "Email or password is incorrect.");
        }

        const user = await insertUser(client, {
          primaryEmail: input.email,
          primaryEmailNormalized: email,
          displayName: input.displayName ?? email,
          avatarUrl: null,
          primaryAuthProvider: "credentials",
          emailVerified: true
        });
        await upsertPassword(client, user.id, input.password);
        return mapUser(user);
      }

      const credentials = await selectPasswordCredentials(client, existingUser.id);
      if (!credentials) {
        if (input.mode !== "sign-up") {
          throw new AuthRepositoryError("password_not_configured", "This account does not have an email-password login yet.");
        }

        await upsertPassword(client, existingUser.id, input.password);
        return mapUser(existingUser);
      }

      if (input.mode === "sign-up") {
        throw new AuthRepositoryError("email_already_registered", "A CORTEX account already exists for this email.");
      }

      if (!verifyPassword(input.password, credentials)) {
        throw new AuthRepositoryError("invalid_credentials", "Email or password is incorrect.");
      }

      return mapUser(existingUser);
    });
  }

  async resolveProviderSignIn(input: ProviderSignInInput) {
    const providerEmail = input.providerEmail ? input.providerEmail.trim() : null;
    const providerEmailNormalized = providerEmail ? normalizeEmail(providerEmail) : null;
    const scopes = input.scopes ?? [];

    const user = await this.db.transaction(async (client) => {
      const linkedAccount = await selectProviderAccount(client, input.provider, input.providerAccountId);
      if (linkedAccount) {
        const linkedUser = await selectUserById(client, linkedAccount.user_id);
        if (!linkedUser) {
          throw new AuthRepositoryError("linked_user_missing", "Linked provider account points to a missing user.");
        }

        await upsertProviderAccount(client, linkedUser.id, input, providerEmailNormalized, scopes);
        return mapUser(linkedUser);
      }

      if (!providerEmailNormalized || !input.providerEmailVerified) {
        throw new AuthRepositoryError(
          "verified_email_required",
          "A verified provider email is required before this account can sign in."
        );
      }

      const existingUser = await selectUserByEmail(client, providerEmailNormalized);
      const userRow =
        existingUser ??
        (await insertUser(client, {
          primaryEmail: providerEmail ?? providerEmailNormalized,
          primaryEmailNormalized: providerEmailNormalized,
          displayName: input.displayName ?? input.providerAccountLogin,
          avatarUrl: input.avatarUrl ?? null,
          primaryAuthProvider: input.provider,
          emailVerified: true
        }));

      await upsertProviderAccount(client, userRow.id, input, providerEmailNormalized, scopes);
      return mapUser(userRow);
    });

    if (input.accessToken) {
      try {
        await this.connectionRepository.upsertUserConnection({
          userId: user.id,
          platform: input.provider,
          externalAccountId: input.providerAccountId,
          externalAccountLogin: input.providerAccountLogin,
          scopes,
          accessToken: input.accessToken,
          refreshToken: input.refreshToken ?? null,
          tokenExpiresAt: input.tokenExpiresAt ?? null,
          metadata: {
            ...(input.metadata ?? {}),
            providerEmail: providerEmail,
            providerEmailNormalized,
            providerEmailVerified: input.providerEmailVerified,
            connectionSource: "authjs"
          }
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AuthRepositoryError(
            "provider_account_already_connected",
            "This provider account is already connected to another CORTEX user."
          );
        }

        throw error;
      }
    }

    return user;
  }

  async connectProviderAccount(userId: string, input: ProviderSignInInput) {
    const providerEmail = input.providerEmail ? input.providerEmail.trim() : null;
    const providerEmailNormalized = providerEmail ? normalizeEmail(providerEmail) : null;
    const scopes = input.scopes ?? [];

    const user = await this.db.transaction(async (client) => {
      const existingUser = await selectUserById(client, userId);
      if (!existingUser) {
        throw new AuthRepositoryError("user_not_found", "The signed-in CORTEX user no longer exists.");
      }

      const linkedAccount = await selectProviderAccount(client, input.provider, input.providerAccountId);
      if (linkedAccount && linkedAccount.user_id !== userId) {
        throw new AuthRepositoryError(
          "provider_account_already_connected",
          "This provider account is already connected to another CORTEX user. Disconnect it there before connecting it here."
        );
      }

      const connectionOwner = await selectConnectedConnectionOwner(client, input.provider, input.providerAccountId);
      if (connectionOwner && connectionOwner.user_id !== userId) {
        throw new AuthRepositoryError(
          "provider_account_already_connected",
          "This provider account is already connected to another CORTEX user. Disconnect it there before connecting it here."
        );
      }

      await upsertProviderAccount(client, userId, input, providerEmailNormalized, scopes);
      return mapUser(existingUser);
    });

    if (input.accessToken) {
      try {
        await this.connectionRepository.upsertUserConnection({
          userId: user.id,
          platform: input.provider,
          externalAccountId: input.providerAccountId,
          externalAccountLogin: input.providerAccountLogin,
          scopes,
          accessToken: input.accessToken,
          refreshToken: input.refreshToken ?? null,
          tokenExpiresAt: input.tokenExpiresAt ?? null,
          metadata: {
            ...(input.metadata ?? {}),
            providerEmail: providerEmail,
            providerEmailNormalized,
            providerEmailVerified: input.providerEmailVerified,
            connectionSource: "authjs-connect"
          }
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AuthRepositoryError(
            "provider_account_already_connected",
            "This provider account is already connected to another CORTEX user. Disconnect it there before connecting it here."
          );
        }

        throw error;
      }
    }

    return user;
  }

  async disconnectProviderAccount(userId: string, provider: OAuthAuthProvider, providerAccountId: string) {
    const result = await this.db.query<ProviderAccountRow>(
      `
        UPDATE auth_provider_accounts
        SET disconnected_at = COALESCE(disconnected_at, now())
        WHERE user_id = $1
          AND provider = $2
          AND provider_account_id = $3
        RETURNING *
      `,
      [userId, provider, providerAccountId]
    );

    return Boolean(result.rows[0]);
  }
}

export function normalizeEmail(email: string) {
  const normalized = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new AuthRepositoryError("invalid_email", "A valid email address is required.");
  }

  return normalized;
}

function assertUsablePassword(password: string) {
  if (password.length < 8) {
    throw new AuthRepositoryError("weak_password", "Password must be at least 8 characters.");
  }
}

async function selectUserById(client: DatabaseClient, userId: string) {
  const result = await client.query<AppUserRow>("SELECT * FROM app_users WHERE id = $1 FOR UPDATE", [userId]);
  return result.rows[0] ?? null;
}

async function selectUserByEmail(client: DatabaseClient, emailNormalized: string) {
  const result = await client.query<AppUserRow>(
    "SELECT * FROM app_users WHERE primary_email_normalized = $1 FOR UPDATE",
    [emailNormalized]
  );
  return result.rows[0] ?? null;
}

async function insertUser(
  client: DatabaseClient,
  input: {
    primaryEmail: string;
    primaryEmailNormalized: string;
    displayName: string | null;
    avatarUrl: string | null;
    primaryAuthProvider: AuthProvider;
    emailVerified: boolean;
  }
) {
  const result = await client.query<AppUserRow>(
    `
      INSERT INTO app_users (
        id,
        primary_email,
        primary_email_normalized,
        display_name,
        avatar_url,
        primary_auth_provider,
        email_verified
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *
    `,
    [
      `user_${randomUUID()}`,
      input.primaryEmail,
      input.primaryEmailNormalized,
      input.displayName,
      input.avatarUrl,
      input.primaryAuthProvider,
      input.emailVerified
    ]
  );
  return result.rows[0];
}

async function selectProviderAccount(client: DatabaseClient, provider: OAuthAuthProvider, providerAccountId: string) {
  const result = await client.query<ProviderAccountRow>(
    `
      SELECT *
      FROM auth_provider_accounts
      WHERE provider = $1
        AND provider_account_id = $2
        AND disconnected_at IS NULL
      FOR UPDATE
    `,
    [provider, providerAccountId]
  );
  return result.rows[0] ?? null;
}

async function selectConnectedConnectionOwner(
  client: DatabaseClient,
  provider: OAuthAuthProvider,
  providerAccountId: string
) {
  const result = await client.query<{ user_id: string }>(
    `
      SELECT user_id
      FROM user_connections
      WHERE platform = $1
        AND external_account_id = $2
        AND status = 'connected'
      FOR UPDATE
    `,
    [provider, providerAccountId]
  );
  return result.rows[0] ?? null;
}

async function upsertProviderAccount(
  client: DatabaseClient,
  userId: string,
  input: ProviderSignInInput,
  providerEmailNormalized: string | null,
  scopes: string[]
) {
  const result = await client.query<ProviderAccountRow>(
    `
      INSERT INTO auth_provider_accounts (
        id,
        user_id,
        provider,
        provider_account_id,
        provider_account_login,
        provider_email,
        provider_email_normalized,
        provider_email_verified,
        scopes,
        metadata,
        disconnected_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, NULL)
      ON CONFLICT (provider, provider_account_id)
      DO UPDATE SET
        user_id = EXCLUDED.user_id,
        provider_account_login = EXCLUDED.provider_account_login,
        provider_email = EXCLUDED.provider_email,
        provider_email_normalized = EXCLUDED.provider_email_normalized,
        provider_email_verified = EXCLUDED.provider_email_verified,
        scopes = EXCLUDED.scopes,
        metadata = EXCLUDED.metadata,
        disconnected_at = NULL
      WHERE auth_provider_accounts.user_id = EXCLUDED.user_id
         OR auth_provider_accounts.disconnected_at IS NOT NULL
      RETURNING *
    `,
    [
      `authacct_${randomUUID()}`,
      userId,
      input.provider,
      input.providerAccountId,
      input.providerAccountLogin,
      input.providerEmail ?? null,
      providerEmailNormalized,
      input.providerEmailVerified,
      scopes,
      input.metadata ?? {}
    ]
  );

  if (!result.rows[0]) {
    throw new AuthRepositoryError(
      "provider_account_already_linked",
      "This provider account is already linked to another CORTEX user."
    );
  }

  return result.rows[0];
}

async function selectPasswordCredentials(client: DatabaseClient, userId: string) {
  const result = await client.query<PasswordCredentialRow>(
    "SELECT * FROM user_password_credentials WHERE user_id = $1",
    [userId]
  );
  return result.rows[0] ?? null;
}

async function upsertPassword(client: DatabaseClient, userId: string, password: string) {
  const salt = randomBytes(16).toString("base64");
  const passwordHash = hashPassword(password, salt, PASSWORD_ITERATIONS);
  await client.query(
    `
      INSERT INTO user_password_credentials (user_id, password_hash, password_salt, password_iterations)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (user_id)
      DO UPDATE SET
        password_hash = EXCLUDED.password_hash,
        password_salt = EXCLUDED.password_salt,
        password_iterations = EXCLUDED.password_iterations
    `,
    [userId, passwordHash, salt, PASSWORD_ITERATIONS]
  );
}

function hashPassword(password: string, salt: string, iterations: number) {
  return pbkdf2Sync(password, salt, iterations, PASSWORD_KEY_LENGTH, PASSWORD_DIGEST).toString("base64");
}

function verifyPassword(password: string, credentials: PasswordCredentialRow) {
  const expected = Buffer.from(credentials.password_hash, "base64");
  const actual = Buffer.from(hashPassword(password, credentials.password_salt, credentials.password_iterations), "base64");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function isUniqueViolation(error: unknown) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "23505");
}

function mapUser(row: AppUserRow): AppUserRecord {
  return {
    id: row.id,
    primaryEmail: row.primary_email,
    primaryEmailNormalized: row.primary_email_normalized,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    primaryAuthProvider: row.primary_auth_provider,
    emailVerified: row.email_verified,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
