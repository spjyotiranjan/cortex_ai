import { describe, expect, it } from "vitest";
import { GoogleOAuthClient, googleOAuthConfigFromEnv } from "../src/google-oauth-client";

const requiredScopes = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.metadata.readonly"
];

const baseEnv = {
  GOOGLE_OAUTH_CLIENT_ID: "google_client",
  GOOGLE_OAUTH_CLIENT_SECRET: "google_secret",
  API_URL: "http://api.local"
} satisfies NodeJS.ProcessEnv;

describe("google oauth client", () => {
  it("adds required scopes when the configured scope list is incomplete", () => {
    const config = googleOAuthConfigFromEnv({
      ...baseEnv,
      GOOGLE_OAUTH_SCOPES: "openid email profile https://www.googleapis.com/auth/spreadsheets"
    });

    expect(config.scopes).toEqual(requiredScopes);
  });

  it("keeps extra configured scopes without duplicating required scopes", () => {
    const config = googleOAuthConfigFromEnv({
      ...baseEnv,
      GOOGLE_OAUTH_SCOPES: "https://www.googleapis.com/auth/spreadsheets custom.scope custom.scope"
    });

    expect(config.scopes).toEqual([...requiredScopes, "custom.scope"]);
  });

  it("requests all required scopes in the authorization URL", () => {
    const config = googleOAuthConfigFromEnv({
      ...baseEnv,
      GOOGLE_OAUTH_SCOPES: "https://www.googleapis.com/auth/spreadsheets"
    });
    const url = new URL(new GoogleOAuthClient(config).authorizationUrl("state_1"));

    expect(url.searchParams.get("scope")?.split(" ")).toEqual(requiredScopes);
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
  });
});
