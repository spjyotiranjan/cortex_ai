import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ErrorContractSchema,
  ExecutionPlanSchema,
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
});
