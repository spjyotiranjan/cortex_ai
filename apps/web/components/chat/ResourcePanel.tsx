"use client";

import { useWorkspace } from "../WorkspaceProvider";
import { resourceCountLabel } from "../../lib/utils";

export function ResourcePanel() {
  const {
    resourceSelections, setResourceSelection, setResourceSelections,
    resourceContext, isResourceRefreshing, resourceRefreshError,
    refreshResources,
  } = useWorkspace();

  return (
    <section className="resource-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Plan context</p>
          <h2>Selected resources</h2>
        </div>
        <button
          className="secondary-button"
          disabled={isResourceRefreshing}
          onClick={() => void refreshResources({ force: true }).catch(() => undefined)}
          type="button"
        >
          {isResourceRefreshing ? "Syncing" : "Sync"}
        </button>
      </div>

      <div className="resource-grid">
        <label>
          GitHub repository
          <select
            value={resourceSelections.selectedRepositoryFullName}
            onChange={(e) => setResourceSelection("selectedRepositoryFullName", e.target.value)}
          >
            <option value="">Use default or ask me</option>
            {(resourceContext?.resources.github.repositories ?? []).map((repo) => (
              <option key={repo.id} value={repo.fullName}>
                {repo.title} ({repo.branch})
              </option>
            ))}
          </select>
        </label>

        <label>
          Google Sheet
          <select
            value={resourceSelections.selectedSpreadsheetId}
            onChange={(e) => {
              const selected = (resourceContext?.resources.google.spreadsheets ?? []).find(
                (s) => s.spreadsheetId === e.target.value
              );
              setResourceSelections((current) => ({
                ...current,
                selectedSpreadsheetId: e.target.value,
                selectedSpreadsheetTitle: selected?.title ?? current.selectedSpreadsheetTitle,
                selectedWorksheetName: selected?.worksheetName ?? current.selectedWorksheetName,
              }));
            }}
          >
            <option value="">Use default or ask me</option>
            {(resourceContext?.resources.google.spreadsheets ?? []).map((sheet) => (
              <option key={sheet.id} value={sheet.spreadsheetId}>
                {sheet.title}{sheet.worksheetName ? ` / ${sheet.worksheetName}` : ""}
              </option>
            ))}
          </select>
        </label>

        <label>
          Spreadsheet file name
          <input
            placeholder="Create or target by file name"
            value={resourceSelections.selectedSpreadsheetTitle}
            onChange={(e) =>
              setResourceSelections((current) => {
                const selected = (resourceContext?.resources.google.spreadsheets ?? []).find(
                  (s) => s.spreadsheetId === current.selectedSpreadsheetId
                );
                return {
                  ...current,
                  selectedSpreadsheetId: selected?.title === e.target.value ? current.selectedSpreadsheetId : "",
                  selectedSpreadsheetTitle: e.target.value,
                };
              })
            }
          />
        </label>

        <label>
          Worksheet tab
          <input
            placeholder="Milestones"
            value={resourceSelections.selectedWorksheetName}
            onChange={(e) => setResourceSelection("selectedWorksheetName", e.target.value)}
          />
        </label>
      </div>

      <div className="resource-summary">
        <span>GitHub {resourceCountLabel(resourceContext?.resources.github.repositories.length ?? 0, "repo")}</span>
        <span>Google {resourceCountLabel(resourceContext?.resources.google.spreadsheets.length ?? 0, "sheet")}</span>
        <span>
          LinkedIn{" "}
          {resourceContext?.resources.linkedin.identities.some((i) => i.publishCapable)
            ? "publish-ready"
            : "needs auth"}
        </span>
      </div>

      {resourceRefreshError ? (
        <p className="resource-sync error">{resourceRefreshError}</p>
      ) : null}
    </section>
  );
}
