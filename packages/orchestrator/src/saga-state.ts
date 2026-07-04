import type { ExecutionPlan, ExecutionStep, JsonValue, SagaRunStatus, SagaStepStatus } from "@cortex/shared";

const runTransitions = {
  PENDING: ["PLANNING", "CANCELLED"],
  PLANNING: ["READY", "PLAN_FAILED", "CANCELLED"],
  PLAN_FAILED: ["PLANNING", "FAILED", "CANCELLED"],
  READY: ["RUNNING", "CANCELLED"],
  RUNNING: ["PARTIALLY_COMPLETE_RETRYING", "WAITING_FOR_USER", "COMPLETED", "FAILED", "CANCELLED"],
  PARTIALLY_COMPLETE_RETRYING: ["RUNNING", "WAITING_FOR_USER", "COMPLETED", "FAILED", "CANCELLED"],
  WAITING_FOR_USER: ["RUNNING", "CANCELLED"],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: []
} satisfies Record<SagaRunStatus, readonly SagaRunStatus[]>;

const stepTransitions = {
  PENDING: ["QUEUED", "SKIPPED"],
  QUEUED: ["RUNNING", "SKIPPED"],
  RUNNING: ["COMPLETED", "RETRY_SCHEDULED", "WAITING_FOR_AUTH", "WAITING_FOR_USER", "FAILED"],
  RETRY_SCHEDULED: ["QUEUED", "FAILED"],
  WAITING_FOR_AUTH: ["QUEUED", "FAILED"],
  WAITING_FOR_USER: ["QUEUED", "SKIPPED", "FAILED"],
  COMPLETED: [],
  FAILED: [],
  SKIPPED: []
} satisfies Record<SagaStepStatus, readonly SagaStepStatus[]>;

export function canTransitionRun(from: SagaRunStatus, to: SagaRunStatus) {
  return (runTransitions[from] as readonly SagaRunStatus[]).includes(to);
}

export function canTransitionStep(from: SagaStepStatus, to: SagaStepStatus) {
  return (stepTransitions[from] as readonly SagaStepStatus[]).includes(to);
}

export function assertRunTransition(from: SagaRunStatus, to: SagaRunStatus) {
  if (!canTransitionRun(from, to)) {
    throw new Error(`Invalid Saga run transition: ${from} -> ${to}`);
  }
}

export function assertStepTransition(from: SagaStepStatus, to: SagaStepStatus) {
  if (!canTransitionStep(from, to)) {
    throw new Error(`Invalid Saga step transition: ${from} -> ${to}`);
  }
}

export function buildStepIdempotencyKey(runId: string, step: Pick<ExecutionStep, "id" | "action">) {
  return `run:${runId}:step:${step.id}:action:${step.action}`;
}

export function preparePlanForRun(plan: ExecutionPlan, runId: string): ExecutionPlan {
  return {
    ...plan,
    steps: plan.steps.map((step) => ({
      ...step,
      input: normalizeStepInput(step, runId),
      idempotencyKey: buildStepIdempotencyKey(runId, step)
    }))
  };
}

export function statusEventName(scope: "run" | "step", status: SagaRunStatus | SagaStepStatus) {
  return `${scope}.${status.toLowerCase()}`;
}

function normalizeStepInput(step: ExecutionStep, runId: string): Record<string, JsonValue> {
  if (step.platform !== "google" || step.action !== "upsert_milestone") {
    return { ...step.input };
  }

  return {
    ...step.input,
    workflowId: runId
  };
}
