import { describe, expect, it } from "vitest";
import { extractMemoryCandidates, graphContextItemsFromGraph, type KnowledgeGraphResponse } from "../src/knowledge-repository";

describe("knowledge memory extraction", () => {
  it("extracts user preferences without indexing assistant text as memory", () => {
    expect(extractMemoryCandidates("Remember that I prefer concise LinkedIn posts for CORTEX AI updates.")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: "preference",
          confidence: expect.any(Number)
        })
      ])
    );

    expect(
      extractMemoryCandidates("Remember that the user prefers concise LinkedIn posts.", "assistant")
    ).toHaveLength(0);
  });

  it("extracts professional milestones from completed-work language", () => {
    const candidates = extractMemoryCandidates(
      "I just finished the core authentication module for CORTEX AI and want this treated as a milestone."
    );

    expect(candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: "milestone",
          summary: expect.stringContaining("core authentication")
        })
      ])
    );
  });

  it("deduplicates overlapping extraction candidates", () => {
    const candidates = extractMemoryCandidates(
      "Remember that I prefer concise updates. Remember that I prefer concise updates."
    );
    const preferenceCandidates = candidates.filter((candidate) => candidate.category === "preference");

    expect(preferenceCandidates).toHaveLength(1);
  });
});

describe("knowledge graph retrieval context", () => {
  const graph: KnowledgeGraphResponse = {
    userId: "user_1",
    generatedAt: "2026-07-09T00:00:00.000Z",
    nodes: [
      {
        id: "conv_1",
        entityId: "conv_1",
        type: "chat_session",
        label: "Auth milestone chat",
        summary: "Conversation about auth work.",
        description: "Conversation about auth work.",
        platform: "system",
        status: "active",
        sourceRecordId: "src_conv_1",
        sourceType: "chat_conversation",
        sourceId: "chat_1",
        payload: { conversationId: "chat_1" },
        conversationId: "chat_1",
        updatedAt: "2026-07-09T00:00:00.000Z",
        confidence: 1
      },
      {
        id: "run_1",
        entityId: "run_1",
        type: "run",
        label: "run_1",
        summary: "Run for auth milestone.",
        description: "Run for auth milestone.",
        platform: "system",
        status: "active",
        sourceRecordId: "src_run_1",
        sourceType: "saga_run",
        sourceId: "run_1",
        payload: { runId: "run_1" },
        runId: "run_1",
        updatedAt: "2026-07-09T00:00:00.000Z",
        confidence: 1
      }
    ],
    edges: [
      {
        id: "edge_1",
        source: "conv_1",
        target: "run_1",
        type: "created_run",
        label: "created run",
        description: "Conversation created run run_1.",
        contextSummary: "Conversation Auth milestone chat generated run run_1 from the user's request.",
        status: "active",
        confidence: 0.96,
        sourceRecordId: "src_conv_1",
        payload: {
          conversationId: "chat_1",
          runId: "run_1",
          operation: "chat_generated_execution_plan"
        }
      }
    ],
    stats: {
      nodes: 2,
      edges: 1,
      byType: {
        chat_session: 1,
        run: 1
      }
    }
  };

  it("turns graph edges into compact planner facts", () => {
    const items = graphContextItemsFromGraph(graph, 4);

    expect(items[0]).toEqual(
      expect.objectContaining({
        type: "planner",
        id: "graph_edge:edge_1",
        text: expect.stringContaining("generated run run_1"),
        payload: expect.objectContaining({
          graphEdgeId: "edge_1",
          relationType: "created_run",
          runId: "run_1"
        })
      })
    );
  });

  it("respects the graph context limit", () => {
    expect(graphContextItemsFromGraph(graph, 1)).toHaveLength(1);
  });
});
