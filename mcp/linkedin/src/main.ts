import { createHash } from "node:crypto";
import Fastify from "fastify";
import {
  DEFAULT_PORTS,
  LinkedInDraftPostRequestSchema,
  LinkedInPublishPostRequestSchema,
  MockFailureConfigSchema,
  SERVICE_NAMES,
  createHealthResponse,
  type ErrorContract,
  type LinkedInDraftPostResponse,
  type LinkedInFailureMode,
  type LinkedInPublishPostResponse,
  type MockFailureConfig
} from "@cortex/shared";

const server = Fastify({ logger: true });
const drafts = new Map<string, LinkedInDraftPostResponse>();
const publishedPosts = new Map<string, LinkedInPublishPostResponse>();
let failureConfig: MockFailureConfig = {
  mode: "none",
  enabled: false,
  failNextOnly: false
};

server.get("/health", async () => createHealthResponse(SERVICE_NAMES.linkedinMcp));

server.post("/tools/draft-post", async (request, reply) => {
  const parsed = LinkedInDraftPostRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.status(400).send({
      code: "LINKEDIN_INVALID_DRAFT_REQUEST",
      failureMode: "validation_failed",
      message: "LinkedIn draft request is invalid.",
      raw: parsed.error.flatten()
    });
  }

  const input = parsed.data;
  const draftId = `draft_${createHash("sha1").update(`${input.runId}:${input.summary}`).digest("hex").slice(0, 12)}`;
  const response: LinkedInDraftPostResponse = {
    draftId,
    runId: input.runId,
    postText: formatPostText(input.summary, input.repoUrl),
    visibility: input.visibility,
    status: "draft",
    createdAt: new Date().toISOString()
  };

  drafts.set(draftId, response);
  return response;
});

server.post("/tools/publish-post", async (request, reply) => {
  const parsed = LinkedInPublishPostRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.status(400).send({
      code: "LINKEDIN_INVALID_PUBLISH_REQUEST",
      failureMode: "validation_failed",
      message: "LinkedIn publish request is invalid.",
      raw: parsed.error.flatten()
    });
  }

  const simulatedFailure = consumeFailure();
  if (simulatedFailure) {
    return reply.status(statusCodeForFailure(simulatedFailure.failureMode)).send(simulatedFailure);
  }

  const existing = publishedPosts.get(parsed.data.idempotencyKey);
  if (existing) {
    return {
      ...existing,
      replayed: true
    };
  }

  const draft = parsed.data.draftId ? drafts.get(parsed.data.draftId) : undefined;
  if (parsed.data.draftId && !draft && !parsed.data.postText) {
    return reply.status(404).send({
      code: "LINKEDIN_DRAFT_NOT_FOUND",
      failureMode: "validation_failed",
      message: `LinkedIn draft not found: ${parsed.data.draftId}`,
      raw: {}
    });
  }

  const postText = parsed.data.postText ?? draft?.postText ?? "";
  const postId = `mock_post_${createHash("sha1").update(parsed.data.idempotencyKey).digest("hex").slice(0, 12)}`;
  const response: LinkedInPublishPostResponse = {
    postId,
    runId: parsed.data.runId,
    idempotencyKey: parsed.data.idempotencyKey,
    postText,
    visibility: parsed.data.visibility,
    status: "published",
    url: `https://www.linkedin.com/feed/update/${postId}`,
    createdAt: new Date().toISOString(),
    replayed: false
  };

  publishedPosts.set(parsed.data.idempotencyKey, response);
  return response;
});

server.get("/mock/failures", async () => failureConfig);

server.post("/mock/failures", async (request, reply) => {
  const parsed = MockFailureConfigSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.status(400).send({
      code: "LINKEDIN_INVALID_FAILURE_CONFIG",
      failureMode: "validation_failed",
      message: "LinkedIn failure simulation config is invalid.",
      raw: parsed.error.flatten()
    });
  }

  failureConfig = parsed.data;
  return failureConfig;
});

server.post("/mock/reset", async () => {
  drafts.clear();
  publishedPosts.clear();
  failureConfig = {
    mode: "none",
    enabled: false,
    failNextOnly: false
  };

  return {
    reset: true
  };
});

async function start() {
  const port = Number(process.env.MCP_LINKEDIN_PORT ?? process.env.PORT ?? DEFAULT_PORTS.linkedinMcp);
  await server.listen({ host: "0.0.0.0", port });
}

void start();

function formatPostText(summary: string, repoUrl?: string) {
  const repoLine = repoUrl ? `\n\nRepository: ${repoUrl}` : "";
  return `${summary}\n\nBuilding CORTEX AI one reliable workflow at a time.${repoLine}`;
}

function consumeFailure(): ErrorContract | null {
  if (!failureConfig.enabled || failureConfig.mode === "none") {
    return null;
  }

  const mode = failureConfig.mode;
  if (failureConfig.failNextOnly) {
    failureConfig = {
      ...failureConfig,
      enabled: false,
      mode: "none"
    };
  }

  return errorForMode(mode);
}

function errorForMode(mode: Exclude<LinkedInFailureMode, "none">): ErrorContract {
  if (mode === "rate_limit") {
    return {
      code: "LINKEDIN_RATE_LIMIT",
      failureMode: "retryable",
      message: "LinkedIn rate limit reached.",
      retryAfterMs: 120000,
      raw: { mock: true }
    };
  }

  if (mode === "timeout") {
    return {
      code: "LINKEDIN_TIMEOUT",
      failureMode: "retryable",
      message: "LinkedIn mock publish timed out.",
      retryAfterMs: 30000,
      raw: { mock: true }
    };
  }

  if (mode === "auth_required") {
    return {
      code: "LINKEDIN_AUTH_REQUIRED",
      failureMode: "auth_required",
      message: "LinkedIn authorization is required.",
      raw: { mock: true }
    };
  }

  return {
    code: "LINKEDIN_TERMINAL_FAILURE",
    failureMode: "terminal",
    message: "LinkedIn mock publish failed terminally.",
    raw: { mock: true }
  };
}

function statusCodeForFailure(failureMode: ErrorContract["failureMode"]) {
  if (failureMode === "retryable") {
    return 429;
  }

  if (failureMode === "auth_required") {
    return 401;
  }

  if (failureMode === "validation_failed") {
    return 400;
  }

  return 500;
}
