import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { QueryResultRow } from "pg";
import type { UserCommand } from "@cortex/shared";
import { createDatabase, type Database } from "../src/database";
import { loadFlagshipFallbackPlan } from "../src/fallback-plan";
import { MockMcpWorkflowExecutor, type MockMcpServiceUrls } from "../src/mock-mcp-workflow-executor";
import { SagaRepository } from "../src/saga-repository";

interface SchemaCheckRow extends QueryResultRow {
  saga_runs: string | null;
  saga_steps: string | null;
  idempotency_keys: string | null;
  platform_artifacts: string | null;
  outbox_events: string | null;
  audit_logs: string | null;
}

interface CountRow extends QueryResultRow {
  count: number | string;
}

interface ArtifactTypeRow extends QueryResultRow {
  artifact_type: string;
  count: number | string;
}

type LinkedInFailureMode = "none" | "rate_limit" | "auth_required";

interface MockMcpState {
  githubCalls: number;
  linkedinDraftCalls: number;
  linkedinPublishCalls: number;
  googleCalls: number;
  linkedinFailureMode: LinkedInFailureMode;
  failNextOnly: boolean;
  googleRows: Map<string, { rowNumber: number }>;
}

interface MockMcpServers {
  urls: MockMcpServiceUrls;
  state: MockMcpState;
  close(): Promise<void>;
}

const describeDb = process.env.CORTEX_DB_TESTS === "1" ? describe : describe.skip;

const command: UserCommand = {
  userId: "user_mock_mcp_test",
  command:
    "I just finished the core authentication module for CORTEX AI on GitHub. Summarize my progress, post a professional update to LinkedIn, and log the milestone in my tracking sheet.",
  context: {
    repoOwner: "example",
    repoName: "cortex-ai",
    branch: "main",
    spreadsheetId: "sheet_mock_mcp_test"
  }
};

