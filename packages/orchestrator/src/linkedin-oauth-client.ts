import type { JsonValue } from "@cortex/shared";

type JsonRecord = Record<string, JsonValue>;

interface LinkedInOAuthConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  scopes: string[];
  authorizeUrl: string;
  tokenUrl: string;
  userInfoUrl: string;
}

interface LinkedInTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface LinkedInUserInfoResponse {
  sub?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
  locale?: string;
  email?: string;
  email_verified?: boolean;
}

export class LinkedInOAuthError extends Error {
  constructor(message: string, readonly raw: JsonRecord = {}) {
    super(message);
  }
}

export class LinkedInOAuthClient {
  constructor(private readonly configuredConfig?: LinkedInOAuthConfig) {}

  authorizationUrl(state: string) {
    const config = this.config();
    const url = new URL(config.authorizeUrl);
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("redirect_uri", config.callbackUrl);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", config.scopes.join(" "));
    url.searchParams.set("state", state);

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
    const body = (await response.json().catch(() => ({}))) as LinkedInUserInfoResponse;
    if (!response.ok || !body.sub) {
      throw new LinkedInOAuthError("LinkedIn user lookup failed.", toJsonRecord(body));
    }

    return {
      id: body.sub,
      authorUrn: `urn:li:person:${body.sub}`,
      login: body.name ?? body.email ?? body.sub,
      name: body.name ?? null,
      givenName: body.given_name ?? null,
      familyName: body.family_name ?? null,
      picture: body.picture ?? null,
      email: body.email ?? null,
      emailVerified: body.email_verified ?? null,
      locale: body.locale ?? null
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
    const body = (await response.json().catch(() => ({}))) as LinkedInTokenResponse;
    if (!response.ok || body.error || !body.access_token) {
      throw new LinkedInOAuthError(
        body.error_description ?? body.error ?? "LinkedIn OAuth token request failed.",
        toJsonRecord(body)
      );
    }

    const returnedScopes = parseScope(body.scope);
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      scopes: returnedScopes.length > 0 ? returnedScopes : config.scopes,
      tokenType: body.token_type ?? "Bearer",
      tokenExpiresAt: typeof body.expires_in === "number" ? new Date(Date.now() + body.expires_in * 1000) : null,
      refreshTokenExpiresAt:
        typeof body.refresh_token_expires_in === "number"
          ? new Date(Date.now() + body.refresh_token_expires_in * 1000)
          : null
    };
  }

  private config() {
    return this.configuredConfig ?? linkedInOAuthConfigFromEnv();
  }
}

export function linkedInOAuthConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LinkedInOAuthConfig {
  const clientId = env.LINKEDIN_OAUTH_CLIENT_ID;
  const clientSecret = env.LINKEDIN_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new LinkedInOAuthError("LINKEDIN_OAUTH_CLIENT_ID and LINKEDIN_OAUTH_CLIENT_SECRET are required.");
  }

  return {
    clientId,
    clientSecret,
    callbackUrl:
      env.LINKEDIN_OAUTH_CALLBACK_URL ??
      `${(env.API_URL ?? "http://localhost:4000").replace(/\/$/, "")}/connections/linkedin/oauth/callback`,
    scopes: parseScope(env.LINKEDIN_OAUTH_SCOPES ?? "openid profile w_member_social"),
    authorizeUrl: env.LINKEDIN_OAUTH_AUTHORIZE_URL ?? "https://www.linkedin.com/oauth/v2/authorization",
    tokenUrl: env.LINKEDIN_OAUTH_TOKEN_URL ?? "https://www.linkedin.com/oauth/v2/accessToken",
    userInfoUrl: env.LINKEDIN_USERINFO_URL ?? "https://api.linkedin.com/v2/userinfo"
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
