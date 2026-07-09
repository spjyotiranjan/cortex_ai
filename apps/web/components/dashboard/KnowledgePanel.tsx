"use client";

import { useEffect, useMemo, useState } from "react";
import { useWorkspace } from "../WorkspaceProvider";
import type {
  KnowledgeEntityView,
  KnowledgeGraphEdgeView,
  KnowledgeGraphNodeView,
  KnowledgeGraphResponse,
  UserArtifactView,
  UserMemoryView
} from "../../lib/types";
import { formatTime } from "../../lib/utils";
import { KnowledgeGraphCanvas } from "./KnowledgeGraphCanvas";

export function KnowledgePanel() {
  const {
    memories,
    knowledgeSearchResults,
    knowledgeGraph,
    selectedKnowledgeNode,
    selectedKnowledgeEdge,
    isKnowledgeRefreshing,
    refreshKnowledge,
    searchKnowledge,
    loadKnowledgeGraph,
    selectKnowledgeNode,
    selectKnowledgeEdge,
    updateMemory,
    deleteMemory,
    reindexMemory,
    mergeMemories,
    updateKnowledgeEntity,
    deleteKnowledgeEntity,
    reindexKnowledgeEntity,
    inspectDashboardRun,
    loadConversation,
    inspectArtifact,
    artifactHistory,
    setActiveDashboardView,
  } = useWorkspace();
  const [query, setQuery] = useState("");
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [memoryDraft, setMemoryDraft] = useState("");
  const [selectedMemoryIds, setSelectedMemoryIds] = useState<string[]>([]);
  const [hiddenTypes, setHiddenTypes] = useState<string[]>([]);
  const [fitSignal, setFitSignal] = useState(0);

  useEffect(() => {
    void loadKnowledgeGraph().catch(() => undefined);
  }, []);

  const filteredGraph = useMemo(
    () => filterGraph(knowledgeGraph, hiddenTypes),
    [knowledgeGraph, hiddenTypes]
  );
  const nodeTypes = useMemo(
    () => Object.keys(knowledgeGraph?.stats.byType ?? {}).sort((left, right) => left.localeCompare(right)),
    [knowledgeGraph]
  );

  function toggleMemory(memoryId: string) {
    setSelectedMemoryIds((current) =>
      current.includes(memoryId) ? current.filter((id) => id !== memoryId) : [...current, memoryId]
    );
  }

  async function saveMemory(memory: UserMemoryView) {
    await updateMemory(memory.id, { content: memoryDraft });
    setEditingMemoryId(null);
    setMemoryDraft("");
  }

  async function mergeSelectedMemories() {
    await mergeMemories(selectedMemoryIds);
    setSelectedMemoryIds([]);
  }

  function toggleType(type: string) {
    setHiddenTypes((current) => (current.includes(type) ? current.filter((item) => item !== type) : [...current, type]));
  }

  function artifactForNode(node: KnowledgeGraphNodeView) {
    return node.artifactId ? artifactHistory.find((artifact) => artifact.id === node.artifactId) ?? null : null;
  }

  return (
    <section className="dashboard-panel knowledge-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Knowledge</p>
          <h2>Operational graph</h2>
        </div>
        <div className="inline-actions">
          <button
            className="secondary-button"
            onClick={() => setFitSignal((current) => current + 1)}
            type="button"
          >
            Fit
          </button>
          <button
            className="secondary-button"
            disabled={isKnowledgeRefreshing}
            onClick={() => void refreshKnowledge()}
            type="button"
          >
            {isKnowledgeRefreshing ? "Indexing" : "Refresh"}
          </button>
        </div>
      </div>

      <form
        className="knowledge-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          void searchKnowledge(query);
        }}
      >
        <input
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search runs, tools, resources, memories"
          value={query}
        />
        <button className="primary-button" type="submit">Search</button>
        <button
          className="secondary-button"
          onClick={() => {
            setQuery("");
            setHiddenTypes([]);
            void loadKnowledgeGraph();
          }}
          type="button"
        >
          Clear
        </button>
      </form>

      {nodeTypes.length > 0 ? (
        <div className="knowledge-filter-row">
          {nodeTypes.map((type) => (
            <button
              className={hiddenTypes.includes(type) ? "view-chip" : "view-chip active-view"}
              key={type}
              onClick={() => toggleType(type)}
              type="button"
            >
              {type.replace(/_/g, " ")}
            </button>
          ))}
        </div>
      ) : null}

      <div className="knowledge-graph-layout">
        <KnowledgeGraphCanvas
          fitSignal={fitSignal}
          graph={filteredGraph}
          onSelectEdge={selectKnowledgeEdge}
          onSelectNode={selectKnowledgeNode}
          selectedEdge={selectedKnowledgeEdge}
          selectedNode={selectedKnowledgeNode}
        />
        <KnowledgeDetails
          artifact={selectedKnowledgeNode ? artifactForNode(selectedKnowledgeNode) : null}
          edge={selectedKnowledgeEdge}
          node={selectedKnowledgeNode}
          onDeleteEntity={(entityId) => void deleteKnowledgeEntity(entityId)}
          onDisableEntity={(entityId) => void updateKnowledgeEntity(entityId, { status: "disabled" })}
          onOpenArtifact={(artifact) => void inspectArtifact(artifact)}
          onOpenChat={(conversationId) => void loadConversation(conversationId)}
          onOpenRun={(runId) => {
            setActiveDashboardView("runs");
            void inspectDashboardRun(runId);
          }}
          onReindexEntity={(entityId) => void reindexKnowledgeEntity(entityId)}
        />
      </div>

      <div className="knowledge-lower-grid">
        {knowledgeSearchResults.length > 0 ? (
          <section className="data-list">
            <div className="dashboard-item-header">
              <h3>Search results</h3>
              <span>{knowledgeSearchResults.length}</span>
            </div>
            <div className="dashboard-list knowledge-results">
              {knowledgeSearchResults.map((result) => (
                <article className="dashboard-item" key={`${result.type}:${result.id}`}>
                  <div className="dashboard-item-header">
                    <strong>{result.title ?? result.id}</strong>
                    <span>{result.score === undefined ? result.type : `${Math.round(result.score * 100)}%`}</span>
                  </div>
                  <small>{result.text}</small>
                </article>
              ))}
            </div>
          </section>
        ) : null}

        <section className="data-list">
          <div className="dashboard-item-header">
            <h3>Memories</h3>
            <button
              className="secondary-button"
              disabled={selectedMemoryIds.length < 2}
              onClick={() => void mergeSelectedMemories()}
              type="button"
            >
              Merge
            </button>
          </div>
          <div className="dashboard-list knowledge-list">
            {memories.map((memory) => (
              <article className="dashboard-item knowledge-record" key={memory.id}>
                <div className="dashboard-item-header">
                  <label className="memory-select">
                    <input
                      checked={selectedMemoryIds.includes(memory.id)}
                      onChange={() => toggleMemory(memory.id)}
                      type="checkbox"
                    />
                    <strong>{memory.summary}</strong>
                  </label>
                  <span>{formatTime(memory.updatedAt)}</span>
                </div>
                {editingMemoryId === memory.id ? (
                  <textarea
                    onChange={(event) => setMemoryDraft(event.target.value)}
                    value={memoryDraft}
                  />
                ) : (
                  <small>{memory.content}</small>
                )}
                <div className="review-chip-row">
                  <span>{memory.category}</span>
                  <span>{Math.round(memory.confidence * 100)}%</span>
                  <span>{memory.status}</span>
                </div>
                <MemoryActions
                  editing={editingMemoryId === memory.id}
                  memory={memory}
                  onDelete={() => void deleteMemory(memory.id)}
                  onDisable={() => void updateMemory(memory.id, { status: "disabled" })}
                  onEdit={() => {
                    setEditingMemoryId(memory.id);
                    setMemoryDraft(memory.content);
                  }}
                  onReindex={() => void reindexMemory(memory.id)}
                  onSave={() => void saveMemory(memory)}
                />
              </article>
            ))}
            {memories.length === 0 ? <div className="empty-state">No memories indexed yet.</div> : null}
          </div>
        </section>
      </div>
    </section>
  );
}