describeDb("MockMcpWorkflowExecutor Postgres integration", () => {
  let database: Database;
  let repository: SagaRepository;
  let servers: MockMcpServers;
  let previousRequireConnectionEnv: Record<string, string | undefined>;
  const runIds: string[] = [];

  beforeAll(async () => {
    database = createDatabase();
    repository = new SagaRepository(database);
    await requirePhase3Schema(database);
  });

  beforeEach(async () => {
    previousRequireConnectionEnv = {
      GITHUB_REQUIRE_USER_CONNECTION: process.env.GITHUB_REQUIRE_USER_CONNECTION,
      GOOGLE_REQUIRE_USER_CONNECTION: process.env.GOOGLE_REQUIRE_USER_CONNECTION,
      LINKEDIN_REQUIRE_USER_CONNECTION: process.env.LINKEDIN_REQUIRE_USER_CONNECTION
    };
    process.env.GITHUB_REQUIRE_USER_CONNECTION = "false";
    process.env.GOOGLE_REQUIRE_USER_CONNECTION = "false";
    process.env.LINKEDIN_REQUIRE_USER_CONNECTION = "false";
    servers = await startMockMcpServers();
  });

  afterEach(async () => {
    await servers.close();
    restoreEnv(previousRequireConnectionEnv);

    for (const runId of runIds.splice(0)) {
      await database.query("DELETE FROM saga_runs WHERE id = $1", [runId]);
    }
  });

  afterAll(async () => {
    await database.close();
  });

  it("runs the flagship workflow through mock MCP services and persists platform artifacts", async () => {
    const runId = await createReadyRun();
    const executor = new MockMcpWorkflowExecutor(repository, servers.urls);

    const completed = await executor.execute(runId);

    expect(completed.status).toBe("COMPLETED");
    expect(completed.steps.every((step) => step.status === "COMPLETED")).toBe(true);
    expect(servers.state.githubCalls).toBe(1);
    expect(servers.state.linkedinDraftCalls).toBe(1);
    expect(servers.state.linkedinPublishCalls).toBe(1);
    expect(servers.state.googleCalls).toBe(1);

    const artifactCounts = await database.query<ArtifactTypeRow>(
      `
        SELECT artifact_type, count(*)::int AS count
        FROM platform_artifacts
        WHERE run_id = $1
        GROUP BY artifact_type
      `,
      [runId]
    );

    expect(toCountMap(artifactCounts.rows)).toEqual({
      recent_commits: 1,
      milestone_summary: 1,
      linkedin_draft: 1,
      linkedin_post: 1,
      sheet_row: 1
    });

    const completedKeys = await database.query<CountRow>(
      "SELECT count(*)::int AS count FROM idempotency_keys WHERE run_id = $1 AND status = 'completed'",
      [runId]
    );

    expect(Number(completedKeys.rows[0].count)).toBe(4);
  });

  it("keeps completed GitHub and Google work durable while retrying a LinkedIn rate limit", async () => {
    const runId = await createReadyRun();
    const executor = new MockMcpWorkflowExecutor(repository, servers.urls);
    servers.state.linkedinFailureMode = "rate_limit";
    servers.state.failNextOnly = true;

    const retrying = await executor.execute(runId);
    const retryingLinkedInStep = retrying.steps.find((step) => step.id === "publish_linkedin_post");
    const retryingGoogleStep = retrying.steps.find((step) => step.id === "upsert_google_sheet_row");

    expect(retrying.status).toBe("PARTIALLY_COMPLETE_RETRYING");
    expect(retryingLinkedInStep?.status).toBe("RETRY_SCHEDULED");
    expect(retryingLinkedInStep?.attempts).toBe(1);
    expect(retryingGoogleStep?.status).toBe("COMPLETED");

    const completed = await executor.execute(runId);
    const completedLinkedInStep = completed.steps.find((step) => step.id === "publish_linkedin_post");

    expect(completed.status).toBe("COMPLETED");
    expect(completedLinkedInStep?.status).toBe("COMPLETED");
    expect(completedLinkedInStep?.attempts).toBe(2);
    expect(servers.state.googleCalls).toBe(1);

    const googleArtifactCount = await database.query<CountRow>(
      "SELECT count(*)::int AS count FROM platform_artifacts WHERE run_id = $1 AND artifact_type = 'sheet_row'",
      [runId]
    );

    expect(Number(googleArtifactCount.rows[0].count)).toBe(1);
  });

  it("maps LinkedIn auth failures to waiting-for-user run state while still logging Google", async () => {
    const runId = await createReadyRun();
    const executor = new MockMcpWorkflowExecutor(repository, servers.urls);
    servers.state.linkedinFailureMode = "auth_required";

    const waiting = await executor.execute(runId);
    const linkedinStep = waiting.steps.find((step) => step.id === "publish_linkedin_post");
    const googleStep = waiting.steps.find((step) => step.id === "upsert_google_sheet_row");

    expect(waiting.status).toBe("WAITING_FOR_USER");
    expect(linkedinStep?.status).toBe("WAITING_FOR_AUTH");
    expect(googleStep?.status).toBe("COMPLETED");
  });

  async function createReadyRun() {
    const runId = `run_mock_mcp_${randomUUID()}`;
    runIds.push(runId);
    await repository.createRun(command, { id: runId });
    await repository.storePlan(runId, loadFlagshipFallbackPlan());

    return runId;
  }
});

function restoreEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[key];
      continue;
    }

    process.env[key] = value;
  }
}

async function requirePhase3Schema(database: Database) {
  const result = await database.query<SchemaCheckRow>(`
    SELECT
      to_regclass('saga_runs') AS saga_runs,
      to_regclass('saga_steps') AS saga_steps,
      to_regclass('idempotency_keys') AS idempotency_keys,
      to_regclass('platform_artifacts') AS platform_artifacts,
      to_regclass('outbox_events') AS outbox_events,
      to_regclass('audit_logs') AS audit_logs
  `);

  const missingTables = Object.entries(result.rows[0])
    .filter(([, tableName]) => tableName === null)
    .map(([tableName]) => tableName);

  if (missingTables.length > 0) {
    throw new Error(`Phase 3 database schema is missing: ${missingTables.join(", ")}. Run npm run db:migrate first.`);
  }
}

