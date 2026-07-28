import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubRecentCommitsService, GitHubToolError } from "../src/github-client";

const originalFetch = globalThis.fetch;

describe("GitHubRecentCommitsService", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("keeps mock mode deterministic and cached by run input", async () => {
    const service = new GitHubRecentCommitsService({
      mode: "mock",
      apiBaseUrl: "https://api.github.com",
      apiVersion: "2022-11-28",
      userAgent: "cortex-test",
      commitLimit: 5
    });

    const first = await service.getRecentCommits({
      repoOwner: "example",
      repoName: "cortex-ai",
      branch: "main",
      runId: "run_test"
    });
    const second = await service.getRecentCommits({
      repoOwner: "example",
      repoName: "cortex-ai",
      branch: "main",
      runId: "run_test"
    });

    expect(first).toBe(second);
    expect(first.source).toBe("mock");
    expect(first.repository?.fullName).toBe("example/cortex-ai");
    expect(first.commits).toHaveLength(3);
  });

  it("maps real GitHub repository and commit responses", async () => {
    const requests: string[] = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      requests.push(String(url));
      if (String(url).endsWith("/repos/example/cortex-ai")) {
        return jsonResponse({
          full_name: "example/cortex-ai",
          html_url: "https://github.com/example/cortex-ai",
          default_branch: "main",
          description: "Reliable workflow orchestration",
          private: false,
          visibility: "public",
          stargazers_count: 12,
          forks_count: 2,
          open_issues_count: 1,
          pushed_at: "2026-07-02T12:00:00.000Z",
          homepage: ""
        });
      }

      return jsonResponse(
        [
          {
            sha: "1234567890abcdef",
            html_url: "https://github.com/example/cortex-ai/commit/1234567890abcdef",
            commit: {
              message: "Complete real GitHub adapter\n\nDetailed body",
              author: {
                name: "Ada Lovelace",
                date: "2026-07-02T12:30:00.000Z"
              }
            },
            author: {
              login: "ada"
            }
          }
        ],
        {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "4998",
          "x-ratelimit-used": "2",
          "x-ratelimit-reset": "1782997200",
          "x-ratelimit-resource": "core"
        }
      );
    }) as typeof fetch;

    const service = new GitHubRecentCommitsService({
      mode: "real",
      apiBaseUrl: "https://api.github.test",
      apiVersion: "2022-11-28",
      userAgent: "cortex-test",
      commitLimit: 5
    });

    const response = await service.getRecentCommits({
      repoOwner: "example",
      repoName: "cortex-ai",
      branch: "main",
      runId: "run_real_test"
    });

    expect(requests).toEqual([
      "https://api.github.test/repos/example/cortex-ai",
      "https://api.github.test/repos/example/cortex-ai/commits?sha=main&per_page=5"
    ]);
    expect(response.source).toBe("github");
    expect(response.repository?.stargazersCount).toBe(12);
    expect(response.commits[0]).toMatchObject({
      message: "Complete real GitHub adapter",
      authorName: "Ada Lovelace",
      authorLogin: "ada"
    });
    expect(response.rateLimit).toMatchObject({
      limit: 5000,
      remaining: 4998,
      used: 2,
      resource: "core"
    });
  });

  it("lists real GitHub repositories for a connected account", async () => {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        authorization: new Headers(init?.headers).get("authorization")
      });
      return jsonResponse(
        [
          {
            id: 123,
            name: "cortex-ai",
            full_name: "octocat/cortex-ai",
            html_url: "https://github.com/octocat/cortex-ai",
            default_branch: "main",
            description: "Connected repository",
            private: false,
            visibility: "public",
            pushed_at: "2026-07-07T00:00:00.000Z",
            owner: {
              login: "octocat"
            }
          }
        ],
        {
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "4999",
          "x-ratelimit-used": "1",
          "x-ratelimit-reset": "1782997200",
          "x-ratelimit-resource": "core"
        }
      );
    }) as typeof fetch;

    const service = new GitHubRecentCommitsService({
      mode: "real",
      apiBaseUrl: "https://api.github.test",
      apiVersion: "2022-11-28",
      userAgent: "cortex-test",
      commitLimit: 5,
      repositoryListLimit: 10
    });

    const response = await service.listRepositories({ accessToken: "github_user_token" });

    expect(requests).toEqual([
      {
        url: "https://api.github.test/user/repos?affiliation=owner%2Ccollaborator%2Corganization_member&sort=updated&direction=desc&per_page=10&page=1",
        authorization: "Bearer github_user_token"
      }
    ]);
    expect(response.source).toBe("github");
    expect(response.repositories).toEqual([
      expect.objectContaining({
        fullName: "octocat/cortex-ai",
        owner: "octocat",
        name: "cortex-ai",
        defaultBranch: "main",
        url: "https://github.com/octocat/cortex-ai"
      })
    ]);
    expect(response.rateLimit?.remaining).toBe(4999);
  });

  it("can call an upstream official GitHub MCP server for recent commits", async () => {
    const requests: Array<{ body: any; authorization: string | null; sessionId: string | null }> = [];
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body ?? "{}"));
      requests.push({
        body,
        authorization: headers.get("authorization"),
        sessionId: headers.get("mcp-session-id")
      });

      if (body.method === "initialize") {
        return jsonResponse(
          {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              serverInfo: { name: "github-mcp-server", version: "test" }
            }
          },
          { "mcp-session-id": "session_123" }
        );
      }

      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }

      return jsonResponse({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          structuredContent: {
            commits: [
              {
                sha: "abcdef1234567890",
                html_url: "https://github.com/example/cortex-ai/commit/abcdef1234567890",
                commit: {
                  message: "Implement Phase 16 guardrails\n\nDetails",
                  author: {
                    name: "Ada Lovelace",
                    date: "2026-07-09T12:00:00.000Z"
                  }
                },
                author: {
                  login: "ada"
                }
              }
            ]
          }
        }
      });
    }) as typeof fetch;

    const service = new GitHubRecentCommitsService({
      mode: "real",
      mcpProvider: "official",
      mcpEndpoint: "https://github-mcp.test/mcp/",
      apiBaseUrl: "https://api.github.test",
      apiVersion: "2022-11-28",
      userAgent: "cortex-test",
      commitLimit: 5
    });

    const response = await service.getRecentCommits(
      {
        repoOwner: "example",
        repoName: "cortex-ai",
        branch: "main",
        runId: "run_official_mcp_test"
      },
      { accessToken: "github_user_token", credentialCacheKey: "conn_123" }
    );

    expect(requests).toHaveLength(3);
    expect(requests[0].authorization).toBe("Bearer github_user_token");
    expect(requests[2].sessionId).toBe("session_123");
    expect(requests[2].body).toMatchObject({
      method: "tools/call",
      params: {
        name: "list_commits",
        arguments: {
          owner: "example",
          repo: "cortex-ai",
          sha: "main",
          perPage: 5
        }
      }
    });
    expect(response.source).toBe("github");
    expect(response.commits[0]).toMatchObject({
      message: "Implement Phase 16 guardrails",
      authorLogin: "ada"
    });
  });

  it("paginates repository listing up to the configured limit", async () => {
    const requests: string[] = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      requests.push(String(url));
      const page = new URL(String(url)).searchParams.get("page");
      if (page === "1") {
        return jsonResponse(Array.from({ length: 100 }, (_, index) => repositoryPayload(index + 1)));
      }

      return jsonResponse(Array.from({ length: 30 }, (_, index) => repositoryPayload(index + 101)));
    }) as typeof fetch;

    const service = new GitHubRecentCommitsService({
      mode: "real",
      apiBaseUrl: "https://api.github.test",
      apiVersion: "2022-11-28",
      userAgent: "cortex-test",
      commitLimit: 5,
      repositoryListLimit: 130
    });

    const response = await service.listRepositories({ accessToken: "github_user_token" });

    expect(requests).toEqual([
      "https://api.github.test/user/repos?affiliation=owner%2Ccollaborator%2Corganization_member&sort=updated&direction=desc&per_page=100&page=1",
      "https://api.github.test/user/repos?affiliation=owner%2Ccollaborator%2Corganization_member&sort=updated&direction=desc&per_page=100&page=2"
    ]);
    expect(response.repositories).toHaveLength(130);
    expect(response.repositories.at(-1)?.fullName).toBe("octocat/repo-130");
  });

  it("maps GitHub rate-limit responses to retryable errors", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        {
          message: "API rate limit exceeded for user."
        },
        {
          "retry-after": "30",
          "x-ratelimit-limit": "60",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-used": "60",
          "x-ratelimit-reset": "1782997200",
          "x-ratelimit-resource": "core"
        },
        403
      )
    ) as typeof fetch;

    const service = new GitHubRecentCommitsService({
      mode: "real",
      apiBaseUrl: "https://api.github.test",
      apiVersion: "2022-11-28",
      userAgent: "cortex-test",
      commitLimit: 5
    });

    await expect(
      service.getRecentCommits({
        repoOwner: "example",
        repoName: "cortex-ai",
        branch: "main",
        runId: "run_rate_limit_test"
      })
    ).rejects.toMatchObject({
      errorContract: {
        code: "GITHUB_RATE_LIMIT",
        failureMode: "retryable",
        retryAfterMs: 30000
      }
    } satisfies Partial<GitHubToolError>);
  });
});

function jsonResponse(body: unknown, headers: Record<string, string> = {}, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers
    }
  });
}

function repositoryPayload(id: number) {
  return {
    id,
    name: `repo-${id}`,
    full_name: `octocat/repo-${id}`,
    html_url: `https://github.com/octocat/repo-${id}`,
    default_branch: "main",
    description: null,
    private: false,
    visibility: "public",
    pushed_at: "2026-07-07T00:00:00.000Z",
    owner: {
      login: "octocat"
    }
  };
}
