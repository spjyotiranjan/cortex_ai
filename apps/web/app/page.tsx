"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { LinkedInFailureMode, Platform, SagaRunStatus, SagaStepStatus } from "@cortex/shared";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";

const DEFAULT_COMMAND =
  "I just finished the core authentication module for CORTEX AI on GitHub. Summarize my progress, post a professional update to LinkedIn, and log the milestone in my tracking sheet.";

const INITIAL_CONTEXT = {
  repoOwner: "example",
  repoName: "cortex-ai",
  branch: "main",
  spreadsheetId: "sheet_simulator"
};

type JsonRecord = Record<string, unknown>;

interface SagaStepView {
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

interface SagaRunView {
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

interface CommandResponse {
  runId: string;
  status: SagaRunStatus;
  queued?: {
    queue: string;
    jobId: string;
    runId: string;
  };
}

interface SagaEvent {
  id: string;
  type: string;
  runId: string;
  stepId: string | null;
  timestamp: string;
  payload: JsonRecord;
}

interface FailureSimulationState {
  platform: "linkedin";
  mode: LinkedInFailureMode;
  enabled: boolean;
  failNextOnly: boolean;
}

interface UserConnectionView {
  id: string;
  userId: string;
  platform: "github" | "google" | "linkedin";
  status: "connected" | "revoked" | "expired" | "error";
  externalAccountLogin: string;
  scopes: string[];
  updatedAt: string;
}

interface ConnectionsResponse {
  userId: string;
  connections: UserConnectionView[];
}

interface OAuthStartResponse {
  authorizationUrl: string;
}

type InspectorSelection =
  | { kind: "run"; label: string; value: unknown }
  | { kind: "step"; label: string; value: unknown }
  | { kind: "event"; label: string; value: unknown };

const platformLabels: Record<Platform, string> = {
  github: "GitHub",
  system: "Summary",
  linkedin: "LinkedIn",
  google: "Google Sheets"
};

const failureModes: LinkedInFailureMode[] = ["none", "rate_limit", "timeout", "auth_required", "terminal"];

const retryableStatuses: SagaStepStatus[] = ["RETRY_SCHEDULED", "WAITING_FOR_AUTH", "WAITING_FOR_USER", "QUEUED"];

export default function Home() {
  const [userId, setUserId] = useState("user_simulator");
  const [command, setCommand] = useState(DEFAULT_COMMAND);
  const [context, setContext] = useState(INITIAL_CONTEXT);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<SagaRunView | null>(null);
  const [events, setEvents] = useState<SagaEvent[]>([]);
  const [selection, setSelection] = useState<InspectorSelection | null>(null);
  const [failureState, setFailureState] = useState<FailureSimulationState>({
    platform: "linkedin",
    mode: "none",
    enabled: false,
    failNextOnly: false
  });
  const [eventStreamStatus, setEventStreamStatus] = useState("idle");
  const [connections, setConnections] = useState<UserConnectionView[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isApplyingFailure, setIsApplyingFailure] = useState(false);
  const [connectingPlatform, setConnectingPlatform] = useState<"github" | "google" | "linkedin" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);

  const refreshRun = useCallback(async (targetRunId: string) => {
    const nextRun = await requestJson<SagaRunView>(`/runs/${encodeURIComponent(targetRunId)}`);
    setRun(nextRun);
    setSelection((current) => current ?? { kind: "run", label: nextRun.id, value: nextRun });
  }, []);

  const refreshConnections = useCallback(async (targetUserId: string) => {
    const response = await requestJson<ConnectionsResponse>(`/connections?userId=${encodeURIComponent(targetUserId)}`);
    setConnections(response.connections);
  }, []);

