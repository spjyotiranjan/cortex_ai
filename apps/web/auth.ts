import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { Account, NextAuthOptions, Profile, User } from "next-auth";
import type { OAuthConfig } from "next-auth/providers/oauth";
import CredentialsProvider from "next-auth/providers/credentials";
import GitHubProvider from "next-auth/providers/github";
import GoogleProvider from "next-auth/providers/google";
import {
  AuthRepository,
  AuthRepositoryError,
  ConnectionRepository,
  createDatabase,
  type OAuthAuthProvider,
  type ProviderSignInInput
} from "@cortex/orchestrator";

interface CortexAuthUser extends User {
  id: string;
  primaryEmail: string;
}

interface LinkedInOidcProfile extends Profile {
  sub: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  email?: string;
  email_verified?: boolean;
  picture?: string;
  locale?: string;
}

interface ProviderConnectIntent {
  userId: string;
  platform: OAuthAuthProvider;
  redirectAfter: string;
  nonce: string;
  expiresAt: number;
}

export const PROVIDER_CONNECT_COOKIE = "cortex_provider_connect";
export const PROVIDER_CONNECT_MAX_AGE_SECONDS = 10 * 60;

const database = createDatabase();
const authRepository = new AuthRepository(database, new ConnectionRepository(database));

const REQUIRED_GOOGLE_OAUTH_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.metadata.readonly"
];

export const authOptions: NextAuthOptions = {
  secret: process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET,
  session: {
    strategy: "jwt"
  },
  pages: {
    signIn: "/",
    error: "/"
  },
  providers: [
    CredentialsProvider({
      name: "Email",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
        mode: { label: "Mode", type: "text" },
        name: { label: "Name", type: "text" }
      },
      async authorize(credentials) {
        const email = credentials?.email;
        const password = credentials?.password;
        const mode = credentials?.mode === "sign-up" ? "sign-up" : "sign-in";
        const displayName = credentials?.name?.trim() || null;
        if (!email || !password) {
          throw new Error("Email and password are required.");
        }

        try {
          const user = await authRepository.signInWithPassword({
            email,
            password,
            mode,
            displayName
          });
          return toNextAuthUser(user);
        } catch (error) {
          throw new Error(authErrorMessage(error));
        }
      }
    }),
    ...oauthProviders()
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      if (!account || account.provider === "credentials") {
        return true;
      }

      const provider = parseOAuthProvider(account.provider);
      if (!provider) {
        return false;
      }

      const input = providerInput(provider, user, account, profile);
      const connectIntent = await consumeProviderConnectIntent(provider);
      if (connectIntent) {
        try {
          const resolved = await authRepository.connectProviderAccount(connectIntent.userId, input);
          applyResolvedUser(user, resolved);
          return providerConnectionRedirectUrl(connectIntent.redirectAfter, provider, "connected");
        } catch (error) {
          return providerConnectionRedirectUrl(connectIntent.redirectAfter, provider, "error", authErrorMessage(error));
        }
      }

      try {
        const resolved = await authRepository.resolveProviderSignIn(input);
        applyResolvedUser(user, resolved);
        return true;
      } catch (error) {
        throw new Error(authErrorMessage(error));
      }
    },
    async jwt({ token, user }) {
      const cortexUser = user as CortexAuthUser | undefined;
      if (cortexUser?.id) {
        token.cortexUserId = cortexUser.id;
        token.primaryEmail = cortexUser.primaryEmail ?? cortexUser.email;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = String(token.cortexUserId ?? "");
        session.user.primaryEmail = String(token.primaryEmail ?? session.user.email ?? "");
      }
      return session;
    }
  }
};

export function createProviderConnectIntent(input: {
  userId: string;
  platform: OAuthAuthProvider;
  redirectAfter: string;
}) {
  const payload = Buffer.from(
    JSON.stringify({
      ...input,
      nonce: randomUUID(),
      expiresAt: Date.now() + PROVIDER_CONNECT_MAX_AGE_SECONDS * 1000
    } satisfies ProviderConnectIntent),
    "utf8"
  ).toString("base64url");

  return `${payload}.${signConnectIntentPayload(payload)}`;
}

export function signApiProxyHeaders(userId: string, email: string | null) {
  const secret = authProxySecret();
  if (!secret) {
    return {};
  }

  const timestamp = String(Date.now());
  const signature = createHmac("sha256", secret).update(`${timestamp}.${userId}.${email ?? ""}`).digest("hex");
  return {
    "x-cortex-auth-timestamp": timestamp,
    "x-cortex-auth-signature": signature
  };
}

