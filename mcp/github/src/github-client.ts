import { createHash } from "node:crypto";
import {
  type ErrorContract,
  type GitHubCommit,
  type GitHubListRepositoriesResponse,
  type GitHubRateLimit,
  type GitHubRecentCommitsRequest,
  type GitHubRecentCommitsResponse,
  type GitHubRepositoryCatalogItem,
  type GitHubRepositoryMetadata,
  type JsonValue
} from "@cortex/shared";
import { StreamableHttpMcpClient, UpstreamMcpError } from "./mcp-client";

type GitHubIntegrationMode = "mock" | "real";
type GitHubMcpProvider = "rest" | "official";

interface GitHubServiceConfig {
  mode: GitHubIntegrationMode;
  mcpProvider?: GitHubMcpProvider;
  mcpEndpoint?: string;
  mcpCommitTool?: string;
  token?: string;
  apiBaseUrl: string;
  apiVersion: string;
  userAgent: string;
  commitLimit: number;
  repositoryListLimit?: number;
}

interface GitHubRepositoryApiResponse {
  id?: number;
  name?: string;
  full_name?: string;
  html_url?: string;
  default_branch?: string;
  description?: string | null;
  private?: boolean;
  visibility?: string;
  stargazers_count?: number;
  forks_count?: number;
  open_issues_count?: number;
  pushed_at?: string | null;
  homepage?: string | null;
  owner?: {
    login?: string;
  } | null;
}

interface GitHubCommitApiResponse {
  sha?: string;
  html_url?: string;
  commit?: {
    message?: string;
    author?: {
      name?: string;
      date?: string;
    } | null;
  };
  author?: {
    login?: string;
  } | null;
}

interface JsonHttpResponse<T> {
  body: T;
  headers: Headers;
}

export interface GitHubRequestCredential {
  accessToken?: string;
  credentialCacheKey?: string;
}

const DEFAULT_GITHUB_API_BASE_URL = "https://api.github.com";
const DEFAULT_GITHUB_API_VERSION = "2022-11-28";
const DEFAULT_GITHUB_MCP_ENDPOINT = "https://api.githubcopilot.com/mcp/";
const DEFAULT_COMMIT_LIMIT = 5;
const DEFAULT_REPOSITORY_LIST_LIMIT = 100;
const MAX_REPOSITORY_LIST_LIMIT = 500;

export class GitHubToolError extends Error {
  constructor(
    readonly errorContract: ErrorContract,
    readonly statusCode: number
  ) {
    super(errorContract.message);
  }
}

export class GitHubRecentCommitsService {
  private readonly cache = new Map<string, GitHubRecentCommitsResponse>();

  constructor(private readonly config: GitHubServiceConfig = githubServiceConfigFromEnv()) {}

  async getRecentCommits(input: GitHubRecentCommitsRequest, credential: GitHubRequestCredential = {}) {
    const cacheKey = githubCacheKey(input, this.config.mode, this.config.mcpProvider ?? "rest", credential.credentialCacheKey);
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const response =
      this.config.mode === "real"
        ? await this.fetchRealRecentCommits(input, cacheKey, credential.accessToken)
        : this.buildMockRecentCommits(input, cacheKey);

    this.cache.set(cacheKey, response);
    return response;
  }

  async listRepositories(credential: GitHubRequestCredential = {}): Promise<GitHubListRepositoriesResponse> {
    if (this.config.mode === "mock") {
      return {
        repositories: [],
        source: "mock",
        refreshedAt: new Date().toISOString()
      };
    }

    return this.fetchRealRepositories(credential.accessToken);
  }

  listCacheEntries() {
    return Array.from(this.cache.values());
  }

  private buildMockRecentCommits(
    input: GitHubRecentCommitsRequest,
    cacheKey: string
  ): GitHubRecentCommitsResponse {
    const repoUrl = `https://github.com/${input.repoOwner}/${input.repoName}`;
    const commits = buildMockCommits(repoUrl, input.branch, input.since);
    return {
      repoUrl,
      branch: input.branch,
      cacheKey,
      commits,
      repository: {
        fullName: `${input.repoOwner}/${input.repoName}`,
        defaultBranch: input.branch,
        description: "Mock GitHub repository for CORTEX AI local development.",
        private: false,
        visibility: "public",
        stargazersCount: 0,
        forksCount: 0,
        openIssuesCount: 0,
        pushedAt: commits[commits.length - 1]?.authoredAt ?? null,
        homepageUrl: null
      },
      source: "mock",
      summaryHints: [
        "Core authentication module completed.",
        "Session and credential boundaries were clarified.",
        "Project is ready for downstream portfolio sync automation."
      ]
    };
  }

