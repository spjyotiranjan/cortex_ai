import Fastify from "fastify";
import { DEFAULT_PORTS, SERVICE_NAMES, createHealthResponse } from "@cortex/shared";

const server = Fastify({ logger: true });

server.get("/health", async () => createHealthResponse(SERVICE_NAMES.linkedinMcp));

async function start() {
  const port = Number(process.env.MCP_LINKEDIN_PORT ?? process.env.PORT ?? DEFAULT_PORTS.linkedinMcp);
  await server.listen({ host: "0.0.0.0", port });
}

void start();