async function consumeProviderConnectIntent(provider: OAuthAuthProvider) {
  const store = await cookies();
  const raw = store.get(PROVIDER_CONNECT_COOKIE)?.value;
  if (!raw) {
    return null;
  }

  store.delete(PROVIDER_CONNECT_COOKIE);
  const intent = parseProviderConnectIntent(raw);
  if (!intent || intent.platform !== provider || intent.expiresAt < Date.now()) {
    return null;
  }

  return intent;
}

function parseProviderConnectIntent(raw: string): ProviderConnectIntent | null {
  const [payload, signature] = raw.split(".");
  if (!payload || !signature || !constantTimeEqual(signature, signConnectIntentPayload(payload))) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<ProviderConnectIntent>;
    const platform = parseOAuthProvider(parsed.platform ?? "");
    if (
      typeof parsed.userId !== "string" ||
      !platform ||
      typeof parsed.redirectAfter !== "string" ||
      typeof parsed.nonce !== "string" ||
      typeof parsed.expiresAt !== "number"
    ) {
      return null;
    }

    return {
      userId: parsed.userId,
      platform,
      redirectAfter: parsed.redirectAfter,
      nonce: parsed.nonce,
      expiresAt: parsed.expiresAt
    };
  } catch {
    return null;
  }
}

function signConnectIntentPayload(payload: string) {
  return createHmac("sha256", requiredAuthSecret()).update(payload).digest("base64url");
}

function requiredAuthSecret() {
  const secret = authProxySecret();
  if (!secret) {
    throw new Error("AUTH_SECRET or AUTH_PROXY_SECRET is required for provider connection linking.");
  }

  return secret;
}

function providerConnectionRedirectUrl(
  redirectAfter: string,
  platform: OAuthAuthProvider,
  status: "connected" | "error",
  message?: string
) {
  const url = new URL(redirectAfter, webBaseUrl());
  url.searchParams.set("connectionPlatform", platform);
  url.searchParams.set("connectionStatus", status);
  url.searchParams.set(`${platform}Connection`, status);
  if (message) {
    url.searchParams.set("message", message);
  }
  return url.toString();
}

function providerInput(provider: OAuthAuthProvider, user: User, account: Account, profile?: Profile): ProviderSignInInput {
  return {
    provider,
    providerAccountId: account.providerAccountId,
    providerAccountLogin: providerAccountLogin(provider, user, profile, account),
    providerEmail: user.email,
    providerEmailVerified: providerEmailVerified(provider, user, profile),
    displayName: user.name,
    avatarUrl: user.image,
    scopes: scopesFromAccount(account),
    accessToken: account.access_token ?? null,
    refreshToken: account.refresh_token ?? null,
    tokenExpiresAt: typeof account.expires_at === "number" ? new Date(account.expires_at * 1000) : null,
    metadata: providerMetadata(provider, profile, account)
  };
}

function applyResolvedUser(
  user: User,
  resolved: {
    id: string;
    primaryEmail: string;
    displayName: string | null;
    avatarUrl: string | null;
  }
) {
  const nextUser = user as CortexAuthUser;
  nextUser.id = resolved.id;
  nextUser.email = resolved.primaryEmail;
  nextUser.name = resolved.displayName ?? user.name;
  nextUser.image = resolved.avatarUrl ?? user.image;
  nextUser.primaryEmail = resolved.primaryEmail;
}

function oauthProviders() {
  const providers = [];

  if (process.env.GITHUB_OAUTH_CLIENT_ID && process.env.GITHUB_OAUTH_CLIENT_SECRET) {
    providers.push(
      GitHubProvider({
        clientId: process.env.GITHUB_OAUTH_CLIENT_ID,
        clientSecret: process.env.GITHUB_OAUTH_CLIENT_SECRET,
        authorization: {
          params: {
            scope: process.env.GITHUB_OAUTH_SCOPES ?? "repo read:user user:email"
          }
        }
      })
    );
  }

  if (process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET) {
    providers.push(
      GoogleProvider({
        clientId: process.env.GOOGLE_OAUTH_CLIENT_ID,
        clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
        authorization: {
          params: {
            scope: googleOAuthScope(),
            access_type: process.env.GOOGLE_OAUTH_ACCESS_TYPE ?? "offline",
            prompt: process.env.GOOGLE_OAUTH_PROMPT ?? "consent",
            include_granted_scopes: "true"
          }
        }
      })
    );
  }

  if (process.env.LINKEDIN_OAUTH_CLIENT_ID && process.env.LINKEDIN_OAUTH_CLIENT_SECRET) {
    providers.push(linkedInOidcProvider());
  }

  return providers;
}

