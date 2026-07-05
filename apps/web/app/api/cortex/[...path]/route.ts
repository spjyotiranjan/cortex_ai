import { getServerSession } from "next-auth";
import { NextRequest } from "next/server";
import { DEFAULT_PORTS } from "@cortex/shared";
import { authOptions, signApiProxyHeaders } from "../../../../auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{
    path?: string[];
  }>;
};

export async function GET(request: NextRequest, context: RouteContext) {
  return proxyToApi(request, context);
}

export async function POST(request: NextRequest, context: RouteContext) {
  return proxyToApi(request, context);
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  return proxyToApi(request, context);
}

async function proxyToApi(request: NextRequest, context: RouteContext) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return Response.json({ message: "Authenticated session is required." }, { status: 401 });
  }

  const { path = [] } = await context.params;
  const target = new URL(`${apiBaseUrl()}/${path.map(encodeURIComponent).join("/")}`);
  target.search = request.nextUrl.search;

  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("cookie");
  headers.set("x-cortex-user-id", session.user.id);
  headers.set("x-cortex-user-email", session.user.primaryEmail ?? session.user.email ?? "");
  for (const [key, value] of Object.entries(signApiProxyHeaders(session.user.id, session.user.primaryEmail ?? session.user.email ?? null))) {
    headers.set(key, value);
  }

  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
  const hasBody = Boolean(body && body.byteLength > 0);
  if (!hasBody) {
    headers.delete("content-type");
    headers.delete("content-length");
  }

  const response = await fetch(target, {
    method,
    headers,
    body: hasBody ? body : undefined,
    redirect: "manual"
  });

  const responseHeaders = new Headers(response.headers);
  responseHeaders.delete("content-encoding");
  responseHeaders.delete("content-length");
  responseHeaders.delete("transfer-encoding");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: responseHeaders
  });
}

function apiBaseUrl() {
  return process.env.API_URL ?? `http://localhost:${DEFAULT_PORTS.api}`;
}
