import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ConnectionRepository,
  connectionEncryptionKeyFromEnv,
  decryptToken,
  encryptToken
} from "../src/connection-repository";
import type { Database } from "../src/database";
import { ResourceContextRepository, resourceContextToKnowledge } from "../src/resource-context";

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

  it("builds planner resource context from connections, prior runs, and artifacts", async () => {
    const db = {
      query: async (text, values) => {
        expect(values).toEqual(["user_1"]);
        const sql = String(text);

        if (sql.includes("FROM user_connections")) {
          return {
            rows: [
              {
                id: "conn_github",
                user_id: "user_1",
                platform: "github",
                status: "connected",
                external_account_id: "gh_1",
                external_account_login: "octocat",
                scopes: ["repo", "read:user"],
                metadata: {
                  repositories: [
                    {
                      fullName: "octocat/cortex-ai",
                      defaultBranch: "main",
                      isDefault: true
                    }
                  ],
                  resourceSync: {
                    github: {
                      status: "ok",
                      refreshedAt: "2026-07-07T00:00:00.000Z",
                      repositoryCount: 1
                    }
                  }
                },
                updated_at: new Date("2026-07-07T00:00:00.000Z")
              },
              {
                id: "conn_google",
                user_id: "user_1",
                platform: "google",
                status: "connected",
                external_account_id: "google_1",
                external_account_login: "user@example.com",
                scopes: ["openid", "email", "https://www.googleapis.com/auth/spreadsheets"],
                metadata: {},
                updated_at: new Date("2026-07-07T00:01:00.000Z")
              },
              {
                id: "conn_linkedin",
                user_id: "user_1",
                platform: "linkedin",
                status: "connected",
                external_account_id: "linkedin_1",
                external_account_login: "user@example.com",
                scopes: ["openid", "profile", "email", "w_member_social"],
                metadata: { name: "Demo User" },
                updated_at: new Date("2026-07-07T00:02:00.000Z")
              }
            ]
          };
        }

        if (sql.includes("FROM saga_runs")) {
          return {
            rows: [
              {
                id: "run_1",
                context: {
                  repoOwner: "example",
                  repoName: "cortex-ai",
                  branch: "main",
                  spreadsheetId: "sheet_123",
                  worksheetName: "Milestones"
                },
                updated_at: new Date("2026-07-07T00:03:00.000Z")
              }
            ]
          };
        }

        if (sql.includes("FROM platform_artifacts")) {
          return {
            rows: [
              {
                id: "artifact_github",
                run_id: "run_1",
                platform: "github",
                artifact_type: "recent_commits",
                payload: {
                  repository: {
                    fullName: "octocat/cortex-ai",
                    defaultBranch: "main"
                  }
                },
                url: "https://github.com/octocat/cortex-ai",
                updated_at: new Date("2026-07-07T00:04:00.000Z")
              }
            ]
          };
        }

        throw new Error(`Unexpected query: ${sql}`);
      },
      transaction: async (callback) => callback(db),
      close: async () => undefined
    } satisfies Database;

    const repository = new ResourceContextRepository(db);
    const context = await repository.buildUserResourceContext("user_1");

    expect(context.resources.github.repositories[0]).toMatchObject({
      fullName: "octocat/cortex-ai",
      branch: "main",
      isDefault: true
    });
    expect(context.resources.github.repositories).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fullName: "example/cortex-ai"
        })
      ])
    );
    expect(context.defaults.github?.repository.fullName).toBe("octocat/cortex-ai");
    expect(context.resources.github.connections[0].resourceSync).toMatchObject({
      github: {
        status: "ok",
        repositoryCount: 1
      }
    });
    expect(context.resources.google.spreadsheets[0]).toMatchObject({
      spreadsheetId: "sheet_123",
      worksheetName: "Milestones"
    });
    expect(context.resources.linkedin.identities[0]).toMatchObject({
      authorUrn: "urn:li:person:linkedin_1",
      publishCapable: true
    });

    expect(resourceContextToKnowledge(context)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "connection",
          id: "conn_github",
          platform: "github",
          text: expect.stringContaining("octocat/cortex-ai")
        })
      ])
    );
  });
});
