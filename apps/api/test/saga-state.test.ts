import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ExecutionPlanSchema } from "@cortex/shared";
import { describe, expect, it } from "vitest";
import {
  assertRunTransition,
  assertStepTransition,
  buildStepIdempotencyKey,
  preparePlanForRun
} from "../src/saga-state";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(resolve(__dirname, "../../../packages/shared/fixtures", name), "utf8"));

describe("Saga state helpers", () => {
  it("allows expected Phase 3 run and step transitions", () => {
    expect(() => assertRunTransition("PLANNING", "READY")).not.toThrow();
    expect(() => assertRunTransition("READY", "RUNNING")).not.toThrow();
    expect(() => assertStepTransition("PENDING", "QUEUED")).not.toThrow();
    expect(() => assertStepTransition("QUEUED", "RUNNING")).not.toThrow();
    expect(() => assertStepTransition("RUNNING", "COMPLETED")).not.toThrow();
  });

  it("keeps terminal steps from being re-run without reconciliation", () => {
    expect(() => assertStepTransition("COMPLETED", "QUEUED")).toThrow(
      "Invalid Saga step transition: COMPLETED -> QUEUED"
    );
  });

  it("normalizes planner idempotency keys and Google workflow IDs for the actual run", () => {
    const plan = ExecutionPlanSchema.parse(fixture("valid-flagship-plan.json"));
    const runPlan = preparePlanForRun(plan, "run_actual");

    for (const step of runPlan.steps) {
      expect(step.idempotencyKey).toBe(buildStepIdempotencyKey("run_actual", step));
    }

    const googleStep = runPlan.steps.find((step) => step.id === "upsert_google_sheet_row");
    expect(googleStep?.input.workflowId).toBe("run_actual");
  });
});
