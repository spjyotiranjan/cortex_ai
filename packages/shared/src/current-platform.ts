import type { ExecutionPlan, ExecutionStep, Platform, ToolCatalogItem } from "./contracts";

export const CURRENT_PLATFORM_TOOL_CATALOG = [
  {
    platform: "github",
    action: "get_recent_commits",
    description: "Read repository metadata and recent commits for a connected GitHub repository.",
    sideEffect: false,
    requiredInputs: ["repoOwner", "repoName", "branch"],
    optionalInputs: ["since"]
  },
  {
    platform: "system",
    action: "generate_milestone_summary",
    description: "Summarize retrieved platform context into professional milestone text.",
    sideEffect: false,
    requiredInputs: ["sourceStepId", "projectName", "milestone"],
    optionalInputs: ["tone"]
  },
  {
    platform: "linkedin",
    action: "publish_post",
    description: "Create and publish a LinkedIn post only after explicit user approval.",
    sideEffect: true,
    requiredInputs: ["sourceStepId", "approved"],
    optionalInputs: ["visibility"]
  },
  {
    platform: "google",
    action: "upsert_milestone",
    description: "Upsert a milestone row into a connected Google Sheet by stable workflow identity.",
    sideEffect: true,
    requiredInputs: ["sourceStepId", "projectName", "milestone"],
    optionalInputs: ["spreadsheetId", "spreadsheetTitle", "worksheetName", "planValues"]
  }
] satisfies ToolCatalogItem[];

export const CURRENT_PLATFORM_CANONICAL_SUBSETS = [
  [["fetch_github_context", "github", "get_recent_commits"]],
  [
    ["fetch_github_context", "github", "get_recent_commits"],
    ["generate_summary", "system", "generate_milestone_summary"]
  ],
  [
    ["fetch_github_context", "github", "get_recent_commits"],
    ["generate_summary", "system", "generate_milestone_summary"],
    ["publish_linkedin_post", "linkedin", "publish_post"]
  ],
  [
    ["fetch_github_context", "github", "get_recent_commits"],
    ["generate_summary", "system", "generate_milestone_summary"],
    ["upsert_google_sheet_row", "google", "upsert_milestone"]
  ],
  [
    ["fetch_github_context", "github", "get_recent_commits"],
    ["generate_summary", "system", "generate_milestone_summary"],
    ["publish_linkedin_post", "linkedin", "publish_post"],
    ["upsert_google_sheet_row", "google", "upsert_milestone"]
  ]
] as const;

export interface CurrentPlatformPlanValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateCurrentPlatformExecutionPlan(plan: ExecutionPlan): CurrentPlatformPlanValidationResult {
  const errors: string[] = [];
  const actual = plan.steps.map((step) => [step.id, step.platform, step.action] as const);
  const matchesSubset = CURRENT_PLATFORM_CANONICAL_SUBSETS.some(
    (subset) =>
      subset.length === actual.length &&
      subset.every(([id, platform, action], index) => {
        const step = actual[index];
        return step?.[0] === id && step[1] === platform && step[2] === action;
      })
  );

  if (!matchesSubset) {
    errors.push(
      `Execution plan must use a supported current-platform step subset. Got: ${actual
        .map(([id, platform, action]) => `${id}:${platform}.${action}`)
        .join(" -> ")}`
    );
  }

  const stepById = new Map(plan.steps.map((step) => [step.id, step]));
  validateStepInputs(stepById.get("fetch_github_context"), errors);
  validateStepInputs(stepById.get("generate_summary"), errors);
  validateStepInputs(stepById.get("publish_linkedin_post"), errors);
  validateStepInputs(stepById.get("upsert_google_sheet_row"), errors);

  return {
    valid: errors.length === 0,
    errors
  };
}

export function assertCurrentPlatformExecutionPlan(plan: ExecutionPlan) {
  const result = validateCurrentPlatformExecutionPlan(plan);
  if (!result.valid) {
    throw new Error(result.errors.join(" "));
  }
}

export function isCurrentPlatformSideEffectingStep(step: Pick<ExecutionStep, "platform" | "action">) {
  const catalogItem = CURRENT_PLATFORM_TOOL_CATALOG.find(
    (item) => item.platform === step.platform && item.action === step.action
  );
  return catalogItem?.sideEffect === true;
}

export function requiredCurrentPlatformConnections(plan: ExecutionPlan): Platform[] {
  const platforms = new Set<Platform>();
  for (const step of plan.steps) {
    if (step.platform !== "system") {
      platforms.add(step.platform);
    }
  }
  return Array.from(platforms);
}

export function currentPlatformStepOutputSummary(step: Pick<ExecutionStep, "platform" | "action">) {
  if (step.platform === "github" && step.action === "get_recent_commits") {
    return "GitHub repository context, metadata, and recent commit artifact.";
  }

  if (step.platform === "system" && step.action === "generate_milestone_summary") {
    return "Generated milestone summary from approved read context.";
  }

  if (step.platform === "linkedin" && step.action === "publish_post") {
    return "LinkedIn draft and, after approval, published post artifact.";
  }

  if (step.platform === "google" && step.action === "upsert_milestone") {
    return "Idempotent Google Sheets milestone row artifact.";
  }

  return `${step.platform}.${step.action} result artifact.`;
}

function validateStepInputs(step: ExecutionStep | undefined, errors: string[]) {
  if (!step) {
    return;
  }

  if (step.id === "fetch_github_context") {
    requireStrings(step, ["repoOwner", "repoName", "branch"], errors);
    return;
  }

  if (step.id === "generate_summary") {
    requireDependency(step, ["fetch_github_context"], errors);
    requireStrings(step, ["sourceStepId", "projectName", "milestone"], errors);
    return;
  }

  if (step.id === "publish_linkedin_post") {
    requireDependency(step, ["generate_summary"], errors);
    if (step.input.approved !== false) {
      errors.push("publish_linkedin_post must start with approved=false before plan approval.");
    }
    const visibility = step.input.visibility;
    if (visibility !== undefined && visibility !== "PUBLIC" && visibility !== "CONNECTIONS") {
      errors.push("publish_linkedin_post visibility must be PUBLIC or CONNECTIONS.");
    }
    return;
  }

  if (step.id === "upsert_google_sheet_row") {
    requireDependency(step, ["generate_summary"], errors);
    requireStrings(step, ["sourceStepId", "projectName", "milestone"], errors);
    const spreadsheetId = stringInput(step, "spreadsheetId");
    const spreadsheetTitle = stringInput(step, "spreadsheetTitle");
    if (!spreadsheetId && !spreadsheetTitle) {
      errors.push("upsert_google_sheet_row must include spreadsheetId or spreadsheetTitle.");
    }
    if (step.input.planValues !== undefined && !isRecord(step.input.planValues)) {
      errors.push("upsert_google_sheet_row planValues must be an object when provided.");
    }
  }
}

function requireDependency(step: ExecutionStep, expected: string[], errors: string[]) {
  if (step.dependsOn.length !== expected.length || step.dependsOn.some((dependency, index) => dependency !== expected[index])) {
    errors.push(`${step.id} must depend on ${expected.join(", ")}.`);
  }
}

function requireStrings(step: ExecutionStep, keys: string[], errors: string[]) {
  for (const key of keys) {
    if (!stringInput(step, key)) {
      errors.push(`${step.id} is missing required string input: ${key}.`);
    }
  }
}

function stringInput(step: ExecutionStep, key: string) {
  const value = step.input[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
