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
});
