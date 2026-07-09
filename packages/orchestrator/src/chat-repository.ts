import { randomUUID } from "node:crypto";
import type {
  ChatIntent,
  ExecutionPlan,
  JsonValue,
  KnowledgeContextItem,
  PlannerAudit
} from "@cortex/shared";
import type { QueryResultRow } from "pg";
import type { Database } from "./database";

type JsonRecord = Record<string, JsonValue>;
export type GeneratedPlanStatus = "generated" | "rejected" | "approved" | "superseded" | "cancelled";

interface ConversationRow extends QueryResultRow {
  id: string;
  user_id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow extends QueryResultRow {
  id: string;
  conversation_id: string;
  user_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  intent: ChatIntent | null;
  payload: JsonRecord;
  created_at: Date;
}

interface GeneratedPlanRow extends QueryResultRow {
  id: string;
  conversation_id: string;
  message_id: string;
  run_id: string | null;
  user_id: string;
  version: number;
  status: GeneratedPlanStatus;
  plan: ExecutionPlan;
  summary: string;
  model: string | null;
  approved_at: Date | null;
  approved_by: string | null;
  rejected_at: Date | null;
  rejected_by: string | null;
  rejection_reason: string | null;
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancellation_reason: string | null;
  approval_metadata: JsonRecord;
  created_at: Date;
  updated_at: Date;
}

interface GeneratedPlanVersionRow extends QueryResultRow {
  next_version: number;
}

interface KnowledgeRunRow extends QueryResultRow {
  id: string;
  command: string;
  status: string;
  updated_at: Date;
  plan_summary: string | null;
}

interface KnowledgeArtifactRow extends QueryResultRow {
  id: string;
  run_id: string;
  platform: "github" | "linkedin" | "google" | "system";
  artifact_type: string;
  external_id: string;
  url: string | null;
  payload: JsonRecord;
  updated_at: Date;
}

export interface ChatConversationRecord {
  id: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessageRecord {
  id: string;
  conversationId: string;
  userId: string;
  role: "user" | "assistant" | "system";
  content: string;
  intent: ChatIntent | null;
  payload: JsonRecord;
  createdAt: string;
}

export interface GeneratedPlanRecord {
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

export interface RunPlanReviewRecord {
  requiresApproval: boolean;
  approved: boolean;
  plan: GeneratedPlanRecord | null;
}

export class ChatRepository {
  constructor(private readonly db: Database) {}

  async createOrGetConversation(userId: string, conversationId: string | undefined, firstMessage: string) {
    if (conversationId) {
      const existing = await this.getConversationForUser(userId, conversationId);
      if (!existing) {
        throw new Error(`Chat conversation not found: ${conversationId}`);
      }

      return existing;
    }

    const result = await this.db.query<ConversationRow>(
      `
        INSERT INTO chat_conversations (id, user_id, title)
        VALUES ($1, $2, $3)
        RETURNING *
      `,
      [`conv_${randomUUID()}`, userId, conversationTitle(firstMessage)]
    );

    return mapConversation(result.rows[0]);
  }

  async getConversationForUser(userId: string, conversationId: string) {
    const result = await this.db.query<ConversationRow>(
      "SELECT * FROM chat_conversations WHERE id = $1 AND user_id = $2",
      [conversationId, userId]
    );
    return result.rows[0] ? mapConversation(result.rows[0]) : null;
  }

  async listConversationsForUser(userId: string, options: { limit?: number } = {}) {
    const limit = boundedLimit(options.limit, 1, 100, 20);
    const result = await this.db.query<ConversationRow>(
      `
        SELECT *
        FROM chat_conversations
        WHERE user_id = $1
        ORDER BY updated_at DESC
        LIMIT $2
      `,
      [userId, limit]
    );

    return result.rows.map(mapConversation);
  }

  async listMessagesForConversation(userId: string, conversationId: string, options: { limit?: number } = {}) {
    const limit = boundedLimit(options.limit, 1, 200, 80);
    const result = await this.db.query<MessageRow>(
      `
        SELECT chat_messages.*
        FROM chat_messages
        INNER JOIN chat_conversations ON chat_conversations.id = chat_messages.conversation_id
        WHERE chat_messages.conversation_id = $1
          AND chat_conversations.user_id = $2
        ORDER BY chat_messages.created_at ASC
        LIMIT $3
      `,
      [conversationId, userId, limit]
    );

    return result.rows.map(mapMessage);
  }

