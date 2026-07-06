import Fastify from "fastify";
import {
  DEFAULT_PORTS,
  GoogleUpsertMilestoneRequestSchema,
  SERVICE_NAMES,
  createHealthResponse
} from "@cortex/shared";
import { GoogleSheetsMilestoneService, GoogleToolError } from "./google-client";

const server = Fastify({ logger: true });
const googleService = new GoogleSheetsMilestoneService();

server.get("/health", async () => createHealthResponse(SERVICE_NAMES.googleMcp));

server.post("/tools/upsert-milestone", async (request, reply) => {
  const parsed = GoogleUpsertMilestoneRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    return reply.status(400).send({
      code: "GOOGLE_INVALID_UPSERT_REQUEST",
      failureMode: "validation_failed",
      message: "Google Sheets milestone upsert request is invalid.",
      raw: parsed.error.flatten()
    });
  }

  try {
    return await googleService.upsertMilestone(parsed.data, googleCredentialFromHeaders(request.headers));
  } catch (error) {
    if (error instanceof GoogleToolError) {
      return reply.status(error.statusCode).send(error.errorContract);
    }

    throw error;
  }
});

server.get("/mock/rows", async (_request, reply) => {
  if (!mcpMockEndpointsEnabled()) {
    return reply.status(404).send(mockEndpointDisabledResponse());
  }

  return {
    rows: googleService.listMockRows()
  };
});

server.post("/mock/reset", async (_request, reply) => {
  if (!mcpMockEndpointsEnabled()) {
    return reply.status(404).send(mockEndpointDisabledResponse());
  }

  googleService.resetMockRows();

  return {
    reset: true
  };
});

async function start() {
  const port = Number(process.env.MCP_GOOGLE_PORT ?? process.env.PORT ?? DEFAULT_PORTS.googleMcp);
  await server.listen({ host: "0.0.0.0", port });
}

void start();

function googleCredentialFromHeaders(headers: Record<string, string | string[] | undefined>) {
  const authorization = firstHeader(headers.authorization);
  const bearerToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  return {
    accessToken: bearerToken ?? firstHeader(headers["x-cortex-google-token"]),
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