  private async fetchRealRecentCommits(
    input: GitHubRecentCommitsRequest,
    cacheKey: string,
    accessToken?: string
  ): Promise<GitHubRecentCommitsResponse> {
    if ((this.config.mcpProvider ?? "rest") === "official") {
      return this.fetchOfficialMcpRecentCommits(input, cacheKey, accessToken);
    }

    const owner = encodeURIComponent(input.repoOwner);
    const repo = encodeURIComponent(input.repoName);
    const repositoryResponse = await this.fetchGitHubJson<GitHubRepositoryApiResponse>(
      `/repos/${owner}/${repo}`,
      accessToken
    );
    const repository = mapRepository(input, repositoryResponse.body);
    const branch = input.branch || repository.metadata.defaultBranch;
    const params = new URLSearchParams({
      sha: branch,
      per_page: String(this.config.commitLimit)
    });
    if (input.since) {
      params.set("since", input.since);
    }

    const commitsResponse = await this.fetchGitHubJson<GitHubCommitApiResponse[]>(
      `/repos/${owner}/${repo}/commits?${params.toString()}`,
      accessToken
    );
    const commits = commitsResponse.body.map((commit) => mapCommit(repository.repoUrl, commit));
    if (commits.length === 0) {
      throw new GitHubToolError(
        {
          code: "GITHUB_NO_COMMITS_FOUND",
          failureMode: "validation_failed",
          message: `No commits found for ${input.repoOwner}/${input.repoName} on branch ${branch}.`,
          raw: { repoOwner: input.repoOwner, repoName: input.repoName, branch, since: input.since ?? null }
        },
        404
      );
    }

    return {
      repoUrl: repository.repoUrl,
      branch,
      cacheKey,
      commits,
      repository: repository.metadata,
      rateLimit: rateLimitFromHeaders(commitsResponse.headers),
      source: "github",
      summaryHints: buildRealSummaryHints(repository.metadata, commits)
    };
  }

  private async fetchOfficialMcpRecentCommits(
    input: GitHubRecentCommitsRequest,
    cacheKey: string,
    accessToken?: string
  ): Promise<GitHubRecentCommitsResponse> {
    const token = accessToken ?? this.config.token;
    if (!token) {
      throw new GitHubToolError(
        {
          code: "GITHUB_AUTH_REQUIRED",
          failureMode: "auth_required",
          message: "A connected GitHub account is required to call the upstream GitHub MCP server.",
          raw: {}
        },
        401
      );
    }

    let payload: unknown;
    try {
      const client = new StreamableHttpMcpClient(
        this.config.mcpEndpoint ?? DEFAULT_GITHUB_MCP_ENDPOINT,
        token
      );
      const args: Record<string, JsonValue> = {
        owner: input.repoOwner,
        repo: input.repoName,
        sha: input.branch,
        page: 1,
        perPage: this.config.commitLimit
      };
      if (input.since) {
        args.since = input.since;
      }
      payload = await client.callTool(this.config.mcpCommitTool ?? "list_commits", args);
    } catch (error) {
      if (error instanceof UpstreamMcpError) {
        throw new GitHubToolError(
          {
            code: "GITHUB_UPSTREAM_MCP_ERROR",
            failureMode: "retryable",
            message: error.message,
            raw: error.raw
          },
          503
        );
      }

      throw error;
    }

    const commits = officialMcpCommits(payload, input);
    if (commits.length === 0) {
      throw new GitHubToolError(
        {
          code: "GITHUB_NO_COMMITS_FOUND",
          failureMode: "validation_failed",
          message: `No commits found for ${input.repoOwner}/${input.repoName} on branch ${input.branch}.`,
          raw: { repoOwner: input.repoOwner, repoName: input.repoName, branch: input.branch, since: input.since ?? null }
        },
        404
      );
    }

    const repoUrl = `https://github.com/${input.repoOwner}/${input.repoName}`;
    const repository: GitHubRepositoryMetadata = {
      fullName: `${input.repoOwner}/${input.repoName}`,
      defaultBranch: input.branch,
      description: null,
      private: false,
      visibility: "unknown",
      stargazersCount: 0,
      forksCount: 0,
      openIssuesCount: 0,
      pushedAt: commits[0]?.authoredAt ?? null,
      homepageUrl: null
    };

    return {
      repoUrl,
      branch: input.branch,
      cacheKey,
      commits,
      repository,
      source: "github",
      summaryHints: buildRealSummaryHints(repository, commits)
    };
  }

