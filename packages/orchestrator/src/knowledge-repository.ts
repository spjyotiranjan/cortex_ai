import { createHash, randomUUID } from "node:crypto";
import type { JsonValue, KnowledgeContextItem, Platform } from "@cortex/shared";
import type { QueryResultRow } from "pg";
import type { Database } from "./database";
import type { EmbeddingProvider } from "./embedding-provider";
import { ResourceContextRepository, type UserResourceContext } from "./resource-context";

type JsonRecord = Record<string, JsonValue>;
type SourceRecordType =
  | "conversation_message"
  | "saga_run"
  | "saga_step"
  | "platform_artifact"
  | "platform_snapshot"
  | "chat_conversation"
  | "user_correction"
  | "resource_context";
export type MemoryCategory =
  | "preference"
  | "professional_profile"
  | "workflow_pattern"
  | "milestone"
  | "platform_fact"
  | "correction"
  | "general";
export type KnowledgeStatus = "active" | "disabled" | "deleted" | "merged";
export type KnowledgeEntityType =
  | "user"
  | "connected_account"
  | "repository"
  | "commit"
  | "linkedin_post"
  | "google_sheet_row"
  | "saga_run"
  | "saga_step"
  | "chat_conversation"
  | "tool"
  | "memory"
  | "platform_snapshot"
  | "connected_resource"
  | "artifact"
  | "preference"
  | "milestone";
type EmbeddingOwnerType = "source_record" | "memory" | "knowledge_entity" | "platform_snapshot";
type AuditEventType =
  | "source_indexed"
  | "memory_extracted"
  | "memory_edited"
  | "memory_disabled"
  | "memory_deleted"
  | "memory_merged"
  | "memory_reindexed"
  | "entity_indexed"
  | "entity_edited"
  | "entity_disabled"
  | "entity_deleted"
  | "entity_reindexed"
  | "relation_indexed"
  | "snapshot_indexed"
  | "embedding_indexed"
  | "embedding_skipped"
  | "embedding_failed"
  | "knowledge_retrieved";

const VECTOR_DIMENSIONS = 1536;

