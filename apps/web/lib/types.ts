import type {
  ChatIntent,
  ChatMessageResponse,
  ExecutionPlan,
  Platform,
  SagaRunStatus,
  SagaStepStatus
} from "@cortex/shared";

export type JsonRecord = Record<string, unknown>;
export type ChatSourceView = NonNullable<ChatMessageResponse["answer"]>["sources"][number];

export interface SagaStepView {
  id: string;
  runId: string;
  platform: Platform;
  action: string;
  status: SagaStepStatus;
  attempts: number;
  dependsOn: string[];
  idempotencyKey: string;
  input: JsonRecord;
  output: JsonRecord | null;
  error: JsonRecord | null;
  retryPolicy: JsonRecord;
  nextRetryAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SagaRunView {
  id: string;
  userId: string;
  command: string;
  context: JsonRecord;
  status: SagaRunStatus;
  plan: JsonRecord | null;
  lastError: JsonRecord | null;
  steps: SagaStepView[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  intent?: ChatIntent;
  status?: string;
  runId?: string | null;
  planId?: string | null;
  sources?: ChatSourceView[];
}

export type GeneratedPlanStatus = "generated" | "rejected" | "approved" | "superseded" | "cancelled";

export interface GeneratedPlanView {
  id: string;
  conversationId: string;
  messageId: string;
  runId: string | null;
  userId: string;
  version: number;
  status: GeneratedPlanStatus;
  plan: ExecutionPlan;
  summary: string;
  model: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  rejectedAt: string | null;
  rejectedBy: string | null;
  rejectionReason: string | null;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancellationReason: string | null;
  approvalMetadata: JsonRecord;
  createdAt: string;
  updatedAt: string;
}

export interface PlanReviewSummaryView {
  summary: string;
  version: number;
  status: GeneratedPlanStatus;
  requiredConnections: Platform[];
  sideEffectingSteps: Array<{
    id: string;
    platform: Platform;
    action: string;
    risk: string;
  }>;
  estimatedOutputs: string[];
}

export interface PlanReviewResponse {
  plan: GeneratedPlanView;
  run: SagaRunView;
  review: PlanReviewSummaryView;
  queued: unknown | null;
}

export interface SagaEvent {
  id: string;
  type: string;
  runId: string;
  stepId: string | null;
  timestamp: string;
  payload: JsonRecord;
}

export interface UserConnectionView {
  id: string;
  userId: string;
  platform: "github" | "google" | "linkedin";
  status: "connected" | "revoked" | "expired" | "error";
  externalAccountLogin: string;
  scopes: string[];
  resourceSync?: {
    github?: {
      status?: string;
      refreshedAt?: string;
      repositoryCount?: number;
      source?: string;
      error?: {
        code?: string;
        message?: string;
      };
    };
  };
  updatedAt: string;
}

export interface ConnectionsResponse {
  userId: string;
  connections: UserConnectionView[];
}

export interface GitHubResourceView {
  id: string;
  fullName: string;
  owner: string;
  name: string;
  branch: string;
  defaultBranch: string;
  title: string;
  url?: string;
  selected?: boolean;
  isDefault?: boolean;
  source: string;
}

export interface GoogleResourceView {
  id: string;
  spreadsheetId: string;
  title: string;
  worksheetName?: string;
  worksheets?: string[];
  url?: string;
  selected?: boolean;
  isDefault?: boolean;
  source: string;
}

export interface LinkedInIdentityView {
  id: string;
  title: string;
  authorUrn: string;
  publishCapable: boolean;
  selected: boolean;
  isDefault: boolean;
  source: string;
}

export interface ResourcesResponse {
  userId: string;
  generatedAt: string;
  resources: {
    github: {
      connections: UserConnectionView[];
      repositories: GitHubResourceView[];
    };
    google: {
      connections: UserConnectionView[];
      spreadsheets: GoogleResourceView[];
    };
    linkedin: {
      connections: UserConnectionView[];
      identities: LinkedInIdentityView[];
    };
  };
  defaults: {
    github?: {
      repository: GitHubResourceView;
    };
    google?: {
      spreadsheet: GoogleResourceView;
    };
    linkedin?: {
      identity: LinkedInIdentityView;
    };
  };
}

export interface SagaRunSummaryView {
  id: string;
  userId: string;
  command: string;
  status: SagaRunStatus;
  planSummary: string | null;
  stepCount: number;
  completedSteps: number;
  waitingSteps: number;
  retryingSteps: number;
  failedSteps: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface UserArtifactView {
  id: string;
  runId: string;
  stepId: string | null;
  platform: Platform;
  artifactType: string;
  externalId: string;
  url: string | null;
  idempotencyKey: string | null;
  payload: JsonRecord;
  runCommand: string;
  runStatus: SagaRunStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationSummaryView {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export type MemoryStatus = "active" | "disabled" | "deleted" | "merged";
export type MemoryCategory =
  | "preference"
  | "professional_profile"
  | "workflow_pattern"
  | "milestone"
  | "platform_fact"
  | "correction"
  | "general";

export interface UserMemoryView {
  id: string;
  userId: string;
  sourceRecordId: string;
  category: MemoryCategory;
  status: MemoryStatus;
  content: string;
  summary: string;
  confidence: number;
  payload: JsonRecord;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeEntityView {
  id: string;
  userId: string;
  entityType: string;
  status: MemoryStatus;
  platform: Platform | null;
  name: string;
  normalizedKey: string;
  summary: string;
  sourceRecordId: string | null;
  confidence: number;
  payload: JsonRecord;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeSearchResultView {
  type: "run" | "artifact" | "memory" | "platform_snapshot" | "connection" | "planner";
  id: string;
  platform?: Platform;
  title?: string;
  freshness?: string;
  url?: string;
  text: string;
  payload: JsonRecord;
  score?: number;
  ownerType?: string;
  ownerId?: string;
}

export interface KnowledgeSearchResponse {
  userId: string;
  query: string;
  results: KnowledgeSearchResultView[];
}

export interface KnowledgeGraphNodeView {
  id: string;
  entityId: string;
  type: string;
  label: string;
  summary: string;
  description: string;
  platform: Platform | null;
  status: MemoryStatus;
  sourceRecordId: string | null;
  sourceType: string | null;
  sourceId: string | null;
  payload: JsonRecord;
  runId?: string;
  conversationId?: string;
  artifactId?: string;
  url?: string | null;
  updatedAt: string;
  confidence: number;
}

export interface KnowledgeGraphEdgeView {
  id: string;
  source: string;
  target: string;
  type: string;
  label: string;
  description: string;
  contextSummary: string;
  status: MemoryStatus;
  confidence: number;
  sourceRecordId: string | null;
  payload: JsonRecord;
}

export interface KnowledgeGraphResponse {
  userId: string;
  generatedAt: string;
  nodes: KnowledgeGraphNodeView[];
  edges: KnowledgeGraphEdgeView[];
  stats: {
    nodes: number;
    edges: number;
    byType: Record<string, number>;
  };
}

export interface KnowledgeRefreshResponse {
  userId: string;
  indexedAt: string;
  sourceRecords: number;
  memories: number;
  entities: number;
  relations: number;
  snapshots: number;
}

export interface ChatMessageView {
  id: string;
  conversationId: string;
  userId: string;
  role: "user" | "assistant" | "system";
  content: string;
  intent: ChatIntent | null;
  payload: JsonRecord;
  createdAt: string;
}

export interface ChatConversationResponse {
  userId: string;
  conversation: ConversationSummaryView;
  messages: ChatMessageView[];
}

export interface DashboardResponse {
  userId: string;
  generatedAt: string;
  summary: {
    connectedPlatforms: number;
    activeRuns: number;
    totalRuns: number;
    pendingApprovals: number;
    artifacts: number;
    memories: number;
    knowledgeEntities: number;
    needsAttention: number;
    latestRun: {
      id: string;
      status: SagaRunStatus;
      updatedAt: string;
    } | null;
    latestArtifact: {
      id: string;
      platform: Platform;
      artifactType: string;
      updatedAt: string;
    } | null;
  };
  connections: UserConnectionView[];
  resources: ResourcesResponse;
  runs: SagaRunSummaryView[];
  artifacts: UserArtifactView[];
  approvalQueue: GeneratedPlanView[];
  conversations: ConversationSummaryView[];
  knowledge: {
    memories: UserMemoryView[];
    entities: KnowledgeEntityView[];
  };
}

export type InspectorSelection =
  | { kind: "run"; label: string; value: unknown }
  | { kind: "step"; label: string; value: unknown }
  | { kind: "event"; label: string; value: unknown }
  | { kind: "artifact"; label: string; value: unknown }
  | { kind: "plan"; label: string; value: unknown };

export const platformLabels: Record<Platform, string> = {
  github: "GitHub",
  system: "Summary",
  linkedin: "LinkedIn",
  google: "Google Sheets"
};

export const retryableStatuses: SagaStepStatus[] = ["RETRY_SCHEDULED", "WAITING_FOR_AUTH", "WAITING_FOR_USER", "QUEUED"];

export const oauthProviderOptions: Array<{ id: "github" | "google" | "linkedin"; label: string }> = [
  { id: "google", label: "Google" },
  { id: "github", label: "GitHub" },
  { id: "linkedin", label: "LinkedIn" }
];

export type DashboardViewKey = "sources" | "runs" | "approvals" | "knowledge" | "artifacts" | "conversations" | "operations";

export const dashboardViewLabels: Record<DashboardViewKey, string> = {
  sources: "Sources",
  runs: "Runs",
  approvals: "Approvals",
  knowledge: "Knowledge",
  artifacts: "Artifacts",
  conversations: "Conversations",
  operations: "Operations"
};

export const canvasNodeWidth = 188;
export const canvasNodeHeight = 108;