  async addMessage(input: {
    conversationId: string;
    userId: string;
    role: "user" | "assistant" | "system";
    content: string;
    intent?: ChatIntent | null;
    payload?: JsonRecord;
  }) {
    const result = await this.db.query<MessageRow>(
      `
        INSERT INTO chat_messages (id, conversation_id, user_id, role, content, intent, payload)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        RETURNING *
      `,
      [
        `msg_${randomUUID()}`,
        input.conversationId,
        input.userId,
        input.role,
        input.content,
        input.intent ?? null,
        input.payload ?? {}
      ]
    );

    await this.touchConversation(input.conversationId, input.userId);
    return mapMessage(result.rows[0]);
  }

  async createGeneratedPlan(input: {
    conversationId: string;
    messageId: string;
    runId?: string | null;
    userId: string;
    plan: ExecutionPlan;
    model?: string | null;
  }) {
    return this.db.transaction(async (client) => {
      const versionResult = await client.query<GeneratedPlanVersionRow>(
        `
          SELECT COALESCE(MAX(version), 0)::int + 1 AS next_version
          FROM generated_plans
          WHERE conversation_id = $1 AND user_id = $2
        `,
        [input.conversationId, input.userId]
      );
      const version = Number(versionResult.rows[0]?.next_version ?? 1);

      await client.query(
        `
          UPDATE generated_plans
          SET status = 'superseded'
          WHERE conversation_id = $1
            AND user_id = $2
            AND status = 'generated'
        `,
        [input.conversationId, input.userId]
      );

      const result = await client.query<GeneratedPlanRow>(
        `
          INSERT INTO generated_plans (
            id,
            conversation_id,
            message_id,
            run_id,
            user_id,
            version,
            status,
            plan,
            summary,
            model
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'generated', $7::jsonb, $8, $9)
          RETURNING *
        `,
        [
          `plan_${randomUUID()}`,
          input.conversationId,
          input.messageId,
          input.runId ?? null,
          input.userId,
          version,
          input.plan,
          input.plan.summary,
          input.model ?? null
        ]
      );

      return mapGeneratedPlan(result.rows[0]);
    });
  }

  async getGeneratedPlanForUser(planId: string, userId: string) {
    const result = await this.db.query<GeneratedPlanRow>(
      "SELECT * FROM generated_plans WHERE id = $1 AND user_id = $2",
      [planId, userId]
    );

    return result.rows[0] ? mapGeneratedPlan(result.rows[0]) : null;
  }

  async listGeneratedPlansForUser(
    userId: string,
    options: { status?: GeneratedPlanStatus; limit?: number } = {}
  ) {
    const limit = boundedLimit(options.limit, 1, 100, 20);
    const result = await this.db.query<GeneratedPlanRow>(
      `
        SELECT *
        FROM generated_plans
        WHERE user_id = $1
          AND ($2::text IS NULL OR status = $2)
        ORDER BY updated_at DESC
        LIMIT $3
      `,
      [userId, options.status ?? null, limit]
    );

    return result.rows.map(mapGeneratedPlan);
  }

  async getRunPlanReview(runId: string, userId?: string): Promise<RunPlanReviewRecord> {
    const result = await this.db.query<GeneratedPlanRow>(
      `
        SELECT *
        FROM generated_plans
        WHERE run_id = $1
          AND ($2::text IS NULL OR user_id = $2)
        ORDER BY version DESC
        LIMIT 1
      `,
      [runId, userId ?? null]
    );
    const plan = result.rows[0] ? mapGeneratedPlan(result.rows[0]) : null;

    return {
      requiresApproval: Boolean(plan),
      approved: plan?.status === "approved",
      plan
    };
  }

