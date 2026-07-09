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

export const ChatIntentSchema = z.enum(["answer", "execution_plan", "clarification", "unsupported"]);

export const KnowledgeSourceSchema = z.object({
  type: z.enum(["run", "artifact", "memory", "platform_snapshot", "connection", "planner"]),
  id: z.string().min(1),
  platform: PlatformSchema.optional(),
  title: z.string().min(1).optional(),
  freshness: z.string().datetime().optional(),
  url: z.string().url().optional()
});

export const KnowledgeContextItemSchema = KnowledgeSourceSchema.extend({
  text: z.string().min(1),
  payload: z.record(JsonValueSchema).default({})
});

export const ChatAnswerSchema = z.object({
  text: z.string().min(1),
  sources: z.array(KnowledgeSourceSchema).default([])
});

export const ToolCatalogItemSchema = z.object({
  platform: PlatformSchema,
  action: z.string().min(1),
  description: z.string().min(1),
  sideEffect: z.boolean(),
  requiredInputs: z.array(z.string().min(1)).default([]),
  optionalInputs: z.array(z.string().min(1)).default([])
});

export const PlannerAuditSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1).nullable().default(null),
  status: z.enum(["ok", "fallback", "validation_failed", "provider_error", "unsupported"]),
  promptHash: z.string().min(1).optional(),
  rejectionReason: z.string().min(1).nullable().default(null),
  metadata: z.record(JsonValueSchema).default({})
});

export const PlannerChatRequestSchema = z.object({
  userId: z.string().min(1),
  conversationId: z.string().min(1).optional(),
  message: z.string().min(1),
  context: z.record(JsonValueSchema).default({}),
  knowledge: z.array(KnowledgeContextItemSchema).default([]),
  toolCatalog: z.array(ToolCatalogItemSchema).default([])
});

export const PlannerChatResponseSchema = z.object({
  intent: ChatIntentSchema,
  confidence: z.number().min(0).max(1),
  answer: ChatAnswerSchema.nullable().default(null),
  plan: ExecutionPlanSchema.nullable().default(null),
  clarificationQuestion: z.string().min(1).nullable().default(null),
  unsupportedReason: z.string().min(1).nullable().default(null),
  audit: PlannerAuditSchema
}).superRefine((response, context) => {
  if (response.intent === "answer" && !response.answer) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Answer intent requires answer payload.",
      path: ["answer"]
    });
  }

  if (response.intent === "execution_plan" && !response.plan) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Execution-plan intent requires plan payload.",
      path: ["plan"]
    });
  }

  if (response.intent === "clarification" && !response.clarificationQuestion) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Clarification intent requires clarificationQuestion.",
      path: ["clarificationQuestion"]
    });
  }

  if (response.intent === "unsupported" && !response.unsupportedReason) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Unsupported intent requires unsupportedReason.",
      path: ["unsupportedReason"]
    });
  }
});

export const ChatMessageRequestSchema = z.object({
  conversationId: z.string().min(1).optional(),
  message: z.string().min(1),
  context: z.record(JsonValueSchema).default({})
});