  useEffect(() => {
    void requestJson<FailureSimulationState>("/simulate/failure")
      .then(setFailureState)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void refreshConnections(userId).catch(() => undefined);
  }, [refreshConnections, userId]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const genericPlatform = params.get("connectionPlatform");
    const genericStatus = params.get("connectionStatus");
    const legacyGithubStatus = params.get("githubConnection");
    const legacyGoogleStatus = params.get("googleConnection");
    const legacyLinkedInStatus = params.get("linkedinConnection");
    const platform = parseConnectionCallbackPlatform(
      genericPlatform,
      legacyGithubStatus,
      legacyGoogleStatus,
      legacyLinkedInStatus
    );
    const status = genericStatus ?? legacyGithubStatus ?? legacyGoogleStatus ?? legacyLinkedInStatus;
    if (!platform || !status) {
      return;
    }

    const callbackUserId = params.get("userId") ?? userId;
    if (callbackUserId !== userId) {
      setUserId(callbackUserId);
    }

    if (status === "connected") {
      setErrorMessage(null);
      setConnectionNotice(`${connectionLabel(platform)} connected.`);
      void refreshConnections(callbackUserId);
      replaceOAuthCallbackUrl();
      return;
    }

    setErrorMessage(params.get("message") ?? "Connection failed.");
    setConnectionNotice(null);
    replaceOAuthCallbackUrl();
  }, [refreshConnections, userId]);

