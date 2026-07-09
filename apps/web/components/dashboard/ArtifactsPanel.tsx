"use client";

import { useWorkspace } from "../WorkspaceProvider";
import { platformLabels } from "../../lib/types";
import { formatTime, summarizeArtifact } from "../../lib/utils";

export function ArtifactsPanel() {
  const { artifactHistory, inspectArtifact } = useWorkspace();

  return (
    <section className="dashboard-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Artifacts</p>
          <h2>Platform outputs</h2>
        </div>
      </div>
      <div className="dashboard-list">
        {artifactHistory.map((artifact) => (
          <button
            className="dashboard-item"
            key={artifact.id}
            onClick={() => void inspectArtifact(artifact)}
            type="button"
          >
            <div className="dashboard-item-header">
              <strong>{platformLabels[artifact.platform]} / {artifact.artifactType}</strong>
              <span>{formatTime(artifact.updatedAt)}</span>
            </div>
            <small>{summarizeArtifact(artifact.payload)}</small>
          </button>
        ))}
        {artifactHistory.length === 0 ? (
          <div className="empty-state">No artifacts recorded.</div>
        ) : null}
      </div>
    </section>
  );
}
