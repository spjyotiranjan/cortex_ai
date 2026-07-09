import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ExecutionPlanSchema, type ExecutionPlan, type JsonValue } from "@cortex/shared";

let cachedPlan: ExecutionPlan | undefined;

export function loadFlagshipFallbackPlan(context: Record<string, JsonValue> = {}): ExecutionPlan {
  if (!cachedPlan) {
    const fixturePath = resolve(__dirname, "../../../packages/shared/fixtures/valid-flagship-plan.json");
    cachedPlan = ExecutionPlanSchema.parse(JSON.parse(readFileSync(fixturePath, "utf8")));
  }

  return applyFlagshipContext(cachedPlan, context);
}

function applyFlagshipContext(plan: ExecutionPlan, context: Record<string, JsonValue>): ExecutionPlan {
  return {
    ...plan,
    steps: plan.steps.map((step) => {
      if (step.id === "fetch_github_context") {
        return {
          ...step,
          input: withStringContext(step.input, context, ["repoOwner", "repoName", "branch", "since"])
        };
      }

      if (step.id === "upsert_google_sheet_row") {
        return {
          ...step,
          input: withStringContext(step.input, context, [
            "spreadsheetId",
            "spreadsheetTitle",
            "worksheetName",
            "projectName",
            "milestone"
          ])
        };
      }

      return {
        ...step,
        input: { ...step.input }
      };
    })
  };
}

function withStringContext(
  input: Record<string, JsonValue>,
  context: Record<string, JsonValue>,
  keys: string[]
): Record<string, JsonValue> {
  const next = { ...input };
  for (const key of keys) {
    const value = context[key];
    if (typeof value === "string" && value.length > 0) {
      next[key] = value;
    }
  }

  return next;
}