  useEffect(() => {
    if (!runId) {
      return;
    }

    const source = new EventSource(`${API_BASE_URL}/runs/${encodeURIComponent(runId)}/events`);
    setEventStreamStatus("connecting");

    source.onopen = () => {
      setEventStreamStatus("live");
    };

    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as SagaEvent;
      setEvents((current) => mergeEvent(current, event));
      void refreshRun(runId);
    };

    source.onerror = () => {
      setEventStreamStatus("reconnecting");
    };

    return () => {
      source.close();
      setEventStreamStatus("closed");
    };
  }, [refreshRun, runId]);

  useEffect(() => {
    if (!runId) {
      return;
    }

    const interval = setInterval(() => {
      void refreshRun(runId).catch(() => undefined);
    }, 2000);

    return () => clearInterval(interval);
  }, [refreshRun, runId]);

  const runStatusTone = statusTone(run?.status);
  const eventRows = useMemo(() => events.slice().reverse(), [events]);
  const retryTimeline = useMemo(() => run?.steps.filter((step) => step.attempts > 0 || step.nextRetryAt || step.error) ?? [], [run]);
  const platformSummaries = useMemo(() => summarizePlatforms(run), [run]);
  const selectedPayload = selection ?? (run ? { kind: "run", label: run.id, value: run } : null);
  const githubConnection = connections.find((connection) => connection.platform === "github" && connection.status === "connected");
  const googleConnection = connections.find((connection) => connection.platform === "google" && connection.status === "connected");
  const linkedInConnection = connections.find((connection) => connection.platform === "linkedin" && connection.status === "connected");

  async function submitCommand() {
    setIsSubmitting(true);
    setErrorMessage(null);
    setConnectionNotice(null);
    setEvents([]);
    setSelection(null);

    try {
      const response = await requestJson<CommandResponse>("/commands", {
        method: "POST",
        body: JSON.stringify({
          userId,
          command,
          context
        })
      });

      setRunId(response.runId);
      await refreshRun(response.runId);
    } catch (error) {
      setErrorMessage(messageForError(error));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function applyFailure(nextState = failureState) {
    setIsApplyingFailure(true);
    setErrorMessage(null);

    try {
      const response = await requestJson<FailureSimulationState>("/simulate/failure", {
        method: "POST",
        body: JSON.stringify(nextState)
      });
      setFailureState(response);
    } catch (error) {
      setErrorMessage(messageForError(error));
    } finally {
      setIsApplyingFailure(false);
    }
  }

  async function clearFailure() {
    await applyFailure({
      platform: "linkedin",
      mode: "none",
      enabled: false,
      failNextOnly: false
    });
  }

  async function retryStep(stepId: string) {
    if (!runId) {
      return;
    }

    setErrorMessage(null);
    try {
      await requestJson(`/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}/retry`, {
        method: "POST",
        body: JSON.stringify({})
      });
      await refreshRun(runId);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function connectPlatform(platform: "github" | "google" | "linkedin") {
    setConnectingPlatform(platform);
    setErrorMessage(null);
    setConnectionNotice(null);

    try {
      const redirectAfter = new URL(window.location.origin + window.location.pathname);
      redirectAfter.searchParams.set("userId", userId);
      const response = await requestJson<OAuthStartResponse>(`/connections/${platform}/oauth/start`, {
        method: "POST",
        body: JSON.stringify({
          userId,
          redirectAfter: redirectAfter.toString()
        })
      });
      window.location.assign(response.authorizationUrl);
    } catch (error) {
      setErrorMessage(messageForError(error));
      setConnectingPlatform(null);
    }
  }

  async function revokeConnection(connectionId: string) {
    setErrorMessage(null);
    await requestJson(`/connections/${encodeURIComponent(connectionId)}?userId=${encodeURIComponent(userId)}`, {
      method: "DELETE"
    });
    await refreshConnections(userId);
  }

  async function approveStep(stepId: string) {
    if (!runId) {
      return;
    }

    setErrorMessage(null);
    try {
      await requestJson(`/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}/approve`, {
        method: "POST",
        body: JSON.stringify({})
      });
      await refreshRun(runId);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  return (
    <main className="app-shell">
      <section className="top-bar">
        <div>
          <p className="eyebrow">CORTEX AI Simulator</p>
          <h1>Mock workflow control room</h1>
        </div>
        <div className="run-summary">
          <span className={`status-pill ${runStatusTone}`}>{run?.status ?? "NO_RUN"}</span>
          <span>{runId ?? "Start a run"}</span>
          <span>Events: {events.length}</span>
          <span>Stream: {eventStreamStatus}</span>
        </div>
      </section>

      {errorMessage ? <div className="error-banner">{errorMessage}</div> : null}
      {connectionNotice ? <div className="success-banner">{connectionNotice}</div> : null}

      <section className="control-grid">
        <form
          className="command-panel"
          onSubmit={(event) => {
            event.preventDefault();
            void submitCommand();
          }}
        >
          <div className="section-heading">
            <h2>Command</h2>
            <button className="primary-button" disabled={isSubmitting} type="submit">
              {isSubmitting ? "Starting..." : "Run flagship workflow"}
            </button>
          </div>
          <label>
            User ID
            <input value={userId} onChange={(event) => setUserId(event.target.value)} />
          </label>
          <label>
            Workflow command
            <textarea value={command} onChange={(event) => setCommand(event.target.value)} rows={5} />
          </label>
          <div className="context-grid">
            <label>
              Repo owner
              <input value={context.repoOwner} onChange={(event) => setContextValue("repoOwner", event.target.value)} />
            </label>
            <label>
              Repo name
              <input value={context.repoName} onChange={(event) => setContextValue("repoName", event.target.value)} />
            </label>
            <label>
              Branch
              <input value={context.branch} onChange={(event) => setContextValue("branch", event.target.value)} />
            </label>
            <label>
              Sheet ID
              <input value={context.spreadsheetId} onChange={(event) => setContextValue("spreadsheetId", event.target.value)} />
            </label>
          </div>
        </form>

        <section className="failure-panel">
          <div className="section-heading">
            <h2>LinkedIn failure</h2>
            <button className="secondary-button" disabled={isApplyingFailure} onClick={() => void clearFailure()} type="button">
              Clear
            </button>
          </div>
          <label>
            Failure mode
            <select
              value={failureState.mode}
              onChange={(event) => {
                const mode = event.target.value as LinkedInFailureMode;
                setFailureState((current) => ({
                  ...current,
                  mode,
                  enabled: mode !== "none",
                  failNextOnly: mode === "rate_limit" || mode === "timeout"
                }));
              }}
            >
              {failureModes.map((mode) => (
                <option key={mode} value={mode}>
                  {mode}
                </option>
              ))}
            </select>
          </label>
          <div className="toggle-row">
            <label className="inline-control">
              <input
                checked={failureState.enabled}
                onChange={(event) => setFailureState((current) => ({ ...current, enabled: event.target.checked }))}
                type="checkbox"
              />
              Enabled
            </label>
            <label className="inline-control">
              <input
                checked={failureState.failNextOnly}
                onChange={(event) => setFailureState((current) => ({ ...current, failNextOnly: event.target.checked }))}
                type="checkbox"
              />
              Fail next publish only
            </label>
          </div>
          <button className="primary-button full-width" disabled={isApplyingFailure} onClick={() => void applyFailure()} type="button">
            {isApplyingFailure ? "Applying..." : "Apply failure setting"}
          </button>
          <div className="failure-state">
            <span className={failureState.enabled ? "dot warning" : "dot ok"} />
            <span>
              {failureState.enabled ? `${failureState.mode} active` : "No LinkedIn failure active"}
            </span>
          </div>
        </section>
      </section>

      <section className="connection-panel">
        <div className="section-heading">
          <h2>Connections</h2>
          <button className="secondary-button" onClick={() => void refreshConnections(userId)} type="button">
            Refresh
          </button>
        </div>
        <div className="connection-row">
          <div>
            <p className="eyebrow">GitHub</p>
            <h3>{githubConnection ? `Connected as ${githubConnection.externalAccountLogin}` : "Not connected"}</h3>
            <p>
              {githubConnection
                ? `Scopes: ${githubConnection.scopes.join(", ") || "none reported"}`
                : "Connect GitHub to fetch repository data with this user's authorization."}
            </p>
          </div>
          <div className="connection-actions">
            {githubConnection ? (
              <button className="secondary-button" onClick={() => void revokeConnection(githubConnection.id)} type="button">
                Revoke
              </button>
            ) : (
              <button className="primary-button" disabled={connectingPlatform === "github"} onClick={() => void connectPlatform("github")} type="button">
                {connectingPlatform === "github" ? "Opening GitHub..." : "Connect GitHub"}
              </button>
            )}
          </div>
        </div>
        <div className="connection-row">
          <div>
            <p className="eyebrow">Google Sheets</p>
            <h3>{googleConnection ? `Connected as ${googleConnection.externalAccountLogin}` : "Not connected"}</h3>
            <p>
              {googleConnection
                ? `Scopes: ${googleConnection.scopes.join(", ") || "none reported"}`
                : "Connect Google to upsert milestone rows into the selected spreadsheet."}
            </p>
          </div>
          <div className="connection-actions">
            {googleConnection ? (
              <button className="secondary-button" onClick={() => void revokeConnection(googleConnection.id)} type="button">
                Revoke
              </button>
            ) : (
              <button className="primary-button" disabled={connectingPlatform === "google"} onClick={() => void connectPlatform("google")} type="button">
                {connectingPlatform === "google" ? "Opening Google..." : "Connect Google"}
              </button>
            )}
          </div>
        </div>
        <div className="connection-row">
          <div>
            <p className="eyebrow">LinkedIn</p>
            <h3>{linkedInConnection ? `Connected as ${linkedInConnection.externalAccountLogin}` : "Not connected"}</h3>
            <p>
              {linkedInConnection
                ? `Scopes: ${linkedInConnection.scopes.join(", ") || "none reported"}`
                : "Connect LinkedIn to draft posts and approve real publishing with this user's authorization."}
            </p>
          </div>
          <div className="connection-actions">
            {linkedInConnection ? (
              <button className="secondary-button" onClick={() => void revokeConnection(linkedInConnection.id)} type="button">
                Revoke
              </button>
            ) : (
              <button className="primary-button" disabled={connectingPlatform === "linkedin"} onClick={() => void connectPlatform("linkedin")} type="button">
                {connectingPlatform === "linkedin" ? "Opening LinkedIn..." : "Connect LinkedIn"}
              </button>
            )}
          </div>
        </div>
      </section>

      <section className="graph-section">
        <div className="section-heading">
          <h2>Saga graph</h2>
          <button
            className="secondary-button"
            disabled={!runId}
            onClick={() => runId && void refreshRun(runId)}
            type="button"
          >
            Refresh
          </button>
        </div>
        <div className="graph-row">
          {(run?.steps ?? []).map((step, index) => (
            <button
              className={`graph-node ${statusTone(step.status)}`}
              key={step.id}
              onClick={() => setSelection({ kind: "step", label: step.id, value: step })}
              type="button"
            >
              <span className="node-index">{index + 1}</span>
              <strong>{platformLabels[step.platform]}</strong>
              <span>{step.action}</span>
              <span className="node-status">{step.status}</span>
              {step.dependsOn.length > 0 ? <small>After {step.dependsOn.join(", ")}</small> : <small>Starts first</small>}
            </button>
          ))}
          {!run ? <div className="empty-state">Start a command to render the persisted Saga graph.</div> : null}
        </div>
      </section>

      <section className="platform-grid">
        {platformSummaries.map((summary) => (
          <article className="platform-card" key={summary.platform}>
            <div>
              <p className="eyebrow">{platformLabels[summary.platform]}</p>
              <h3>{summary.headline}</h3>
            </div>
            <span className={`status-pill ${statusTone(summary.status)}`}>{summary.status}</span>
            <p>{summary.detail}</p>
          </article>
        ))}
      </section>

      <section className="work-grid">
        <section className="event-log">
          <div className="section-heading">
            <h2>Event log</h2>
            <span>{eventRows.length} streamed</span>
          </div>
          <div className="log-list">
            {eventRows.map((event) => (
              <button
                className="log-entry"
                key={event.id}
                onClick={() => setSelection({ kind: "event", label: `${event.id} ${event.type}`, value: event })}
                type="button"
              >
                <span>{event.type}</span>
                <small>{formatTime(event.timestamp)}</small>
                <small>{event.stepId ?? event.runId}</small>
              </button>
            ))}
            {eventRows.length === 0 ? <div className="empty-state">Run events will stream here from Postgres outbox records.</div> : null}
          </div>
        </section>

        <section className="retry-panel">
          <div className="section-heading">
            <h2>Retry timeline</h2>
            <span>{retryTimeline.length} active/history</span>
          </div>
          <div className="timeline">
            {retryTimeline.map((step) => (
              <article className="timeline-item" key={step.id}>
                <div>
                  <strong>{step.id}</strong>
                  <p>{step.status}</p>
                  {step.nextRetryAt ? <small>Next retry: {formatTime(step.nextRetryAt)}</small> : <small>Attempts: {step.attempts}</small>}
                </div>
                {needsLinkedInApproval(step) ? (
                  <button className="primary-button" onClick={() => void approveStep(step.id)} type="button">
                    Approve publish
                  </button>
                ) : (
                  <button
                    className="secondary-button"
                    disabled={!retryableStatuses.includes(step.status)}
                    onClick={() => void retryStep(step.id)}
                    type="button"
                  >
                    Retry now
                  </button>
                )}
              </article>
            ))}
            {retryTimeline.length === 0 ? <div className="empty-state">Retry attempts and waiting states appear after execution starts.</div> : null}
          </div>
        </section>

        <section className="payload-inspector">
          <div className="section-heading">
            <h2>Payload inspector</h2>
            <span>{selectedPayload?.kind ?? "empty"}</span>
          </div>
          <div className="inspector-toolbar">
            <button
              className="secondary-button"
              disabled={!run}
              onClick={() => run && setSelection({ kind: "run", label: run.id, value: run })}
              type="button"
            >
              Inspect run
            </button>
          </div>
          <pre>{selectedPayload ? JSON.stringify(selectedPayload.value, null, 2) : "Select a run, step, or event."}</pre>
        </section>
      </section>
    </main>
  );

  function setContextValue(key: keyof typeof INITIAL_CONTEXT, value: string) {
    setContext((current) => ({
      ...current,
      [key]: value
    }));
  }
}

async function requestJson<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init.headers
    }
  });

  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(typeof payload?.message === "string" ? payload.message : JSON.stringify(payload));
  }

  return payload as T;
}

