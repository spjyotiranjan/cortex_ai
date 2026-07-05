import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ErrorContractSchema,
  ExecutionPlanSchema,
  FailureSimulationRequestSchema,
  GitHubRecentCommitsRequestSchema,
  GoogleUpsertMilestoneRequestSchema,
  LinkedInDraftPostRequestSchema,
  LinkedInPublishPostRequestSchema,
  PlatformArtifactSchema,
  StepResultSchema
} from "../src";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(resolve(__dirname, "..", "fixtures", name), "utf8"));

describe("contract schemas", () => {
  it("accepts the flagship execution plan fixture", () => {
    const result = ExecutionPlanSchema.safeParse(fixture("valid-flagship-plan.json"));

    expect(result.success).toBe(true);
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
});
