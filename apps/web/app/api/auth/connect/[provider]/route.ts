import { cookies } from "next/headers";
import { getServerSession } from "next-auth";
import { NextRequest } from "next/server";
import {
  PROVIDER_CONNECT_COOKIE,
  PROVIDER_CONNECT_MAX_AGE_SECONDS,
  authOptions,
  createProviderConnectIntent
} from "../../../../../auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ConnectProvider = "github" | "google" | "linkedin";

type RouteContext = {
  params: Promise<{
    provider: string;
  }>;
};

export async function POST(request: NextRequest, context: RouteContext) {
  const { provider: rawProvider } = await context.params;
  const provider = parseConnectProvider(rawProvider);
  if (!provider) {
    return Response.json({ message: `Unsupported connection provider: ${rawProvider}` }, { status: 400 });
  }

  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return Response.json({ message: "Authenticated session is required before connecting a provider." }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as { redirectAfter?: unknown };
  const redirectAfter = safeLocalRedirect(body.redirectAfter, request.nextUrl.origin);
  const intent = createProviderConnectIntent({
    userId: session.user.id,
    platform: provider,
    redirectAfter
  });

  const store = await cookies();
  store.set({
    name: PROVIDER_CONNECT_COOKIE,
    value: intent,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: PROVIDER_CONNECT_MAX_AGE_SECONDS
  });

  return Response.json({ platform: provider, status: "ready" });
}

function parseConnectProvider(provider: string): ConnectProvider | null {
  return provider === "github" || provider === "google" || provider === "linkedin" ? provider : null;
}

function safeLocalRedirect(candidate: unknown, origin: string) {
  if (typeof candidate !== "string" || candidate.length === 0) {
    return "/";
  }

  try {
    const url = new URL(candidate, origin);
    if (url.origin !== origin) {
      return "/";
    }

    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}
