import { z } from "zod";

export const SagaRunStatusSchema = z.enum([
  "PENDING",
  "PLANNING",
  "PLAN_FAILED",
  "READY",
  "RUNNING",
  "PARTIALLY_COMPLETE_RETRYING",
  "WAITING_FOR_USER",
  "COMPLETED",
  "FAILED",
  "CANCELLED"
]);

export const SagaStepStatusSchema = z.enum([
  "PENDING",
  "QUEUED",
  "RUNNING",
  "RETRY_SCHEDULED",
  "WAITING_FOR_AUTH",
  "WAITING_FOR_USER",
  "COMPLETED",
  "FAILED",
  "SKIPPED"
]);

export const PlatformSchema = z.enum(["github", "linkedin", "google", "system"]);
export const FailureModeSchema = z.enum(["retryable", "auth_required", "validation_failed", "terminal"]);
export const BackoffStrategySchema = z.enum(["fixed", "exponential"]);

export const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(JsonValueSchema)
  ])
);

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const RetryPolicySchema = z.object({
  maxAttempts: z.number().int().positive(),
  backoff: BackoffStrategySchema,
  baseDelayMs: z.number().int().nonnegative()
});

export const ExecutionStepSchema = z.object({
  id: z.string().min(1),
  platform: PlatformSchema,
  action: z.string().min(1),
  dependsOn: z.array(z.string().min(1)),
  input: z.record(JsonValueSchema),
  retryPolicy: RetryPolicySchema,
  idempotencyKey: z.string().min(1)
});

export const ExecutionPlanSchema = z.object({
  version: z.string().min(1),
  summary: z.string().min(1),
  steps: z.array(ExecutionStepSchema).min(1)
}).superRefine((plan, context) => {
  const stepIds = new Set<string>();
  for (const step of plan.steps) {
    if (stepIds.has(step.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate step id: ${step.id}`,
        path: ["steps"]
      });
    }
    stepIds.add(step.id);
  }

  for (const [index, step] of plan.steps.entries()) {
    for (const dependency of step.dependsOn) {
      if (!stepIds.has(dependency)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Step ${step.id} depends on unknown step ${dependency}`,
          path: ["steps", index, "dependsOn"]
        });
      }
    }
  }
});

export const UserCommandSchema = z.object({
  userId: z.string().min(1),
  command: z.string().min(1),
  context: z.record(JsonValueSchema).default({})
});

export const SagaRunSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  command: z.string().min(1),
  status: SagaRunStatusSchema,
  plan: ExecutionPlanSchema.nullable(),
  createdAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable()
});

export const SagaStepSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  platform: PlatformSchema,
  action: z.string().min(1),
  status: SagaStepStatusSchema,
  attempts: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(1),
  input: z.record(JsonValueSchema),
  output: z.record(JsonValueSchema).nullable(),
  error: z.record(JsonValueSchema).nullable(),
  nextRetryAt: z.string().datetime().nullable()
});

export const PlatformArtifactSchema = z.object({
  runId: z.string().min(1),
  platform: PlatformSchema,
  artifactType: z.string().min(1),
  externalId: z.string().min(1),
  url: z.string().url().nullable(),
  payload: z.record(JsonValueSchema).default({})
});

export const StepResultSchema = z.object({
  stepId: z.string().min(1),
  status: SagaStepStatusSchema,
  output: z.record(JsonValueSchema).default({})
});

export const ErrorContractSchema = z.object({
  code: z.string().min(1),
  failureMode: FailureModeSchema,
  message: z.string().min(1),
  retryAfterMs: z.number().int().nonnegative().optional(),
  raw: z.record(JsonValueSchema).default({})
});

export type SagaRunStatus = z.infer<typeof SagaRunStatusSchema>;
export type SagaStepStatus = z.infer<typeof SagaStepStatusSchema>;
export type Platform = z.infer<typeof PlatformSchema>;
export type FailureMode = z.infer<typeof FailureModeSchema>;
export type RetryPolicy = z.infer<typeof RetryPolicySchema>;
export type ExecutionStep = z.infer<typeof ExecutionStepSchema>;
export type ExecutionPlan = z.infer<typeof ExecutionPlanSchema>;
export type UserCommand = z.infer<typeof UserCommandSchema>;
export type SagaRun = z.infer<typeof SagaRunSchema>;
export type SagaStep = z.infer<typeof SagaStepSchema>;
export type PlatformArtifact = z.infer<typeof PlatformArtifactSchema>;
export type StepResult = z.infer<typeof StepResultSchema>;
export type ErrorContract = z.infer<typeof ErrorContractSchema>;
