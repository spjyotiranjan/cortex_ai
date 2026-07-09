import Fastify from "fastify";
import {
  DEFAULT_PORTS,
  GitHubListRepositoriesResponseSchema,
  GitHubRecentCommitsRequestSchema,
  SERVICE_NAMES,
  createHealthResponse
} from "@cortex/shared";
import { GitHubRecentCommitsService, GitHubToolError } from "./github-client";

const server = Fastify({ logger: true });
const githubService = new GitHubRecentCommitsService();

server.get("/health", async () => createHealthResponse(SERVICE_NAMES.githubMcp));

server.get("/tools/list-repositories", async (request, reply) => {
  try {
    return GitHubListRepositoriesResponseSchema.parse(
      await githubService.listRepositories(githubCredentialFromHeaders(request.headers))
    );
  } catch (error) {
    if (error instanceof GitHubToolError) {
      return reply.status(error.statusCode).send(error.errorContract);
    }

    throw error;
  }
});

server.post("/tools/get-recent-commits", async (request, reply) => {
  const parsed = GitHubRecentCommitsRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.status(400).send({
      code: "GITHUB_INVALID_REQUEST",
      failureMode: "validation_failed",
      message: "GitHub recent commits request is invalid.",
      raw: parsed.error.flatten()
    });
  }

  try {
    return await githubService.getRecentCommits(parsed.data, githubCredentialFromHeaders(request.headers));
  } catch (error) {
    if (error instanceof GitHubToolError) {
      return reply.status(error.statusCode).send(error.errorContract);
    }

    throw error;
  }
});

server.get("/mock/cache", async (_request, reply) => {
  if (!mcpMockEndpointsEnabled()) {
    return reply.status(404).send(mockEndpointDisabledResponse());
  }

  return {
    entries: githubService.listCacheEntries()
  };
});

async function start() {
  const port = Number(process.env.MCP_GITHUB_PORT ?? process.env.PORT ?? DEFAULT_PORTS.githubMcp);
  await server.listen({ host: "0.0.0.0", port });
}

void start();

function githubCredentialFromHeaders(headers: Record<string, string | string[] | undefined>) {
  const authorization = firstHeader(headers.authorization);
  const bearerToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  return {
    accessToken: bearerToken ?? firstHeader(headers["x-cortex-github-token"]),
    credentialCacheKey: firstHeader(headers["x-cortex-connection-id"])
  };
}

function firstHeader(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function mcpMockEndpointsEnabled() {
  return process.env.ENABLE_MCP_MOCK_ENDPOINTS === "true";
}

function mockEndpointDisabledResponse() {
  return {
    code: "MCP_MOCK_ENDPOINT_DISABLED",
    failureMode: "validation_failed",
    message: "Mock MCP endpoints are disabled for product runtime.",
    raw: {}
  };
}
