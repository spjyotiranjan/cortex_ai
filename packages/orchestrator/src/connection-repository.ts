import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { JsonValue } from "@cortex/shared";
import type { QueryResultRow } from "pg";
import type { Database, DatabaseClient } from "./database";

type JsonRecord = Record<string, JsonValue>;

export type ConnectionPlatform = "github" | "google" | "linkedin";
export type UserConnectionStatus = "connected" | "revoked" | "expired" | "error";

interface UserConnectionRow extends QueryResultRow {
  id: string;
  user_id: string;
  platform: ConnectionPlatform;
  status: UserConnectionStatus;
  external_account_id: string;
  external_account_login: string;
  scopes: string[];
  access_token_ciphertext: string;
  refresh_token_ciphertext: string | null;
  token_expires_at: Date | null;
  metadata: JsonRecord;
  created_at: Date;
  updated_at: Date;
}

interface OAuthStateRow extends QueryResultRow {
  state: string;
  user_id: string;
  platform: ConnectionPlatform;
  redirect_after: string | null;
  expires_at: Date;
  consumed_at: Date | null;
  created_at: Date;
}

export interface UserConnectionRecord {
  id: string;
  userId: string;
  platform: ConnectionPlatform;
  status: UserConnectionStatus;
  externalAccountId: string;
  externalAccountLogin: string;
  scopes: string[];
  tokenExpiresAt: string | null;
  metadata: JsonRecord;
  createdAt: string;
  updatedAt: string;
}

export interface OAuthStateRecord {
  state: string;
  userId: string;
  platform: ConnectionPlatform;
  redirectAfter: string | null;
  expiresAt: string;
  consumedAt: string | null;
  createdAt: string;
}

export interface UpsertUserConnectionInput {
  userId: string;
  platform: ConnectionPlatform;
  externalAccountId: string;
  externalAccountLogin: string;
  scopes: string[];
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt?: Date | null;
  metadata?: JsonRecord;
}

export interface UserConnectionSecret {
  connection: UserConnectionRecord;
  accessToken: string;
}

export interface UserConnectionTokens extends UserConnectionSecret {
  refreshToken: string | null;
}

export interface UpdateConnectionTokensInput {
  accessToken: string;
  refreshToken?: string | null;
  scopes?: string[];
  tokenExpiresAt?: Date | null;
  metadata?: JsonRecord;
}

export class ConnectionRepository {
  constructor(
    private readonly db: Database,
    private readonly encryptionKey?: Buffer
  ) {}

  async createOAuthState(input: {
    userId: string;
    platform: ConnectionPlatform;
    redirectAfter?: string | null;
    ttlMs?: number;
  }) {
    const state = `state_${randomUUID()}`;
    const expiresAt = new Date(Date.now() + (input.ttlMs ?? 10 * 60 * 1000));
    const result = await this.db.query<OAuthStateRow>(
      `
        INSERT INTO oauth_connection_states (state, user_id, platform, redirect_after, expires_at)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
      `,
      [state, input.userId, input.platform, input.redirectAfter ?? null, expiresAt]
    );

    return mapOAuthState(result.rows[0]);
  }

  async consumeOAuthState(state: string) {
    return this.db.transaction(async (client) => {
      const result = await client.query<OAuthStateRow>(
        `
          UPDATE oauth_connection_states
          SET consumed_at = now()
          WHERE state = $1
            AND consumed_at IS NULL
            AND expires_at > now()
          RETURNING *
        `,
        [state]
      );

      return result.rows[0] ? mapOAuthState(result.rows[0]) : null;
    });
  }

  async listUserConnections(userId: string, platform?: ConnectionPlatform) {
    const result = await this.db.query<UserConnectionRow>(
      `
        SELECT *
        FROM user_connections
        WHERE user_id = $1
          AND ($2::text IS NULL OR platform = $2)
        ORDER BY updated_at DESC
      `,
      [userId, platform ?? null]
    );

    return result.rows.map(mapConnection);
  }

  async getConnection(connectionId: string, userId?: string) {
    const result = await this.db.query<UserConnectionRow>(
      `
        SELECT *
        FROM user_connections
        WHERE id = $1
          AND ($2::text IS NULL OR user_id = $2)
      `,
      [connectionId, userId ?? null]
    );

    return result.rows[0] ? mapConnection(result.rows[0]) : null;
  }

  async getConnectedAccount(userId: string, platform: ConnectionPlatform) {
    const result = await this.db.query<UserConnectionRow>(
      `
        SELECT *
        FROM user_connections
        WHERE user_id = $1
          AND platform = $2
          AND status = 'connected'
        ORDER BY updated_at DESC
        LIMIT 1
      `,
      [userId, platform]
    );

    return result.rows[0] ? mapConnection(result.rows[0]) : null;
  }

