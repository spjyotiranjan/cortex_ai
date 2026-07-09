"use client";

import { useWorkspace } from "../WorkspaceProvider";
import { dashboardViewLabels, type DashboardViewKey } from "../../lib/types";
import { messageForError } from "../../lib/utils";
import { SourcesPanel } from "./SourcesPanel";
import { RunsPanel } from "./RunsPanel";
import { ApprovalsPanel } from "./ApprovalsPanel";
import { ArtifactsPanel } from "./ArtifactsPanel";
import { ConversationsPanel } from "./ConversationsPanel";
import { KnowledgePanel } from "./KnowledgePanel";
import { OperationsPanel } from "./OperationsPanel";

export function DashboardColumn() {
  const {
    activeDashboardView, setActiveDashboardView,
    dashboardSummary, dashboardRuns,
    approvalQueue, artifactHistory,
    memories, knowledgeEntities,
    connectedPlatformCount, activeRunCount,
    isDashboardRefreshing, refreshDashboard,
    setErrorMessage,
  } = useWorkspace();

  return (
    <aside className="dashboard-column">
      <section className="dashboard-shell">

        {/* View switcher */}
        <section className="view-switcher">
          <div className="section-heading compact-heading">
            <div>
              <p className="eyebrow">Dashboard</p>
              <h2>Views</h2>
            </div>
            <button
              className="secondary-button"
              disabled={isDashboardRefreshing}
              onClick={() =>
                void refreshDashboard({ force: true }).catch((error) =>
                  setErrorMessage(messageForError(error))
                )
              }
              type="button"
            >
              {isDashboardRefreshing ? "Refreshing" : "Refresh"}
            </button>
          </div>
          <div className="view-chip-row">
            {(Object.entries(dashboardViewLabels) as Array<[DashboardViewKey, string]>).map(([view, label]) => (
              <button
                aria-pressed={activeDashboardView === view}
                className={activeDashboardView === view ? "view-chip active-view" : "view-chip"}
                key={view}
                onClick={() => setActiveDashboardView(view)}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        {/* Metrics */}
        <section className="insight-grid">
          <article className="metric-card">
            <p className="eyebrow">Active runs</p>
            <strong>{activeRunCount}</strong>
            <span>{dashboardSummary?.totalRuns ?? dashboardRuns.length} recent tracked</span>
          </article>
          <article className="metric-card">
            <p className="eyebrow">Approvals</p>
            <strong>{approvalQueue.length}</strong>
            <span>{approvalQueue.length === 1 ? "plan waiting" : "plans waiting"}</span>
          </article>
          <article className="metric-card">
            <p className="eyebrow">Sources</p>
            <strong>{connectedPlatformCount}/3</strong>
            <span>connected platforms</span>
          </article>
          <article className="metric-card">
            <p className="eyebrow">Artifacts</p>
            <strong>{dashboardSummary?.artifacts ?? artifactHistory.length}</strong>
            <span>{dashboardSummary?.needsAttention ?? 0} need attention</span>
          </article>
          <article className="metric-card">
            <p className="eyebrow">Knowledge</p>
            <strong>{dashboardSummary?.memories ?? memories.length}</strong>
            <span>{dashboardSummary?.knowledgeEntities ?? knowledgeEntities.length} graph nodes</span>
          </article>
        </section>

        {/* Active panel */}
        {activeDashboardView === "sources" ? <SourcesPanel /> : null}
        {activeDashboardView === "runs" ? <RunsPanel /> : null}
        {activeDashboardView === "approvals" ? <ApprovalsPanel /> : null}
        {activeDashboardView === "knowledge" ? <KnowledgePanel /> : null}
        {activeDashboardView === "artifacts" ? <ArtifactsPanel /> : null}
        {activeDashboardView === "conversations" ? <ConversationsPanel /> : null}
        {activeDashboardView === "operations" ? <OperationsPanel /> : null}

      </section>
    </aside>
  );
}