  private async fetchRealRepositories(accessToken?: string): Promise<GitHubListRepositoriesResponse> {
    if (!accessToken && !this.config.token) {
      throw new GitHubToolError(
        {
          code: "GITHUB_AUTH_REQUIRED",
          failureMode: "auth_required",
          message: "A connected GitHub account is required to list repositories.",
          raw: {}
        },
        401
      );
    }

    const limit = clampRepositoryListLimit(this.config.repositoryListLimit ?? DEFAULT_REPOSITORY_LIST_LIMIT);
    const perPage = Math.min(limit, 100);
    const maxPages = Math.ceil(limit / perPage);
    const repositories: GitHubRepositoryCatalogItem[] = [];
    let rateLimit: GitHubListRepositoriesResponse["rateLimit"];

    for (let page = 1; page <= maxPages; page += 1) {
      const params = new URLSearchParams({
        affiliation: "owner,collaborator,organization_member",
        sort: "updated",
        direction: "desc",
        per_page: String(perPage),
        page: String(page)
      });

      const response = await this.fetchGitHubJson<GitHubRepositoryApiResponse[]>(
        `/user/repos?${params.toString()}`,
        accessToken
      );
      repositories.push(
        ...response.body
          .map(mapCatalogRepository)
          .filter((repository): repository is GitHubRepositoryCatalogItem => Boolean(repository))
      );
      rateLimit = rateLimitFromHeaders(response.headers);

      if (response.body.length < perPage || repositories.length >= limit) {
        break;
      }
    }

    return {
      repositories: repositories.slice(0, limit),
      rateLimit,
      source: "github",
      refreshedAt: new Date().toISOString()
    };
  }

  private async fetchGitHubJson<T>(path: string, accessToken?: string): Promise<JsonHttpResponse<T>> {
    const url = `${this.config.apiBaseUrl.replace(/\/$/, "")}${path}`;
    let response: Response;
    try {
      response = await fetch(url, {
        headers: this.githubHeaders(accessToken)
      });
    } catch (error) {
      throw new GitHubToolError(
        {
          code: "GITHUB_REQUEST_FAILED",
          failureMode: "retryable",
          message: error instanceof Error ? error.message : "GitHub request failed.",
          raw: { url }
        },
        503
      );
    }

    const body = await readJsonResponse(response);
    if (!response.ok) {
      throw githubErrorFromResponse(response, body, url);
    }

    return {
      body: body as T,
      headers: response.headers
    };
  }

  private githubHeaders(accessToken?: string) {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": this.config.userAgent,
      "X-GitHub-Api-Version": this.config.apiVersion
    };

    const token = accessToken ?? this.config.token;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    return headers;
  }
}

export function githubServiceConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GitHubServiceConfig {
  const mode = env.GITHUB_INTEGRATION_MODE === "mock" ? "mock" : "real";
  return {
    mode,
    mcpProvider: env.GITHUB_MCP_PROVIDER === "official" ? "official" : "rest",
    mcpEndpoint: env.GITHUB_MCP_UPSTREAM_URL ?? DEFAULT_GITHUB_MCP_ENDPOINT,
    mcpCommitTool: env.GITHUB_MCP_LIST_COMMITS_TOOL ?? "list_commits",
    token: env.GITHUB_TOKEN || env.GITHUB_PAT,
    apiBaseUrl: env.GITHUB_API_BASE_URL ?? DEFAULT_GITHUB_API_BASE_URL,
    apiVersion: env.GITHUB_API_VERSION ?? DEFAULT_GITHUB_API_VERSION,
    userAgent: env.GITHUB_USER_AGENT ?? "cortex-ai-local",
    commitLimit: clampCommitLimit(Number(env.GITHUB_COMMIT_LIMIT ?? DEFAULT_COMMIT_LIMIT)),
    repositoryListLimit: clampRepositoryListLimit(
      Number(env.GITHUB_REPOSITORY_LIST_LIMIT ?? DEFAULT_REPOSITORY_LIST_LIMIT)
    )
  };
}

function githubCacheKey(
  input: GitHubRecentCommitsRequest,
  mode: GitHubIntegrationMode,
  provider: GitHubMcpProvider,
  credentialCacheKey?: string
) {
  const credentialPart = mode === "real" ? credentialCacheKey ?? "anonymous-or-env" : "mock";
  return `github:${mode}:${provider}:${credentialPart}:${input.repoOwner}/${input.repoName}:${input.branch}:${input.since ?? "latest"}:${input.runId ?? "manual"}`;
}

