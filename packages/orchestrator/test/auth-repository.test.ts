import { describe, expect, it } from "vitest";
import { AuthRepository, AuthRepositoryError, normalizeEmail } from "../src/auth-repository";
import type { ConnectionRepository } from "../src/connection-repository";
import type { Database } from "../src/database";

describe("auth identity helpers", () => {
  it("normalizes primary emails for uniqueness", () => {
    expect(normalizeEmail("  User.Name+Demo@Example.COM ")).toBe("user.name+demo@example.com");
  });

  it("rejects invalid identity emails", () => {
    expect(() => normalizeEmail("not-an-email")).toThrow(AuthRepositoryError);
  });

  it("connects a provider account with a different email without changing the primary email", async () => {
    const providerUpserts: unknown[] = [];
    const connectionUpserts: unknown[] = [];
    const db = {
      query: async () => {
        throw new Error("connectProviderAccount should use a transaction for identity writes.");
      },
      transaction: async (callback) =>
        callback({
          query: async (text, values) => {
            const sql = String(text);
            if (sql.includes("FROM app_users")) {
              expect(values).toEqual(["user_1"]);
              return {
                rows: [
                  {
                    id: "user_1",
                    primary_email: "email1@example.com",
                    primary_email_normalized: "email1@example.com",
                    display_name: "Email One",
                    avatar_url: null,
                    primary_auth_provider: "google",
                    email_verified: true,
                    created_at: new Date("2026-07-05T00:00:00.000Z"),
                    updated_at: new Date("2026-07-05T00:00:00.000Z")
                  }
                ]
              };
            }

            if (sql.includes("FROM auth_provider_accounts")) {
              return { rows: [] };
            }

            if (sql.includes("FROM user_connections")) {
              return { rows: [] };
            }

            if (sql.includes("INSERT INTO auth_provider_accounts")) {
              providerUpserts.push(values);
              return {
                rows: [
                  {
                    id: "authacct_1",
                    user_id: "user_1",
                    provider: "linkedin",
                    provider_account_id: "linkedin_2",
                    provider_account_login: "email2@example.com",
                    provider_email: "email2@example.com",
                    provider_email_normalized: "email2@example.com",
                    provider_email_verified: true,
                    scopes: ["openid", "profile", "email"],
                    metadata: {},
                    disconnected_at: null,
                    created_at: new Date("2026-07-05T00:00:00.000Z"),
                    updated_at: new Date("2026-07-05T00:00:00.000Z")
                  }
                ]
              };
            }

            throw new Error(`Unexpected query: ${sql}`);
          }
        }),
      close: async () => undefined
    } satisfies Database;
    const connectionRepository = {
      upsertUserConnection: async (input: unknown) => {
        connectionUpserts.push(input);
        return {};
      }
    } as unknown as ConnectionRepository;

    const repository = new AuthRepository(db, connectionRepository);
    const user = await repository.connectProviderAccount("user_1", {
      provider: "linkedin",
      providerAccountId: "linkedin_2",
      providerAccountLogin: "email2@example.com",
      providerEmail: "email2@example.com",
      providerEmailVerified: true,
      scopes: ["openid", "profile", "email"],
      accessToken: "linkedin_access_token"
    });

    expect(user).toMatchObject({
      id: "user_1",
      primaryEmail: "email1@example.com"
    });
    expect(providerUpserts).toHaveLength(1);
    expect(connectionUpserts).toMatchObject([
      {
        userId: "user_1",
        platform: "linkedin",
        externalAccountId: "linkedin_2",
        externalAccountLogin: "email2@example.com"
      }
    ]);
  });

  it("rejects connecting a provider account that is active on another user", async () => {
    const db = {
      query: async () => {
        throw new Error("connectProviderAccount should use a transaction for identity writes.");
      },
      transaction: async (callback) =>
        callback({
          query: async (text) => {
            const sql = String(text);
            if (sql.includes("FROM app_users")) {
              return {
                rows: [
                  {
                    id: "user_1",
                    primary_email: "email1@example.com",
                    primary_email_normalized: "email1@example.com",
                    display_name: "Email One",
                    avatar_url: null,
                    primary_auth_provider: "google",
                    email_verified: true,
                    created_at: new Date("2026-07-05T00:00:00.000Z"),
                    updated_at: new Date("2026-07-05T00:00:00.000Z")
                  }
                ]
              };
            }

            if (sql.includes("FROM auth_provider_accounts")) {
              return {
                rows: [
                  {
                    id: "authacct_2",
                    user_id: "user_2",
                    provider: "linkedin",
                    provider_account_id: "linkedin_2",
                    provider_account_login: "email2@example.com",
                    provider_email: "email2@example.com",
                    provider_email_normalized: "email2@example.com",
                    provider_email_verified: true,
                    scopes: ["openid", "profile", "email"],
                    metadata: {},
                    disconnected_at: null,
                    created_at: new Date("2026-07-05T00:00:00.000Z"),
                    updated_at: new Date("2026-07-05T00:00:00.000Z")
                  }
                ]
              };
            }

            throw new Error(`Unexpected query: ${sql}`);
          }
        }),
      close: async () => undefined
    } satisfies Database;
    const repository = new AuthRepository(db, {} as ConnectionRepository);

    await expect(
      repository.connectProviderAccount("user_1", {
        provider: "linkedin",
        providerAccountId: "linkedin_2",
        providerAccountLogin: "email2@example.com",
        providerEmail: "email2@example.com",
        providerEmailVerified: true,
        accessToken: "linkedin_access_token"
      })
    ).rejects.toMatchObject({
      code: "provider_account_already_connected"
    });
  });
});
