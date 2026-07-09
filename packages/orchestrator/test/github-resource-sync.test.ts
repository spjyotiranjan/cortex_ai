import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubResourceSyncService } from "../src/github-resource-sync";
import type { ConnectionRepository, UserConnectionRecord } from "../src/connection-repository";

const originalFetch = globalThis.fetch;

describe("GitHubResourceSyncService", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("stores connected GitHub repositories in connection metadata", async () => {
    const patches: unknown[] = [];
    const connection = buildConnection();
    const repository = {
      listUserConnections: vi.fn(async () => [connection]),
      getAccessTokenForConnection: vi.fn(async () => ({
        connection,
        accessToken: "github_user_token"
      })),
      patchConnectionMetadata: vi.fn(async (_connectionId: string, _userId: string, patch: unknown) => {
        patches.push(patch);
        return connection;
      })
    } as unknown as ConnectionRepository;

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          repositories: [
            {
              id: "123",
              fullName: "octocat/cortex-ai",
              owner: "octocat",
              name: "cortex-ai",
              defaultBranch: "main",
              private: false,
              visibility: "public",
              url: "https://github.com/octocat/cortex-ai",
              description: null,
              pushedAt: "2026-07-07T00:00:00.000Z"
            }
          ],
          source: "github",
          refreshedAt: "2026-07-07T00:00:00.000Z"
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      )
    ) as typeof fetch;

    const service = new GitHubResourceSyncService(repository, {
      mcpBaseUrl: "https://github-mcp.test",
      ttlMs: 0
    });

    const result = await service.refreshUserRepositories("user_1", { force: true });

    expect(result).toEqual([
      {
        connectionId: "conn_github",
        status: "refreshed",
        repositoryCount: 1
      }
    ]);
    expect(repository.listUserConnections).toHaveBeenCalledWith("user_1", "github");
    expect(repository.getAccessTokenForConnection).toHaveBeenCalledWith("conn_github", "user_1");
    expect(globalThis.fetch).toHaveBeenCalledWith("https://github-mcp.test/tools/list-repositories", {
      headers: {
        Authorization: "Bearer github_user_token",
        "X-Cortex-Connection-Id": "conn_github"
      }
    });
    expect(patches[0]).toMatchObject({
      repositories: [
        {
          fullName: "octocat/cortex-ai",
          owner: "octocat",
          name: "cortex-ai",
          branch: "main"
        }
      ],
      github: {
        repositories: [
          {
            fullName: "octocat/cortex-ai"
          }
        ]
      },
      resourceSync: {
        github: {
          status: "ok",
          repositoryCount: 1
        }
      }
    });
  });

  it("records an error when the repository catalog is not from real GitHub", async () => {
    const patches: unknown[] = [];
    const connection = buildConnection();
    const repository = {
      listUserConnections: vi.fn(async () => [connection]),
      getAccessTokenForConnection: vi.fn(async () => ({
        connection,
        accessToken: "github_user_token"
      })),
      patchConnectionMetadata: vi.fn(async (_connectionId: string, _userId: string, patch: unknown) => {
        patches.push(patch);
        return connection;
      })
    } as unknown as ConnectionRepository;

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          repositories: [],
          source: "mock",
          refreshedAt: "2026-07-07T00:00:00.000Z"
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      )
    ) as typeof fetch;

    const service = new GitHubResourceSyncService(repository, {
      mcpBaseUrl: "https://github-mcp.test",
      ttlMs: 0
    });

    const result = await service.refreshUserRepositories("user_1", { force: true });

    expect(result).toEqual([
      {
        connectionId: "conn_github",
        status: "error"
      }
    ]);
    expect(patches[0]).toMatchObject({
      resourceSync: {
        github: {
          status: "error",
          error: {
            code: "GITHUB_RESOURCE_SYNC_NOT_REAL"
          }
        }
      }
    });
  });
});

function buildConnection(): UserConnectionRecord {
  return {
    id: "conn_github",
    userId: "user_1",
    platform: "github",
    status: "connected",
    externalAccountId: "gh_1",
    externalAccountLogin: "octocat",
    scopes: ["repo", "read:user"],
    tokenExpiresAt: null,
    metadata: {},
    createdAt: "2026-07-07T00:00:00.000Z",
    updatedAt: "2026-07-07T00:00:00.000Z"
  };
}
