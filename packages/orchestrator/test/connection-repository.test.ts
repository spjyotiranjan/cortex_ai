import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ConnectionRepository,
  connectionEncryptionKeyFromEnv,
  decryptToken,
  encryptToken
} from "../src/connection-repository";
import type { Database } from "../src/database";

describe("connection token encryption", () => {
  it("encrypts tokens without storing plaintext", () => {
    const key = randomBytes(32);
    const encrypted = encryptToken("github_token_secret", key);

    expect(encrypted).not.toContain("github_token_secret");
    expect(decryptToken(encrypted, key)).toBe("github_token_secret");
  });

  it("requires a 32-byte base64 or hex encryption key", () => {
    const key = randomBytes(32);

    expect(connectionEncryptionKeyFromEnv({ CONNECTION_TOKEN_ENCRYPTION_KEY: key.toString("base64") }).length).toBe(32);
    expect(connectionEncryptionKeyFromEnv({ CONNECTION_TOKEN_ENCRYPTION_KEY: key.toString("hex") }).length).toBe(32);
    expect(() => connectionEncryptionKeyFromEnv({ CONNECTION_TOKEN_ENCRYPTION_KEY: "short" })).toThrow(
      "CONNECTION_TOKEN_ENCRYPTION_KEY"
    );
  });

  it("decrypts the requested connection token", async () => {
    const key = randomBytes(32);
    const db = {
      query: async (_text, values) => {
        expect(values).toEqual(["conn_1", "user_1"]);
        return {
          rows: [
            {
              id: "conn_1",
              user_id: "user_1",
              platform: "github",
              status: "connected",
              external_account_id: "123",
              external_account_login: "octocat",
              scopes: ["repo", "read:user"],
              access_token_ciphertext: encryptToken("github_user_token", key),
              refresh_token_ciphertext: null,
              token_expires_at: null,
              metadata: {},
              created_at: new Date("2026-07-05T00:00:00.000Z"),
              updated_at: new Date("2026-07-05T00:00:00.000Z")
            }
          ]
        };
      },
      transaction: async (callback) => callback(db),
      close: async () => undefined
    } satisfies Database;

    const repository = new ConnectionRepository(db, key);

    await expect(repository.getAccessTokenForConnection("conn_1", "user_1")).resolves.toMatchObject({
      accessToken: "github_user_token",
      connection: {
        id: "conn_1",
        userId: "user_1",
        externalAccountLogin: "octocat"
      }
    });
  });

  it("decrypts access and refresh tokens for OAuth connections", async () => {
    const key = randomBytes(32);
    const db = {
      query: async (_text, values) => {
        expect(values).toEqual(["user_1", "google"]);
        return {
          rows: [
            {
              id: "conn_google",
              user_id: "user_1",
              platform: "google",
              status: "connected",
              external_account_id: "google_user_123",
              external_account_login: "user@example.com",
              scopes: ["openid", "email", "https://www.googleapis.com/auth/spreadsheets"],
              access_token_ciphertext: encryptToken("google_access_token", key),
              refresh_token_ciphertext: encryptToken("google_refresh_token", key),
              token_expires_at: new Date("2026-07-05T01:00:00.000Z"),
              metadata: {},
              created_at: new Date("2026-07-05T00:00:00.000Z"),
              updated_at: new Date("2026-07-05T00:00:00.000Z")
            }
          ]
        };
      },
      transaction: async (callback) => callback(db),
      close: async () => undefined
    } satisfies Database;

    const repository = new ConnectionRepository(db, key);

    await expect(repository.getOAuthTokensForUser("user_1", "google")).resolves.toMatchObject({
      accessToken: "google_access_token",
      refreshToken: "google_refresh_token",
      connection: {
        platform: "google",
        externalAccountLogin: "user@example.com"
      }
    });
  });

  it("reconnects an existing same-user OAuth connection before inserting", async () => {
    const key = randomBytes(32);
    const queries: string[] = [];
    const db = {
      query: async () => {
        throw new Error("upsertUserConnection should run inside a transaction.");
      },
      transaction: async (callback) => {
        const client = {
          query: async (text, values) => {
            queries.push(String(text));
            expect(values).toEqual([
              "user_2",
              "google",
              "google_user_123",
              "user@example.com",
              ["openid", "email"],
              expect.any(String),
              null,
              null,
              {}
            ]);

            return {
              rows: [
                {
                  id: "conn_google",
                  user_id: "user_2",
                  platform: "google",
                  status: "connected",
                  external_account_id: "google_user_123",
                  external_account_login: "user@example.com",
                  scopes: ["openid", "email"],
                  access_token_ciphertext: encryptToken("google_access_token", key),
                  refresh_token_ciphertext: null,
                  token_expires_at: null,
                  metadata: {},
                  created_at: new Date("2026-07-05T00:00:00.000Z"),
                  updated_at: new Date("2026-07-05T00:00:00.000Z")
                }
              ]
            };
          }
        };

        return callback(client);
      },
      close: async () => undefined
    } satisfies Database;

    const repository = new ConnectionRepository(db, key);

    await expect(
      repository.upsertUserConnection({
        userId: "user_2",
        platform: "google",
        externalAccountId: "google_user_123",
        externalAccountLogin: "user@example.com",
        scopes: ["openid", "email"],
        accessToken: "google_access_token"
      })
    ).resolves.toMatchObject({
      userId: "user_2",
      platform: "google",
      externalAccountId: "google_user_123"
    });

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("UPDATE user_connections");
    expect(queries[0]).toContain("WHERE user_id = $1");
  });

  it("claims a disconnected provider account before inserting a new connection", async () => {
    const key = randomBytes(32);
    const queries: string[] = [];
    const db = {
      query: async () => {
        throw new Error("upsertUserConnection should run inside a transaction.");
      },
      transaction: async (callback) => {
        const client = {
          query: async (text, values) => {
            queries.push(String(text));
            expect(values).toEqual([
              "user_2",
              "linkedin",
              "linkedin_user_123",
              "user@example.com",
              ["openid", "profile", "email"],
              expect.any(String),
              null,
              null,
              {}
            ]);

            if (queries.length === 1) {
              return { rows: [] };
            }

            return {
              rows: [
                {
                  id: "conn_linkedin",
                  user_id: "user_2",
                  platform: "linkedin",
                  status: "connected",
                  external_account_id: "linkedin_user_123",
                  external_account_login: "user@example.com",
                  scopes: ["openid", "profile", "email"],
                  access_token_ciphertext: encryptToken("linkedin_access_token", key),
                  refresh_token_ciphertext: null,
                  token_expires_at: null,
                  metadata: {},
                  created_at: new Date("2026-07-05T00:00:00.000Z"),
                  updated_at: new Date("2026-07-05T00:00:00.000Z")
                }
              ]
            };
          }
        };

        return callback(client);
      },
      close: async () => undefined
    } satisfies Database;

    const repository = new ConnectionRepository(db, key);

    await expect(
      repository.upsertUserConnection({
        userId: "user_2",
        platform: "linkedin",
        externalAccountId: "linkedin_user_123",
        externalAccountLogin: "user@example.com",
        scopes: ["openid", "profile", "email"],
        accessToken: "linkedin_access_token"
      })
    ).resolves.toMatchObject({
      userId: "user_2",
      platform: "linkedin",
      externalAccountId: "linkedin_user_123"
    });

    expect(queries).toHaveLength(2);
    expect(queries[1]).toContain("status <> 'connected'");
  });

  it("inserts a new OAuth connection when no existing connection can be reused", async () => {
    const key = randomBytes(32);
    const queries: string[] = [];
    const db = {
      query: async () => {
        throw new Error("upsertUserConnection should run inside a transaction.");
      },
      transaction: async (callback) => {
        const client = {
          query: async (text, values) => {
            queries.push(String(text));
            if (queries.length < 3) {
              expect(values).toEqual([
                "user_2",
                "google",
                "google_user_123",
                "user@example.com",
                ["openid", "email"],
                expect.any(String),
                null,
                null,
                {}
              ]);
              return { rows: [] };
            }

            expect(values).toEqual([
              expect.any(String),
              "user_2",
              "google",
              "google_user_123",
              "user@example.com",
              ["openid", "email"],
              expect.any(String),
              null,
              null,
              {}
            ]);

            return {
              rows: [
                {
                  id: "conn_google",
                  user_id: "user_2",
                  platform: "google",
                  status: "connected",
                  external_account_id: "google_user_123",
                  external_account_login: "user@example.com",
                  scopes: ["openid", "email"],
                  access_token_ciphertext: encryptToken("google_access_token", key),
                  refresh_token_ciphertext: null,
                  token_expires_at: null,
                  metadata: {},
                  created_at: new Date("2026-07-05T00:00:00.000Z"),
                  updated_at: new Date("2026-07-05T00:00:00.000Z")
                }
              ]
            };
          }
        };

        return callback(client);
      },
      close: async () => undefined
    } satisfies Database;

    const repository = new ConnectionRepository(db, key);

    await expect(
      repository.upsertUserConnection({
        userId: "user_2",
        platform: "google",
        externalAccountId: "google_user_123",
        externalAccountLogin: "user@example.com",
        scopes: ["openid", "email"],
        accessToken: "google_access_token"
      })
    ).resolves.toMatchObject({
      userId: "user_2",
      platform: "google",
      externalAccountId: "google_user_123"
    });

    expect(queries).toHaveLength(3);
    expect(queries[2]).toContain("INSERT INTO user_connections");
  });
});