function mergeEvent(current: SagaEvent[], event: SagaEvent) {
  if (current.some((candidate) => candidate.id === event.id)) {
    return current;
  }

  return [...current, event].sort((left, right) => Number(left.id) - Number(right.id));
}

function summarizePlatforms(run: SagaRunView | null) {
  const platforms: Platform[] = ["github", "system", "linkedin", "google"];
  return platforms.map((platform) => {
    const steps = run?.steps.filter((step) => step.platform === platform) ?? [];
    const primaryStep = steps[0];
    const status = primaryStep?.status ?? "PENDING";
    const artifact = primaryStep?.output ?? primaryStep?.error ?? null;

    return {
      platform,
      status,
      headline: primaryStep?.id ?? "Waiting for run",
      detail: artifact ? summarizeArtifact(artifact) : "No payload recorded yet."
    };
  });
}

function summarizeArtifact(payload: JsonRecord) {
  if (typeof payload.summary === "string") {
    return payload.summary;
  }

  if (typeof payload.url === "string") {
    return payload.url;
  }

  if (typeof payload.message === "string") {
    return payload.message;
  }

  if (typeof payload.artifactType === "string") {
    return `Recorded ${payload.artifactType}.`;
  }

  return "Payload recorded. Select the step to inspect it.";
}

