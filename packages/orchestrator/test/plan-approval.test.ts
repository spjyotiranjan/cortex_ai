import { describe, expect, it, vi } from "vitest";
import { McpWorkflowExecutor } from "../src/mcp-workflow-executor";
import type { SagaRepository, SagaRunRecord } from "../src/saga-repository";

describe("plan approval execution gate", () => {
  it("blocks chat-generated runs until the full plan is approved", async () => {
    const transitionRun = vi.fn();
    const executor = new McpWorkflowExecutor({ transitionRun } as unknown as SagaRepository);

    await expect(executor.ensureRunIsRunning(buildRun("generated"))).rejects.toThrow(
      "waiting for full-plan approval"
    );
    expect(transitionRun).not.toHaveBeenCalled();
  });

  it("allows approved chat-generated runs to enter execution", async () => {
    const transitionRun = vi.fn();
    const executor = new McpWorkflowExecutor({ transitionRun } as unknown as SagaRepository);

    await executor.ensureRunIsRunning(buildRun("approved"));

    expect(transitionRun).toHaveBeenCalledWith("run_plan_gate_test", "RUNNING", {
      mode: "mcp_workflow_execution"
    });
  });
});

function buildRun(planReviewStatus: "generated" | "approved"): SagaRunRecord {
  return {
    id: "run_plan_gate_test",
    userId: "user_plan_gate_test",
    command: "Plan a workflow.",
    context: {
      planReview: {
        required: true,
        planId: "plan_gate_test",
        status: planReviewStatus
      }
    },
    status: "READY",
    plan: {
      version: "1.0",
      summary: "Read connected GitHub context.",
      steps: [
        {
          id: "fetch_github_context",
          platform: "github",
          action: "get_recent_commits",
          dependsOn: [],
          input: {
            repoOwner: "example",
            repoName: "cortex-ai",
            branch: "main"
          },
          retryPolicy: {
            maxAttempts: 3,
            backoff: "exponential",
            baseDelayMs: 30000
          },
          idempotencyKey: "run:run_plan_gate_test:step:fetch_github_context:action:get_recent_commits"
        }
      ]
    },
    lastError: null,
    steps: [],
    createdAt: "2026-07-07T00:00:00.000Z",
    updatedAt: "2026-07-07T00:00:00.000Z",
    completedAt: null
  };
}