async function startMockMcpServers(): Promise<MockMcpServers> {
  const state: MockMcpState = {
    githubCalls: 0,
    linkedinDraftCalls: 0,
    linkedinPublishCalls: 0,
    googleCalls: 0,
    linkedinFailureMode: "none",
    failNextOnly: false,
    googleRows: new Map()
  };

  const github = await startJsonServer(async (_url, body) => {
    state.githubCalls += 1;
    const repoOwner = String(body.repoOwner);
    const repoName = String(body.repoName);
    const branch = String(body.branch ?? "main");
    const repoUrl = `https://github.com/${repoOwner}/${repoName}`;

    return {
      status: 200,
      body: {
        repoUrl,
        branch,
        cacheKey: `github:${repoOwner}/${repoName}:${branch}:latest:${String(body.runId)}`,
        commits: [
          {
            sha: "1234567890abcdef",
            message: "Complete core authentication module",
            authorName: "CORTEX AI Mock",
            authoredAt: "2026-07-02T10:00:00.000Z",
            url: `${repoUrl}/commit/1234567890abcdef`
          }
        ],
        summaryHints: ["Core authentication module completed."]
      }
    };
  });

  const linkedin = await startJsonServer(async (url, body) => {
    if (url === "/tools/draft-post") {
      state.linkedinDraftCalls += 1;
      return {
        status: 200,
        body: {
          draftId: `draft_${String(body.runId)}`,
          runId: String(body.runId),
          postText: `${String(body.summary)}\n\nRepository: ${String(body.repoUrl)}`,
          visibility: body.visibility ?? "PUBLIC",
          status: "draft",
          createdAt: "2026-07-02T10:15:00.000Z"
        }
      };
    }

    state.linkedinPublishCalls += 1;
    if (state.linkedinFailureMode !== "none") {
      const failure = linkedinFailure(state.linkedinFailureMode);
      if (state.failNextOnly) {
        state.linkedinFailureMode = "none";
        state.failNextOnly = false;
      }

      return failure;
    }

    const postId = `post_${String(body.idempotencyKey).replace(/[^a-zA-Z0-9]/g, "_")}`;
    return {
      status: 200,
      body: {
        postId,
        runId: String(body.runId),
        idempotencyKey: String(body.idempotencyKey),
        postText: "Published from draft.",
        visibility: body.visibility ?? "PUBLIC",
        status: "published",
        url: `https://www.linkedin.com/feed/update/${postId}`,
        createdAt: "2026-07-02T10:20:00.000Z",
        replayed: false
      }
    };
  });

  const google = await startJsonServer(async (_url, body) => {
    state.googleCalls += 1;
    const workflowId = String(body.workflowId);
    const existing = state.googleRows.get(workflowId);
    const rowNumber = existing?.rowNumber ?? state.googleRows.size + 2;
    state.googleRows.set(workflowId, { rowNumber });

    return {
      status: 200,
      body: {
        workflowId,
        action: existing ? "updated" : "inserted",
        rowNumber,
        range: `Milestones!A${rowNumber}:I${rowNumber}`,
        row: {
          workflowId,
          date: "2026-07-02",
          projectName: String(body.projectName),
          milestone: String(body.milestone),
          repoUrl: String(body.repoUrl),
          githubSummary: String(body.githubSummary),
          linkedinStatus: String(body.linkedinStatus),
          createdBy: String(body.createdBy),
          updatedAt: "2026-07-02T10:25:00.000Z"
        }
      }
    };
  });

  return {
    urls: {
      github: github.url,
      linkedin: linkedin.url,
      google: google.url
    },
    state,
    close: async () => {
      await Promise.all([github.close(), linkedin.close(), google.close()]);
    }
  };
}

async function startJsonServer(
  handler: (url: string, body: Record<string, unknown>) => Promise<{ status: number; body: unknown }>
) {
  const server = createServer(async (request, response) => {
    try {
      const body = await readBody(request);
      const result = await handler(request.url ?? "/", body);
      sendJson(response, result.status, result.body);
    } catch (error) {
      sendJson(response, 500, {
        code: "MOCK_SERVER_ERROR",
        failureMode: "terminal",
        message: error instanceof Error ? error.message : String(error),
        raw: {}
      });
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => closeServer(server)
  };
}

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const rawBody = Buffer.concat(chunks).toString("utf8");
  return rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(body));
}

function closeServer(server: Server) {
  return new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve();
    });
  });
}

function linkedinFailure(mode: Exclude<LinkedInFailureMode, "none">) {
  if (mode === "rate_limit") {
    return {
      status: 429,
      body: {
        code: "LINKEDIN_RATE_LIMIT",
        failureMode: "retryable",
        message: "LinkedIn rate limit reached.",
        retryAfterMs: 120000,
        raw: { mock: true }
      }
    };
  }

  return {
    status: 401,
    body: {
      code: "LINKEDIN_AUTH_REQUIRED",
      failureMode: "auth_required",
      message: "LinkedIn authorization is required.",
      raw: { mock: true }
    }
  };
}

function toCountMap(rows: ArtifactTypeRow[]) {
  return Object.fromEntries(rows.map((row) => [row.artifact_type, Number(row.count)]));
}
