"use client";

import { useWorkspace } from "../WorkspaceProvider";
import { githubResourceSyncLabel } from "../../lib/utils";

export function SourcesPanel() {
  const {
    githubConnection, googleConnection, linkedInConnection,
    connectPlatform, revokeConnection,
    connectingPlatform, configuredProviders,
    resourceContext, githubResourceSync,
  } = useWorkspace();

  return (
    <section className="dashboard-panel sources-panel">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Connected sources</p>
          <h2>Accounts and data</h2>
        </div>
      </div>

      <div className="source-grid">
        {/* GitHub */}
        <article className="source-card">
          <div className="source-card-top">
            <div>
              <p className="eyebrow">GitHub</p>
              <h3>{githubConnection ? githubConnection.externalAccountLogin : "Not connected"}</h3>
            </div>
            <span className={`status-pill ${githubConnection ? "ok" : "muted"}`}>
              {githubConnection ? "connected" : "missing"}
            </span>
          </div>
          <strong>{resourceContext?.resources.github.repositories.length ?? 0}</strong>
          <span>repositories</span>
          {githubConnection ? (
            <button className="secondary-button" onClick={() => void revokeConnection(githubConnection.id)} type="button">
              Revoke
            </button>
          ) : (
            <button
              className="primary-button"
              disabled={connectingPlatform === "github" || !configuredProviders?.has("github")}
              onClick={() => void connectPlatform("github")}
              type="button"
            >
              {connectingPlatform === "github" ? "Opening" : "Connect"}
            </button>
          )}
        </article>

        {/* Google Sheets */}
        <article className="source-card">
          <div className="source-card-top">
            <div>
              <p className="eyebrow">Google Sheets</p>
              <h3>{googleConnection ? googleConnection.externalAccountLogin : "Not connected"}</h3>
            </div>
            <span className={`status-pill ${googleConnection ? "ok" : "muted"}`}>
              {googleConnection ? "connected" : "missing"}
            </span>
          </div>
          <strong>{resourceContext?.resources.google.spreadsheets.length ?? 0}</strong>
          <span>sheets</span>
          {googleConnection ? (
            <button className="secondary-button" onClick={() => void revokeConnection(googleConnection.id)} type="button">
              Revoke
            </button>
          ) : (
            <button
              className="primary-button"
              disabled={connectingPlatform === "google" || !configuredProviders?.has("google")}
              onClick={() => void connectPlatform("google")}
              type="button"
            >
              {connectingPlatform === "google" ? "Opening" : "Connect"}
            </button>
          )}
        </article>

        {/* LinkedIn */}
        <article className="source-card">
          <div className="source-card-top">
            <div>
              <p className="eyebrow">LinkedIn</p>
              <h3>{linkedInConnection ? linkedInConnection.externalAccountLogin : "Not connected"}</h3>
            </div>
            <span className={`status-pill ${linkedInConnection ? "ok" : "muted"}`}>
              {linkedInConnection ? "connected" : "missing"}
            </span>
          </div>
          <strong>{resourceContext?.resources.linkedin.identities.length ?? 0}</strong>
          <span>identities</span>
          {linkedInConnection ? (
            <button className="secondary-button" onClick={() => void revokeConnection(linkedInConnection.id)} type="button">
              Revoke
            </button>
          ) : (
            <button
              className="primary-button"
              disabled={connectingPlatform === "linkedin" || !configuredProviders?.has("linkedin")}
              onClick={() => void connectPlatform("linkedin")}
              type="button"
            >
              {connectingPlatform === "linkedin" ? "Opening" : "Connect"}
            </button>
          )}
        </article>
      </div>

      <div className="source-data-grid">
        <div className="data-list">
          <h3>GitHub repositories</h3>
          {(resourceContext?.resources.github.repositories ?? []).slice(0, 6).map((repo) => (
            <span key={repo.id}>{repo.title} / {repo.branch}</span>
          ))}
          {(resourceContext?.resources.github.repositories.length ?? 0) === 0 ? (
            <small>No repositories synced.</small>
          ) : null}
        </div>
        <div className="data-list">
          <h3>Google sheets</h3>
          {(resourceContext?.resources.google.spreadsheets ?? []).slice(0, 6).map((sheet) => (
            <span key={sheet.id}>
              {sheet.title}{sheet.worksheetName ? ` / ${sheet.worksheetName}` : ""}
            </span>
          ))}
          {(resourceContext?.resources.google.spreadsheets.length ?? 0) === 0 ? (
            <small>No sheets selected yet.</small>
          ) : null}
        </div>
        <div className="data-list">
          <h3>LinkedIn identities</h3>
          {(resourceContext?.resources.linkedin.identities ?? []).slice(0, 6).map((identity) => (
            <span key={identity.id}>{identity.title}</span>
          ))}
          {(resourceContext?.resources.linkedin.identities.length ?? 0) === 0 ? (
            <small>No publish identity connected.</small>
          ) : null}
        </div>
      </div>

      {githubResourceSync ? (
        <p className={`resource-sync ${githubResourceSync.status === "error" ? "error" : "ok"}`}>
          {githubResourceSyncLabel(githubResourceSync)}
        </p>
      ) : null}
    </section>
  );
}
