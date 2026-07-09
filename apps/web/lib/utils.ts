import type { ChatMessageResponse, Platform, SagaRunStatus, SagaStepStatus } from "@cortex/shared";
import type { ChatSourceView, ChatTurn, ChatMessageView, JsonRecord, ResourcesResponse, SagaEvent, SagaStepView, UserConnectionView } from "./types";

const API_BASE_URL = "/api/cortex";

export async function requestJson<T>(path: string, init: RequestInit = {}) {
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

export function chatResponseText(response: ChatMessageResponse) {
  if (response.answer) {
    return response.answer.text;
  }

  if (response.clarificationQuestion) {
    return response.clarificationQuestion;
  }

  if (response.unsupportedReason) {
    return response.unsupportedReason;
  }

  if (response.runId) {
    return `Generated Saga plan ${response.runId}.`;
  }

  return response.status;
}

export function isVisibleChatMessage(message: ChatMessageView): message is ChatMessageView & { role: "user" | "assistant" } {
  return message.role === "user" || message.role === "assistant";
}

export function chatTurnFromMessage(message: ChatMessageView & { role: "user" | "assistant" }): ChatTurn {
  const payload = isRecord(message.payload) ? message.payload : {};
  const answer = isRecord(payload.answer) ? payload.answer : null;
  const sources = answer && Array.isArray(answer.sources) ? answer.sources.filter(isChatSourceView) : [];
  const planId = typeof payload.planId === "string" ? payload.planId : null;
  const runId = typeof payload.runId === "string" ? payload.runId : null;
  const status = typeof payload.status === "string" ? payload.status : undefined;

  return {
    id: message.id,
    role: message.role,
    content: message.content,
    intent: message.intent ?? undefined,
    status,
    planId,
    runId,
    sources
  };
}

export function isChatSourceView(value: unknown): value is ChatSourceView {
  return isRecord(value) && typeof value.type === "string" && typeof value.id === "string";
}

export function chatContextFromSelections(selections: {
  selectedRepositoryFullName: string;
  selectedSpreadsheetId: string;
  selectedSpreadsheetTitle: string;
  selectedWorksheetName: string;
}): JsonRecord {
  const selectedResources: JsonRecord = {};
  const selectedRepositoryFullName = selections.selectedRepositoryFullName.trim();
  const selectedSpreadsheetId = selections.selectedSpreadsheetId.trim();
  const selectedSpreadsheetTitle = selections.selectedSpreadsheetTitle.trim();
  const selectedWorksheetName = selections.selectedWorksheetName.trim();

  if (selectedRepositoryFullName) {
    selectedResources.github = { selectedRepositoryFullName };
  }

  if (selectedSpreadsheetId || selectedSpreadsheetTitle || selectedWorksheetName) {
    selectedResources.google = {
      ...(selectedSpreadsheetId ? { selectedSpreadsheetId, spreadsheetId: selectedSpreadsheetId } : {}),
      ...(selectedSpreadsheetTitle
        ? { selectedSpreadsheetTitle, spreadsheetTitle: selectedSpreadsheetTitle, title: selectedSpreadsheetTitle }
        : {}),
      ...(selectedWorksheetName ? { worksheetName: selectedWorksheetName } : {})
    };
  }

  return Object.keys(selectedResources).length > 0 ? { selectedResources } : {};
}

export async function createProviderConnectIntent(platform: "github" | "google" | "linkedin") {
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

export function mergeEvent(current: SagaEvent[], event: SagaEvent) {
  if (current.some((candidate) => candidate.id === event.id)) {
    return current;
  }

  return [...current, event].sort((left, right) => Number(left.id) - Number(right.id));
}

export function summarizeArtifact(payload: JsonRecord) {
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

export function statusTone(status?: SagaRunStatus | SagaStepStatus | string) {
  if (status === "COMPLETED" || status === "approved") {
    return "ok";
  }

  if (status === "RUNNING" || status === "QUEUED" || status === "READY" || status === "PLANNING" || status === "generated") {
    return "active";
  }

  if (status === "RETRY_SCHEDULED" || status === "PARTIALLY_COMPLETE_RETRYING") {
    return "warning";
  }

  if (status === "WAITING_FOR_AUTH" || status === "WAITING_FOR_USER") {
    return "blocked";
  }

  if (status === "FAILED" || status === "PLAN_FAILED" || status === "CANCELLED" || status === "rejected" || status === "cancelled") {
    return "failed";
  }

  return "muted";
}

export function isExecutingRunStatus(status: SagaRunStatus) {
  return status === "RUNNING" || status === "PARTIALLY_COMPLETE_RETRYING" || status === "WAITING_FOR_USER";
}

export function formatTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(value));
}

export function githubResourceSyncLabel(sync: NonNullable<NonNullable<UserConnectionView["resourceSync"]>["github"]>) {
  if (sync.status === "error") {
    return `GitHub sync failed: ${sync.error?.message ?? sync.error?.code ?? "unknown error"}`;
  }

  const repositoryCount = typeof sync.repositoryCount === "number" ? sync.repositoryCount : 0;
  const refreshedAt = sync.refreshedAt ? ` at ${formatTime(sync.refreshedAt)}` : "";
  return `GitHub synced ${resourceCountLabel(repositoryCount, "repository")}${refreshedAt}`;
}

export function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function messageForError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function authErrorMessage(error: string) {
  if (error === "OAuthSignin") {
    return "Could not start provider sign-in. Check the OAuth app configuration.";
  }

  if (error === "OAuthCallback") {
    return "Provider callback failed. Check the selected OAuth account and permissions.";
  }

  return error;
}

export function parseConnectionCallbackPlatform(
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

export function connectionLabel(platform: "github" | "google" | "linkedin") {
  if (platform === "github") {
    return "GitHub";
  }

  return platform === "google" ? "Google" : "LinkedIn";
}

export function defaultGitHubRepository(resources: ResourcesResponse) {
  return (
    resources.defaults.github?.repository ??
    resources.resources.github.repositories.find((repository) => repository.selected || repository.isDefault) ??
    (resources.resources.github.repositories.length === 1 ? resources.resources.github.repositories[0] : null)
  );
}

export function defaultGoogleSpreadsheet(resources: ResourcesResponse) {
  return (
    resources.defaults.google?.spreadsheet ??
    resources.resources.google.spreadsheets.find((spreadsheet) => spreadsheet.selected || spreadsheet.isDefault) ??
    (resources.resources.google.spreadsheets.length === 1 ? resources.resources.google.spreadsheets[0] : null)
  );
}

export function resourceCountLabel(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function authorizationParamsForPlatform(platform: "github" | "google" | "linkedin") {
  if (platform === "linkedin") {
    return {
      scope: "openid profile email w_member_social"
    };
  }

  return undefined;
}

export function needsLinkedInApproval(step: SagaStepView) {
  return step.id === "publish_linkedin_post" && step.error?.code === "LINKEDIN_APPROVAL_REQUIRED";
}

export function replaceOAuthCallbackUrl() {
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
