"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getProviders, signIn, signOut, useSession } from "next-auth/react";
import type { LinkedInFailureMode, Platform, SagaRunStatus, SagaStepStatus } from "@cortex/shared";

const API_BASE_URL = "/api/cortex";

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

const oauthProviderOptions: Array<{ id: "github" | "google" | "linkedin"; label: string }> = [
  { id: "google", label: "Google" },
  { id: "github", label: "GitHub" },
  { id: "linkedin", label: "LinkedIn" }
];

export default function Home() {
  const { data: session, status: sessionStatus } = useSession();
  const sessionUserId = session?.user?.id ?? "";
  const [authMode, setAuthMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authName, setAuthName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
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
  const [configuredProviders, setConfiguredProviders] = useState<Set<string> | null>(null);

  const refreshRun = useCallback(async (targetRunId: string) => {
    const nextRun = await requestJson<SagaRunView>(`/runs/${encodeURIComponent(targetRunId)}`);
    setRun(nextRun);
    setSelection((current) => current ?? { kind: "run", label: nextRun.id, value: nextRun });
  }, []);

  const refreshConnections = useCallback(async () => {
    const response = await requestJson<ConnectionsResponse>("/connections");
    setConnections(response.connections);
  }, []);

  useEffect(() => {
    void requestJson<FailureSimulationState>("/simulate/failure")
      .then(setFailureState)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void getProviders()
      .then((providers) => setConfiguredProviders(new Set(Object.keys(providers ?? {}))))
      .catch(() => setConfiguredProviders(new Set()));
  }, []);

  useEffect(() => {
    if (sessionStatus === "authenticated") {
      void refreshConnections().catch(() => undefined);
    }
  }, [refreshConnections, sessionStatus]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get("error");
    if (authError) {
      const message = authErrorMessage(authError);
      setAuthError(message);
      setErrorMessage(message);
      setConnectionNotice(null);
      replaceOAuthCallbackUrl();
      return;
    }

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

    if (status === "connected") {
      setErrorMessage(null);
      setConnectionNotice(`${connectionLabel(platform)} connected.`);
      void refreshConnections();
      replaceOAuthCallbackUrl();
      return;
    }

    setErrorMessage(params.get("message") ?? "Connection failed.");
    setConnectionNotice(null);
    replaceOAuthCallbackUrl();
  }, [refreshConnections]);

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
  const configuredOAuthProviders = oauthProviderOptions.filter((provider) => configuredProviders?.has(provider.id));

  async function submitPasswordAuth() {
    setAuthError(null);
    const response = await signIn("credentials", {
      email: authEmail,
      password: authPassword,
      name: authName,
      mode: authMode,
      redirect: false
    });

    if (response?.error) {
      setAuthError(response.error);
      return;
    }

    setAuthPassword("");
    window.location.assign(response?.url ?? "/");
  }

  async function submitCommand() {
    if (!sessionUserId) {
      setErrorMessage("Sign in before starting a run.");
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    setConnectionNotice(null);
    setEvents([]);
    setSelection(null);

    try {
      const response = await requestJson<CommandResponse>("/commands", {
        method: "POST",
        body: JSON.stringify({
          userId: sessionUserId,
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

    if (!configuredProviders?.has(platform)) {
      setErrorMessage(`${connectionLabel(platform)} sign-in is not configured.`);
      setConnectingPlatform(null);
      return;
    }

    try {
      await createProviderConnectIntent(platform);
    } catch (error) {
      setErrorMessage(messageForError(error));
      setConnectingPlatform(null);
      return;
    }

    const response = await signIn(
      platform,
      {
        callbackUrl: window.location.href,
        redirect: false
      },
      authorizationParamsForPlatform(platform)
    );

    if (response?.error) {
      setErrorMessage(response.error);
      setConnectingPlatform(null);
      return;
    }

    if (response?.url) {
      window.location.assign(response.url);
      return;
    }

    setConnectingPlatform(null);
  }

  async function revokeConnection(connectionId: string) {
    setErrorMessage(null);
    setConnectionNotice(null);

    try {
      await requestJson(`/connections/${encodeURIComponent(connectionId)}`, {
        method: "DELETE"
      });
      await refreshConnections();
      setConnectionNotice("Connection revoked.");
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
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

  if (sessionStatus !== "authenticated") {
    if (sessionStatus === "loading") {
      return (
        <main className="app-shell auth-shell">
          <section className="auth-panel">
            <div>
              <p className="eyebrow">CORTEX AI</p>
              <h1>Loading session</h1>
            </div>
            <p className="muted-copy">Checking your sign-in state.</p>
          </section>
        </main>
      );
    }

    return (
      <main className="app-shell auth-shell">
        <section className="auth-panel">
          <div>
            <p className="eyebrow">CORTEX AI</p>
            <h1>Sign in</h1>
          </div>
          {authError ? <div className="error-banner">{authError}</div> : null}
          {configuredProviders === null || configuredOAuthProviders.length > 0 ? (
            <div className="social-grid">
              {(configuredProviders === null ? oauthProviderOptions : configuredOAuthProviders).map((provider) => (
                <button
                  className="primary-button"
                  key={provider.id}
                  onClick={() => void signIn(provider.id, { callbackUrl: "/" })}
                  type="button"
                >
                  Continue with {provider.label}
                </button>
              ))}
            </div>
          ) : null}
          <form
            className="email-auth-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submitPasswordAuth();
            }}
          >
            <div className="segmented-control">
              <button
                className={authMode === "sign-in" ? "segment active-segment" : "segment"}
                onClick={() => setAuthMode("sign-in")}
                type="button"
              >
                Sign in
              </button>
              <button
                className={authMode === "sign-up" ? "segment active-segment" : "segment"}
                onClick={() => setAuthMode("sign-up")}
                type="button"
              >
                Create account
              </button>
            </div>
            {authMode === "sign-up" ? (
              <label>
                Name
                <input value={authName} onChange={(event) => setAuthName(event.target.value)} />
              </label>
            ) : null}
            <label>
              Email
              <input autoComplete="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} type="email" />
            </label>
            <label>
              Password
              <input
                autoComplete={authMode === "sign-in" ? "current-password" : "new-password"}
                value={authPassword}
                onChange={(event) => setAuthPassword(event.target.value)}
                type="password"
              />
            </label>
            <button className="primary-button full-width" type="submit">
              {authMode === "sign-in" ? "Sign in with email" : "Create email account"}
            </button>
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <section className="top-bar">
        <div>
          <p className="eyebrow">CORTEX AI Simulator</p>
          <h1>Mock workflow control room</h1>
        </div>
        <div className="run-summary">
          <span>{session.user?.primaryEmail ?? session.user?.email}</span>
          <span className={`status-pill ${runStatusTone}`}>{run?.status ?? "NO_RUN"}</span>
          <span>{runId ?? "Start a run"}</span>
          <span>Events: {events.length}</span>
          <span>Stream: {eventStreamStatus}</span>
          <button className="secondary-button" onClick={() => void signOut()} type="button">
            Sign out
          </button>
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
            Session user
            <input readOnly value={sessionUserId} />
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
          <button className="secondary-button" onClick={() => void refreshConnections()} type="button">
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
              <button
                className="primary-button"
                disabled={connectingPlatform === "github" || !configuredProviders?.has("github")}
                onClick={() => void connectPlatform("github")}
                title={configuredProviders?.has("github") ? undefined : "GitHub Auth.js provider is not configured in the web app."}
                type="button"
              >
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
              <button
                className="primary-button"
                disabled={connectingPlatform === "google" || !configuredProviders?.has("google")}
                onClick={() => void connectPlatform("google")}
                title={configuredProviders?.has("google") ? undefined : "Google Auth.js provider is not configured in the web app."}
                type="button"
              >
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
              <button
                className="primary-button"
                disabled={connectingPlatform === "linkedin" || !configuredProviders?.has("linkedin")}
                onClick={() => void connectPlatform("linkedin")}
                title={configuredProviders?.has("linkedin") ? undefined : "LinkedIn Auth.js provider is not configured in the web app."}
                type="button"
              >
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
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers
  });

  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new Error(typeof payload?.message === "string" ? payload.message : JSON.stringify(payload));
  }

  return payload as T;
}

async function createProviderConnectIntent(platform: "github" | "google" | "linkedin") {
  const response = await fetch(`/api/auth/connect/${platform}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      redirectAfter: window.location.href
    })
  });

  const payload = (await response.json().catch(() => null)) as { message?: string } | null;
  if (!response.ok) {
    throw new Error(payload?.message ?? `Could not start ${connectionLabel(platform)} connection.`);
  }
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

function authErrorMessage(error: string) {
  if (error === "OAuthSignin") {
    return "Could not start provider sign-in. Check the OAuth app configuration.";
  }

  if (error === "OAuthCallback") {
    return "Provider callback failed. Check the selected OAuth account and permissions.";
  }

  return error;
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

function authorizationParamsForPlatform(platform: "github" | "google" | "linkedin") {
  if (platform === "linkedin") {
    return {
      scope: "openid profile email w_member_social"
    };
  }

  return undefined;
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
    "userId",
    "error"
  ]) {
    url.searchParams.delete(key);
  }

  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}
