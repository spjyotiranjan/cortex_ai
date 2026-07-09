"use client";

import { useWorkspace } from "../WorkspaceProvider";
import { platformLabels } from "../../lib/types";
import { formatTime, statusTone } from "../../lib/utils";
import { canvasNodeWidth, canvasNodeHeight } from "../WorkspaceProvider";

export function RunsPanel() {
  const {
    dashboardRuns, runId, run,
    inspectDashboardRun, setSelection,
    dragCanvasNode, canvasNodePositions,
    canvasSteps, canvasWidth, canvasHeight, canvasEdges,
  } = useWorkspace();

  return (
    <section className="dashboard-panel runs-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Recent runs</p>
          <h2>Execution canvas</h2>
        </div>
      </div>

      <div className="run-dashboard-grid">
        {/* Run list */}
        <div className="dashboard-list run-list">
          {dashboardRuns.map((summary) => (
            <button
              className={summary.id === runId ? "dashboard-item selected-item" : "dashboard-item"}
              key={summary.id}
              onClick={() => void inspectDashboardRun(summary.id)}
              type="button"
            >
              <div className="dashboard-item-header">
                <strong>{summary.planSummary ?? summary.command}</strong>
                <span className={`status-pill ${statusTone(summary.status)}`}>{summary.status}</span>
              </div>
              <small>
                {summary.completedSteps}/{summary.stepCount} steps / {formatTime(summary.updatedAt)}
              </small>
            </button>
          ))}
          {dashboardRuns.length === 0 ? (
            <div className="empty-state">No workflow runs yet.</div>
          ) : null}
        </div>

        {/* Canvas */}
        <div className="workflow-canvas-shell">
          <div className="canvas-header">
            <div>
              <p className="eyebrow">Workspace canvas</p>
              <h3>{run ? run.id : "No run selected"}</h3>
            </div>
            {run ? <span className={`status-pill ${statusTone(run.status)}`}>{run.status}</span> : null}
          </div>
          <div className="workflow-canvas" style={{ height: canvasHeight, width: "100%" }}>
            <div className="canvas-plane" style={{ height: canvasHeight, width: canvasWidth }}>
              <svg className="canvas-lines" height={canvasHeight} width={canvasWidth}>
                {canvasEdges.map((edge) => {
                  const from = canvasNodePositions[edge.from];
                  const to = canvasNodePositions[edge.to];
                  if (!from || !to) return null;
                  return (
                    <line
                      key={`${edge.from}-${edge.to}`}
                      x1={from.x + canvasNodeWidth}
                      y1={from.y + canvasNodeHeight / 2}
                      x2={to.x}
                      y2={to.y + canvasNodeHeight / 2}
                    />
                  );
                })}
              </svg>
              {canvasSteps.map((step, index) => {
                const position = canvasNodePositions[step.id] ?? { x: 48 + index * 220, y: 82 };
                return (
                  <button
                    className={`canvas-node ${statusTone(step.status)}`}
                    key={step.id}
                    onClick={() => setSelection({ kind: "step", label: step.id, value: step })}
                    onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                    onPointerMove={(e) => dragCanvasNode(step.id, e)}
                    style={{ left: position.x, top: position.y }}
                    type="button"
                  >
                    <span>{platformLabels[step.platform]}</span>
                    <strong>{step.action}</strong>
                    <small>{step.status}</small>
                  </button>
                );
              })}
              {!run ? <div className="canvas-empty">Select a recent run.</div> : null}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