function buildMockCommits(repoUrl: string, branch: string, since?: string): GitHubCommit[] {
  const baseTime = since ? new Date(since) : new Date("2026-07-02T10:00:00.000Z");
  const messages = [
    "Complete core authentication module",
    "Add session guard and token validation",
    "Document auth module integration points"
  ];

  return messages.map((message, index) => {
    const authoredAt = new Date(baseTime.getTime() + index * 45 * 60 * 1000).toISOString();
    const sha = createHash("sha1").update(`${repoUrl}:${branch}:${message}`).digest("hex");

    return {
      sha,
      message,
      authorName: "CORTEX AI Mock",
      authorLogin: null,
      authoredAt,
      url: `${repoUrl}/commit/${sha}`
    };
  });
}

function mapRepository(input: GitHubRecentCommitsRequest, body: GitHubRepositoryApiResponse) {
  const fullName = requiredString(body.full_name, "repository full_name");
  const repoUrl = requiredString(body.html_url, "repository html_url");
  const homepageUrl = body.homepage && isUrl(body.homepage) ? body.homepage : null;
  const metadata: GitHubRepositoryMetadata = {
    fullName,
    defaultBranch: body.default_branch || input.branch,
    description: body.description ?? null,
    private: Boolean(body.private),
    visibility: body.visibility ?? (body.private ? "private" : "public"),
    stargazersCount: body.stargazers_count ?? 0,
    forksCount: body.forks_count ?? 0,
    openIssuesCount: body.open_issues_count ?? 0,
    pushedAt: body.pushed_at ?? null,
    homepageUrl
  };

  return {
    repoUrl,
    metadata
  };
}

function mapCommit(repoUrl: string, body: GitHubCommitApiResponse): GitHubCommit {
  const sha = requiredString(body.sha, "commit sha");
  const message = requiredString(body.commit?.message, "commit message").split("\n")[0] ?? "Untitled commit";
  const authorName = body.commit?.author?.name || body.author?.login || "Unknown GitHub author";
  const authoredAt = requiredString(body.commit?.author?.date, "commit author date");
  const url = body.html_url && isUrl(body.html_url) ? body.html_url : `${repoUrl}/commit/${sha}`;

  return {
    sha,
    message,
    authorName,
    authorLogin: body.author?.login ?? null,
    authoredAt,
    url
  };
}

function mapCatalogRepository(body: GitHubRepositoryApiResponse): GitHubRepositoryCatalogItem | null {
  if (!body.full_name || !body.name || !body.html_url || !body.default_branch) {
    return null;
  }

  const [ownerFromFullName] = body.full_name.split("/", 2);
  const owner = body.owner?.login || ownerFromFullName;
  if (!owner) {
    return null;
  }

  return {
    id: body.id ? String(body.id) : body.full_name,
    fullName: body.full_name,
    owner,
    name: body.name,
    defaultBranch: body.default_branch,
    private: Boolean(body.private),
    visibility: body.visibility ?? (body.private ? "private" : "public"),
    url: body.html_url,
    description: body.description ?? null,
    pushedAt: body.pushed_at ?? null
  };
}

function officialMcpCommits(payload: unknown, input: GitHubRecentCommitsRequest): GitHubCommit[] {
  const values = extractArray(payload, ["commits", "items", "nodes", "results"]);
  const repoUrl = `https://github.com/${input.repoOwner}/${input.repoName}`;
  return values
    .map((value) => mapOfficialMcpCommit(repoUrl, value))
    .filter((commit): commit is GitHubCommit => Boolean(commit))
    .slice(0, 100);
}

function mapOfficialMcpCommit(repoUrl: string, value: unknown): GitHubCommit | null {
  const record = asRecord(value);
  const commit = asRecord(record.commit);
  const author = asRecord(record.author);
  const commitAuthor = asRecord(commit.author);
  const sha = stringValue(record.sha) ?? stringValue(record.oid) ?? stringValue(record.hash);
  const rawMessage = stringValue(record.message) ?? stringValue(commit.message) ?? stringValue(record.title);
  const authoredAt =
    stringValue(record.authoredAt) ??
    stringValue(record.date) ??
    stringValue(commitAuthor.date) ??
    stringValue(asRecord(record.committer).date);
  if (!sha || !rawMessage || !authoredAt) {
    return null;
  }

  const url = stringValue(record.html_url) ?? stringValue(record.url) ?? `${repoUrl}/commit/${sha}`;
  return {
    sha,
    message: rawMessage.split("\n")[0] ?? rawMessage,
    authorName:
      stringValue(record.authorName) ??
      stringValue(commitAuthor.name) ??
      stringValue(author.login) ??
      "Unknown GitHub author",
    authorLogin: stringValue(author.login) ?? stringValue(record.authorLogin),
    authoredAt: new Date(authoredAt).toISOString(),
    url
  };
}