  async approveGeneratedPlan(input: {
    planId: string;
    userId: string;
    approvedBy: string;
    metadata?: JsonRecord;
  }) {
    return this.updateGeneratedPlanStatus({
      planId: input.planId,
      userId: input.userId,
      expectedStatus: "generated",
      nextStatus: "approved",
      actorColumn: "approved_by",
      timestampColumn: "approved_at",
      actorId: input.approvedBy,
      metadata: input.metadata ?? {}
    });
  }

  async rejectGeneratedPlan(input: {
    planId: string;
    userId: string;
    rejectedBy: string;
    reason?: string;
  }) {
    return this.updateGeneratedPlanStatus({
      planId: input.planId,
      userId: input.userId,
      expectedStatus: "generated",
      nextStatus: "rejected",
      actorColumn: "rejected_by",
      timestampColumn: "rejected_at",
      reasonColumn: "rejection_reason",
      actorId: input.rejectedBy,
      reason: input.reason ?? null
    });
  }

  async cancelGeneratedPlan(input: {
    planId: string;
    userId: string;
    cancelledBy: string;
    reason?: string;
  }) {
    return this.updateGeneratedPlanStatus({
      planId: input.planId,
      userId: input.userId,
      expectedStatus: "generated",
      nextStatus: "cancelled",
      actorColumn: "cancelled_by",
      timestampColumn: "cancelled_at",
      reasonColumn: "cancellation_reason",
      actorId: input.cancelledBy,
      reason: input.reason ?? null
    });
  }

  async recordPlannerAudit(input: {
    conversationId: string;
    messageId: string;
    userId: string;
    intent: ChatIntent;
    audit: PlannerAudit;
  }) {
    await this.db.query(
      `
        INSERT INTO planner_audit_records (
          id,
          conversation_id,
          message_id,
          user_id,
          intent,
          provider,
          model,
          prompt_hash,
          response_status,
          rejection_reason,
          metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
      `,
      [
        `audit_${randomUUID()}`,
        input.conversationId,
        input.messageId,
        input.userId,
        input.intent,
        input.audit.provider,
        input.audit.model,
        input.audit.promptHash ?? null,
        input.audit.status,
        input.audit.rejectionReason,
        input.audit.metadata
      ]
    );
  }

  async buildKnowledgeContext(userId: string, limit = 12): Promise<KnowledgeContextItem[]> {
    const runLimit = Math.max(1, Math.floor(limit / 2));
    const artifactLimit = Math.max(1, limit - runLimit);
    const [runs, artifacts] = await Promise.all([
      this.db.query<KnowledgeRunRow>(
        `
          SELECT
            id,
            command,
            status,
            updated_at,
            plan->>'summary' AS plan_summary
          FROM saga_runs
          WHERE user_id = $1
          ORDER BY updated_at DESC
          LIMIT $2
        `,
        [userId, runLimit]
      ),
      this.db.query<KnowledgeArtifactRow>(
        `
          SELECT
            platform_artifacts.id::text AS id,
            platform_artifacts.run_id,
            platform_artifacts.platform,
            platform_artifacts.artifact_type,
            platform_artifacts.external_id,
            platform_artifacts.url,
            platform_artifacts.payload,
            platform_artifacts.updated_at
          FROM platform_artifacts
          INNER JOIN saga_runs ON saga_runs.id = platform_artifacts.run_id
          WHERE saga_runs.user_id = $1
          ORDER BY platform_artifacts.updated_at DESC
          LIMIT $2
        `,
        [userId, artifactLimit]
      )
    ]);

    return [
      ...runs.rows.map((row) => ({
        type: "run" as const,
        id: row.id,
        title: `Run ${row.id}`,
        freshness: toIso(row.updated_at),
        text: `${row.command} Status: ${row.status}. ${row.plan_summary ?? ""}`.trim(),
        payload: {
          status: row.status,
          planSummary: row.plan_summary
        }
      })),
      ...artifacts.rows.map((row) => ({
        type: "artifact" as const,
        id: row.id,
        platform: row.platform,
        title: `${row.platform} ${row.artifact_type}`,
        freshness: toIso(row.updated_at),
        url: row.url ?? undefined,
        text: artifactText(row),
        payload: {
          runId: row.run_id,
          artifactType: row.artifact_type,
          externalId: row.external_id,
          payload: row.payload
        }
      }))
    ];
  }