function statusTone(status?: SagaRunStatus | SagaStepStatus | string) {
  if (status === "COMPLETED") {
    return "ok";
  }

  if (status === "RUNNING" || status === "QUEUED" || status === "READY" || status === "PLANNING") {
    return "active";
  }

  if (status === "RETRY_SCHEDULED" || status === "PARTIALLY_COMPLETE_RETRYING") {
    return "warning";
  }

  if (status === "WAITING_FOR_AUTH" || status === "WAITING_FOR_USER") {
    return "blocked";
  }

  if (status === "FAILED" || status === "PLAN_FAILED" || status === "CANCELLED") {
    return "failed";
  }

  return "muted";
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(value));
}

function messageForError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function parseConnectionCallbackPlatform(
  genericPlatform: string | null,
  legacyGithubStatus: string | null,
  legacyGoogleStatus: string | null,
  legacyLinkedInStatus: string | null
): "github" | "google" | "linkedin" | null {
  if (genericPlatform === "github" || genericPlatform === "google" || genericPlatform === "linkedin") {
    return genericPlatform;
  }

  if (legacyGithubStatus) {
    return "github";
  }

  if (legacyGoogleStatus) {
    return "google";
  }

  if (legacyLinkedInStatus) {
    return "linkedin";
  }

  return null;
}

function connectionLabel(platform: "github" | "google" | "linkedin") {
  if (platform === "github") {
    return "GitHub";
  }

  return platform === "google" ? "Google" : "LinkedIn";
}

function needsLinkedInApproval(step: SagaStepView) {
  return step.id === "publish_linkedin_post" && step.error?.code === "LINKEDIN_APPROVAL_REQUIRED";
}

function replaceOAuthCallbackUrl() {
  const url = new URL(window.location.href);
  for (const key of [
    "connectionPlatform",
    "connectionStatus",
    "githubConnection",
    "googleConnection",
    "linkedinConnection",
    "connectionId",
    "message",
    "userId"
  ]) {
    url.searchParams.delete(key);
  }

  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}
