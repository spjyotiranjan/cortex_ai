import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ErrorContractSchema,
  ExecutionPlanSchema,
  FailureSimulationRequestSchema,
  GitHubRecentCommitsRequestSchema,
  GoogleUpsertMilestoneRequestSchema,
  PlannerChatRequestSchema,
  PlannerChatResponseSchema,
  LinkedInDraftPostRequestSchema,
  LinkedInPublishPostRequestSchema,
  PlatformArtifactSchema,
  StepResultSchema,
  validateCurrentPlatformExecutionPlan
} from "../src";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(resolve(__dirname, "..", "fixtures", name), "utf8"));

describe("contract schemas", () => {
  it("accepts the flagship execution plan fixture", () => {
    const result = ExecutionPlanSchema.safeParse(fixture("valid-flagship-plan.json"));

    expect(result.success).toBe(true);
  });

  it("validates supported current-platform execution plan subsets", () => {
    const plan = ExecutionPlanSchema.parse(fixture("valid-flagship-plan.json"));
    expect(validateCurrentPlatformExecutionPlan(plan)).toEqual({
      valid: true,
      errors: []
    });
  });

  it("rejects unsupported current-platform actions before execution", () => {
    const plan = ExecutionPlanSchema.parse(fixture("valid-flagship-plan.json"));
    const result = validateCurrentPlatformExecutionPlan({
      ...plan,
      steps: [
        {
          ...plan.steps[0],
          action: "delete_repository"
        }
      ]
    });

    expect(result.valid).toBe(false);
    expect(result.errors.join(" ")).toContain("supported current-platform step subset");
  });

  it("rejects a plan with a missing dependency", () => {
    const result = ExecutionPlanSchema.safeParse(fixture("invalid-missing-dependency-plan.json"));

    expect(result.success).toBe(false);
  });

  it("accepts documented worker and integration fixtures", () => {
    expect(ErrorContractSchema.safeParse(fixture("linkedin-retryable-failure.json")).success).toBe(true);
    expect(StepResultSchema.safeParse(fixture("google-upsert-output.json")).success).toBe(true);
    expect(PlatformArtifactSchema.safeParse(fixture("github-commit-artifact.json")).success).toBe(true);
  });

  it("accepts Phase 4 mock MCP request contracts", () => {
    expect(
      GitHubRecentCommitsRequestSchema.safeParse({
        repoOwner: "example",
        repoName: "cortex-ai"
      }).success
    ).toBe(true);

    expect(
      LinkedInDraftPostRequestSchema.safeParse({
        runId: "run_123",
        summary: "Implemented a durable Saga state layer.",
        repoUrl: "https://github.com/example/cortex-ai"
      }).success
    ).toBe(true);

    expect(
      GoogleUpsertMilestoneRequestSchema.safeParse({
        workflowId: "run_123",
        projectName: "CORTEX AI",
        milestone: "Authentication module complete",
        githubSummary: "Core authentication module was completed."
      }).success
    ).toBe(true);

    expect(
      GoogleUpsertMilestoneRequestSchema.safeParse({
        workflowId: "run_456",
        spreadsheetTitle: "CORTEX Milestones",
        worksheetName: "July",
        projectName: "CORTEX AI",
        milestone: "Planner upgrade complete",
        githubSummary: "Planner now resolves structured execution plans.",
        requestMetadata: {
          command: "Log this planner milestone",
          planStepInput: {
            spreadsheetTitle: "CORTEX Milestones"
          }
        },
        planValues: {
          release: "Phase 13 approval",
          owner: "platform"
        }
      }).success
    ).toBe(true);
  });

  it("requires LinkedIn publish calls to include a draft id or post text", () => {
    expect(
      LinkedInPublishPostRequestSchema.safeParse({
        runId: "run_123",
        idempotencyKey: "run:run_123:step:publish_linkedin_post:action:publish_post"
      }).success
    ).toBe(false);

    const validPublish = LinkedInPublishPostRequestSchema.safeParse({
      runId: "run_123",
      idempotencyKey: "run:run_123:step:publish_linkedin_post:action:publish_post",
      draftId: "draft_run_123"
    });
    expect(validPublish.success).toBe(true);
    expect(validPublish.data?.approved).toBe(false);
  });

  it("accepts Phase 6 LinkedIn failure simulation requests", () => {
    expect(
      FailureSimulationRequestSchema.safeParse({
        platform: "linkedin",
        mode: "rate_limit",
        enabled: true,
        failNextOnly: true
      }).success
    ).toBe(true);

    expect(
      FailureSimulationRequestSchema.safeParse({
        platform: "github",
        mode: "rate_limit",
        enabled: true
      }).success
    ).toBe(false);
  });

  it("accepts Phase 12 planner chat request and response contracts", () => {
    const request = PlannerChatRequestSchema.safeParse({
      userId: "user_chat_contract",
      message: "Summarize my last GitHub milestone.",
      knowledge: [
        {
          type: "artifact",
          id: "artifact_1",
          platform: "github",
          title: "Recent commits",
          freshness: "2026-07-05T00:00:00.000Z",
          text: "Recent GitHub commits are available.",
          payload: {
            runId: "run_1"
          }
        }
      ],
      toolCatalog: [
        {
          platform: "github",
          action: "get_recent_commits",
          description: "Read recent commits from a connected GitHub repository.",
          sideEffect: false,
          requiredInputs: ["repoOwner", "repoName"]
        }
      ]
    });
    expect(request.success).toBe(true);

    const answer = PlannerChatResponseSchema.safeParse({
      intent: "answer",
      confidence: 0.8,
      answer: {
        text: "Your latest stored GitHub milestone is available.",
        sources: [
          {
            type: "artifact",
            id: "artifact_1",
            platform: "github",
            title: "Recent commits"
          }
        ]
      },
      audit: {
        provider: "deterministic",
        model: null,
        status: "fallback"
      }
    });
    expect(answer.success).toBe(true);

    const invalid = PlannerChatResponseSchema.safeParse({
      intent: "execution_plan",
      confidence: 0.7,
      audit: {
        provider: "deterministic",
        model: null,
        status: "fallback"
      }
    });
    expect(invalid.success).toBe(false);
  });
});
