import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ExecutionPlanSchema, type ExecutionPlan } from "@cortex/shared";

let cachedPlan: ExecutionPlan | undefined;

export function loadFlagshipFallbackPlan(): ExecutionPlan {
  if (!cachedPlan) {
    const fixturePath = resolve(__dirname, "../../../packages/shared/fixtures/valid-flagship-plan.json");
    cachedPlan = ExecutionPlanSchema.parse(JSON.parse(readFileSync(fixturePath, "utf8")));
  }

  return cachedPlan;
}
