import { afterEach, describe, expect, it, vi } from "vitest";
import { McpWorkflowExecutor } from "../src/mcp-workflow-executor";
import type { SagaRepository, SagaRunRecord, SagaStepRecord } from "../src/saga-repository";
import type { SagaRunStatus, SagaStepStatus } from "@cortex/shared";

describe("plan subset execution", () => {
  const originalGoogleRequireUserConnection = process.env.GOOGLE_REQUIRE_USER_CONNECTION;

  afterEach(() => {
    if (originalGoogleRequireUserConnection === undefined) {
      delete process.env.GOOGLE_REQUIRE_USER_CONNECTION;
    } else {
      process.env.GOOGLE_REQUIRE_USER_CONNECTION = originalGoogleRequireUserConnection;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("executes Google logging without touching LinkedIn when the stored plan has no LinkedIn step", async () => {
    process.env.GOOGLE_REQUIRE_USER_CONNECTION = "false";
    const run = buildRun([
      buildStep({
        id: "fetch_github_context",
        platform: "github",
        action: "get_recent_commits",
        status: "COMPLETED",
        input: {
          repoOwner: "example",
          repoName: "cortex-ai",
          branch: "main"
        },
        output: githubOutput()
      }),
      buildStep({
        id: "generate_summary",
        platform: "system",
        action: "generate_milestone_summary",
        status: "COMPLETED",
        dependsOn: ["fetch_github_context"],
        input: {
          sourceStepId: "fetch_github_context",
          projectName: "CORTEX AI",
          milestone: "Planner subset execution"
        },
        output: summaryOutput()
      }),
      buildStep({
        id: "upsert_google_sheet_row",
        platform: "google",
        action: "upsert_milestone",
        status: "QUEUED",
        dependsOn: ["generate_summary"],
        input: {
          sourceStepId: "generate_summary",
          spreadsheetId: "sheet_123",
          worksheetName: "Milestones",
          projectName: "CORTEX AI",
          milestone: "Planner subset execution",
          customPlanField: "preserve me",
          planValues: {
            "Approved plan note": "Write this visible cell"
          },
          columns: ["Commit count"],
          values: ["github.commitCount"]
        }
      })
    ]);
    const repository = fakeRepository(run);
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://google.test/tools/upsert-milestone");
      const payload = JSON.parse(String(init?.body));
      expect(payload.linkedinStatus).toBe("not_requested");
      expect(payload.customPlanField).toBe("preserve me");
      expect(payload.planValues).toMatchObject({
        "Approved plan note": "Write this visible cell",
        "Commit count": 1,
        customPlanField: "preserve me"
      });
      expect(payload.requestMetadata).toMatchObject({
        command: "Log my GitHub progress in Google Sheets.",
        planStepInput: {
          customPlanField: "preserve me",
          milestone: "Planner subset execution"
        }
      });

      return new Response(JSON.stringify(googleOutput(payload.workflowId)), {
        status: 200,
        headers: {
          "content-type": "application/json"
        }
      });
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);

    const executor = new McpWorkflowExecutor(
      repository,
      {
        github: "https://github.test",
        linkedin: "https://linkedin.test",
        google: "https://google.test"
      }
    );

    const updatedRun = await executor.executeStep(run.id, "upsert_google_sheet_row");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(updatedRun.steps.find((step) => step.id === "upsert_google_sheet_row")?.status).toBe("COMPLETED");
    expect(repository.recordPlatformArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: "google",
        artifactType: "sheet_row"
      })
    );
    expect(updatedRun.steps.some((step) => step.id === "publish_linkedin_post")).toBe(false);
  });
});