function KnowledgeDetails({
  artifact,
  edge,
  node,
  onDeleteEntity,
  onDisableEntity,
  onOpenArtifact,
  onOpenChat,
  onOpenRun,
  onReindexEntity
}: {
  artifact: UserArtifactView | null;
  edge: KnowledgeGraphEdgeView | null;
  node: KnowledgeGraphNodeView | null;
  onDeleteEntity: (entityId: string) => void;
  onDisableEntity: (entityId: string) => void;
  onOpenArtifact: (artifact: UserArtifactView) => void;
  onOpenChat: (conversationId: string) => void;
  onOpenRun: (runId: string) => void;
  onReindexEntity: (entityId: string) => void;
}) {
  if (edge) {
    return (
      <aside className="knowledge-detail-panel">
        <p className="eyebrow">Edge</p>
        <h3>{edge.label}</h3>
        <p>{edge.contextSummary || edge.description}</p>
        <div className="review-chip-row">
          <span>{edge.type}</span>
          <span>{Math.round(edge.confidence * 100)}%</span>
          <span>{edge.status}</span>
        </div>
        <JsonPreview value={edge.payload} />
      </aside>
    );
  }

  if (!node) {
    return (
      <aside className="knowledge-detail-panel">
        <p className="eyebrow">Detail</p>
        <h3>Graph</h3>
      </aside>
    );
  }

  return (
    <aside className="knowledge-detail-panel">
      <p className="eyebrow">{node.type.replace(/_/g, " ")}</p>
      <h3>{node.label}</h3>
      <p>{node.description || node.summary}</p>
      <div className="review-chip-row">
        <span>{node.platform ?? "system"}</span>
        <span>{Math.round(node.confidence * 100)}%</span>
        <span>{node.status}</span>
      </div>
      <div className="inline-actions">
        {node.runId ? (
          <button className="secondary-button" onClick={() => onOpenRun(node.runId!)} type="button">
            Open run
          </button>
        ) : null}
        {node.conversationId ? (
          <button className="secondary-button" onClick={() => onOpenChat(node.conversationId!)} type="button">
            Open chat
          </button>
        ) : null}
        {artifact ? (
          <button className="secondary-button" onClick={() => onOpenArtifact(artifact)} type="button">
            Open artifact
          </button>
        ) : null}
      </div>
      <EntityActions
        entity={{
          id: node.entityId,
          userId: "",
          entityType: node.type,
          status: node.status,
          platform: node.platform,
          name: node.label,
          normalizedKey: "",
          summary: node.summary,
          sourceRecordId: node.sourceRecordId,
          confidence: node.confidence,
          payload: node.payload,
          createdAt: node.updatedAt,
          updatedAt: node.updatedAt
        }}
        onDelete={() => onDeleteEntity(node.entityId)}
        onDisable={() => onDisableEntity(node.entityId)}
        onReindex={() => onReindexEntity(node.entityId)}
      />
      <JsonPreview value={node.payload} />
    </aside>
  );
}

