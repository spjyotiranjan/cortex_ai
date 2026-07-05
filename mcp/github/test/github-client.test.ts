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