function googleOAuthScope() {
  const scopes = new Set(REQUIRED_GOOGLE_OAUTH_SCOPES);
  for (const scope of parseOAuthScope(process.env.GOOGLE_OAUTH_SCOPES)) {
    scopes.add(scope);
  }

  return [...scopes].join(" ");
}

function parseOAuthScope(scope: string | undefined) {
  return (scope ?? "")
    .split(/[,\s]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function linkedInOidcProvider(): OAuthConfig<LinkedInOidcProfile> {
  return {
    id: "linkedin",
    name: "LinkedIn",
    type: "oauth",
    wellKnown: "https://www.linkedin.com/oauth/.well-known/openid-configuration",
    authorization: {
      params: {
        scope: process.env.LINKEDIN_SIGN_IN_OAUTH_SCOPES ?? "openid profile email"
      }
    },
    idToken: true,
    checks: ["state"],
    clientId: process.env.LINKEDIN_OAUTH_CLIENT_ID,
    clientSecret: process.env.LINKEDIN_OAUTH_CLIENT_SECRET,
    client: {
      token_endpoint_auth_method: "client_secret_post"
    },
    userinfo: {
      url: "https://api.linkedin.com/v2/userinfo",
      async request({ tokens }: { tokens: { access_token?: string } }) {
        if (!tokens.access_token) {
          throw new Error("LinkedIn access token was not returned.");
        }

        const response = await fetch("https://api.linkedin.com/v2/userinfo", {
          headers: {
            Authorization: `Bearer ${tokens.access_token}`
          }
        });
        if (!response.ok) {
          throw new Error(`LinkedIn userinfo request failed with ${response.status}.`);
        }

        return (await response.json()) as LinkedInOidcProfile;
      }
    },
    profile(profile: LinkedInOidcProfile) {
      const displayName = profile.name || [profile.given_name, profile.family_name].filter(Boolean).join(" ");
      const name = displayName || profile.email || profile.sub;
      return {
        id: profile.sub,
        name,
        email: profile.email,
        image: profile.picture
      };
    },
    style: {
      logo: "/linkedin.svg",
      bg: "#069",
      text: "#fff"
    }
  };
}

function parseOAuthProvider(provider: string): OAuthAuthProvider | null {
  return provider === "github" || provider === "google" || provider === "linkedin" ? provider : null;
}

function providerAccountLogin(provider: OAuthAuthProvider, user: User, profile?: Profile, account?: Account | null) {
  const profileRecord = recordFrom(profile);
  if (provider === "github" && typeof profileRecord.login === "string") {
    return profileRecord.login;
  }

  if (typeof user.email === "string" && user.email.length > 0) {
    return user.email;
  }

  if (typeof user.name === "string" && user.name.length > 0) {
    return user.name;
  }

  return account?.providerAccountId ?? "unknown";
}

function providerEmailVerified(provider: OAuthAuthProvider, user: User, profile?: Profile) {
  const profileRecord = recordFrom(profile);
  if (typeof profileRecord.email_verified === "boolean") {
    return profileRecord.email_verified;
  }

  if (typeof profileRecord.verified_email === "boolean") {
    return profileRecord.verified_email;
  }

  if (provider === "linkedin") {
    return Boolean(user.email);
  }

  return Boolean(user.email && provider === "github");
}

function scopesFromAccount(account: Account) {
  return (account.scope ?? "")
    .split(/[,\s]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
}

function providerMetadata(provider: OAuthAuthProvider, profile?: Profile, account?: Account | null) {
  const profileRecord = recordFrom(profile);
  return {
    authProvider: provider,
    tokenType: account?.token_type ?? null,
    profileUrl: typeof profileRecord.html_url === "string" ? profileRecord.html_url : null,
    locale: typeof profileRecord.locale === "string" ? profileRecord.locale : null
  };
}

function recordFrom(value: unknown) {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function authProxySecret() {
  return process.env.AUTH_PROXY_SECRET ?? process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET ?? "";
}

function webBaseUrl() {
  return process.env.NEXTAUTH_URL ?? process.env.AUTH_URL ?? "http://localhost:3000";
}

function constantTimeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function toNextAuthUser(user: {
  id: string;
  primaryEmail: string;
  displayName: string | null;
  avatarUrl: string | null;
}): CortexAuthUser {
  return {
    id: user.id,
    email: user.primaryEmail,
    primaryEmail: user.primaryEmail,
    name: user.displayName ?? user.primaryEmail,
    image: user.avatarUrl ?? undefined
  };
}

function authErrorMessage(error: unknown) {
  if (error instanceof AuthRepositoryError) {
    return error.message;
  }

  return error instanceof Error ? error.message : "Authentication failed.";
}