function extractArray(payload: unknown, keys: string[]): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }

  const record = asRecord(payload);
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      return value;
    }
  }

  return [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function buildRealSummaryHints(repository: GitHubRepositoryMetadata, commits: GitHubCommit[]) {
  const latest = commits[0];
  const pushedAt = repository.pushedAt ? `Last pushed at ${repository.pushedAt}.` : "Recent push time unavailable.";
  return [
    `${repository.fullName} has ${commits.length} recent commit${commits.length === 1 ? "" : "s"} on ${repository.defaultBranch}.`,
    latest ? `Latest commit: ${latest.message}.` : "No latest commit available.",
    pushedAt
  ];
}

function githubErrorFromResponse(response: Response, body: unknown, url: string) {
  const rateLimit = rateLimitFromHeaders(response.headers);
  const message = messageFromGitHubBody(body) ?? `GitHub request failed with HTTP ${response.status}.`;
  const retryAfterMs = retryAfterMsFromHeaders(response.headers);
  const rateLimited =
    response.status === 429 ||
    response.headers.get("x-ratelimit-remaining") === "0" ||
    message.toLowerCase().includes("rate limit");

  if ((response.status === 403 || response.status === 429) && rateLimited) {
    return new GitHubToolError(
      {
        code: "GITHUB_RATE_LIMIT",
        failureMode: "retryable",
        message,
        retryAfterMs,
        raw: { url, rateLimit, body: toJsonValue(body) }
      },
      response.status
    );
  }

  if (response.status === 401 || response.status === 403) {
    return new GitHubToolError(
      {
        code: response.status === 401 ? "GITHUB_AUTH_REQUIRED" : "GITHUB_FORBIDDEN",
        failureMode: "auth_required",
        message,
        raw: { url, rateLimit, body: toJsonValue(body) }
      },
      response.status
    );
  }

  if (response.status === 404 || response.status === 422) {
    return new GitHubToolError(
      {
        code: response.status === 404 ? "GITHUB_REPOSITORY_NOT_FOUND" : "GITHUB_INVALID_REQUEST",
        failureMode: "validation_failed",
        message,
        raw: { url, rateLimit, body: toJsonValue(body) }
      },
      response.status
    );
  }

  return new GitHubToolError(
    {
      code: "GITHUB_HTTP_ERROR",
      failureMode: response.status >= 500 ? "retryable" : "terminal",
      message,
      retryAfterMs,
      raw: { url, rateLimit, body: toJsonValue(body) }
    },
    response.status
  );
}

function rateLimitFromHeaders(headers: Headers): GitHubRateLimit {
  return {
    limit: numberHeader(headers, "x-ratelimit-limit"),
    remaining: numberHeader(headers, "x-ratelimit-remaining"),
    used: numberHeader(headers, "x-ratelimit-used"),
    resetAt: resetAtFromHeader(headers.get("x-ratelimit-reset")),
    resource: headers.get("x-ratelimit-resource")
  };
}

function retryAfterMsFromHeaders(headers: Headers) {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : undefined;
  }

  const resetAt = resetAtFromHeader(headers.get("x-ratelimit-reset"));
  if (!resetAt) {
    return undefined;
  }

  return Math.max(0, new Date(resetAt).getTime() - Date.now());
}

function numberHeader(headers: Headers, name: string) {
  const value = headers.get(name);
  if (!value) {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function resetAtFromHeader(value: string | null) {
  if (!value) {
    return null;
  }

  const seconds = Number(value);
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null;
}

async function readJsonResponse(response: Response) {
  const text = await response.text();
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text };
  }
}

function messageFromGitHubBody(body: unknown) {
  if (body && typeof body === "object" && "message" in body) {
    const message = (body as { message?: unknown }).message;
    return typeof message === "string" ? message : undefined;
  }

  return undefined;
}

function requiredString(value: unknown, name: string) {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  throw new GitHubToolError(
    {
      code: "GITHUB_INVALID_RESPONSE",
      failureMode: "validation_failed",
      message: `GitHub response is missing ${name}.`,
      raw: {}
    },
    502
  );
}

function isUrl(value: string) {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function clampCommitLimit(value: number) {
  if (!Number.isFinite(value)) {
    return DEFAULT_COMMIT_LIMIT;
  }

  return Math.min(Math.max(Math.trunc(value), 1), 100);
}

function clampRepositoryListLimit(value: number) {
  if (!Number.isFinite(value)) {
    return DEFAULT_REPOSITORY_LIST_LIMIT;
  }

  return Math.min(Math.max(Math.trunc(value), 1), MAX_REPOSITORY_LIST_LIMIT);
}

function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
