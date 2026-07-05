import type { JsonValue } from "@cortex/shared";

type JsonRecord = Record<string, JsonValue>;

interface GitHubOAuthConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  scopes: string[];
  authorizeUrl: string;
  tokenUrl: string;
  apiBaseUrl: string;
}

interface GitHubTokenResponse {
  access_token?: string;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GitHubUserResponse {
  id?: number;
  login?: string;
  name?: string | null;
  avatar_url?: string | null;
  html_url?: string | null;
}

export class GitHubOAuthError extends Error {
  constructor(message: string, readonly raw: JsonRecord = {}) {
    super(message);
  }
}

export class GitHubOAuthClient {
  constructor(private readonly configuredConfig?: GitHubOAuthConfig) {}

  authorizationUrl(state: string) {
    const config = this.config();
    const url = new URL(config.authorizeUrl);
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("redirect_uri", config.callbackUrl);
    url.searchParams.set("scope", config.scopes.join(" "));
    url.searchParams.set("state", state);
    return url.toString();
  }

  async exchangeCodeForToken(code: string) {
    const config = this.config();
    const response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: config.callbackUrl
      })
    });

    const body = (await response.json().catch(() => ({}))) as GitHubTokenResponse;
    if (!response.ok || body.error || !body.access_token) {
      throw new GitHubOAuthError(body.error_description ?? "GitHub OAuth token exchange failed.", toJsonRecord(body));
    }

    return {
      accessToken: body.access_token,
      scopes: parseScope(body.scope),
      tokenType: body.token_type ?? "bearer"
    };
  }

  async getUser(accessToken: string) {
    const config = this.config();
    const response = await fetch(`${config.apiBaseUrl.replace(/\/$/, "")}/user`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": "cortex-ai-local",
        "X-GitHub-Api-Version": "2022-11-28"
      }
    });

    const body = (await response.json().catch(() => ({}))) as GitHubUserResponse;
    if (!response.ok || !body.id || !body.login) {
      throw new GitHubOAuthError("GitHub OAuth user lookup failed.", toJsonRecord(body));
    }

    return {
      id: String(body.id),
      login: body.login,
      name: body.name ?? null,
      avatarUrl: body.avatar_url ?? null,
      profileUrl: body.html_url ?? null
    };
  }

  private config() {
    return this.configuredConfig ?? githubOAuthConfigFromEnv();
  }
}

export function githubOAuthConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GitHubOAuthConfig {
  const clientId = env.GITHUB_OAUTH_CLIENT_ID;
  const clientSecret = env.GITHUB_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new GitHubOAuthError("GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET are required.");
  }

  return {
    clientId,
    clientSecret,
    callbackUrl:
      env.GITHUB_OAUTH_CALLBACK_URL ??
      `${(env.API_URL ?? "http://localhost:4000").replace(/\/$/, "")}/connections/github/oauth/callback`,
    scopes: parseScope(env.GITHUB_OAUTH_SCOPES ?? "repo read:user"),
    authorizeUrl: env.GITHUB_OAUTH_AUTHORIZE_URL ?? "https://github.com/login/oauth/authorize",
    tokenUrl: env.GITHUB_OAUTH_TOKEN_URL ?? "https://github.com/login/oauth/access_token",
    apiBaseUrl: env.GITHUB_API_BASE_URL ?? "https://api.github.com"
  };
}

function parseScope(scope: string | undefined) {
  return (scope ?? "")
    .split(/[,\s]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function toJsonRecord(value: unknown) {
  return JSON.parse(JSON.stringify(value)) as JsonRecord;
}
