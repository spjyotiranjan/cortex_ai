import type { JsonValue } from "@cortex/shared";

type JsonRecord = Record<string, JsonValue>;

interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  scopes: string[];
  authorizeUrl: string;
  tokenUrl: string;
  userInfoUrl: string;
  accessType: string;
  prompt: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GoogleUserInfoResponse {
  sub?: string;
  email?: string;
  name?: string;
  picture?: string;
}

const REQUIRED_GOOGLE_OAUTH_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.metadata.readonly"
];

export class GoogleOAuthError extends Error {
  constructor(message: string, readonly raw: JsonRecord = {}) {
    super(message);
  }
}

export class GoogleOAuthClient {
  constructor(private readonly configuredConfig?: GoogleOAuthConfig) {}

  authorizationUrl(state: string) {
    const config = this.config();
    const url = new URL(config.authorizeUrl);
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("redirect_uri", config.callbackUrl);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", config.scopes.join(" "));
    url.searchParams.set("state", state);
    url.searchParams.set("access_type", config.accessType);
    url.searchParams.set("include_granted_scopes", "true");
    if (config.prompt) {
      url.searchParams.set("prompt", config.prompt);
    }

    return url.toString();
  }

  async exchangeCodeForToken(code: string) {
    const config = this.config();
    return this.requestToken({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.callbackUrl,
      grant_type: "authorization_code"
    });
  }

  async refreshAccessToken(refreshToken: string) {
    const config = this.config();
    return this.requestToken({
      refresh_token: refreshToken,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: "refresh_token"
    });
  }

  async getUser(accessToken: string) {
    const config = this.config();
    const response = await fetch(config.userInfoUrl, {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    });
    const body = (await response.json().catch(() => ({}))) as GoogleUserInfoResponse;
    if (!response.ok || !body.sub) {
      throw new GoogleOAuthError("Google user lookup failed.", toJsonRecord(body));
    }

    return {
      id: body.sub,
      email: body.email ?? body.sub,
      name: body.name ?? null,
      picture: body.picture ?? null
    };
  }

  private async requestToken(parameters: Record<string, string>) {
    const config = this.config();
    const response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams(parameters)
    });
    const body = (await response.json().catch(() => ({}))) as GoogleTokenResponse;
    if (!response.ok || body.error || !body.access_token) {
      throw new GoogleOAuthError(body.error_description ?? "Google OAuth token request failed.", toJsonRecord(body));
    }

    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      scopes: parseScope(body.scope),
      tokenType: body.token_type ?? "Bearer",
      tokenExpiresAt: typeof body.expires_in === "number" ? new Date(Date.now() + body.expires_in * 1000) : null
    };
  }

  private config() {
    return this.configuredConfig ?? googleOAuthConfigFromEnv();
  }
}

export function googleOAuthConfigFromEnv(env: NodeJS.ProcessEnv = process.env): GoogleOAuthConfig {
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new GoogleOAuthError("GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are required.");
  }

  return {
    clientId,
    clientSecret,
    callbackUrl:
      env.GOOGLE_OAUTH_CALLBACK_URL ??
      `${(env.API_URL ?? "http://localhost:4000").replace(/\/$/, "")}/connections/google/oauth/callback`,
    scopes: googleOAuthScopesFromEnv(env),
    authorizeUrl: env.GOOGLE_OAUTH_AUTHORIZE_URL ?? "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: env.GOOGLE_OAUTH_TOKEN_URL ?? "https://oauth2.googleapis.com/token",
    userInfoUrl: env.GOOGLE_USERINFO_URL ?? "https://openidconnect.googleapis.com/v1/userinfo",
    accessType: env.GOOGLE_OAUTH_ACCESS_TYPE ?? "offline",
    prompt: env.GOOGLE_OAUTH_PROMPT ?? "consent"
  };
}

export function googleOAuthScopesFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const scopes = new Set(REQUIRED_GOOGLE_OAUTH_SCOPES);
  for (const scope of parseScope(env.GOOGLE_OAUTH_SCOPES)) {
    scopes.add(scope);
  }

  return [...scopes];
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