export const ChatMessageResponseSchema = z.object({
  conversationId: z.string().min(1),
  messageId: z.string().min(1),
  assistantMessageId: z.string().min(1).nullable().default(null),
  intent: ChatIntentSchema,
  answer: ChatAnswerSchema.nullable().default(null),
  planId: z.string().min(1).nullable().default(null),
  runId: z.string().min(1).nullable().default(null),
  status: z.string().min(1),
  clarificationQuestion: z.string().min(1).nullable().default(null),
  unsupportedReason: z.string().min(1).nullable().default(null)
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

export const GitHubRecentCommitsRequestSchema = z.object({
  repoOwner: z.string().min(1),
  repoName: z.string().min(1),
  branch: z.string().min(1).default("main"),
  since: z.string().datetime().optional(),
  runId: z.string().min(1).optional()
});

export const GitHubCommitSchema = z.object({
  sha: z.string().min(7),
  message: z.string().min(1),
  authorName: z.string().min(1),
  authorLogin: z.string().min(1).nullable().optional(),
  authoredAt: z.string().datetime(),
  url: z.string().url()
});

export const GitHubRepositoryMetadataSchema = z.object({
  fullName: z.string().min(1),
  defaultBranch: z.string().min(1),
  description: z.string().nullable(),
  private: z.boolean(),
  visibility: z.string().min(1),
  stargazersCount: z.number().int().nonnegative(),
  forksCount: z.number().int().nonnegative(),
  openIssuesCount: z.number().int().nonnegative(),
  pushedAt: z.string().datetime().nullable(),
  homepageUrl: z.string().url().nullable()
});

export const GitHubRateLimitSchema = z.object({
  limit: z.number().int().nonnegative().nullable(),
  remaining: z.number().int().nonnegative().nullable(),
  used: z.number().int().nonnegative().nullable(),
  resetAt: z.string().datetime().nullable(),
  resource: z.string().nullable()
});

export const GitHubRecentCommitsResponseSchema = z.object({
  repoUrl: z.string().url(),
  branch: z.string().min(1),
  cacheKey: z.string().min(1),
  commits: z.array(GitHubCommitSchema).min(1),
  summaryHints: z.array(z.string().min(1)),
  repository: GitHubRepositoryMetadataSchema.optional(),
  rateLimit: GitHubRateLimitSchema.optional(),
  source: z.enum(["mock", "github"]).optional()
});

export const GitHubRepositoryCatalogItemSchema = z.object({
  id: z.string().min(1),
  fullName: z.string().min(1),
  owner: z.string().min(1),
  name: z.string().min(1),
  defaultBranch: z.string().min(1),
  private: z.boolean(),
  visibility: z.string().min(1),
  url: z.string().url(),
  description: z.string().nullable(),
  pushedAt: z.string().datetime().nullable()
});

export const GitHubListRepositoriesResponseSchema = z.object({
  repositories: z.array(GitHubRepositoryCatalogItemSchema),
  rateLimit: GitHubRateLimitSchema.optional(),
  source: z.enum(["mock", "github"]).default("github"),
  refreshedAt: z.string().datetime()
});

export const LinkedInFailureModeSchema = z.enum(["none", "rate_limit", "timeout", "auth_required", "terminal"]);

export const MockFailureConfigSchema = z.object({
  mode: LinkedInFailureModeSchema,
  enabled: z.boolean(),
  failNextOnly: z.boolean().default(false)
});

export const FailureSimulationRequestSchema = z.object({
  platform: z.literal("linkedin"),
  mode: LinkedInFailureModeSchema,
  enabled: z.boolean(),
  failNextOnly: z.boolean().default(false)
});

export const FailureSimulationResponseSchema = FailureSimulationRequestSchema;

export const LinkedInDraftPostRequestSchema = z.object({
  runId: z.string().min(1),
  summary: z.string().min(1),
  repoUrl: z.string().url().optional(),
  visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC")
});

export const LinkedInDraftPostResponseSchema = z.object({
  draftId: z.string().min(1),
  runId: z.string().min(1),
  postText: z.string().min(1),
  visibility: z.enum(["PUBLIC", "CONNECTIONS"]),
  status: z.literal("draft"),
  createdAt: z.string().datetime()
});

export const LinkedInPublishPostRequestSchema = z.object({
  runId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  draftId: z.string().min(1).optional(),
  postText: z.string().min(1).optional(),
  visibility: z.enum(["PUBLIC", "CONNECTIONS"]).default("PUBLIC"),
  approved: z.boolean().default(false),
  authorUrn: z.string().min(1).optional()
}).refine((request) => request.draftId || request.postText, {
  message: "Either draftId or postText is required.",
  path: ["draftId"]
});

export const LinkedInPublishPostResponseSchema = z.object({
  postId: z.string().min(1),
  runId: z.string().min(1),
  idempotencyKey: z.string().min(1),
  postText: z.string().min(1),
  visibility: z.enum(["PUBLIC", "CONNECTIONS"]),
  status: z.literal("published"),
  url: z.string().url(),
  createdAt: z.string().datetime(),
  replayed: z.boolean(),
  source: z.enum(["mock", "linkedin"]).optional()
});

export const GoogleUpsertMilestoneRequestSchema = z.object({
  workflowId: z.string().min(1),
  spreadsheetId: z.string().min(1).optional(),
  spreadsheetTitle: z.string().min(1).optional(),
  worksheetName: z.string().min(1).optional(),
  date: z.string().min(1).optional(),
  projectName: z.string().min(1),
  milestone: z.string().min(1),
  repoUrl: z.string().url().optional(),
  githubSummary: z.string().min(1),
  linkedinStatus: z.string().min(1).default("draft"),
  createdBy: z.string().min(1).default("cortex_ai"),
  planValues: z.record(JsonValueSchema).default({}),
  requestMetadata: z.record(JsonValueSchema).optional()
});

export const GoogleMilestoneRowSchema = z.object({
  workflowId: z.string().min(1),
  date: z.string().min(1),
  projectName: z.string().min(1),
  milestone: z.string().min(1),
  repoUrl: z.string().url().nullable(),
  githubSummary: z.string().min(1),
  linkedinStatus: z.string().min(1),
  createdBy: z.string().min(1),
  planValues: z.record(JsonValueSchema).default({}),
  requestMetadata: z.record(JsonValueSchema).default({}),
  updatedAt: z.string().datetime()
});

export const GoogleUpsertMilestoneResponseSchema = z.object({
  workflowId: z.string().min(1),
  action: z.enum(["inserted", "updated"]),
  rowNumber: z.number().int().positive(),
  range: z.string().min(1),
  row: GoogleMilestoneRowSchema,
  spreadsheetId: z.string().min(1).optional(),
  url: z.string().url().optional(),
  source: z.enum(["mock", "google"]).optional()
});

export type SagaRunStatus = z.infer<typeof SagaRunStatusSchema>;
export type SagaStepStatus = z.infer<typeof SagaStepStatusSchema>;
export type Platform = z.infer<typeof PlatformSchema>;
export type FailureMode = z.infer<typeof FailureModeSchema>;
export type RetryPolicy = z.infer<typeof RetryPolicySchema>;
export type ExecutionStep = z.infer<typeof ExecutionStepSchema>;
export type ExecutionPlan = z.infer<typeof ExecutionPlanSchema>;
export type UserCommand = z.infer<typeof UserCommandSchema>;
export type ChatIntent = z.infer<typeof ChatIntentSchema>;
export type KnowledgeSource = z.infer<typeof KnowledgeSourceSchema>;
export type KnowledgeContextItem = z.infer<typeof KnowledgeContextItemSchema>;
export type ChatAnswer = z.infer<typeof ChatAnswerSchema>;
export type ToolCatalogItem = z.infer<typeof ToolCatalogItemSchema>;
export type PlannerAudit = z.infer<typeof PlannerAuditSchema>;
export type PlannerChatRequest = z.infer<typeof PlannerChatRequestSchema>;
export type PlannerChatResponse = z.infer<typeof PlannerChatResponseSchema>;
export type ChatMessageRequest = z.infer<typeof ChatMessageRequestSchema>;
export type ChatMessageResponse = z.infer<typeof ChatMessageResponseSchema>;
export type SagaRun = z.infer<typeof SagaRunSchema>;
export type SagaStep = z.infer<typeof SagaStepSchema>;
export type PlatformArtifact = z.infer<typeof PlatformArtifactSchema>;
export type StepResult = z.infer<typeof StepResultSchema>;
export type ErrorContract = z.infer<typeof ErrorContractSchema>;
export type GitHubRecentCommitsRequest = z.infer<typeof GitHubRecentCommitsRequestSchema>;
export type GitHubCommit = z.infer<typeof GitHubCommitSchema>;
export type GitHubRepositoryMetadata = z.infer<typeof GitHubRepositoryMetadataSchema>;
export type GitHubRateLimit = z.infer<typeof GitHubRateLimitSchema>;
export type GitHubRecentCommitsResponse = z.infer<typeof GitHubRecentCommitsResponseSchema>;
export type GitHubRepositoryCatalogItem = z.infer<typeof GitHubRepositoryCatalogItemSchema>;
export type GitHubListRepositoriesResponse = z.infer<typeof GitHubListRepositoriesResponseSchema>;
export type LinkedInFailureMode = z.infer<typeof LinkedInFailureModeSchema>;
export type MockFailureConfig = z.infer<typeof MockFailureConfigSchema>;
export type FailureSimulationRequest = z.infer<typeof FailureSimulationRequestSchema>;
export type FailureSimulationResponse = z.infer<typeof FailureSimulationResponseSchema>;
export type LinkedInDraftPostRequest = z.infer<typeof LinkedInDraftPostRequestSchema>;
export type LinkedInDraftPostResponse = z.infer<typeof LinkedInDraftPostResponseSchema>;
export type LinkedInPublishPostRequest = z.infer<typeof LinkedInPublishPostRequestSchema>;
export type LinkedInPublishPostResponse = z.infer<typeof LinkedInPublishPostResponseSchema>;
export type GoogleUpsertMilestoneRequest = z.infer<typeof GoogleUpsertMilestoneRequestSchema>;
export type GoogleMilestoneRow = z.infer<typeof GoogleMilestoneRowSchema>;
export type GoogleUpsertMilestoneResponse = z.infer<typeof GoogleUpsertMilestoneResponseSchema>;