function fakeRepository(run: SagaRunRecord) {
  return {
    getRun: vi.fn(async () => run),
    transitionRun: vi.fn(async (_runId: string, status: SagaRunStatus) => {
      run.status = status;
      return run;
    }),
    transitionStep: vi.fn(
      async (
        _runId: string,
        stepId: string,
        status: SagaStepStatus,
        options: { output?: Record<string, unknown>; error?: Record<string, unknown>; nextRetryAt?: Date } = {}
      ) => {
        const step = run.steps.find((candidate) => candidate.id === stepId);
        if (!step) {
          throw new Error(`Missing test step ${stepId}`);
        }

        step.status = status;
        if (status === "RUNNING") {
          step.attempts += 1;
        }
        if (options.output) {
          step.output = options.output;
        }
        if (options.error) {
          step.error = options.error;
        }
        if (options.nextRetryAt) {
          step.nextRetryAt = options.nextRetryAt.toISOString();
        }
        return step;
      }
    ),
    recordPlatformArtifact: vi.fn(async () => undefined)
  } as unknown as SagaRepository & { recordPlatformArtifact: ReturnType<typeof vi.fn> };
}

function buildRun(steps: SagaStepRecord[], status: SagaRunStatus = "RUNNING"): SagaRunRecord {
  return {
    id: "run_subset_test",
    userId: "user_subset_test",
    command: "Log my GitHub progress in Google Sheets.",
    context: {},
    status,
    plan: {
      version: "1.0",
      summary: "Log GitHub progress in Google Sheets.",
      steps: steps.map((step) => ({
        id: step.id,
        platform: step.platform,
        action: step.action,
        dependsOn: step.dependsOn,
        input: step.input,
        retryPolicy: step.retryPolicy,
        idempotencyKey: step.idempotencyKey
      }))
    },
    lastError: null,
    steps,
    createdAt: "2026-07-07T00:00:00.000Z",
    updatedAt: "2026-07-07T00:00:00.000Z",
    completedAt: null
  };
}

function buildStep(options: {
  id: string;
  platform: SagaStepRecord["platform"];
  action: string;
  status?: SagaStepStatus;
  attempts?: number;
  dependsOn?: string[];
  input?: Record<string, unknown>;
  output?: Record<string, unknown> | null;
}): SagaStepRecord {
  return {
    id: options.id,
    runId: "run_subset_test",
    platform: options.platform,
    action: options.action,
    status: options.status ?? "PENDING",
    attempts: options.attempts ?? 0,
    dependsOn: options.dependsOn ?? [],
    idempotencyKey: `run:run_subset_test:step:${options.id}:action:${options.action}`,
    input: options.input ?? {},
    output: options.output ?? null,
    error: null,
    retryPolicy: {
      maxAttempts: 5,
      backoff: "exponential",
      baseDelayMs: 30000
    },
    nextRetryAt: null,
    createdAt: "2026-07-07T00:00:00.000Z",
    updatedAt: "2026-07-07T00:00:00.000Z"
  } as SagaStepRecord;
}

function githubOutput() {
  return {
    repoUrl: "https://github.com/example/cortex-ai",
    branch: "main",
    cacheKey: "github:example/cortex-ai:main:run_subset_test",
    commits: [
      {
        sha: "1234567",
        message: "Fix subset execution",
        authorName: "Ada Lovelace",
        authorLogin: "ada",
        authoredAt: "2026-07-07T00:00:00.000Z",
        url: "https://github.com/example/cortex-ai/commit/1234567"
      }
    ],
    summaryHints: ["example/cortex-ai has 1 recent commit on main."],
    source: "github"
  };
}

function summaryOutput() {
  return {
    summary: "GitHub progress is ready to log.",
    repoUrl: "https://github.com/example/cortex-ai",
    commitCount: 1
  };
}

function googleOutput(workflowId: string) {
  return {
    workflowId,
    action: "updated",
    rowNumber: 2,
    range: "'Milestones'!A2:J2",
    spreadsheetId: "sheet_123",
    url: "https://docs.google.com/spreadsheets/d/sheet_123/edit",
    source: "google",
    row: {
      workflowId,
      date: "2026-07-07",
      projectName: "CORTEX AI",
      milestone: "Planner subset execution",
      repoUrl: "https://github.com/example/cortex-ai",
      githubSummary: "GitHub progress is ready to log.",
      linkedinStatus: "not_requested",
      createdBy: "user_subset_test",
      requestMetadata: {},
      updatedAt: "2026-07-07T00:00:00.000Z"
    }
  };
}