function JsonPreview({ value }: { value: unknown }) {
  return <pre className="knowledge-json">{JSON.stringify(value, null, 2)}</pre>;
}

function filterGraph(graph: KnowledgeGraphResponse | null, hiddenTypes: string[]): KnowledgeGraphResponse | null {
  if (!graph || hiddenTypes.length === 0) {
    return graph;
  }

  const nodes = graph.nodes.filter((node) => !hiddenTypes.includes(node.type));
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = graph.edges.filter((edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target));
  return {
    ...graph,
    nodes,
    edges,
    stats: {
      nodes: nodes.length,
      edges: edges.length,
      byType: nodes.reduce<Record<string, number>>((counts, node) => {
        counts[node.type] = (counts[node.type] ?? 0) + 1;
        return counts;
      }, {})
    }
  };
}

function MemoryActions({
  editing,
  memory: _memory,
  onDelete,
  onDisable,
  onEdit,
  onReindex,
  onSave,
}: {
  editing: boolean;
  memory: UserMemoryView;
  onDelete: () => void;
  onDisable: () => void;
  onEdit: () => void;
  onReindex: () => void;
  onSave: () => void;
}) {
  return (
    <div className="inline-actions">
      <button className="secondary-button" onClick={editing ? onSave : onEdit} type="button">
        {editing ? "Save" : "Edit"}
      </button>
      <button className="secondary-button" onClick={onDisable} type="button">Disable</button>
      <button className="secondary-button" onClick={onReindex} type="button">Re-index</button>
      <button className="secondary-button danger-button" onClick={onDelete} type="button">Delete</button>
    </div>
  );
}

function EntityActions({
  entity: _entity,
  onDelete,
  onDisable,
  onReindex,
}: {
  entity: KnowledgeEntityView;
  onDelete: () => void;
  onDisable: () => void;
  onReindex: () => void;
  onSave?: () => void;
}) {
  return (
    <div className="inline-actions">
      <button className="secondary-button" onClick={onDisable} type="button">Disable</button>
      <button className="secondary-button" onClick={onReindex} type="button">Re-index</button>
      <button className="secondary-button danger-button" onClick={onDelete} type="button">Delete</button>
    </div>
  );
}