interface SourceRecordRow extends QueryResultRow {
  id: string;
  user_id: string;
  source_type: SourceRecordType;
  source_id: string;
  platform: Platform | null;
  title: string;
  url: string | null;
  content: string;
  content_hash: string;
  payload: JsonRecord;
  freshness_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface MemoryRow extends QueryResultRow {
  id: string;
  user_id: string;
  source_record_id: string;
  category: MemoryCategory;
  status: KnowledgeStatus;
  content: string;
  summary: string;
  confidence: string | number;
  content_hash: string;
  payload: JsonRecord;
  created_at: Date;
  updated_at: Date;
}

interface EntityRow extends QueryResultRow {
  id: string;
  user_id: string;
  entity_type: KnowledgeEntityType;
  status: KnowledgeStatus;
  platform: Platform | null;
  name: string;
  normalized_key: string;
  summary: string;
  source_record_id: string | null;
  confidence: string | number;
  payload: JsonRecord;
  created_at: Date;
  updated_at: Date;
}

interface RelationRow extends QueryResultRow {
  id: string;
  user_id: string;
  from_entity_id: string;
  relation_type: string;
  to_entity_id: string;
  source_record_id: string | null;
  status: KnowledgeStatus;
  confidence: string | number;
  payload: JsonRecord;
  created_at: Date;
  updated_at: Date;
}

interface SnapshotRow extends QueryResultRow {
  id: string;
  user_id: string;
  platform: Platform;
  subject_type: string;
  subject_id: string;
  metric_name: string;
  metric_value: JsonRecord;
  captured_at: Date;
  source_record_id: string | null;
  payload: JsonRecord;
  created_at: Date;
}

interface ChatMessageIndexRow extends QueryResultRow {
  id: string;
  conversation_id: string;
  user_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  intent: string | null;
  payload: JsonRecord;
  created_at: Date;
}

interface ChatConversationIndexRow extends QueryResultRow {
  id: string;
  user_id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
  message_count: string | number;
  latest_message: string | null;
  latest_intent: string | null;
}

interface GeneratedPlanIndexRow extends QueryResultRow {
  id: string;
  conversation_id: string;
  message_id: string;
  run_id: string | null;
  user_id: string;
  version: number;
  status: string;
  summary: string;
  plan: JsonRecord;
  model: string | null;
  created_at: Date;
  updated_at: Date;
}

interface SagaRunIndexRow extends QueryResultRow {
  id: string;
  user_id: string;
  command: string;
  context: JsonRecord;
  status: string;
  plan: JsonRecord | null;
  last_error: JsonRecord | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

interface SagaStepIndexRow extends QueryResultRow {
  run_id: string;
  id: string;
  step_order: number;
  platform: Platform;
  action: string;
  status: string;
  attempts: number;
  depends_on: string[];
  idempotency_key: string;
  input: JsonRecord;
  output: JsonRecord | null;
  error: JsonRecord | null;
  retry_policy: JsonRecord;
  next_retry_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ArtifactIndexRow extends QueryResultRow {
  id: string;
  user_id: string;
  run_id: string;
  step_id: string | null;
  platform: Platform;
  artifact_type: string;
  external_id: string;
  url: string | null;
  idempotency_key: string | null;
  payload: JsonRecord;
  created_at: Date;
  updated_at: Date;
  run_command: string;
  run_status: string;
}

interface GraphEntityRow extends EntityRow {
  source_type: SourceRecordType | null;
  source_id: string | null;
  source_title: string | null;
  source_url: string | null;
  source_content: string | null;
  source_payload: JsonRecord | null;
  source_freshness_at: Date | null;
}

interface EmbeddingRow extends QueryResultRow {
  owner_type: EmbeddingOwnerType;
  owner_id: string;
  score: string | number;
}

export interface KnowledgeSourceRecord {
  id: string;
  userId: string;
  sourceType: SourceRecordType;
  sourceId: string;
  platform: Platform | null;
  title: string;
  url: string | null;
  content: string;
  contentHash: string;
  payload: JsonRecord;
  freshnessAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserMemoryRecord {
  id: string;
  userId: string;
  sourceRecordId: string;
  category: MemoryCategory;
  status: KnowledgeStatus;
  content: string;
  summary: string;
  confidence: number;
  payload: JsonRecord;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeEntityRecord {
  id: string;
  userId: string;
  entityType: KnowledgeEntityType;
  status: KnowledgeStatus;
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

export interface KnowledgeRelationRecord {
  id: string;
  userId: string;
  fromEntityId: string;
  relationType: string;
  toEntityId: string;
  sourceRecordId: string | null;
  status: KnowledgeStatus;
  confidence: number;
  payload: JsonRecord;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformMetricSnapshotRecord {
  id: string;
  userId: string;
  platform: Platform;
  subjectType: string;
  subjectId: string;
  metricName: string;
  metricValue: JsonRecord;
  capturedAt: string;
  sourceRecordId: string | null;
  payload: JsonRecord;
  createdAt: string;
}

export interface KnowledgeSearchResult extends KnowledgeContextItem {
  score?: number;
  ownerType?: EmbeddingOwnerType | "knowledge_entity";
  ownerId?: string;
}

export interface KnowledgeRefreshResult {
  userId: string;
  indexedAt: string;
  sourceRecords: number;
  memories: number;
  entities: number;
  relations: number;
  snapshots: number;
}

export interface KnowledgeGraphNode {
  id: string;
  entityId: string;
  type: string;
  label: string;
  summary: string;
  description: string;
  platform: Platform | null;
  status: KnowledgeStatus;
  sourceRecordId: string | null;
  sourceType: SourceRecordType | null;
  sourceId: string | null;
  payload: JsonRecord;
  runId?: string;
  conversationId?: string;
  artifactId?: string;
  url?: string | null;
  updatedAt: string;
  confidence: number;
}

export interface KnowledgeGraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
  label: string;
  description: string;
  contextSummary: string;
  status: KnowledgeStatus;
  confidence: number;
  sourceRecordId: string | null;
  payload: JsonRecord;
}

export interface KnowledgeGraphResponse {
  userId: string;
  generatedAt: string;
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  stats: {
    nodes: number;
    edges: number;
    byType: Record<string, number>;
  };
}

export interface ChatMessageForKnowledge {
  id: string;
  conversationId: string;
  userId: string;
  role: "user" | "assistant" | "system";
  content: string;
  intent?: string | null;
  payload?: JsonRecord;
  createdAt?: string;
}

interface MemoryCandidate {
  category: MemoryCategory;
  content: string;
  summary: string;
  confidence: number;
  payload?: JsonRecord;
}

interface EntityCandidate {
  entityType: KnowledgeEntityType;
  platform?: Platform | null;
  name: string;
  normalizedKey: string;
  summary: string;
  confidence: number;
  payload?: JsonRecord;
}

interface RelationCandidate {
  fromEntityId: string;
  relationType: string;
  toEntityId: string;
  sourceRecordId?: string | null;
  confidence?: number;
  payload?: JsonRecord;
}

interface SnapshotCandidate {
  platform: Platform;
  subjectType: string;
  subjectId: string;
  metricName: string;
  metricValue: JsonRecord;
  capturedAt: string;
  payload?: JsonRecord;
}

export interface PlatformSnapshotIndexInput {
  userId: string;
  platform: Platform;
  subjectType: string;
  subjectId: string;
  metricName: string;
  metricValue: JsonRecord;
  capturedAt?: string;
  title?: string;
  content?: string;
  url?: string | null;
  payload?: JsonRecord;
}

export class KnowledgeRepository {
  private readonly resourceContextRepository: ResourceContextRepository;

  constructor(
    private readonly db: Database,
    private readonly embeddingProvider: EmbeddingProvider | null = null
  ) {
    this.resourceContextRepository = new ResourceContextRepository(db);
  }

  async indexChatMessage(input: ChatMessageForKnowledge) {
    const source = await this.upsertSourceRecord({
      userId: input.userId,
      sourceType: "conversation_message",
      sourceId: input.id,
      title: `${input.role} chat message`,
      content: input.content,
      payload: {
        conversationId: input.conversationId,
        role: input.role,
        intent: input.intent ?? null,
        ...(input.payload ?? {})
      },
      freshnessAt: input.createdAt ?? new Date().toISOString()
    });

    let memoryCount = 0;
    let entityCount = 0;
    for (const candidate of extractMemoryCandidates(input.content, input.role)) {
      const memory = await this.upsertMemory({
        userId: input.userId,
        sourceRecordId: source.id,
        ...candidate
      });
      if (memory.status === "active") {
        memoryCount += 1;
        await this.indexMemoryEntity(input.userId, memory);
        entityCount += 1;
      }

      if (candidate.category === "preference") {
        await this.upsertEntity({
          userId: input.userId,
          sourceRecordId: source.id,
          entityType: "preference",
          name: candidate.summary,
          normalizedKey: normalizedKey(`preference:${candidate.summary}`),
          summary: candidate.content,
          confidence: candidate.confidence,
          payload: candidate.payload ?? {}
        });
        entityCount += 1;
      }
    }

    return {
      sourceRecords: 1,
      memories: memoryCount,
      entities: entityCount,
      relations: 0,
      snapshots: 0
    };
  }

  async refreshUserKnowledge(userId: string, options: { limit?: number } = {}): Promise<KnowledgeRefreshResult> {
    const limit = boundedLimit(options.limit, 1, 200, Number(process.env.KNOWLEDGE_REFRESH_LIMIT ?? 40));
    const [messages, conversations, runs, artifacts, memories] = await Promise.all([
      this.listRecentChatMessages(userId, limit),
      this.listRecentChatConversations(userId, limit),
      this.listRecentRuns(userId, limit),
      this.listRecentArtifacts(userId, limit),
      this.listRecentMemories(userId, limit)
    ]);

    const totals = {
      sourceRecords: 0,
      memories: 0,
      entities: 0,
      relations: 0,
      snapshots: 0
    };

    for (const message of messages) {
      const indexed = await this.indexChatMessage({
        id: message.id,
        conversationId: message.conversation_id,
        userId: message.user_id,
        role: message.role,
        content: message.content,
        intent: message.intent,
        payload: message.payload,
        createdAt: toIso(message.created_at)
      });
      addCounts(totals, indexed);
    }

    for (const conversation of conversations) {
      const indexed = await this.indexChatConversation(userId, conversation.id);
      addCounts(totals, indexed);
    }

    for (const run of runs) {
      const indexed = await this.indexRunRow(run);
      addCounts(totals, indexed);
    }

    for (const artifact of artifacts) {
      const indexed = await this.indexArtifactRow(artifact);
      addCounts(totals, indexed);
    }

    for (const memory of memories) {
      const entity = await this.indexMemoryEntity(userId, mapMemory(memory));
      if (entity?.status === "active") {
        totals.entities += 1;
      }
    }

    const connectedResources = await this.indexConnectedResources(userId);
    addCounts(totals, connectedResources);

    return {
      userId,
      indexedAt: new Date().toISOString(),
      ...totals
    };
  }

  async buildKnowledgeContext(userId: string, options: { query?: string; limit?: number } = {}) {
    const results = await this.searchKnowledge(userId, options);
    return results.map(({ score: _score, ownerType: _ownerType, ownerId: _ownerId, ...item }) => item);
  }

  async retrieveGraphContextForChat(
    userId: string,
    query: string,
    options: { limit?: number } = {}
  ): Promise<KnowledgeContextItem[]> {
    const limit = boundedLimit(options.limit, 1, 80, Number(process.env.KNOWLEDGE_GRAPH_CONTEXT_LIMIT ?? 24));
    const graph = await this.listKnowledgeGraphForUser(userId, {
      query,
      status: "active",
      limit
    });
    const items = graphContextItemsFromGraph(graph, limit);
    await this.recordAudit({
      userId,
      eventType: "knowledge_retrieved",
      payload: {
        mode: "deterministic_graph",
        query,
        resultCount: items.length,
        nodeCount: graph.nodes.length,
        edgeCount: graph.edges.length
      }
    });
    return items;
  }

  async listKnowledgeGraphForUser(
    userId: string,
    options: { query?: string; status?: KnowledgeStatus; limit?: number } = {}
  ): Promise<KnowledgeGraphResponse> {
    const limit = boundedLimit(options.limit, 1, 500, 150);
    const query = options.query?.trim();
    const status = options.status ?? "active";
    const seedLimit = query ? Math.max(12, Math.ceil(limit * 0.55)) : limit;
    const seedRows = await this.listGraphSeedEntities(userId, {
      query,
      status,
      limit: seedLimit
    });
    const seedIds = seedRows.map((row) => row.id);
    const relationRows =
      seedIds.length > 0
        ? await this.listGraphRelationsAroundEntities(userId, seedIds, status, Math.max(limit * 3, 40))
        : [];
    const endpointIds = uniqueStrings(
      relationRows.flatMap((relation) => [relation.from_entity_id, relation.to_entity_id])
    );
    const missingIds = endpointIds.filter((id) => !seedIds.includes(id));
    const expandedRows =
      missingIds.length > 0 ? await this.listGraphEntitiesByIds(userId, missingIds, status, Math.max(0, limit - seedRows.length)) : [];
    const rows = dedupeBy([...seedRows, ...expandedRows], (row) => row.id).slice(0, limit);
    const includedIds = new Set(rows.map((row) => row.id));
    const nodes = rows.map(mapGraphNode);
    const edges = relationRows
      .filter((relation) => includedIds.has(relation.from_entity_id) && includedIds.has(relation.to_entity_id))
      .map(mapGraphEdge);

    return {
      userId,
      generatedAt: new Date().toISOString(),
      nodes,
      edges,
      stats: {
        nodes: nodes.length,
        edges: edges.length,
        byType: countBy(nodes, (node) => node.type)
      }
    };
  }

  async indexChatConversation(userId: string, conversationId: string): Promise<KnowledgeRefreshResult> {
    const conversation = await this.getChatConversationForUser(userId, conversationId);
    const totals = emptyRefreshTotals();
    if (!conversation) {
      return refreshResult(userId, totals);
    }

    const content = conversationContent(conversation);
    const source = await this.upsertSourceRecord({
      userId,
      sourceType: "chat_conversation",
      sourceId: conversation.id,
      title: conversation.title,
      content,
      payload: {
        conversationId: conversation.id,
        messageCount: Number(conversation.message_count),
        latestIntent: conversation.latest_intent,
        latestMessage: conversation.latest_message
      },
      freshnessAt: toIso(conversation.updated_at)
    });
    totals.sourceRecords += 1;

    const conversationEntity = await this.upsertEntity({
      userId,
      sourceRecordId: source.id,
      entityType: "chat_conversation",
      platform: "system",
      name: conversation.title,
      normalizedKey: normalizedKey(`chat_conversation:${conversation.id}`),
      summary: content,
      confidence: 1,
      payload: {
        conversationId: conversation.id,
        messageCount: Number(conversation.message_count),
        latestIntent: conversation.latest_intent
      }
    });
    if (conversationEntity.status === "active") {
      totals.entities += 1;
    }

    const [plans, memories] = await Promise.all([
      this.listGeneratedPlansForConversation(userId, conversation.id),
      this.listMemoriesForConversation(userId, conversation.id)
    ]);

    for (const plan of plans) {
      if (!plan.run_id) {
        continue;
      }

      const run = await this.getRunForUser(userId, plan.run_id);
      if (run) {
        const indexedRun = await this.indexRunRow(run);
        addCounts(totals, indexedRun);
      }

      const runEntity = await this.findEntityByNormalizedKey(userId, "saga_run", normalizedKey(`saga_run:${plan.run_id}`));
      if (runEntity && conversationEntity.status === "active" && runEntity.status === "active") {
        await this.upsertRelation({
          userId,
          fromEntityId: conversationEntity.id,
          relationType: "created_run",
          toEntityId: runEntity.id,
          sourceRecordId: source.id,
          confidence: 0.96,
          payload: relationPayload({
            label: "created run",
            description: `Conversation "${conversation.title}" created workflow run ${plan.run_id}.`,
            contextSummary: `Conversation "${conversation.title}" generated run ${plan.run_id} from the user's request.`,
            operation: "chat_generated_execution_plan",
            reason: "Planner classified the chat turn as an execution-plan request.",
            source: "generated_plans",
            conversationId: conversation.id,
            messageId: plan.message_id,
            runId: plan.run_id,
            planId: plan.id,
            planVersion: plan.version
          })
        });
        totals.relations += 1;
      }
    }

    for (const memory of memories) {
      const memoryRecord = mapMemory(memory);
      const memoryEntity = await this.indexMemoryEntity(userId, memoryRecord);
      if (memoryEntity?.status === "active") {
        totals.entities += 1;
      }
      if (conversationEntity.status === "active" && memoryEntity?.status === "active") {
        await this.upsertRelation({
          userId,
          fromEntityId: conversationEntity.id,
          relationType: "extracted_memory",
          toEntityId: memoryEntity.id,
          sourceRecordId: memory.source_record_id,
          confidence: memoryRecord.confidence,
          payload: relationPayload({
            label: "extracted memory",
            description: `Conversation "${conversation.title}" extracted memory "${memoryRecord.summary}".`,
            contextSummary: `Memory "${memoryRecord.summary}" was extracted from conversation "${conversation.title}".`,
            operation: "memory_extraction",
            reason: stringValue(memoryRecord.payload.extractionRule) ?? "Automatic memory extraction matched conversation content.",
            source: "user_memories",
            conversationId: conversation.id,
            memoryId: memoryRecord.id
          })
        });
        totals.relations += 1;
      }
    }

    return refreshResult(userId, totals);
  }

  async indexRunTools(input: { userId: string; runId: string }): Promise<KnowledgeRefreshResult> {
    const run = await this.getRunForUser(input.userId, input.runId);
    if (!run) {
      return refreshResult(input.userId, emptyRefreshTotals());
    }

    const indexed = await this.indexRunRow(run);
    return refreshResult(input.userId, indexed);
  }

  async indexConnectedResources(userId: string): Promise<KnowledgeRefreshResult> {
    const context = await this.resourceContextRepository.buildUserResourceContext(userId);
    const totals = emptyRefreshTotals();
    const source = await this.upsertSourceRecord({
      userId,
      sourceType: "resource_context",
      sourceId: "connected_resources",
      title: "Connected resources",
      content: connectedResourcesText(context),
      payload: toJsonRecord(context),
      freshnessAt: context.generatedAt
    });
    totals.sourceRecords += 1;

    const connectionEntities: KnowledgeEntityRecord[] = [];
    for (const connection of [
      ...context.resources.github.connections,
      ...context.resources.google.connections,
      ...context.resources.linkedin.connections
    ]) {
      const entity = await this.upsertEntity({
        userId,
        sourceRecordId: source.id,
        entityType: "connected_account",
        platform: connection.platform,
        name: `${connection.platform} ${connection.externalAccountLogin}`,
        normalizedKey: normalizedKey(`connected_account:${connection.platform}:${connection.id}`),
        summary: `${connection.platform} account ${connection.externalAccountLogin} is ${connection.status}.`,
        confidence: 1,
        payload: {
          connectionId: connection.id,
          externalAccountId: connection.externalAccountId,
          externalAccountLogin: connection.externalAccountLogin,
          scopes: connection.scopes,
          status: connection.status
        }
      });
      connectionEntities.push(entity);
      if (entity.status === "active") {
        totals.entities += 1;
      }
    }

    const resources = connectedResourceCandidates(context);
    for (const resource of resources) {
      const entity = await this.upsertEntity({
        userId,
        sourceRecordId: source.id,
        ...resource.entity
      });
      if (entity.status === "active") {
        totals.entities += 1;
      }

      for (const connection of connectionEntities.filter((candidate) => candidate.platform === resource.entity.platform)) {
        if (connection.status !== "active" || entity.status !== "active") {
          continue;
        }
        await this.upsertRelation({
          userId,
          fromEntityId: connection.id,
          relationType: "has_connected_resource",
          toEntityId: entity.id,
          sourceRecordId: source.id,
          confidence: 0.88,
          payload: relationPayload({
            label: "has resource",
            description: `${connection.name} exposes ${entity.name} as a connected resource.`,
            contextSummary: `${entity.name} is available through ${connection.name}.`,
            operation: "resource_sync",
            reason: `Resource was discovered from ${resource.resourceSource}.`,
            source: "resource_context",
            connectionId: stringValue(connection.payload.connectionId),
            resourceId: stringValue(resource.entity.payload?.resourceId) ?? entity.normalizedKey
          })
        });
        totals.relations += 1;
      }
    }

    return refreshResult(userId, totals);
  }

  async searchKnowledge(
    userId: string,
    options: { query?: string; limit?: number } = {}
  ): Promise<KnowledgeSearchResult[]> {
    const limit = boundedLimit(options.limit, 1, 50, Number(process.env.KNOWLEDGE_CONTEXT_LIMIT ?? 16));
    const query = options.query?.trim();

    if (query && this.embeddingProvider) {
      const semantic = await this.semanticSearch(userId, query, limit);
      if (semantic.length > 0) {
        await this.recordAudit({
          userId,
          eventType: "knowledge_retrieved",
          payload: {
            mode: "semantic",
            query,
            resultCount: semantic.length
          }
        });
        return semantic;
      }
    }

    const recent = await this.recentKnowledge(userId, limit);
    await this.recordAudit({
      userId,
      eventType: "knowledge_retrieved",
      payload: {
        mode: query ? "recent_fallback" : "recent",
        query: query ?? null,
        resultCount: recent.length
      }
    });
    return recent;
  }

  async listMemoriesForUser(userId: string, options: { status?: KnowledgeStatus; limit?: number } = {}) {
    const limit = boundedLimit(options.limit, 1, 200, 50);
    const result = await this.db.query<MemoryRow>(
      `
        SELECT *
        FROM user_memories
        WHERE user_id = $1
          AND ($2::text IS NULL OR status = $2)
        ORDER BY updated_at DESC
        LIMIT $3
      `,
      [userId, options.status ?? null, limit]
    );

    return result.rows.map(mapMemory);
  }

  async getMemoryForUser(userId: string, memoryId: string) {
    const result = await this.db.query<MemoryRow>(
      "SELECT * FROM user_memories WHERE id = $1 AND user_id = $2",
      [memoryId, userId]
    );
    return result.rows[0] ? mapMemory(result.rows[0]) : null;
  }

  async updateMemoryForUser(
    userId: string,
    memoryId: string,
    patch: { content?: string; summary?: string; category?: MemoryCategory; status?: KnowledgeStatus }
  ) {
    const current = await this.getMemoryForUser(userId, memoryId);
    if (!current) {
      return null;
    }

    const content = patch.content?.trim() || current.content;
    const summary = patch.summary?.trim() || summarizeText(content);
    const category = patch.category ?? current.category;
    const status = patch.status ?? current.status;
    const result = await this.db.query<MemoryRow>(
      `
        UPDATE user_memories
        SET content = $3,
            summary = $4,
            category = $5,
            status = $6,
            content_hash = $7
        WHERE id = $1 AND user_id = $2
        RETURNING *
      `,
      [memoryId, userId, content, summary, category, status, hashText(content)]
    );

    const updated = mapMemory(result.rows[0]);
    await this.tryIndexEmbedding("memory", updated.id, userId, content, updated.sourceRecordId);
    await this.recordAudit({
      userId,
      memoryId,
      sourceRecordId: updated.sourceRecordId,
      eventType: status === "disabled" ? "memory_disabled" : status === "deleted" ? "memory_deleted" : "memory_edited",
      payload: {
        patch: removeUndefined(patch)
      }
    });
    return updated;
  }

  async deleteMemoryForUser(userId: string, memoryId: string) {
    return this.updateMemoryForUser(userId, memoryId, { status: "deleted" });
  }

  async reindexMemoryForUser(userId: string, memoryId: string) {
    const memory = await this.getMemoryForUser(userId, memoryId);
    if (!memory) {
      return null;
    }

    await this.tryIndexEmbedding("memory", memory.id, userId, memory.content, memory.sourceRecordId, true);
    await this.recordAudit({
      userId,
      memoryId,
      sourceRecordId: memory.sourceRecordId,
      eventType: "memory_reindexed",
      payload: {
        embeddingModel: this.embeddingProvider?.model ?? null
      }
    });
    return memory;
  }

  async mergeMemoriesForUser(userId: string, memoryIds: string[], content?: string) {
    const uniqueMemoryIds = Array.from(new Set(memoryIds.filter(Boolean)));
    if (uniqueMemoryIds.length < 2) {
      throw new Error("At least two memories are required to merge.");
    }

    const memoriesResult = await this.db.query<MemoryRow>(
      `
        SELECT *
        FROM user_memories
        WHERE user_id = $1
          AND id = ANY($2::text[])
          AND status = 'active'
        ORDER BY updated_at DESC
      `,
      [userId, uniqueMemoryIds]
    );
    if (memoriesResult.rows.length !== uniqueMemoryIds.length) {
      throw new Error("One or more memories are not active or do not belong to the user.");
    }

    const mergedContent =
      content?.trim() ||
      memoriesResult.rows
        .map((memory) => memory.content)
        .join(" ");
    const source = await this.upsertSourceRecord({
      userId,
      sourceType: "user_correction",
      sourceId: `memory_merge:${uniqueMemoryIds.sort().join(":")}`,
      title: "Merged memory",
      content: mergedContent,
      payload: {
        mergedMemoryIds: uniqueMemoryIds
      },
      freshnessAt: new Date().toISOString()
    });
    const merged = await this.upsertMemory({
      userId,
      sourceRecordId: source.id,
      category: mostCommon(memoriesResult.rows.map((row) => row.category)),
      content: mergedContent,
      summary: summarizeText(mergedContent),
      confidence: 0.86,
      payload: {
        mergedMemoryIds: uniqueMemoryIds
      }
    });

    await this.db.query(
      `
        UPDATE user_memories
        SET status = 'merged'
        WHERE user_id = $1
          AND id = ANY($2::text[])
      `,
      [userId, uniqueMemoryIds]
    );
    await this.recordAudit({
      userId,
      memoryId: merged.id,
      sourceRecordId: source.id,
      eventType: "memory_merged",
      payload: {
        mergedMemoryIds: uniqueMemoryIds
      }
    });

    return merged;
  }

  async listEntitiesForUser(userId: string, options: { status?: KnowledgeStatus; limit?: number } = {}) {
    const limit = boundedLimit(options.limit, 1, 200, 50);
    const result = await this.db.query<EntityRow>(
      `
        SELECT *
        FROM knowledge_entities
        WHERE user_id = $1
          AND ($2::text IS NULL OR status = $2)
        ORDER BY updated_at DESC
        LIMIT $3
      `,
      [userId, options.status ?? null, limit]
    );

    return result.rows.map(mapEntity);
  }

  async getEntityForUser(userId: string, entityId: string) {
    const [entityResult, relationResult] = await Promise.all([
      this.db.query<EntityRow>("SELECT * FROM knowledge_entities WHERE id = $1 AND user_id = $2", [entityId, userId]),
      this.db.query<RelationRow>(
        `
          SELECT *
          FROM knowledge_relations
          WHERE user_id = $1
            AND (from_entity_id = $2 OR to_entity_id = $2)
          ORDER BY updated_at DESC
          LIMIT 100
        `,
        [userId, entityId]
      )
    ]);

    const entity = entityResult.rows[0] ? mapEntity(entityResult.rows[0]) : null;
    if (!entity) {
      return null;
    }

    return {
      entity,
      relations: relationResult.rows.map(mapRelation)
    };
  }

  async updateEntityForUser(
    userId: string,
    entityId: string,
    patch: { summary?: string; status?: KnowledgeStatus }
  ) {
    const current = await this.getEntityForUser(userId, entityId);
    if (!current) {
      return null;
    }

    const summary = patch.summary?.trim() || current.entity.summary;
    const status = patch.status ?? current.entity.status;
    const result = await this.db.query<EntityRow>(
      `
        UPDATE knowledge_entities
        SET summary = $3,
            status = $4
        WHERE id = $1 AND user_id = $2
        RETURNING *
      `,
      [entityId, userId, summary, status]
    );
    const updated = mapEntity(result.rows[0]);
    await this.tryIndexEmbedding("knowledge_entity", updated.id, userId, entityText(updated), updated.sourceRecordId ?? undefined);
    await this.recordAudit({
      userId,
      sourceRecordId: updated.sourceRecordId ?? undefined,
      eventType: status === "disabled" ? "entity_disabled" : status === "deleted" ? "entity_deleted" : "entity_edited",
      payload: {
        entityId,
        patch: removeUndefined(patch)
      }
    });
    return updated;
  }

  async reindexEntityForUser(userId: string, entityId: string) {
    const current = await this.getEntityForUser(userId, entityId);
    if (!current) {
      return null;
    }

    await this.tryIndexEmbedding(
      "knowledge_entity",
      current.entity.id,
      userId,
      entityText(current.entity),
      current.entity.sourceRecordId ?? undefined,
      true
    );
    await this.recordAudit({
      userId,
      sourceRecordId: current.entity.sourceRecordId ?? undefined,
      eventType: "entity_reindexed",
      payload: {
        entityId,
        embeddingModel: this.embeddingProvider?.model ?? null
      }
    });
    return current.entity;
  }

  async listSnapshotsForUser(userId: string, options: { limit?: number } = {}) {
    const limit = boundedLimit(options.limit, 1, 200, 50);
    const result = await this.db.query<SnapshotRow>(
      `
        SELECT *
        FROM platform_metric_snapshots
        WHERE user_id = $1
        ORDER BY captured_at DESC
        LIMIT $2
      `,
      [userId, limit]
    );
    return result.rows.map(mapSnapshot);
  }

  async indexPlatformSnapshot(input: PlatformSnapshotIndexInput) {
    const capturedAt = input.capturedAt ?? new Date().toISOString();
    const sourceId = `${input.platform}:${input.subjectType}:${input.subjectId}:${input.metricName}:${capturedAt}`;
    const title =
      input.title ?? `${input.platform} ${input.subjectType} ${input.subjectId} ${input.metricName}`;
    const content =
      input.content ??
      `${title}: ${JSON.stringify(input.metricValue)}. Source captured at ${capturedAt}.`;
    const source = await this.upsertSourceRecord({
      userId: input.userId,
      sourceType: "platform_snapshot",
      sourceId,
      platform: input.platform,
      title,
      url: input.url ?? null,
      content,
      payload: input.payload ?? {},
      freshnessAt: capturedAt
    });
    const snapshot = await this.upsertSnapshot({
      userId: input.userId,
      sourceRecordId: source.id,
      platform: input.platform,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      metricName: input.metricName,
      metricValue: input.metricValue,
      capturedAt,
      payload: input.payload ?? {}
    });
    await this.upsertEntity({
      userId: input.userId,
      sourceRecordId: source.id,
      entityType: "platform_snapshot",
      platform: input.platform,
      name: title,
      normalizedKey: normalizedKey(`platform_snapshot:${input.platform}:${input.subjectType}:${input.subjectId}:${input.metricName}`),
      summary: content,
      confidence: 0.9,
      payload: {
        snapshotId: snapshot.id,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        metricName: input.metricName,
        metricValue: input.metricValue,
        ...(input.payload ?? {})
      }
    });

    return snapshot;
  }

  private async indexRunRow(run: SagaRunIndexRow) {
    const planSummary = stringValue(run.plan?.summary);
    const content = `Run ${run.id}: ${run.command}. Status: ${run.status}.${planSummary ? ` Plan: ${planSummary}.` : ""}`;
    const source = await this.upsertSourceRecord({
      userId: run.user_id,
      sourceType: "saga_run",
      sourceId: run.id,
      title: `Run ${run.id}`,
      content,
      payload: {
        command: run.command,
        context: run.context,
        status: run.status,
        plan: run.plan,
        lastError: run.last_error
      },
      freshnessAt: toIso(run.updated_at)
    });

    const runEntity = await this.upsertEntity({
      userId: run.user_id,
      sourceRecordId: source.id,
      entityType: "saga_run",
      name: run.id,
      normalizedKey: normalizedKey(`saga_run:${run.id}`),
      summary: content,
      confidence: 1,
      payload: {
        runId: run.id,
        command: run.command,
        status: run.status,
        planSummary,
        completedAt: run.completed_at ? toIso(run.completed_at) : null
      }
    });

    let sourceRecords = 1;
    let memories = 0;
    let entities = 1;
    let relations = 0;
    let snapshots = 0;
    if (run.status === "COMPLETED") {
      await this.upsertMemory({
        userId: run.user_id,
        sourceRecordId: source.id,
        category: "milestone",
        content: `Completed workflow: ${planSummary ?? run.command}`,
        summary: planSummary ?? summarizeText(run.command),
        confidence: 0.88,
        payload: {
          runId: run.id,
          completedAt: run.completed_at ? toIso(run.completed_at) : null
        }
      });
      memories += 1;

      const milestoneEntity = await this.upsertEntity({
        userId: run.user_id,
        sourceRecordId: source.id,
        entityType: "milestone",
        name: planSummary ?? run.command,
        normalizedKey: normalizedKey(`milestone:${planSummary ?? run.command}`),
        summary: `Milestone from completed run ${run.id}: ${planSummary ?? run.command}`,
        confidence: 0.82,
        payload: {
          runId: run.id
        }
      });
      entities += 1;
      await this.upsertRelation({
        userId: run.user_id,
        fromEntityId: runEntity.id,
        relationType: "produced_milestone",
        toEntityId: milestoneEntity.id,
        sourceRecordId: source.id,
        confidence: 0.9,
        payload: relationPayload({
          label: "produced milestone",
          description: `Run ${run.id} produced milestone "${planSummary ?? run.command}".`,
          contextSummary: `Run ${run.id} completed and produced milestone "${planSummary ?? run.command}".`,
          operation: "run_completed",
          reason: "Saga run reached COMPLETED status.",
          source: "saga_runs",
          runId: run.id
        })
      });
      relations += 1;
    }

    const toolGraph = await this.indexRunToolsForRun(run, runEntity, source.id);
    sourceRecords += toolGraph.sourceRecords;
    memories += toolGraph.memories;
    entities += toolGraph.entities;
    relations += toolGraph.relations;
    snapshots += toolGraph.snapshots;

    return {
      sourceRecords,
      memories,
      entities,
      relations,
      snapshots
    };
  }

  private async indexArtifactRow(artifact: ArtifactIndexRow) {
    const content = artifactText(artifact);
    const source = await this.upsertSourceRecord({
      userId: artifact.user_id ?? "",
      sourceType: "platform_artifact",
      sourceId: artifact.id,
      platform: artifact.platform,
      title: `${artifact.platform} ${artifact.artifact_type}`,
      url: artifact.url,
      content,
      payload: {
        runId: artifact.run_id,
        stepId: artifact.step_id,
        artifactType: artifact.artifact_type,
        externalId: artifact.external_id,
        idempotencyKey: artifact.idempotency_key,
        payload: artifact.payload,
        runCommand: artifact.run_command,
        runStatus: artifact.run_status
      },
      freshnessAt: toIso(artifact.updated_at)
    });

    const artifactEntity = await this.upsertEntity({
      userId: artifact.user_id ?? "",
      sourceRecordId: source.id,
      entityType: "artifact",
      platform: artifact.platform,
      name: `${artifact.platform} ${artifact.artifact_type} ${artifact.external_id}`,
      normalizedKey: normalizedKey(`artifact:${artifact.platform}:${artifact.artifact_type}:${artifact.external_id}`),
      summary: content,
      confidence: 1,
      payload: {
        artifactId: artifact.id,
        runId: artifact.run_id,
        url: artifact.url
      }
    });

    const platformEntities = artifactEntities(artifact);
    const snapshots = artifactSnapshots(artifact);
    let entities = 1;
    let relations = 0;
    for (const candidate of platformEntities) {
      const entity = await this.upsertEntity({
        userId: artifact.user_id ?? "",
        sourceRecordId: source.id,
        ...candidate
      });
      entities += 1;
      await this.upsertRelation({
        userId: artifact.user_id ?? "",
        fromEntityId: artifactEntity.id,
        relationType: "describes",
        toEntityId: entity.id,
        sourceRecordId: source.id,
        confidence: 0.82,
        payload: relationPayload({
          label: "describes",
          description: `${artifactEntity.name} describes ${entity.name}.`,
          contextSummary: `Artifact ${artifact.id} describes ${entity.name} from ${artifact.platform}.`,
          operation: "artifact_indexing",
          reason: `The ${artifact.platform} artifact payload included ${entity.entityType} context.`,
          source: "platform_artifacts",
          runId: artifact.run_id,
          stepId: artifact.step_id,
          artifactId: artifact.id,
          repositoryFullName: entity.entityType === "repository" ? entity.name : undefined
        })
      });
      relations += 1;
    }

    for (const snapshot of snapshots) {
      await this.upsertSnapshot({
        userId: artifact.user_id ?? "",
        sourceRecordId: source.id,
        ...snapshot
      });
    }

    let memories = 0;
    const memory = artifactMemoryCandidate(artifact);
    if (memory) {
      await this.upsertMemory({
        userId: artifact.user_id ?? "",
        sourceRecordId: source.id,
        ...memory
      });
      memories += 1;
    }

    return {
      sourceRecords: 1,
      memories,
      entities,
      relations,
      snapshots: snapshots.length
    };
  }

  private async indexRunToolsForRun(
    run: SagaRunIndexRow,
    runEntity: KnowledgeEntityRecord,
    runSourceRecordId: string
  ) {
    const totals = emptyRefreshTotals();
    const [steps, artifacts] = await Promise.all([
      this.listStepsForRun(run.user_id, run.id),
      this.listArtifactsForRun(run.user_id, run.id)
    ]);
    const artifactsByStep = groupBy(artifacts, (artifact) => artifact.step_id ?? "");

    for (const step of steps) {
      const stepSummary = stepText(run, step);
      const source = await this.upsertSourceRecord({
        userId: run.user_id,
        sourceType: "saga_step",
        sourceId: `${run.id}:${step.id}`,
        platform: step.platform,
        title: `${step.platform} ${step.action}`,
        content: stepSummary,
        payload: {
          runId: run.id,
          stepId: step.id,
          stepOrder: step.step_order,
          platform: step.platform,
          action: step.action,
          status: step.status,
          input: step.input,
          output: step.output,
          error: step.error,
          dependsOn: step.depends_on,
          idempotencyKey: step.idempotency_key
        },
        freshnessAt: toIso(step.updated_at)
      });
      totals.sourceRecords += 1;

      const toolEntity = await this.upsertEntity({
        userId: run.user_id,
        sourceRecordId: source.id,
        entityType: "tool",
        platform: step.platform,
        name: `${step.platform} ${step.action}`,
        normalizedKey: normalizedKey(`tool:${run.id}:${step.id}`),
        summary: stepSummary,
        confidence: 1,
        payload: {
          runId: run.id,
          stepId: step.id,
          stepOrder: step.step_order,
          platform: step.platform,
          action: step.action,
          status: step.status,
          attempts: step.attempts,
          dependsOn: step.depends_on,
          idempotencyKey: step.idempotency_key,
          input: step.input,
          output: step.output,
          error: step.error
        }
      });
      if (toolEntity.status === "active") {
        totals.entities += 1;
      }

      if (runEntity.status === "active" && toolEntity.status === "active") {
        await this.upsertRelation({
          userId: run.user_id,
          fromEntityId: runEntity.id,
          relationType: "executed_tool",
          toEntityId: toolEntity.id,
          sourceRecordId: source.id,
          confidence: 0.96,
          payload: relationPayload({
            label: "executed tool",
            description: `Run ${run.id} executed ${step.platform} ${step.action}.`,
            contextSummary: `Run ${run.id} executed tool ${step.platform} ${step.action} because the user asked: ${summarizeText(run.command)}`,
            operation: step.action,
            reason: summarizeText(run.command),
            source: "saga_steps",
            runId: run.id,
            stepId: step.id,
            status: step.status,
            planId: stringValue(asRecord(run.context.planReview).planId)
          })
        });
        totals.relations += 1;
      }

      for (const candidate of resourceEntitiesForStep(run, step)) {
        const resourceEntity = await this.upsertEntity({
          userId: run.user_id,
          sourceRecordId: source.id,
          ...candidate
        });
        if (resourceEntity.status === "active") {
          totals.entities += 1;
        }
        if (toolEntity.status !== "active" || resourceEntity.status !== "active") {
          continue;
        }

        const relationType = resourceEntity.entityType === "repository" ? "used_repository" : "used_resource";
        await this.upsertRelation({
          userId: run.user_id,
          fromEntityId: toolEntity.id,
          relationType,
          toEntityId: resourceEntity.id,
          sourceRecordId: source.id,
          confidence: 0.9,
          payload: relationPayload({
            label: relationType === "used_repository" ? "used repository" : "used resource",
            description: `${toolEntity.name} used ${resourceEntity.name}.`,
            contextSummary: `Tool ${toolEntity.name} used ${resourceEntity.name} while processing run ${run.id}.`,
            operation: step.action,
            reason: "The tool input or run context referenced this connected resource.",
            source: "saga_step_input",
            runId: run.id,
            stepId: step.id,
            repositoryFullName: resourceEntity.entityType === "repository" ? resourceEntity.name : undefined,
            resourceId: stringValue(resourceEntity.payload.resourceId) ?? resourceEntity.normalizedKey
          })
        });
        totals.relations += 1;
      }

      for (const artifact of artifactsByStep.get(step.id) ?? []) {
        const indexedArtifact = await this.indexArtifactRow(artifact);
        addCounts(totals, indexedArtifact);
        const artifactEntity = await this.findEntityByNormalizedKey(
          run.user_id,
          "artifact",
          normalizedKey(`artifact:${artifact.platform}:${artifact.artifact_type}:${artifact.external_id}`)
        );
        if (!artifactEntity || toolEntity.status !== "active" || artifactEntity.status !== "active") {
          continue;
        }
        await this.upsertRelation({
          userId: run.user_id,
          fromEntityId: toolEntity.id,
          relationType: "produced_artifact",
          toEntityId: artifactEntity.id,
          sourceRecordId: artifactEntity.sourceRecordId ?? source.id,
          confidence: 0.95,
          payload: relationPayload({
            label: "produced artifact",
            description: `${toolEntity.name} produced ${artifactEntity.name}.`,
            contextSummary: `Tool ${toolEntity.name} produced artifact ${artifactEntity.name} in run ${run.id}.`,
            operation: step.action,
            reason: "The Saga step persisted a platform artifact after execution.",
            source: "platform_artifacts",
            runId: run.id,
            stepId: step.id,
            artifactId: artifact.id
          })
        });
        totals.relations += 1;
      }
    }

    return totals;
  }

  private async indexMemoryEntity(userId: string, memory: UserMemoryRecord) {
    if (memory.status !== "active") {
      return null;
    }

    return this.upsertEntity({
      userId,
      sourceRecordId: memory.sourceRecordId,
      entityType: "memory",
      platform: "system",
      name: memory.summary,
      normalizedKey: normalizedKey(`memory:${memory.id}`),
      summary: memory.content,
      confidence: memory.confidence,
      payload: {
        memoryId: memory.id,
        category: memory.category,
        status: memory.status,
        ...memory.payload
      }
    });
  }

  private async upsertSourceRecord(input: {
    userId: string;
    sourceType: SourceRecordType;
    sourceId: string;
    platform?: Platform | null;
    title: string;
    url?: string | null;
    content: string;
    payload?: JsonRecord;
    freshnessAt?: string | null;
  }) {
    const content = normalizeText(input.content);
    const result = await this.db.query<SourceRecordRow>(
      `
        INSERT INTO knowledge_source_records (
          id,
          user_id,
          source_type,
          source_id,
          platform,
          title,
          url,
          content,
          content_hash,
          payload,
          freshness_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
        ON CONFLICT (user_id, source_type, source_id)
        DO UPDATE SET
          platform = EXCLUDED.platform,
          title = EXCLUDED.title,
          url = EXCLUDED.url,
          content = EXCLUDED.content,
          content_hash = EXCLUDED.content_hash,
          payload = EXCLUDED.payload,
          freshness_at = EXCLUDED.freshness_at
        RETURNING *
      `,
      [
        stableId("src", input.userId, input.sourceType, input.sourceId),
        input.userId,
        input.sourceType,
        input.sourceId,
        input.platform ?? null,
        input.title,
        input.url ?? null,
        content,
        hashText(content),
        input.payload ?? {},
        input.freshnessAt ?? null
      ]
    );
    const source = mapSourceRecord(result.rows[0]);
    await this.tryIndexEmbedding("source_record", source.id, input.userId, content, source.id);
    await this.recordAudit({
      userId: input.userId,
      sourceRecordId: source.id,
      eventType: "source_indexed",
      payload: {
        sourceType: source.sourceType,
        sourceId: source.sourceId
      }
    });
    return source;
  }

  private async upsertMemory(input: {
    userId: string;
    sourceRecordId: string;
    category: MemoryCategory;
    content: string;
    summary: string;
    confidence: number;
    payload?: JsonRecord;
  }) {
    const content = normalizeText(input.content);
    const result = await this.db.query<MemoryRow>(
      `
        INSERT INTO user_memories (
          id,
          user_id,
          source_record_id,
          category,
          status,
          content,
          summary,
          confidence,
          content_hash,
          payload
        )
        VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8, $9::jsonb)
        ON CONFLICT (user_id, source_record_id, content_hash)
        DO UPDATE SET
          category = EXCLUDED.category,
          content = EXCLUDED.content,
          summary = EXCLUDED.summary,
          confidence = GREATEST(user_memories.confidence, EXCLUDED.confidence),
          payload = user_memories.payload || EXCLUDED.payload
        RETURNING *
      `,
      [
        `mem_${randomUUID()}`,
        input.userId,
        input.sourceRecordId,
        input.category,
        content,
        input.summary,
        input.confidence,
        hashText(content),
        input.payload ?? {}
      ]
    );
    const memory = mapMemory(result.rows[0]);
    await this.tryIndexEmbedding("memory", memory.id, input.userId, content, input.sourceRecordId);
    await this.recordAudit({
      userId: input.userId,
      memoryId: memory.id,
      sourceRecordId: input.sourceRecordId,
      eventType: "memory_extracted",
      payload: {
        category: memory.category,
        confidence: memory.confidence
      }
    });
    return memory;
  }

  private async upsertEntity(input: {
    userId: string;
    sourceRecordId?: string | null;
    entityType: KnowledgeEntityType;
    platform?: Platform | null;
    name: string;
    normalizedKey: string;
    summary: string;
    confidence: number;
    payload?: JsonRecord;
  }) {
    const result = await this.db.query<EntityRow>(
      `
        INSERT INTO knowledge_entities (
          id,
          user_id,
          entity_type,
          status,
          platform,
          name,
          normalized_key,
          summary,
          source_record_id,
          confidence,
          payload
        )
        VALUES ($1, $2, $3, 'active', $4, $5, $6, $7, $8, $9, $10::jsonb)
        ON CONFLICT (user_id, entity_type, normalized_key)
        DO UPDATE SET
          status = CASE
            WHEN knowledge_entities.status IN ('disabled', 'deleted', 'merged') THEN knowledge_entities.status
            ELSE 'active'
          END,
          platform = COALESCE(EXCLUDED.platform, knowledge_entities.platform),
          name = EXCLUDED.name,
          summary = EXCLUDED.summary,
          source_record_id = COALESCE(EXCLUDED.source_record_id, knowledge_entities.source_record_id),
          confidence = GREATEST(knowledge_entities.confidence, EXCLUDED.confidence),
          payload = knowledge_entities.payload || EXCLUDED.payload
        RETURNING *
      `,
      [
        `ent_${randomUUID()}`,
        input.userId,
        input.entityType,
        input.platform ?? null,
        input.name,
        input.normalizedKey,
        input.summary,
        input.sourceRecordId ?? null,
        input.confidence,
        input.payload ?? {}
      ]
    );
    const entity = mapEntity(result.rows[0]);
    await this.tryIndexEmbedding("knowledge_entity", entity.id, input.userId, entityText(entity), input.sourceRecordId ?? undefined);
    await this.recordAudit({
      userId: input.userId,
      sourceRecordId: input.sourceRecordId ?? undefined,
      eventType: "entity_indexed",
      payload: {
        entityId: entity.id,
        entityType: entity.entityType,
        normalizedKey: entity.normalizedKey
      }
    });
    return entity;
  }

  private async upsertRelation(input: RelationCandidate & { userId: string }) {
    const result = await this.db.query<RelationRow>(
      `
        INSERT INTO knowledge_relations (
          id,
          user_id,
          from_entity_id,
          relation_type,
          to_entity_id,
          source_record_id,
          status,
          confidence,
          payload
        )
        VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8::jsonb)
        ON CONFLICT (user_id, from_entity_id, relation_type, to_entity_id, source_record_id)
        DO UPDATE SET
          status = 'active',
          confidence = GREATEST(knowledge_relations.confidence, EXCLUDED.confidence),
          payload = knowledge_relations.payload || EXCLUDED.payload
        RETURNING *
      `,
      [
        `rel_${randomUUID()}`,
        input.userId,
        input.fromEntityId,
        input.relationType,
        input.toEntityId,
        input.sourceRecordId ?? null,
        input.confidence ?? 0.7,
        input.payload ?? {}
      ]
    );
    const relation = mapRelation(result.rows[0]);
    await this.recordAudit({
      userId: input.userId,
      sourceRecordId: relation.sourceRecordId ?? undefined,
      eventType: "relation_indexed",
      payload: {
        relationId: relation.id,
        relationType: relation.relationType
      }
    });
    return relation;
  }

  private async upsertSnapshot(input: SnapshotCandidate & { userId: string; sourceRecordId?: string | null }) {
    const result = await this.db.query<SnapshotRow>(
      `
        INSERT INTO platform_metric_snapshots (
          id,
          user_id,
          platform,
          subject_type,
          subject_id,
          metric_name,
          metric_value,
          captured_at,
          source_record_id,
          payload
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb)
        ON CONFLICT (user_id, platform, subject_type, subject_id, metric_name, captured_at)
        DO UPDATE SET
          metric_value = EXCLUDED.metric_value,
          payload = platform_metric_snapshots.payload || EXCLUDED.payload,
          source_record_id = COALESCE(EXCLUDED.source_record_id, platform_metric_snapshots.source_record_id)
        RETURNING *
      `,
      [
        `snap_${randomUUID()}`,
        input.userId,
        input.platform,
        input.subjectType,
        input.subjectId,
        input.metricName,
        input.metricValue,
        input.capturedAt,
        input.sourceRecordId ?? null,
        input.payload ?? {}
      ]
    );
    const snapshot = mapSnapshot(result.rows[0]);
    await this.tryIndexEmbedding(
      "platform_snapshot",
      snapshot.id,
      input.userId,
      snapshotText(snapshot),
      snapshot.sourceRecordId ?? undefined
    );
    await this.recordAudit({
      userId: input.userId,
      sourceRecordId: input.sourceRecordId ?? undefined,
      eventType: "snapshot_indexed",
      payload: {
        snapshotId: snapshot.id,
        platform: snapshot.platform,
        metricName: snapshot.metricName
      }
    });
    return snapshot;
  }

  private async semanticSearch(userId: string, query: string, limit: number): Promise<KnowledgeSearchResult[]> {
    if (!this.embeddingProvider) {
      return [];
    }

    try {
      const embedding = await this.embeddingProvider.embedText(query);
      if (embedding.length !== VECTOR_DIMENSIONS) {
        await this.recordAudit({
          userId,
          eventType: "embedding_failed",
          payload: {
            reason: "dimension_mismatch",
            expected: VECTOR_DIMENSIONS,
            received: embedding.length
          }
        });
        return [];
      }

      const result = await this.db.query<EmbeddingRow>(
        `
          SELECT
            owner_type,
            owner_id,
            (1 - (embedding <=> $2::vector))::float8 AS score
          FROM memory_embeddings
          WHERE user_id = $1
          ORDER BY embedding <=> $2::vector
          LIMIT $3
        `,
        [userId, vectorLiteral(embedding), limit]
      );

      return this.contextItemsForEmbeddingRows(userId, result.rows, limit);
    } catch (error) {
      await this.recordAudit({
        userId,
        eventType: "embedding_failed",
        payload: {
          operation: "semantic_search",
          error: error instanceof Error ? error.message : String(error)
        }
      });
      return [];
    }
  }

  private async contextItemsForEmbeddingRows(userId: string, rows: EmbeddingRow[], limit: number) {
    const idsByType = groupEmbeddingIds(rows);
    const [memories, entities, sources, snapshots] = await Promise.all([
      idsByType.memory.length > 0
        ? this.db.query<MemoryRow>(
            `
              SELECT *
              FROM user_memories
              WHERE user_id = $1
                AND id = ANY($2::text[])
                AND status = 'active'
            `,
            [userId, idsByType.memory]
          )
        : Promise.resolve({ rows: [] as MemoryRow[] }),
      idsByType.knowledge_entity.length > 0
        ? this.db.query<EntityRow>(
            `
              SELECT *
              FROM knowledge_entities
              WHERE user_id = $1
                AND id = ANY($2::text[])
                AND status = 'active'
            `,
            [userId, idsByType.knowledge_entity]
          )
        : Promise.resolve({ rows: [] as EntityRow[] }),
      idsByType.source_record.length > 0
        ? this.db.query<SourceRecordRow>(
            `
              SELECT *
              FROM knowledge_source_records
              WHERE user_id = $1
                AND id = ANY($2::text[])
            `,
            [userId, idsByType.source_record]
          )
        : Promise.resolve({ rows: [] as SourceRecordRow[] }),
      idsByType.platform_snapshot.length > 0
        ? this.db.query<SnapshotRow>(
            `
              SELECT *
              FROM platform_metric_snapshots
              WHERE user_id = $1
                AND id = ANY($2::text[])
            `,
            [userId, idsByType.platform_snapshot]
          )
        : Promise.resolve({ rows: [] as SnapshotRow[] })
    ]);

    const byKey = new Map<string, KnowledgeSearchResult>();
    for (const memory of memories.rows.map(mapMemory)) {
      byKey.set(`memory:${memory.id}`, memoryContextItem(memory));
    }
    for (const entity of entities.rows.map(mapEntity)) {
      byKey.set(`knowledge_entity:${entity.id}`, entityContextItem(entity));
    }
    for (const source of sources.rows.map(mapSourceRecord)) {
      byKey.set(`source_record:${source.id}`, sourceContextItem(source));
    }
    for (const snapshot of snapshots.rows.map(mapSnapshot)) {
      byKey.set(`platform_snapshot:${snapshot.id}`, snapshotContextItem(snapshot));
    }

    return rows
      .map((row) => {
        const item = byKey.get(`${row.owner_type}:${row.owner_id}`);
        return item
          ? {
              ...item,
              score: Number(row.score),
              ownerType: row.owner_type,
              ownerId: row.owner_id
            }
          : null;
      })
      .filter(isDefined)
      .slice(0, limit);
  }

  private async recentKnowledge(userId: string, limit: number): Promise<KnowledgeSearchResult[]> {
    const perTypeLimit = Math.max(4, Math.ceil(limit / 3));
    const [memories, entities, snapshots, sources] = await Promise.all([
      this.db.query<MemoryRow>(
        `
          SELECT *
          FROM user_memories
          WHERE user_id = $1
            AND status = 'active'
          ORDER BY updated_at DESC
          LIMIT $2
        `,
        [userId, perTypeLimit]
      ),
      this.db.query<EntityRow>(
        `
          SELECT *
          FROM knowledge_entities
          WHERE user_id = $1
            AND status = 'active'
          ORDER BY updated_at DESC
          LIMIT $2
        `,
        [userId, perTypeLimit]
      ),
      this.db.query<SnapshotRow>(
        `
          SELECT *
          FROM platform_metric_snapshots
          WHERE user_id = $1
          ORDER BY captured_at DESC
          LIMIT $2
        `,
        [userId, perTypeLimit]
      ),
      this.db.query<SourceRecordRow>(
        `
          SELECT *
          FROM knowledge_source_records
          WHERE user_id = $1
          ORDER BY updated_at DESC
          LIMIT $2
        `,
        [userId, perTypeLimit]
      )
    ]);

    return [
      ...memories.rows.map((row) => memoryContextItem(mapMemory(row))),
      ...entities.rows.map((row) => entityContextItem(mapEntity(row))),
      ...snapshots.rows.map((row) => snapshotContextItem(mapSnapshot(row))),
      ...sources.rows.map((row) => sourceContextItem(mapSourceRecord(row)))
    ].slice(0, limit);
  }

  private async listGraphSeedEntities(
    userId: string,
    options: { query?: string; status: KnowledgeStatus; limit: number }
  ) {
    const query = options.query?.trim();
    const result = await this.db.query<GraphEntityRow>(
      `
        SELECT
          knowledge_entities.*,
          knowledge_source_records.source_type,
          knowledge_source_records.source_id,
          knowledge_source_records.title AS source_title,
          knowledge_source_records.url AS source_url,
          knowledge_source_records.content AS source_content,
          knowledge_source_records.payload AS source_payload,
          knowledge_source_records.freshness_at AS source_freshness_at
        FROM knowledge_entities
        LEFT JOIN knowledge_source_records ON knowledge_source_records.id = knowledge_entities.source_record_id
        WHERE knowledge_entities.user_id = $1
          AND knowledge_entities.status = $2
          AND (
            $3::text IS NULL
            OR knowledge_entities.name ILIKE '%' || $3 || '%'
            OR knowledge_entities.summary ILIKE '%' || $3 || '%'
            OR knowledge_entities.normalized_key ILIKE '%' || $3 || '%'
            OR knowledge_entities.payload::text ILIKE '%' || $3 || '%'
            OR knowledge_source_records.title ILIKE '%' || $3 || '%'
            OR knowledge_source_records.content ILIKE '%' || $3 || '%'
            OR knowledge_source_records.source_id ILIKE '%' || $3 || '%'
          )
        ORDER BY knowledge_entities.updated_at DESC
        LIMIT $4
      `,
      [userId, options.status, query ?? null, options.limit]
    );
    return result.rows;
  }

  private async listGraphEntitiesByIds(userId: string, entityIds: string[], status: KnowledgeStatus, limit: number) {
    if (entityIds.length === 0 || limit <= 0) {
      return [];
    }

    const result = await this.db.query<GraphEntityRow>(
      `
        SELECT
          knowledge_entities.*,
          knowledge_source_records.source_type,
          knowledge_source_records.source_id,
          knowledge_source_records.title AS source_title,
          knowledge_source_records.url AS source_url,
          knowledge_source_records.content AS source_content,
          knowledge_source_records.payload AS source_payload,
          knowledge_source_records.freshness_at AS source_freshness_at
        FROM knowledge_entities
        LEFT JOIN knowledge_source_records ON knowledge_source_records.id = knowledge_entities.source_record_id
        WHERE knowledge_entities.user_id = $1
          AND knowledge_entities.status = $2
          AND knowledge_entities.id = ANY($3::text[])
        ORDER BY knowledge_entities.updated_at DESC
        LIMIT $4
      `,
      [userId, status, entityIds, limit]
    );
    return result.rows;
  }

  private async listGraphRelationsAroundEntities(
    userId: string,
    entityIds: string[],
    status: KnowledgeStatus,
    limit: number
  ) {
    if (entityIds.length === 0) {
      return [];
    }

    const result = await this.db.query<RelationRow>(
      `
        SELECT *
        FROM knowledge_relations
        WHERE user_id = $1
          AND status = $2
          AND (from_entity_id = ANY($3::text[]) OR to_entity_id = ANY($3::text[]))
        ORDER BY updated_at DESC
        LIMIT $4
      `,
      [userId, status, entityIds, limit]
    );
    return result.rows;
  }

  private async listRecentChatMessages(userId: string, limit: number) {
    const result = await this.db.query<ChatMessageIndexRow>(
      `
        SELECT chat_messages.*
        FROM chat_messages
        INNER JOIN chat_conversations ON chat_conversations.id = chat_messages.conversation_id
        WHERE chat_conversations.user_id = $1
        ORDER BY chat_messages.created_at DESC
        LIMIT $2
      `,
      [userId, limit]
    );
    return result.rows;
  }

  private async listRecentChatConversations(userId: string, limit: number) {
    const result = await this.db.query<ChatConversationIndexRow>(
      `
        SELECT
          chat_conversations.*,
          COUNT(chat_messages.id)::text AS message_count,
          (
            SELECT latest.content
            FROM chat_messages latest
            WHERE latest.conversation_id = chat_conversations.id
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS latest_message,
          (
            SELECT latest.intent
            FROM chat_messages latest
            WHERE latest.conversation_id = chat_conversations.id
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS latest_intent
        FROM chat_conversations
        LEFT JOIN chat_messages ON chat_messages.conversation_id = chat_conversations.id
        WHERE chat_conversations.user_id = $1
        GROUP BY chat_conversations.id
        ORDER BY chat_conversations.updated_at DESC
        LIMIT $2
      `,
      [userId, limit]
    );
    return result.rows;
  }

  private async getChatConversationForUser(userId: string, conversationId: string) {
    const result = await this.db.query<ChatConversationIndexRow>(
      `
        SELECT
          chat_conversations.*,
          COUNT(chat_messages.id)::text AS message_count,
          (
            SELECT latest.content
            FROM chat_messages latest
            WHERE latest.conversation_id = chat_conversations.id
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS latest_message,
          (
            SELECT latest.intent
            FROM chat_messages latest
            WHERE latest.conversation_id = chat_conversations.id
            ORDER BY latest.created_at DESC
            LIMIT 1
          ) AS latest_intent
        FROM chat_conversations
        LEFT JOIN chat_messages ON chat_messages.conversation_id = chat_conversations.id
        WHERE chat_conversations.user_id = $1
          AND chat_conversations.id = $2
        GROUP BY chat_conversations.id
      `,
      [userId, conversationId]
    );
    return result.rows[0] ?? null;
  }

  private async listRecentRuns(userId: string, limit: number) {
    const result = await this.db.query<SagaRunIndexRow>(
      `
        SELECT *
        FROM saga_runs
        WHERE user_id = $1
        ORDER BY updated_at DESC
        LIMIT $2
      `,
      [userId, limit]
    );
    return result.rows;
  }

  private async getRunForUser(userId: string, runId: string) {
    const result = await this.db.query<SagaRunIndexRow>(
      `
        SELECT *
        FROM saga_runs
        WHERE user_id = $1
          AND id = $2
      `,
      [userId, runId]
    );
    return result.rows[0] ?? null;
  }

  private async listStepsForRun(userId: string, runId: string) {
    const result = await this.db.query<SagaStepIndexRow>(
      `
        SELECT saga_steps.*
        FROM saga_steps
        INNER JOIN saga_runs ON saga_runs.id = saga_steps.run_id
        WHERE saga_runs.user_id = $1
          AND saga_steps.run_id = $2
        ORDER BY saga_steps.step_order ASC
      `,
      [userId, runId]
    );
    return result.rows;
  }

  private async listRecentArtifacts(userId: string, limit: number) {
    const result = await this.db.query<ArtifactIndexRow>(
      `
        SELECT
          platform_artifacts.id::text AS id,
          platform_artifacts.run_id,
          platform_artifacts.step_id,
          platform_artifacts.platform,
          platform_artifacts.artifact_type,
          platform_artifacts.external_id,
          platform_artifacts.url,
          platform_artifacts.idempotency_key,
          platform_artifacts.payload,
          platform_artifacts.created_at,
          platform_artifacts.updated_at,
          saga_runs.user_id,
          saga_runs.command AS run_command,
          saga_runs.status AS run_status
        FROM platform_artifacts
        INNER JOIN saga_runs ON saga_runs.id = platform_artifacts.run_id
        WHERE saga_runs.user_id = $1
        ORDER BY platform_artifacts.updated_at DESC
        LIMIT $2
      `,
      [userId, limit]
    );
    return result.rows;
  }

  private async listArtifactsForRun(userId: string, runId: string) {
    const result = await this.db.query<ArtifactIndexRow>(
      `
        SELECT
          platform_artifacts.id::text AS id,
          platform_artifacts.run_id,
          platform_artifacts.step_id,
          platform_artifacts.platform,
          platform_artifacts.artifact_type,
          platform_artifacts.external_id,
          platform_artifacts.url,
          platform_artifacts.idempotency_key,
          platform_artifacts.payload,
          platform_artifacts.created_at,
          platform_artifacts.updated_at,
          saga_runs.user_id,
          saga_runs.command AS run_command,
          saga_runs.status AS run_status
        FROM platform_artifacts
        INNER JOIN saga_runs ON saga_runs.id = platform_artifacts.run_id
        WHERE saga_runs.user_id = $1
          AND platform_artifacts.run_id = $2
        ORDER BY platform_artifacts.updated_at DESC
      `,
      [userId, runId]
    );
    return result.rows;
  }

  private async listRecentMemories(userId: string, limit: number) {
    const result = await this.db.query<MemoryRow>(
      `
        SELECT *
        FROM user_memories
        WHERE user_id = $1
          AND status = 'active'
        ORDER BY updated_at DESC
        LIMIT $2
      `,
      [userId, limit]
    );
    return result.rows;
  }

  private async listGeneratedPlansForConversation(userId: string, conversationId: string) {
    const result = await this.db.query<GeneratedPlanIndexRow>(
      `
        SELECT *
        FROM generated_plans
        WHERE user_id = $1
          AND conversation_id = $2
        ORDER BY updated_at DESC
      `,
      [userId, conversationId]
    );
    return result.rows;
  }

  private async listMemoriesForConversation(userId: string, conversationId: string) {
    const result = await this.db.query<MemoryRow>(
      `
        SELECT user_memories.*
        FROM user_memories
        INNER JOIN knowledge_source_records ON knowledge_source_records.id = user_memories.source_record_id
        WHERE user_memories.user_id = $1
          AND user_memories.status = 'active'
          AND knowledge_source_records.source_type = 'conversation_message'
          AND knowledge_source_records.payload->>'conversationId' = $2
        ORDER BY user_memories.updated_at DESC
      `,
      [userId, conversationId]
    );
    return result.rows;
  }

  private async findEntityByNormalizedKey(userId: string, entityType: KnowledgeEntityType, key: string) {
    const result = await this.db.query<EntityRow>(
      `
        SELECT *
        FROM knowledge_entities
        WHERE user_id = $1
          AND entity_type = $2
          AND normalized_key = $3
        LIMIT 1
      `,
      [userId, entityType, key]
    );
    return result.rows[0] ? mapEntity(result.rows[0]) : null;
  }

  private async tryIndexEmbedding(
    ownerType: EmbeddingOwnerType,
    ownerId: string,
    userId: string,
    text: string,
    sourceRecordId?: string,
    force = false
  ) {
    if (!this.embeddingProvider) {
      await this.recordAudit({
        userId,
        sourceRecordId,
        eventType: "embedding_skipped",
        payload: {
          ownerType,
          ownerId,
          reason: "OPENAI_API_KEY not configured for API/worker runtime"
        }
      });
      return;
    }

    if (this.embeddingProvider.dimensions !== VECTOR_DIMENSIONS) {
      await this.recordAudit({
        userId,
        sourceRecordId,
        eventType: "embedding_failed",
        payload: {
          ownerType,
          ownerId,
          reason: "unsupported_dimensions",
          expected: VECTOR_DIMENSIONS,
          configured: this.embeddingProvider.dimensions
        }
      });
      return;
    }

    const content = normalizeText(text);
    const contentHash = hashText(content);
    if (!force) {
      const existing = await this.db.query<QueryResultRow>(
        `
          SELECT content_hash
          FROM memory_embeddings
          WHERE user_id = $1
            AND owner_type = $2
            AND owner_id = $3
            AND embedding_model = $4
          LIMIT 1
        `,
        [userId, ownerType, ownerId, this.embeddingProvider.model]
      );
      if (existing.rows[0]?.content_hash === contentHash) {
        return;
      }
    }

    try {
      const embedding = await this.embeddingProvider.embedText(content);
      await this.db.query(
        `
          INSERT INTO memory_embeddings (
            id,
            user_id,
            owner_type,
            owner_id,
            embedding_model,
            dimensions,
            content_hash,
            embedding
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector)
          ON CONFLICT (user_id, owner_type, owner_id, embedding_model)
          DO UPDATE SET
            dimensions = EXCLUDED.dimensions,
            content_hash = EXCLUDED.content_hash,
            embedding = EXCLUDED.embedding
        `,
        [
          `emb_${randomUUID()}`,
          userId,
          ownerType,
          ownerId,
          this.embeddingProvider.model,
          this.embeddingProvider.dimensions,
          contentHash,
          vectorLiteral(embedding)
        ]
      );
      await this.recordAudit({
        userId,
        sourceRecordId,
        eventType: "embedding_indexed",
        payload: {
          ownerType,
          ownerId,
          model: this.embeddingProvider.model,
          dimensions: this.embeddingProvider.dimensions
        }
      });
    } catch (error) {
      await this.recordAudit({
        userId,
        sourceRecordId,
        eventType: "embedding_failed",
        payload: {
          ownerType,
          ownerId,
          error: error instanceof Error ? error.message : String(error)
        }
      });
    }
  }

  private async recordAudit(input: {
    userId: string;
    memoryId?: string;
    sourceRecordId?: string;
    eventType: AuditEventType;
    actor?: string;
    payload?: JsonRecord;
  }) {
    await this.db.query(
      `
        INSERT INTO memory_audit_events (
          user_id,
          memory_id,
          source_record_id,
          event_type,
          actor,
          payload
        )
        VALUES ($1, $2, $3, $4, $5, $6::jsonb)
      `,
      [
        input.userId,
        input.memoryId ?? null,
        input.sourceRecordId ?? null,
        input.eventType,
        input.actor ?? "system",
        input.payload ?? {}
      ]
    );
  }
}

export function extractMemoryCandidates(
  content: string,
  role: "user" | "assistant" | "system" = "user"
): MemoryCandidate[] {
  const text = normalizeText(content);
  if (role !== "user" || text.length < 24) {
    return [];
  }

  const candidates: MemoryCandidate[] = [];
  const preferencePattern = /\b(i prefer|i like|i usually|always|never|remember that|my default|use .* for me)\b/i;
  const profilePattern = /\b(i am|i'm|my role|my team|my company|i work|i build|i manage)\b/i;
  const milestonePattern = /\b(i just finished|completed|shipped|launched|released|milestone|done with)\b/i;

  if (preferencePattern.test(text)) {
    candidates.push({
      category: "preference",
      content: text,
      summary: summarizeText(text),
      confidence: 0.82,
      payload: {
        extractionRule: "preference_pattern"
      }
    });
  }

  if (profilePattern.test(text)) {
    candidates.push({
      category: "professional_profile",
      content: text,
      summary: summarizeText(text),
      confidence: 0.76,
      payload: {
        extractionRule: "profile_pattern"
      }
    });
  }

  if (milestonePattern.test(text)) {
    candidates.push({
      category: "milestone",
      content: text,
      summary: summarizeText(text),
      confidence: 0.78,
      payload: {
        extractionRule: "milestone_pattern"
      }
    });
  }

  if (candidates.length === 0 && /\b(my|our|for me|for us|cortex)\b/i.test(text)) {
    candidates.push({
      category: "general",
      content: text,
      summary: summarizeText(text),
      confidence: 0.62,
      payload: {
        extractionRule: "general_user_context"
      }
    });
  }

  return dedupeBy(candidates, (candidate) => `${candidate.category}:${hashText(candidate.content)}`);
}

export function graphContextItemsFromGraph(graph: KnowledgeGraphResponse, limit: number): KnowledgeContextItem[] {
  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const edgeItems = graph.edges
    .map((edge) => {
      const source = nodeById.get(edge.source);
      const target = nodeById.get(edge.target);
      const text =
        edge.contextSummary ||
        edge.description ||
        `${source?.label ?? edge.source} ${edge.label || edge.type} ${target?.label ?? edge.target}.`;
      if (!text.trim()) {
        return null;
      }

      return removeUndefined({
        type: "planner" as const,
        id: `graph_edge:${edge.id}`,
        platform: source?.platform ?? target?.platform ?? undefined,
        title: edge.label || edge.type,
        text,
        payload: toJsonRecord({
          graphEdgeId: edge.id,
          relationType: edge.type,
          sourceNode: source
            ? {
                id: source.id,
                type: source.type,
                label: source.label,
                runId: source.runId,
                conversationId: source.conversationId,
                artifactId: source.artifactId
              }
            : undefined,
          targetNode: target
            ? {
                id: target.id,
                type: target.type,
                label: target.label,
                runId: target.runId,
                conversationId: target.conversationId,
                artifactId: target.artifactId
            }
            : undefined,
          ...edge.payload
        })
      }) satisfies KnowledgeContextItem;
    })
    .filter(isDefined);

  const nodeItems = graph.nodes.map((node) =>
    removeUndefined({
      type: graphNodeKnowledgeType(node),
      id: `graph_node:${node.id}`,
      platform: node.platform ?? undefined,
      title: node.label,
      freshness: node.updatedAt,
      url: node.url ?? undefined,
      text: `${node.type} ${node.label}: ${node.description || node.summary}`,
      payload: toJsonRecord({
        graphNodeId: node.id,
        entityId: node.entityId,
        entityType: node.type,
        sourceRecordId: node.sourceRecordId,
        sourceType: node.sourceType,
        sourceId: node.sourceId,
        runId: node.runId,
        conversationId: node.conversationId,
        artifactId: node.artifactId,
        ...node.payload
      })
    }) satisfies KnowledgeContextItem
  );

  return dedupeBy([...edgeItems, ...nodeItems], (item) => `${item.type}:${item.id}`).slice(0, limit);
}

function mapGraphNode(row: GraphEntityRow): KnowledgeGraphNode {
  const entity = mapEntity(row);
  const payload = entity.payload ?? {};
  const sourcePayload = row.source_payload ?? {};
  const description = graphNodeDescription(entity, row);
  return removeUndefined({
    id: entity.id,
    entityId: entity.id,
    type: graphNodeType(entity.entityType),
    label: entity.name,
    summary: entity.summary,
    description,
    platform: entity.platform,
    status: entity.status,
    sourceRecordId: entity.sourceRecordId,
    sourceType: row.source_type,
    sourceId: row.source_id,
    payload,
    runId:
      stringValue(payload.runId) ??
      stringValue(sourcePayload.runId) ??
      (entity.entityType === "saga_run" ? entity.name : undefined),
    conversationId:
      stringValue(payload.conversationId) ??
      stringValue(sourcePayload.conversationId) ??
      (entity.entityType === "chat_conversation" ? row.source_id ?? undefined : undefined),
    artifactId: stringValue(payload.artifactId) ?? stringValue(sourcePayload.artifactId) ?? undefined,
    url: stringValue(payload.url) ?? row.source_url,
    updatedAt: entity.updatedAt,
    confidence: entity.confidence
  });
}

function mapGraphEdge(row: RelationRow): KnowledgeGraphEdge {
  const relation = mapRelation(row);
  const payload = relation.payload ?? {};
  return removeUndefined({
    id: relation.id,
    source: relation.fromEntityId,
    target: relation.toEntityId,
    type: relation.relationType,
    label: stringValue(payload.label) ?? relationLabel(relation.relationType),
    description: stringValue(payload.description) ?? relationLabel(relation.relationType),
    contextSummary: stringValue(payload.contextSummary) ?? stringValue(payload.description) ?? relationLabel(relation.relationType),
    status: relation.status,
    confidence: relation.confidence,
    sourceRecordId: relation.sourceRecordId,
    payload
  });
}

function graphNodeType(entityType: KnowledgeEntityType) {
  if (entityType === "saga_run") {
    return "run";
  }
  if (entityType === "tool" || entityType === "saga_step") {
    return "tool";
  }
  if (entityType === "chat_conversation") {
    return "chat_session";
  }
  return entityType;
}

function graphNodeKnowledgeType(node: KnowledgeGraphNode): KnowledgeContextItem["type"] {
  if (node.type === "run") {
    return "run";
  }
  if (node.type === "artifact") {
    return "artifact";
  }
  if (node.type === "platform_snapshot") {
    return "platform_snapshot";
  }
  if (node.type === "connected_account" || node.type === "connected_resource" || node.type === "repository") {
    return "connection";
  }
  return "memory";
}

function graphNodeDescription(entity: KnowledgeEntityRecord, row: GraphEntityRow) {
  const sourceContent = row.source_content ? summarizeText(row.source_content) : "";
  if (sourceContent && sourceContent !== entity.summary) {
    return `${entity.summary} Source context: ${sourceContent}`;
  }
  return entity.summary;
}

function relationLabel(relationType: string) {
  return relationType.replace(/_/g, " ");
}

function relationPayload(input: Record<string, unknown>): JsonRecord {
  return toJsonRecord(removeUndefined(input));
}

function conversationContent(conversation: ChatConversationIndexRow) {
  const latestMessage = conversation.latest_message ? ` Latest message: ${summarizeText(conversation.latest_message)}` : "";
  return `Chat conversation "${conversation.title}" with ${Number(conversation.message_count)} messages.${latestMessage}`;
}

function stepText(run: SagaRunIndexRow, step: SagaStepIndexRow) {
  const status = `Status: ${step.status}.`;
  const inputSummary = summarizePayload(step.input);
  const outputSummary = step.output ? summarizePayload(step.output) : "";
  return `Tool ${step.platform} ${step.action} in run ${run.id}. ${status}${
    inputSummary ? ` Input: ${inputSummary}` : ""
  }${outputSummary ? ` Output: ${outputSummary}` : ""}`;
}

function resourceEntitiesForStep(run: SagaRunIndexRow, step: SagaStepIndexRow): EntityCandidate[] {
  const candidates: EntityCandidate[] = [];
  const contexts = [step.input, step.output ?? {}, run.context];
  const repository = firstRepositoryFullName(contexts);
  if (step.platform === "github" && repository) {
    candidates.push({
      entityType: "repository",
      platform: "github",
      name: repository,
      normalizedKey: normalizedKey(`github_repository:${repository}`),
      summary: `GitHub repository ${repository}.`,
      confidence: 0.9,
      payload: toJsonRecord({
        repositoryFullName: repository,
        resourceId: `github_repo:${repository}`
      })
    });
  }

  const sheet = firstGoogleSheet(contexts);
  if (step.platform === "google" && sheet.spreadsheetId) {
    candidates.push({
      entityType: "connected_resource",
      platform: "google",
      name: sheet.title ?? sheet.spreadsheetId,
      normalizedKey: normalizedKey(`google_sheet:${sheet.spreadsheetId}:${sheet.worksheetName ?? ""}`),
      summary: `Google spreadsheet ${sheet.title ?? sheet.spreadsheetId}${
        sheet.worksheetName ? ` worksheet ${sheet.worksheetName}` : ""
      }.`,
      confidence: 0.88,
      payload: toJsonRecord({
        resourceId: `google_sheet:${sheet.spreadsheetId}`,
        spreadsheetId: sheet.spreadsheetId,
        worksheetName: sheet.worksheetName,
        url: sheet.url
      })
    });
  }

  const authorUrn = firstStringFromRecords(contexts, ["authorUrn", "author", "linkedinAuthorUrn"]);
  if (step.platform === "linkedin" && authorUrn) {
    candidates.push({
      entityType: "connected_resource",
      platform: "linkedin",
      name: authorUrn,
      normalizedKey: normalizedKey(`linkedin_identity:${authorUrn}`),
      summary: `LinkedIn identity ${authorUrn}.`,
      confidence: 0.82,
      payload: toJsonRecord({
        resourceId: `linkedin_identity:${authorUrn}`,
        authorUrn
      })
    });
  }

  return dedupeBy(candidates, (candidate) => `${candidate.entityType}:${candidate.normalizedKey}`);
}

function connectedResourceCandidates(context: UserResourceContext) {
  const candidates: Array<{ resourceSource: string; entity: EntityCandidate }> = [];

  for (const repository of context.resources.github.repositories) {
    candidates.push({
      resourceSource: repository.source,
      entity: {
        entityType: "repository",
        platform: "github",
        name: repository.fullName,
        normalizedKey: normalizedKey(`github_repository:${repository.fullName}`),
        summary: `GitHub repository ${repository.fullName} on branch ${repository.branch}.`,
        confidence: 0.94,
        payload: toJsonRecord({
          resourceId: repository.id,
          repositoryFullName: repository.fullName,
          owner: repository.owner,
          name: repository.name,
          branch: repository.branch,
          defaultBranch: repository.defaultBranch,
          selected: repository.selected,
          isDefault: repository.isDefault,
          source: repository.source,
          url: repository.url
        })
      }
    });
  }

  for (const spreadsheet of context.resources.google.spreadsheets) {
    candidates.push({
      resourceSource: spreadsheet.source,
      entity: {
        entityType: "connected_resource",
        platform: "google",
        name: spreadsheet.title,
        normalizedKey: normalizedKey(`google_sheet:${spreadsheet.spreadsheetId}:${spreadsheet.worksheetName ?? ""}`),
        summary: `Google spreadsheet ${spreadsheet.title}${
          spreadsheet.worksheetName ? ` worksheet ${spreadsheet.worksheetName}` : ""
        }.`,
        confidence: 0.92,
        payload: toJsonRecord({
          resourceId: spreadsheet.id,
          spreadsheetId: spreadsheet.spreadsheetId,
          worksheetName: spreadsheet.worksheetName,
          worksheets: spreadsheet.worksheets,
          selected: spreadsheet.selected,
          isDefault: spreadsheet.isDefault,
          source: spreadsheet.source,
          url: spreadsheet.url
        })
      }
    });
  }

  for (const identity of context.resources.linkedin.identities) {
    candidates.push({
      resourceSource: identity.source,
      entity: {
        entityType: "connected_resource",
        platform: "linkedin",
        name: identity.title,
        normalizedKey: normalizedKey(`linkedin_identity:${identity.authorUrn}`),
        summary: `LinkedIn identity ${identity.title}.`,
        confidence: 0.9,
        payload: toJsonRecord({
          resourceId: identity.id,
          authorUrn: identity.authorUrn,
          publishCapable: identity.publishCapable,
          scopes: identity.scopes,
          selected: identity.selected,
          isDefault: identity.isDefault,
          source: identity.source
        })
      }
    });
  }

  return dedupeBy(candidates, (candidate) => `${candidate.entity.entityType}:${candidate.entity.normalizedKey}`);
}

function artifactEntities(artifact: ArtifactIndexRow): EntityCandidate[] {
  const payload = artifact.payload;
  const candidates: EntityCandidate[] = [];

  if (artifact.platform === "github") {
    const repository = asRecord(payload.repository);
    const fullName = stringValue(repository.fullName) ?? repositoryFullNameFromUrl(stringValue(payload.repoUrl) ?? artifact.url);
    if (fullName) {
      candidates.push({
        entityType: "repository",
        platform: "github",
        name: fullName,
        normalizedKey: normalizedKey(`github_repository:${fullName}`),
        summary: `GitHub repository ${fullName}.`,
        confidence: 0.92,
        payload: repository
      });
    }

    const commits = Array.isArray(payload.commits) ? payload.commits : [];
    for (const commit of commits) {
      const record = asRecord(commit);
      const sha = stringValue(record.sha);
      const message = stringValue(record.message);
      if (sha && message) {
        candidates.push({
          entityType: "commit",
          platform: "github",
          name: `${sha.slice(0, 7)} ${message}`,
          normalizedKey: normalizedKey(`github_commit:${sha}`),
          summary: message,
          confidence: 0.9,
          payload: record
        });
      }
    }
  }

  if (artifact.platform === "linkedin") {
    const postId = stringValue(payload.postId) ?? artifact.external_id;
    const postText = stringValue(payload.postText) ?? stringValue(payload.summary);
    candidates.push({
      entityType: "linkedin_post",
      platform: "linkedin",
      name: postId,
      normalizedKey: normalizedKey(`linkedin_post:${postId}`),
      summary: postText ?? `LinkedIn post ${postId}.`,
      confidence: 0.9,
      payload
    });
  }

  if (artifact.platform === "google") {
    const row = asRecord(payload.row);
    const workflowId = stringValue(row.workflowId) ?? stringValue(payload.workflowId) ?? artifact.external_id;
    candidates.push({
      entityType: "google_sheet_row",
      platform: "google",
      name: workflowId,
      normalizedKey: normalizedKey(`google_sheet_row:${workflowId}`),
      summary: stringValue(row.milestone) ?? `Google Sheets row ${workflowId}.`,
      confidence: 0.9,
      payload
    });
  }

  return candidates;
}

function artifactSnapshots(artifact: ArtifactIndexRow): SnapshotCandidate[] {
  const payload = artifact.payload;
  const capturedAt = toIso(artifact.updated_at);
  const snapshots: SnapshotCandidate[] = [];

  if (artifact.platform === "github") {
    const repository = asRecord(payload.repository);
    const fullName = stringValue(repository.fullName) ?? repositoryFullNameFromUrl(stringValue(payload.repoUrl) ?? artifact.url) ?? artifact.external_id;
    addNumericSnapshot(snapshots, "github", "repository", fullName, "stargazers", repository.stargazersCount, capturedAt);
    addNumericSnapshot(snapshots, "github", "repository", fullName, "forks", repository.forksCount, capturedAt);
    addNumericSnapshot(snapshots, "github", "repository", fullName, "open_issues", repository.openIssuesCount, capturedAt);
  }

  if (artifact.platform === "google") {
    const rowNumber = numberValue(payload.rowNumber);
    if (rowNumber !== null) {
      snapshots.push({
        platform: "google",
        subjectType: "sheet_row",
        subjectId: artifact.external_id,
        metricName: "row_number",
        metricValue: {
          value: rowNumber
        },
        capturedAt
      });
    }
  }

  return snapshots;
}

function artifactMemoryCandidate(artifact: ArtifactIndexRow): MemoryCandidate | null {
  if (artifact.platform === "github") {
    return {
      category: "platform_fact",
      content: artifactText(artifact),
      summary: `${artifact.artifact_type} from GitHub`,
      confidence: 0.78,
      payload: {
        artifactId: artifact.id,
        runId: artifact.run_id
      }
    };
  }

  if (artifact.platform === "linkedin" || artifact.platform === "google") {
    return {
      category: "milestone",
      content: artifactText(artifact),
      summary: `${artifact.platform} ${artifact.artifact_type}`,
      confidence: 0.82,
      payload: {
        artifactId: artifact.id,
        runId: artifact.run_id
      }
    };
  }

  return null;
}

function addNumericSnapshot(
  snapshots: SnapshotCandidate[],
  platform: Platform,
  subjectType: string,
  subjectId: string,
  metricName: string,
  value: unknown,
  capturedAt: string
) {
  const numericValue = numberValue(value);
  if (numericValue === null) {
    return;
  }

  snapshots.push({
    platform,
    subjectType,
    subjectId,
    metricName,
    metricValue: {
      value: numericValue
    },
    capturedAt
  });
}

function artifactText(artifact: ArtifactIndexRow) {
  const payload = artifact.payload;
  const payloadSummary = summarizePayload(payload);
  return `${artifact.platform} ${artifact.artifact_type} artifact ${artifact.external_id} from run ${artifact.run_id}.${
    payloadSummary ? ` ${payloadSummary}` : ""
  }`;
}

function summarizePayload(payload: JsonRecord) {
  if (typeof payload.summary === "string") {
    return payload.summary;
  }

  if (typeof payload.githubSummary === "string") {
    return payload.githubSummary;
  }

  if (Array.isArray(payload.commits)) {
    return `Contains ${payload.commits.length} commit records.`;
  }

  if (typeof payload.postText === "string") {
    return payload.postText;
  }

  const row = asRecord(payload.row);
  if (typeof row.milestone === "string") {
    return row.milestone;
  }

  return "";
}

function mapSourceRecord(row: SourceRecordRow): KnowledgeSourceRecord {
  return {
    id: row.id,
    userId: row.user_id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    platform: row.platform,
    title: row.title,
    url: row.url,
    content: row.content,
    contentHash: row.content_hash,
    payload: row.payload ?? {},
    freshnessAt: row.freshness_at ? toIso(row.freshness_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapMemory(row: MemoryRow): UserMemoryRecord {
  return {
    id: row.id,
    userId: row.user_id,
    sourceRecordId: row.source_record_id,
    category: row.category,
    status: row.status,
    content: row.content,
    summary: row.summary,
    confidence: Number(row.confidence),
    payload: row.payload ?? {},
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapEntity(row: EntityRow): KnowledgeEntityRecord {
  return {
    id: row.id,
    userId: row.user_id,
    entityType: row.entity_type,
    status: row.status,
    platform: row.platform,
    name: row.name,
    normalizedKey: row.normalized_key,
    summary: row.summary,
    sourceRecordId: row.source_record_id,
    confidence: Number(row.confidence),
    payload: row.payload ?? {},
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapRelation(row: RelationRow): KnowledgeRelationRecord {
  return {
    id: row.id,
    userId: row.user_id,
    fromEntityId: row.from_entity_id,
    relationType: row.relation_type,
    toEntityId: row.to_entity_id,
    sourceRecordId: row.source_record_id,
    status: row.status,
    confidence: Number(row.confidence),
    payload: row.payload ?? {},
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapSnapshot(row: SnapshotRow): PlatformMetricSnapshotRecord {
  return {
    id: row.id,
    userId: row.user_id,
    platform: row.platform,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    metricName: row.metric_name,
    metricValue: row.metric_value,
    capturedAt: toIso(row.captured_at),
    sourceRecordId: row.source_record_id,
    payload: row.payload ?? {},
    createdAt: toIso(row.created_at)
  };
}

function memoryContextItem(memory: UserMemoryRecord): KnowledgeSearchResult {
  return {
    type: "memory",
    id: memory.id,
    title: memory.summary,
    freshness: memory.updatedAt,
    text: memory.content,
    payload: {
      category: memory.category,
      confidence: memory.confidence,
      sourceRecordId: memory.sourceRecordId
    },
    ownerType: "memory",
    ownerId: memory.id
  };
}

function entityContextItem(entity: KnowledgeEntityRecord): KnowledgeSearchResult {
  return {
    type: "memory",
    id: entity.id,
    platform: entity.platform ?? undefined,
    title: entity.name,
    freshness: entity.updatedAt,
    text: entityText(entity),
    payload: {
      ownerType: "knowledge_entity",
      entityType: entity.entityType,
      normalizedKey: entity.normalizedKey,
      confidence: entity.confidence,
      sourceRecordId: entity.sourceRecordId
    },
    ownerType: "knowledge_entity",
    ownerId: entity.id
  };
}

function sourceContextItem(source: KnowledgeSourceRecord): KnowledgeSearchResult {
  return {
    type: sourceTypeToKnowledgeType(source.sourceType),
    id: source.id,
    platform: source.platform ?? undefined,
    title: source.title,
    freshness: source.freshnessAt ?? source.updatedAt,
    url: source.url ?? undefined,
    text: source.content,
    payload: {
      ownerType: "source_record",
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      ...source.payload
    },
    ownerType: "source_record",
    ownerId: source.id
  };
}

function snapshotContextItem(snapshot: PlatformMetricSnapshotRecord): KnowledgeSearchResult {
  return {
    type: "platform_snapshot",
    id: snapshot.id,
    platform: snapshot.platform,
    title: `${snapshot.platform} ${snapshot.metricName}`,
    freshness: snapshot.capturedAt,
    text: snapshotText(snapshot),
    payload: {
      ownerType: "platform_snapshot",
      subjectType: snapshot.subjectType,
      subjectId: snapshot.subjectId,
      metricName: snapshot.metricName,
      metricValue: snapshot.metricValue,
      sourceRecordId: snapshot.sourceRecordId
    },
    ownerType: "platform_snapshot",
    ownerId: snapshot.id
  };
}

function sourceTypeToKnowledgeType(sourceType: SourceRecordType): KnowledgeContextItem["type"] {
  if (sourceType === "saga_run") {
    return "run";
  }
  if (sourceType === "saga_step" || sourceType === "chat_conversation") {
    return "planner";
  }
  if (sourceType === "platform_artifact") {
    return "artifact";
  }
  if (sourceType === "platform_snapshot") {
    return "platform_snapshot";
  }
  if (sourceType === "resource_context") {
    return "connection";
  }
  return "memory";
}

function entityText(entity: KnowledgeEntityRecord) {
  return `${entity.entityType} ${entity.name}: ${entity.summary}`;
}

function snapshotText(snapshot: PlatformMetricSnapshotRecord) {
  return `${snapshot.platform} ${snapshot.subjectType} ${snapshot.subjectId} metric ${snapshot.metricName}: ${JSON.stringify(
    snapshot.metricValue
  )}`;
}

function firstRepositoryFullName(records: JsonRecord[]) {
  for (const record of records) {
    const direct = firstStringFromRecords([record], [
      "repositoryFullName",
      "fullName",
      "repoFullName",
      "selectedRepositoryFullName",
      "nameWithOwner"
    ]);
    if (direct?.includes("/")) {
      return direct;
    }

    const nested = asRecord(record.repository);
    const nestedName = firstStringFromRecords([nested], ["fullName", "nameWithOwner", "repositoryFullName"]);
    if (nestedName?.includes("/")) {
      return nestedName;
    }

    const owner = firstStringFromRecords([record, nested], ["owner", "repoOwner", "organization", "login"]);
    const name = firstStringFromRecords([record, nested], ["repo", "repoName", "repository", "name"]);
    if (owner && name) {
      return `${owner}/${name}`;
    }

    const url = firstStringFromRecords([record, nested], ["repoUrl", "url", "htmlUrl"]);
    const fromUrl = repositoryFullNameFromUrl(url);
    if (fromUrl) {
      return fromUrl;
    }
  }
  return null;
}

function firstGoogleSheet(records: JsonRecord[]) {
  for (const record of records) {
    const nested = asRecord(record.spreadsheet);
    const spreadsheetId = firstStringFromRecords([record, nested], ["spreadsheetId", "sheetId", "selectedSpreadsheetId", "id"]);
    if (!spreadsheetId) {
      continue;
    }

    return {
      spreadsheetId,
      title: firstStringFromRecords([record, nested], ["spreadsheetTitle", "title", "name", "label"]),
      worksheetName: firstStringFromRecords([record, nested], ["worksheetName", "sheetName", "tabName"]),
      url: firstStringFromRecords([record, nested], ["url", "webViewLink"])
    };
  }

  return {
    spreadsheetId: null,
    title: null,
    worksheetName: null,
    url: null
  };
}

function firstStringFromRecords(records: JsonRecord[], keys: string[]) {
  for (const record of records) {
    for (const key of keys) {
      const value = stringValue(record[key]);
      if (value) {
        return value;
      }
    }
  }
  return null;
}

function connectedResourcesText(context: UserResourceContext) {
  const github = context.resources.github.repositories.map((resource) => resource.fullName);
  const google = context.resources.google.spreadsheets.map((resource) => resource.title);
  const linkedin = context.resources.linkedin.identities.map((resource) => resource.title);
  return [
    github.length > 0 ? `GitHub repositories: ${github.join(", ")}.` : "No GitHub repositories indexed.",
    google.length > 0 ? `Google spreadsheets: ${google.join(", ")}.` : "No Google spreadsheets indexed.",
    linkedin.length > 0 ? `LinkedIn identities: ${linkedin.join(", ")}.` : "No LinkedIn identities indexed."
  ].join(" ");
}

function toJsonRecord(value: unknown): JsonRecord {
  return JSON.parse(JSON.stringify(value ?? {})) as JsonRecord;
}

function emptyRefreshTotals(): Omit<KnowledgeRefreshResult, "userId" | "indexedAt"> {
  return {
    sourceRecords: 0,
    memories: 0,
    entities: 0,
    relations: 0,
    snapshots: 0
  };
}

function refreshResult(userId: string, totals: Omit<KnowledgeRefreshResult, "userId" | "indexedAt">): KnowledgeRefreshResult {
  return {
    userId,
    indexedAt: new Date().toISOString(),
    ...totals
  };
}

function uniqueStrings(values: string[]) {
  return Array.from(new Set(values.filter((value) => value.length > 0)));
}

function countBy<T>(items: T[], key: (item: T) => string) {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const itemKey = key(item);
    counts[itemKey] = (counts[itemKey] ?? 0) + 1;
  }
  return counts;
}

function groupBy<T>(items: T[], key: (item: T) => string) {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const itemKey = key(item);
    const group = grouped.get(itemKey) ?? [];
    group.push(item);
    grouped.set(itemKey, group);
  }
  return grouped;
}

function groupEmbeddingIds(rows: EmbeddingRow[]) {
  const grouped: Record<EmbeddingOwnerType, string[]> = {
    source_record: [],
    memory: [],
    knowledge_entity: [],
    platform_snapshot: []
  };
  for (const row of rows) {
    grouped[row.owner_type].push(row.owner_id);
  }
  return grouped;
}

function vectorLiteral(values: number[]) {
  return `[${values.map((value) => finiteVectorNumber(value).toString()).join(",")}]`;
}

function finiteVectorNumber(value: number) {
  return Number.isFinite(value) ? value : 0;
}

function stableId(prefix: string, ...parts: string[]) {
  return `${prefix}_${createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 32)}`;
}

function hashText(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

function normalizeText(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

function normalizedKey(value: string) {
  return normalizeText(value).toLowerCase().replace(/[^a-z0-9:/.@_-]+/g, "-").replace(/^-+|-+$/g, "");
}

function summarizeText(text: string) {
  const normalized = normalizeText(text);
  return normalized.length > 140 ? `${normalized.slice(0, 137)}...` : normalized;
}

function boundedLimit(value: number | undefined, min: number, max: number, fallback: number) {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.min(Math.max(Math.trunc(value), min), max);
}

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function repositoryFullNameFromUrl(url: string | null) {
  if (!url) {
    return null;
  }

  const match = url.match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i);
  return match ? `${match[1]}/${match[2].replace(/\.git$/, "")}` : null;
}

function addCounts(left: Omit<KnowledgeRefreshResult, "userId" | "indexedAt">, right: Omit<KnowledgeRefreshResult, "userId" | "indexedAt">) {
  left.sourceRecords += right.sourceRecords;
  left.memories += right.memories;
  left.entities += right.entities;
  left.relations += right.relations;
  left.snapshots += right.snapshots;
}

function mostCommon<T extends string>(values: T[]): T {
  const counts = new Map<T, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? values[0];
}

function dedupeBy<T>(items: T[], key: (item: T) => string) {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const item of items) {
    const itemKey = key(item);
    if (seen.has(itemKey)) {
      continue;
    }
    seen.add(itemKey);
    unique.push(item);
  }
  return unique;
}

function removeUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(removeUndefined) as T;
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (child !== undefined) {
      next[key] = removeUndefined(child);
    }
  }
  return next as T;
}

function isDefined<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}