  private async updateGeneratedPlanStatus(input: {
    planId: string;
    userId: string;
    expectedStatus: GeneratedPlanStatus;
    nextStatus: GeneratedPlanStatus;
    actorColumn: "approved_by" | "rejected_by" | "cancelled_by";
    timestampColumn: "approved_at" | "rejected_at" | "cancelled_at";
    reasonColumn?: "rejection_reason" | "cancellation_reason";
    actorId: string;
    reason?: string | null;
    metadata?: JsonRecord;
  }) {
    return this.db.transaction(async (client) => {
      const currentResult = await client.query<GeneratedPlanRow>(
        "SELECT * FROM generated_plans WHERE id = $1 AND user_id = $2 FOR UPDATE",
        [input.planId, input.userId]
      );
      const current = currentResult.rows[0];
      if (!current) {
        return null;
      }

      if (current.status !== input.expectedStatus) {
        throw new Error(`Generated plan ${input.planId} cannot move from ${current.status} to ${input.nextStatus}.`);
      }

      const assignments = [
        "status = $3",
        `${input.timestampColumn} = now()`,
        `${input.actorColumn} = $4`
      ];
      const values: unknown[] = [input.planId, input.userId, input.nextStatus, input.actorId];

      if (input.reasonColumn) {
        values.push(input.reason ?? null);
        assignments.push(`${input.reasonColumn} = $${values.length}`);
      }

      if (input.metadata) {
        values.push(input.metadata);
        assignments.push(`approval_metadata = $${values.length}::jsonb`);
      }

      const updated = await client.query<GeneratedPlanRow>(
        `
          UPDATE generated_plans
          SET ${assignments.join(", ")}
          WHERE id = $1 AND user_id = $2
          RETURNING *
        `,
        values
      );

      return mapGeneratedPlan(updated.rows[0]);
    });
  }

  private async touchConversation(conversationId: string, userId: string) {
    await this.db.query(
      `
        UPDATE chat_conversations
        SET updated_at = now()
        WHERE id = $1 AND user_id = $2
      `,
      [conversationId, userId]
    );
  }
}

function conversationTitle(message: string) {
  const collapsed = message.replace(/\s+/g, " ").trim();
  return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed || "New conversation";
}

function artifactText(row: KnowledgeArtifactRow) {
  const payloadSummary = summarizePayload(row.payload);
  return `${row.platform} ${row.artifact_type} artifact ${row.external_id}.${payloadSummary ? ` ${payloadSummary}` : ""}`;
}

function summarizePayload(payload: JsonRecord) {
  if (typeof payload.summary === "string") {
    return payload.summary;
  }

  if (typeof payload.url === "string") {
    return payload.url;
  }

  if (Array.isArray(payload.commits)) {
    return `Contains ${payload.commits.length} commit records.`;
  }

  if (typeof payload.postText === "string") {
    return payload.postText;
  }

  return "";
}

function mapConversation(row: ConversationRow): ChatConversationRecord {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapMessage(row: MessageRow): ChatMessageRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    userId: row.user_id,
    role: row.role,
    content: row.content,
    intent: row.intent,
    payload: row.payload,
    createdAt: toIso(row.created_at)
  };
}

function mapGeneratedPlan(row: GeneratedPlanRow): GeneratedPlanRecord {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    runId: row.run_id,
    userId: row.user_id,
    version: row.version,
    status: row.status,
    plan: row.plan,
    summary: row.summary,
    model: row.model,
    approvedAt: row.approved_at ? toIso(row.approved_at) : null,
    approvedBy: row.approved_by,
    rejectedAt: row.rejected_at ? toIso(row.rejected_at) : null,
    rejectedBy: row.rejected_by,
    rejectionReason: row.rejection_reason,
    cancelledAt: row.cancelled_at ? toIso(row.cancelled_at) : null,
    cancelledBy: row.cancelled_by,
    cancellationReason: row.cancellation_reason,
    approvalMetadata: row.approval_metadata ?? {},
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function boundedLimit(value: number | undefined, min: number, max: number, fallback: number) {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(Math.max(Math.trunc(value), min), max);
}
