import { createHash } from "node:crypto";
import Fastify from "fastify";
import {
  DEFAULT_PORTS,
  GitHubRecentCommitsRequestSchema,
  SERVICE_NAMES,
  createHealthResponse,
  type GitHubCommit,
  type GitHubRecentCommitsResponse
} from "@cortex/shared";

const server = Fastify({ logger: true });
const cache = new Map<string, GitHubRecentCommitsResponse>();

server.get("/health", async () => createHealthResponse(SERVICE_NAMES.githubMcp));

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

  const input = parsed.data;
  const repoUrl = `https://github.com/${input.repoOwner}/${input.repoName}`;
  const cacheKey = `github:${input.repoOwner}/${input.repoName}:${input.branch}:${input.since ?? "latest"}:${input.runId ?? "mock"}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const commits = buildMockCommits(repoUrl, input.branch, input.since);
  const response: GitHubRecentCommitsResponse = {
    repoUrl,
    branch: input.branch,
    cacheKey,
    commits,
    summaryHints: [
      "Core authentication module completed.",
      "Session and credential boundaries were clarified.",
      "Project is ready for downstream portfolio sync automation."
    ]
  };

  cache.set(cacheKey, response);
  return response;
});

server.get("/mock/cache", async () => ({
  entries: Array.from(cache.values())
}));

async function start() {
  const port = Number(process.env.MCP_GITHUB_PORT ?? process.env.PORT ?? DEFAULT_PORTS.githubMcp);
  await server.listen({ host: "0.0.0.0", port });
}

void start();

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
      authoredAt,
      url: `${repoUrl}/commit/${sha}`
    };
  });
}
