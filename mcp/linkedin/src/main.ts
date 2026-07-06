import Fastify from "fastify";
import {
  DEFAULT_PORTS,
  LinkedInDraftPostRequestSchema,
  LinkedInPublishPostRequestSchema,
  MockFailureConfigSchema,
  SERVICE_NAMES,
  createHealthResponse
} from "@cortex/shared";
import { LinkedInPostService, LinkedInToolError } from "./linkedin-client";

const server = Fastify({ logger: true });
const linkedInService = new LinkedInPostService();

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

  return linkedInService.draftPost(parsed.data);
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

  try {
    return await linkedInService.publishPost(parsed.data, linkedInCredentialFromHeaders(request.headers));
  } catch (error) {
    if (error instanceof LinkedInToolError) {
      return reply.status(error.statusCode).send(error.errorContract);
    }

    throw error;
  }
});

server.get("/mock/failures", async (_request, reply) => {
  if (!mcpMockEndpointsEnabled()) {
    return reply.status(404).send(mockEndpointDisabledResponse());
  }

  return linkedInService.getFailureConfig();
});

server.post("/mock/failures", async (request, reply) => {
  if (!mcpMockEndpointsEnabled()) {
    return reply.status(404).send(mockEndpointDisabledResponse());
  }

  const parsed = MockFailureConfigSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.status(400).send({
      code: "LINKEDIN_INVALID_FAILURE_CONFIG",
      failureMode: "validation_failed",
      message: "LinkedIn failure simulation config is invalid.",
      raw: parsed.error.flatten()
    });
  }

  return linkedInService.setFailureConfig(parsed.data);
});

server.post("/mock/reset", async (_request, reply) => {
  if (!mcpMockEndpointsEnabled()) {
    return reply.status(404).send(mockEndpointDisabledResponse());
  }

  linkedInService.resetMockState();

  return {
    reset: true
  };
});

async function start() {
  const port = Number(process.env.MCP_LINKEDIN_PORT ?? process.env.PORT ?? DEFAULT_PORTS.linkedinMcp);
  await server.listen({ host: "0.0.0.0", port });
}

void start();

function linkedInCredentialFromHeaders(headers: Record<string, string | string[] | undefined>) {
  const authorization = firstHeader(headers.authorization);
  const bearerToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  return {
    accessToken: bearerToken ?? firstHeader(headers["x-cortex-linkedin-token"]),
    authorUrn: firstHeader(headers["x-cortex-linkedin-author-urn"]),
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
