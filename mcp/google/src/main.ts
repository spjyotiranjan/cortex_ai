import Fastify from "fastify";
import {
  DEFAULT_PORTS,
  GoogleUpsertMilestoneRequestSchema,
  SERVICE_NAMES,
  createHealthResponse,
  type GoogleMilestoneRow,
  type GoogleUpsertMilestoneResponse
} from "@cortex/shared";

const server = Fastify({ logger: true });
const rows = new Map<string, { rowNumber: number; row: GoogleMilestoneRow }>();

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

  const existing = rows.get(parsed.data.workflowId);
  const action = existing ? "updated" : "inserted";
  const rowNumber = existing?.rowNumber ?? rows.size + 2;
  const row: GoogleMilestoneRow = {
    workflowId: parsed.data.workflowId,
    date: parsed.data.date ?? new Date().toISOString().slice(0, 10),
    projectName: parsed.data.projectName,
    milestone: parsed.data.milestone,
    repoUrl: parsed.data.repoUrl ?? null,
    githubSummary: parsed.data.githubSummary,
    linkedinStatus: parsed.data.linkedinStatus,
    createdBy: parsed.data.createdBy,
    updatedAt: new Date().toISOString()
  };

  rows.set(parsed.data.workflowId, { rowNumber, row });

  const response: GoogleUpsertMilestoneResponse = {
    workflowId: parsed.data.workflowId,
    action,
    rowNumber,
    range: `Milestones!A${rowNumber}:I${rowNumber}`,
    row
  };

  return response;
});

server.get("/mock/rows", async () => ({
  rows: Array.from(rows.values()).map((entry) => ({
    rowNumber: entry.rowNumber,
    ...entry.row
  }))
}));

server.post("/mock/reset", async () => {
  rows.clear();

  return {
    reset: true
  };
});

async function start() {
  const port = Number(process.env.MCP_GOOGLE_PORT ?? process.env.PORT ?? DEFAULT_PORTS.googleMcp);
  await server.listen({ host: "0.0.0.0", port });
}

void start();