  async getAccessTokenForUser(userId: string, platform: ConnectionPlatform): Promise<UserConnectionSecret | null> {
    const result = await this.db.query<UserConnectionRow>(
      `
        SELECT *
        FROM user_connections
        WHERE user_id = $1
          AND platform = $2
          AND status = 'connected'
        ORDER BY updated_at DESC
        LIMIT 1
      `,
      [userId, platform]
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    return {
      connection: mapConnection(row),
      accessToken: decryptToken(row.access_token_ciphertext, this.requiredEncryptionKey())
    };
  }

  async getOAuthTokensForUser(userId: string, platform: ConnectionPlatform): Promise<UserConnectionTokens | null> {
    const result = await this.db.query<UserConnectionRow>(
      `
        SELECT *
        FROM user_connections
        WHERE user_id = $1
          AND platform = $2
          AND status = 'connected'
        ORDER BY updated_at DESC
        LIMIT 1
      `,
      [userId, platform]
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    return decryptConnectionTokens(row, this.requiredEncryptionKey());
  }

  async getAccessTokenForConnection(connectionId: string, userId?: string): Promise<UserConnectionSecret | null> {
    const result = await this.db.query<UserConnectionRow>(
      `
        SELECT *
        FROM user_connections
        WHERE id = $1
          AND status = 'connected'
          AND ($2::text IS NULL OR user_id = $2)
        LIMIT 1
      `,
      [connectionId, userId ?? null]
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    return {
      connection: mapConnection(row),
      accessToken: decryptToken(row.access_token_ciphertext, this.requiredEncryptionKey())
    };
  }

  async getOAuthTokensForConnection(connectionId: string, userId?: string): Promise<UserConnectionTokens | null> {
    const result = await this.db.query<UserConnectionRow>(
      `
        SELECT *
        FROM user_connections
        WHERE id = $1
          AND status = 'connected'
          AND ($2::text IS NULL OR user_id = $2)
        LIMIT 1
      `,
      [connectionId, userId ?? null]
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }

    return decryptConnectionTokens(row, this.requiredEncryptionKey());
  }

  async upsertUserConnection(input: UpsertUserConnectionInput) {
    const id = `conn_${randomUUID()}`;
    const encryptionKey = this.requiredEncryptionKey();
    const encryptedAccessToken = encryptToken(input.accessToken, encryptionKey);
    const encryptedRefreshToken = input.refreshToken ? encryptToken(input.refreshToken, encryptionKey) : null;
    const values = [
      input.userId,
      input.platform,
      input.externalAccountId,
      input.externalAccountLogin,
      input.scopes,
      encryptedAccessToken,
      encryptedRefreshToken,
      input.tokenExpiresAt ?? null,
      input.metadata ?? {}
    ];

    return this.db.transaction(async (client) => {
      const sameUserResult = await client.query<UserConnectionRow>(
        `
          UPDATE user_connections
          SET status = 'connected',
              external_account_login = $4,
              scopes = $5,
              access_token_ciphertext = $6,
              refresh_token_ciphertext = COALESCE($7, refresh_token_ciphertext),
              token_expires_at = $8,
              metadata = $9::jsonb
          WHERE user_id = $1
            AND platform = $2
            AND external_account_id = $3
          RETURNING *
        `,
        values
      );
      if (sameUserResult.rows[0]) {
        return mapConnection(sameUserResult.rows[0]);
      }

      const disconnectedResult = await client.query<UserConnectionRow>(
        `
          UPDATE user_connections
          SET user_id = $1,
              status = 'connected',
              external_account_login = $4,
              scopes = $5,
              access_token_ciphertext = $6,
              refresh_token_ciphertext = COALESCE($7, refresh_token_ciphertext),
              token_expires_at = $8,
              metadata = $9::jsonb
          WHERE platform = $2
            AND external_account_id = $3
            AND status <> 'connected'
          RETURNING *
        `,
        values
      );
      if (disconnectedResult.rows[0]) {
        return mapConnection(disconnectedResult.rows[0]);
      }

      const insertedResult = await client.query<UserConnectionRow>(
        `
          INSERT INTO user_connections (
            id,
            user_id,
            platform,
            status,
            external_account_id,
            external_account_login,
            scopes,
            access_token_ciphertext,
            refresh_token_ciphertext,
            token_expires_at,
            metadata
          )
          VALUES ($1, $2, $3, 'connected', $4, $5, $6, $7, $8, $9, $10::jsonb)
          RETURNING *
        `,
        [
          id,
          input.userId,
          input.platform,
          input.externalAccountId,
          input.externalAccountLogin,
          input.scopes,
          encryptedAccessToken,
          encryptedRefreshToken,
          input.tokenExpiresAt ?? null,
          input.metadata ?? {}
        ]
      );

      return mapConnection(insertedResult.rows[0]);
    });
  }

  async updateConnectionTokens(connectionId: string, input: UpdateConnectionTokensInput) {
    const encryptionKey = this.requiredEncryptionKey();
    const encryptedAccessToken = encryptToken(input.accessToken, encryptionKey);
    const encryptedRefreshToken = input.refreshToken ? encryptToken(input.refreshToken, encryptionKey) : null;
    const result = await this.db.query<UserConnectionRow>(
      `
        UPDATE user_connections
        SET status = 'connected',
            scopes = COALESCE($3::text[], scopes),
            access_token_ciphertext = $2,
            refresh_token_ciphertext = COALESCE($4, refresh_token_ciphertext),
            token_expires_at = $5,
            metadata = COALESCE($6::jsonb, metadata)
        WHERE id = $1
        RETURNING *
      `,
      [
        connectionId,
        encryptedAccessToken,
        input.scopes ?? null,
        encryptedRefreshToken,
        input.tokenExpiresAt ?? null,
        input.metadata ?? null
      ]
    );

    return result.rows[0] ? mapConnection(result.rows[0]) : null;
  }

  async patchConnectionMetadata(connectionId: string, userId: string, patch: JsonRecord) {
    return this.db.transaction(async (client) => {
      const currentResult = await client.query<UserConnectionRow>(
        `
          SELECT *
          FROM user_connections
          WHERE id = $1
            AND user_id = $2
          FOR UPDATE
        `,
        [connectionId, userId]
      );
      const current = currentResult.rows[0];
      if (!current) {
        return null;
      }

      const result = await client.query<UserConnectionRow>(
        `
          UPDATE user_connections
          SET metadata = $3::jsonb
          WHERE id = $1
            AND user_id = $2
          RETURNING *
        `,
        [connectionId, userId, deepMergeJson(current.metadata, patch)]
      );

      return result.rows[0] ? mapConnection(result.rows[0]) : null;
    });
  }

  async markConnectionStatus(connectionId: string, status: UserConnectionStatus, userId?: string) {
    const result = await this.db.query<UserConnectionRow>(
      `
        UPDATE user_connections
        SET status = $2
        WHERE id = $1
          AND ($3::text IS NULL OR user_id = $3)
        RETURNING *
      `,
      [connectionId, status, userId ?? null]
    );

    return result.rows[0] ? mapConnection(result.rows[0]) : null;
  }

  async revokeConnection(connectionId: string, userId?: string) {
    const result = await this.db.query<UserConnectionRow>(
      `
        UPDATE user_connections
        SET status = 'revoked'
        WHERE id = $1
          AND ($2::text IS NULL OR user_id = $2)
        RETURNING *
      `,
      [connectionId, userId ?? null]
    );

    return result.rows[0] ? mapConnection(result.rows[0]) : null;
  }

  private requiredEncryptionKey() {
    return this.encryptionKey ?? connectionEncryptionKeyFromEnv();
  }
}

function decryptConnectionTokens(row: UserConnectionRow, encryptionKey: Buffer): UserConnectionTokens {
  return {
    connection: mapConnection(row),
    accessToken: decryptToken(row.access_token_ciphertext, encryptionKey),
    refreshToken: row.refresh_token_ciphertext ? decryptToken(row.refresh_token_ciphertext, encryptionKey) : null
  };
}

function deepMergeJson(left: JsonRecord, right: JsonRecord): JsonRecord {
  const merged: JsonRecord = { ...left };
  for (const [key, value] of Object.entries(right)) {
    const existing = merged[key];
    if (isJsonRecord(existing) && isJsonRecord(value)) {
      merged[key] = deepMergeJson(existing, value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function isJsonRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function connectionEncryptionKeyFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const value = env.CONNECTION_TOKEN_ENCRYPTION_KEY;
  if (!value) {
    throw new Error("CONNECTION_TOKEN_ENCRYPTION_KEY is required for user connection token storage.");
  }

  const base64 = Buffer.from(value, "base64");
  if (base64.length === 32) {
    return base64;
  }

  const hex = Buffer.from(value, "hex");
  if (hex.length === 32) {
    return hex;
  }

  throw new Error("CONNECTION_TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes as base64 or hex.");
}

export function encryptToken(token: string, key: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return ["v1", iv.toString("base64"), tag.toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptToken(serialized: string, key: Buffer) {
  const [version, iv, tag, ciphertext] = serialized.split(":");
  if (version !== "v1" || !iv || !tag || !ciphertext) {
    throw new Error("Unsupported encrypted token format.");
  }

  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final()
  ]);

  return plaintext.toString("utf8");
}

function mapConnection(row: UserConnectionRow): UserConnectionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    platform: row.platform,
    status: row.status,
    externalAccountId: row.external_account_id,
    externalAccountLogin: row.external_account_login,
    scopes: row.scopes,
    tokenExpiresAt: row.token_expires_at ? toIso(row.token_expires_at) : null,
    metadata: row.metadata,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapOAuthState(row: OAuthStateRow): OAuthStateRecord {
  return {
    state: row.state,
    userId: row.user_id,
    platform: row.platform,
    redirectAfter: row.redirect_after,
    expiresAt: toIso(row.expires_at),
    consumedAt: row.consumed_at ? toIso(row.consumed_at) : null,
    createdAt: toIso(row.created_at)
  };
}

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
