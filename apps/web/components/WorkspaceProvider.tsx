"use client";

import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from "react";
import { getProviders, signIn, useSession } from "next-auth/react";
import type { Platform, SagaRunStatus, SagaStepStatus, ChatMessageResponse } from "@cortex/shared";
import type {
  ChatTurn,
  SagaEvent,
  SagaRunView,
  UserConnectionView,
  ResourcesResponse,
  DashboardResponse,
  InspectorSelection,
  PlanReviewResponse,
  DashboardViewKey,
  GeneratedPlanView,
  UserArtifactView,
  ConversationSummaryView,
  ConnectionsResponse,
  ChatConversationResponse,
  UserMemoryView,
  KnowledgeEntityView,
  KnowledgeSearchResultView,
  KnowledgeSearchResponse,
  KnowledgeRefreshResponse,
  KnowledgeGraphEdgeView,
  KnowledgeGraphNodeView,
  KnowledgeGraphResponse,
} from "../lib/types";
import {
  requestJson,
  chatResponseText,
  isVisibleChatMessage,
  chatTurnFromMessage,
  chatContextFromSelections,
  createProviderConnectIntent,
  mergeEvent,
  messageForError,
  authErrorMessage,
  parseConnectionCallbackPlatform,
  connectionLabel,
  defaultGitHubRepository,
  defaultGoogleSpreadsheet,
  authorizationParamsForPlatform,
  replaceOAuthCallbackUrl,
  statusTone,
  isExecutingRunStatus,
} from "../lib/utils";

const DEFAULT_COMMAND =
  "I just finished the core authentication module for CORTEX AI on GitHub. Summarize my progress, post a professional update to LinkedIn, and log the milestone in my tracking sheet.";

export const INITIAL_RESOURCE_SELECTIONS = {
  selectedRepositoryFullName: "",
  selectedSpreadsheetId: "",
  selectedSpreadsheetTitle: "",
  selectedWorksheetName: "",
};

export const canvasNodeWidth = 188;
export const canvasNodeHeight = 108;

export interface WorkspaceContextValue {
  // Session
  session: ReturnType<typeof useSession>["data"];
  sessionStatus: ReturnType<typeof useSession>["status"];
  sessionUserId: string;
  // Auth
  authMode: "sign-in" | "sign-up";
  setAuthMode: (mode: "sign-in" | "sign-up") => void;
  authEmail: string;
  setAuthEmail: (v: string) => void;
  authPassword: string;
  setAuthPassword: (v: string) => void;
  authName: string;
  setAuthName: (v: string) => void;
  authError: string | null;
  setAuthError: (v: string | null) => void;
  submitPasswordAuth: () => Promise<void>;
  // Chat
  chatInput: string;
  setChatInput: (v: string) => void;
  chatTurns: ChatTurn[];
  isChatSubmitting: boolean;
  submitChatMessage: () => Promise<void>;
  // Plan
  activePlanReview: PlanReviewResponse | null;
  isPlanDecisionPending: boolean;
  approveGeneratedPlan: (planId: string) => Promise<void>;
  reviewGeneratedPlan: (planId: string) => Promise<void>;
  rejectGeneratedPlan: (planId: string) => Promise<void>;
  cancelGeneratedPlan: (planId: string) => Promise<void>;
  // Resources
  resourceSelections: typeof INITIAL_RESOURCE_SELECTIONS;
  setResourceSelections: React.Dispatch<React.SetStateAction<typeof INITIAL_RESOURCE_SELECTIONS>>;
  setResourceSelection: (key: keyof typeof INITIAL_RESOURCE_SELECTIONS, value: string) => void;
  resourceContext: ResourcesResponse | null;
  isResourceRefreshing: boolean;
  resourceRefreshError: string | null;
  refreshResources: (options?: { force?: boolean }) => Promise<ResourcesResponse>;
  // Dashboard
  dashboard: DashboardResponse | null;
  isDashboardRefreshing: boolean;
  refreshDashboard: (options?: { force?: boolean }) => Promise<DashboardResponse>;
  activeDashboardView: DashboardViewKey;
  setActiveDashboardView: (view: DashboardViewKey) => void;
  // Run/Event state
  runId: string | null;
  run: SagaRunView | null;
  events: SagaEvent[];
  selection: InspectorSelection | null;
  setSelection: (s: InspectorSelection | null) => void;
  eventStreamStatus: string;
  // Connections
  connections: UserConnectionView[];
  connectingPlatform: "github" | "google" | "linkedin" | null;
  errorMessage: string | null;
  setErrorMessage: (v: string | null) => void;
  connectionNotice: string | null;
  configuredProviders: Set<string> | null;
  connectPlatform: (platform: "github" | "google" | "linkedin") => Promise<void>;
  revokeConnection: (connectionId: string) => Promise<void>;
  // Actions
  retryStep: (stepId: string) => Promise<void>;
  approveStep: (stepId: string) => Promise<void>;
  inspectDashboardRun: (runId: string) => Promise<void>;
  loadConversation: (conversationId: string) => Promise<void>;
  inspectArtifact: (artifact: UserArtifactView) => Promise<void>;
  dragCanvasNode: (stepId: string, event: PointerEvent<HTMLButtonElement>) => void;
  // Canvas
  canvasNodePositions: Record<string, { x: number; y: number }>;
  // Derived
  runStatusTone: string;
  eventRows: SagaEvent[];
  retryTimeline: SagaRunView["steps"];
  selectedPayload: InspectorSelection | null;
  githubConnection: UserConnectionView | undefined;
  googleConnection: UserConnectionView | undefined;
  linkedInConnection: UserConnectionView | undefined;
  configuredOAuthProviders: Array<{ id: "github" | "google" | "linkedin"; label: string }>;
  githubResourceSync: NonNullable<NonNullable<UserConnectionView["resourceSync"]>["github"]> | null;
  dashboardSummary: DashboardResponse["summary"] | undefined;
  dashboardRuns: DashboardResponse["runs"];
  approvalQueue: GeneratedPlanView[];
  artifactHistory: UserArtifactView[];
  conversations: ConversationSummaryView[];
  memories: UserMemoryView[];
  knowledgeEntities: KnowledgeEntityView[];
  knowledgeSearchResults: KnowledgeSearchResultView[];
  knowledgeGraph: KnowledgeGraphResponse | null;
  selectedKnowledgeNode: KnowledgeGraphNodeView | null;
  selectedKnowledgeEdge: KnowledgeGraphEdgeView | null;
  isKnowledgeRefreshing: boolean;
  refreshKnowledge: () => Promise<KnowledgeRefreshResponse>;
  searchKnowledge: (query: string) => Promise<void>;
  loadKnowledgeGraph: (options?: { query?: string; limit?: number }) => Promise<KnowledgeGraphResponse>;
  selectKnowledgeNode: (node: KnowledgeGraphNodeView | null) => void;
  selectKnowledgeEdge: (edge: KnowledgeGraphEdgeView | null) => void;
  updateMemory: (memoryId: string, patch: Partial<Pick<UserMemoryView, "content" | "summary" | "category" | "status">>) => Promise<void>;
  deleteMemory: (memoryId: string) => Promise<void>;
  reindexMemory: (memoryId: string) => Promise<void>;
  mergeMemories: (memoryIds: string[], content?: string) => Promise<void>;
  updateKnowledgeEntity: (entityId: string, patch: Partial<Pick<KnowledgeEntityView, "summary" | "status">>) => Promise<void>;
  deleteKnowledgeEntity: (entityId: string) => Promise<void>;
  reindexKnowledgeEntity: (entityId: string) => Promise<void>;
  connectedPlatformCount: number;
  activeRunCount: number;
  canvasSteps: SagaRunView["steps"];
  canvasWidth: number;
  canvasHeight: number;
  canvasEdges: Array<{ from: string; to: string }>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

const oauthProviderOptions: Array<{ id: "github" | "google" | "linkedin"; label: string }> = [
  { id: "google", label: "Google" },
  { id: "github", label: "GitHub" },
  { id: "linkedin", label: "LinkedIn" },
];

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { data: session, status: sessionStatus } = useSession();
  const sessionUserId = session?.user?.id ?? "";

  const [authMode, setAuthMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authName, setAuthName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState(DEFAULT_COMMAND);
  const [chatConversationId, setChatConversationId] = useState<string | null>(null);
  const [chatTurns, setChatTurns] = useState<ChatTurn[]>([]);
  const [isChatSubmitting, setIsChatSubmitting] = useState(false);
  const [activePlanReview, setActivePlanReview] = useState<PlanReviewResponse | null>(null);
  const [isPlanDecisionPending, setIsPlanDecisionPending] = useState(false);
  const [resourceSelections, setResourceSelections] = useState(INITIAL_RESOURCE_SELECTIONS);
  const [resourceContext, setResourceContext] = useState<ResourcesResponse | null>(null);
  const [isResourceRefreshing, setIsResourceRefreshing] = useState(false);
  const [resourceRefreshError, setResourceRefreshError] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [isDashboardRefreshing, setIsDashboardRefreshing] = useState(false);
  const [knowledgeSearchResults, setKnowledgeSearchResults] = useState<KnowledgeSearchResultView[]>([]);
  const [knowledgeGraph, setKnowledgeGraph] = useState<KnowledgeGraphResponse | null>(null);
  const [selectedKnowledgeNode, setSelectedKnowledgeNode] = useState<KnowledgeGraphNodeView | null>(null);
  const [selectedKnowledgeEdge, setSelectedKnowledgeEdge] = useState<KnowledgeGraphEdgeView | null>(null);
  const [isKnowledgeRefreshing, setIsKnowledgeRefreshing] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<SagaRunView | null>(null);
  const [events, setEvents] = useState<SagaEvent[]>([]);
  const [selection, setSelection] = useState<InspectorSelection | null>(null);
  const [eventStreamStatus, setEventStreamStatus] = useState("idle");
  const [connections, setConnections] = useState<UserConnectionView[]>([]);
  const [connectingPlatform, setConnectingPlatform] = useState<"github" | "google" | "linkedin" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);
  const [configuredProviders, setConfiguredProviders] = useState<Set<string> | null>(null);
  const [activeDashboardView, setActiveDashboardView] = useState<DashboardViewKey>("sources");
  const [canvasNodePositions, setCanvasNodePositions] = useState<Record<string, { x: number; y: number }>>({});
  const autoFocusedRunIdRef = useRef<string | null>(null);

  const refreshRun = useCallback(async (targetRunId: string) => {
    const nextRun = await requestJson<SagaRunView>(`/runs/${encodeURIComponent(targetRunId)}`);
    setRun(nextRun);
    setSelection((current) => current ?? { kind: "run", label: nextRun.id, value: nextRun });
  }, []);

  const refreshPlan = useCallback(async (targetPlanId: string) => {
    const review = await requestJson<PlanReviewResponse>(`/plans/${encodeURIComponent(targetPlanId)}`);
    setActivePlanReview(review);
    setRunId(review.run.id);
    setRun(review.run);
    setSelection((current) => current ?? { kind: "run", label: review.run.id, value: review.run });
    return review;
  }, []);

  const refreshConnections = useCallback(async () => {
    const response = await requestJson<ConnectionsResponse>("/connections");
    setConnections(response.connections);
  }, []);

  const refreshResources = useCallback(async (options: { force?: boolean } = {}) => {
    setIsResourceRefreshing(true);
    setResourceRefreshError(null);
    try {
      const response = await requestJson<ResourcesResponse>(`/me/resources${options.force ? "?refresh=true" : ""}`);
      setResourceContext(response);
      return response;
    } catch (error) {
      setResourceRefreshError(messageForError(error));
      throw error;
    } finally {
      setIsResourceRefreshing(false);
    }
  }, []);

  const refreshDashboard = useCallback(async (options: { force?: boolean } = {}) => {
    setIsDashboardRefreshing(true);
    try {
      const response = await requestJson<DashboardResponse>(`/me/dashboard${options.force ? "?refresh=true" : ""}`);
      setDashboard(response);
      setConnections(response.connections);
      setResourceContext(response.resources);
      return response;
    } finally {
      setIsDashboardRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void getProviders()
      .then((providers) => setConfiguredProviders(new Set(Object.keys(providers ?? {}))))
      .catch(() => setConfiguredProviders(new Set()));
  }, []);

  useEffect(() => {
    if (sessionStatus === "authenticated") {
      void refreshDashboard({ force: true }).catch(() => {
        void refreshConnections().catch(() => undefined);
        void refreshResources({ force: true }).catch(() => undefined);
      });
    }
  }, [refreshConnections, refreshDashboard, refreshResources, sessionStatus]);

  useEffect(() => {
    if (!resourceContext) return;
    setResourceSelections((current) => {
      const defaultSpreadsheet = defaultGoogleSpreadsheet(resourceContext);
      return {
        selectedRepositoryFullName:
          current.selectedRepositoryFullName || defaultGitHubRepository(resourceContext)?.fullName || "",
        selectedSpreadsheetId: current.selectedSpreadsheetId || defaultSpreadsheet?.spreadsheetId || "",
        selectedSpreadsheetTitle: current.selectedSpreadsheetTitle || defaultSpreadsheet?.title || "",
        selectedWorksheetName: current.selectedWorksheetName || defaultSpreadsheet?.worksheetName || "",
      };
    });
  }, [resourceContext]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authErr = params.get("error");
    if (authErr) {
      const message = authErrorMessage(authErr);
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
    if (!platform || !status) return;

    if (status === "connected") {
      setErrorMessage(null);
      setConnectionNotice(`${connectionLabel(platform)} connected.`);
      void refreshConnections();
      void refreshResources({ force: platform === "github" });
      void refreshDashboard({ force: platform === "github" }).catch(() => undefined);
      replaceOAuthCallbackUrl();
      return;
    }
    setErrorMessage(params.get("message") ?? "Connection failed.");
    setConnectionNotice(null);
    replaceOAuthCallbackUrl();
  }, [refreshConnections, refreshResources, refreshDashboard]);

  useEffect(() => {
    if (!runId) return;
    const source = new EventSource(`/api/cortex/runs/${encodeURIComponent(runId)}/events`);
    setEventStreamStatus("connecting");
    source.onopen = () => setEventStreamStatus("live");
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as SagaEvent;
      setEvents((current) => mergeEvent(current, event));
      void refreshRun(runId);
    };
    source.onerror = () => setEventStreamStatus("reconnecting");
    return () => {
      source.close();
      setEventStreamStatus("closed");
    };
  }, [refreshRun, runId]);

  useEffect(() => {
    if (!runId) return;
    const interval = setInterval(() => {
      void refreshRun(runId).catch(() => undefined);
    }, 2000);
    return () => clearInterval(interval);
  }, [refreshRun, runId]);

  useEffect(() => {
    if (!run) {
      setCanvasNodePositions({});
      return;
    }
    setCanvasNodePositions((current) => {
      const next: Record<string, { x: number; y: number }> = {};
      run.steps.forEach((step, index) => {
        next[step.id] = current[step.id] ?? {
          x: 48 + index * 220,
          y: 82 + (index % 2) * 170,
        };
      });
      return next;
    });
  }, [run]);

  useEffect(() => {
    if (!run || !isExecutingRunStatus(run.status) || autoFocusedRunIdRef.current === run.id) return;
    autoFocusedRunIdRef.current = run.id;
    setActiveDashboardView("runs");
    setSelection((current) => current ?? { kind: "run", label: run.id, value: run });
  }, [run]);

  // ---------- derived values ----------
  const runStatusTone = statusTone(run?.status);
  const eventRows = useMemo(() => events.slice().reverse(), [events]);
  const retryTimeline = useMemo(
    () => run?.steps.filter((step) => step.attempts > 0 || step.nextRetryAt || step.error) ?? [],
    [run]
  );
  const selectedPayload = selection ?? (run ? { kind: "run" as const, label: run.id, value: run } : null);
  const githubConnection = connections.find((c) => c.platform === "github" && c.status === "connected");
  const googleConnection = connections.find((c) => c.platform === "google" && c.status === "connected");
  const linkedInConnection = connections.find((c) => c.platform === "linkedin" && c.status === "connected");
  const configuredOAuthProviders = oauthProviderOptions.filter((p) => configuredProviders?.has(p.id));
  const githubResourceSync = resourceContext?.resources.github.connections[0]?.resourceSync?.github ?? null;
  const dashboardSummary = dashboard?.summary;
  const dashboardRuns = dashboard?.runs ?? [];
  const approvalQueue = dashboard?.approvalQueue ?? [];
  const artifactHistory = dashboard?.artifacts ?? [];
  const conversations = dashboard?.conversations ?? [];
  const memories = dashboard?.knowledge.memories ?? [];
  const knowledgeEntities = dashboard?.knowledge.entities ?? [];
  const connectedPlatformCount =
    dashboardSummary?.connectedPlatforms ??
    new Set(connections.filter((c) => c.status === "connected").map((c) => c.platform)).size;
  const activeRunCount =
    dashboardSummary?.activeRuns ??
    dashboardRuns.filter((c) => !["COMPLETED", "FAILED", "CANCELLED"].includes(c.status)).length;
  const canvasSteps = run?.steps ?? [];
  const canvasWidth = Math.max(920, canvasSteps.length * 236 + 120);
  const canvasHeight = Math.max(
    520,
    ...canvasSteps.map((step) => (canvasNodePositions[step.id]?.y ?? 0) + canvasNodeHeight + 72)
  );
  const canvasEdges = canvasSteps.flatMap((step, index) => {
    const dependencies = step.dependsOn.length > 0 ? step.dependsOn : index > 0 ? [canvasSteps[index - 1].id] : [];
    return dependencies.map((depId) => ({ from: depId, to: step.id }));
  });

  // ---------- actions ----------
  async function submitPasswordAuth() {
    setAuthError(null);
    const response = await signIn("credentials", {
      email: authEmail,
      password: authPassword,
      name: authName,
      mode: authMode,
      redirect: false,
    });
    if (response?.error) {
      setAuthError(response.error);
      return;
    }
    setAuthPassword("");
    window.location.assign(response?.url ?? "/");
  }

  async function submitChatMessage() {
    if (!sessionUserId) {
      setErrorMessage("Sign in before sending a message.");
      return;
    }
    const message = chatInput.trim();
    if (!message) {
      setErrorMessage("Add a message before sending.");
      return;
    }
    setIsChatSubmitting(true);
    setErrorMessage(null);
    setConnectionNotice(null);
    try {
      const response = await requestJson<ChatMessageResponse>("/chat/messages", {
        method: "POST",
        body: JSON.stringify({
          conversationId: chatConversationId ?? undefined,
          message,
          context: chatContextFromSelections(resourceSelections),
        }),
      });
      setChatConversationId(response.conversationId);
      setChatTurns((current) => [
        ...current,
        { id: response.messageId, role: "user", content: message },
        {
          id: response.assistantMessageId ?? `${response.messageId}-assistant`,
          role: "assistant",
          content: chatResponseText(response),
          intent: response.intent,
          status: response.status,
          runId: response.runId,
          planId: response.planId,
          sources: response.answer?.sources ?? [],
        },
      ]);
      setChatInput("");
      if (response.runId) {
        setRunId(response.runId);
        setEvents([]);
        setSelection(null);
        await refreshRun(response.runId);
      }
      if (response.planId) {
        await refreshPlan(response.planId);
      }
      await refreshDashboard().catch(() => undefined);
      await loadKnowledgeGraph().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    } finally {
      setIsChatSubmitting(false);
    }
  }

  async function retryStep(stepId: string) {
    if (!runId) return;
    setErrorMessage(null);
    try {
      await requestJson(`/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}/retry`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refreshRun(runId);
      await refreshDashboard().catch(() => undefined);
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
    const response = await signIn(platform, { callbackUrl: window.location.href, redirect: false }, authorizationParamsForPlatform(platform));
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
      await requestJson(`/connections/${encodeURIComponent(connectionId)}`, { method: "DELETE" });
      await refreshConnections();
      await refreshResources();
      await refreshDashboard().catch(() => undefined);
      setConnectionNotice("Connection revoked.");
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function approveStep(stepId: string) {
    if (!runId) return;
    setErrorMessage(null);
    try {
      await requestJson(`/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(stepId)}/approve`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refreshRun(runId);
      await refreshDashboard().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function approveGeneratedPlan(planId: string) {
    setIsPlanDecisionPending(true);
    setErrorMessage(null);
    setConnectionNotice(null);
    try {
      const review = await requestJson<PlanReviewResponse>(`/plans/${encodeURIComponent(planId)}/approve`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setActivePlanReview(review);
      setRunId(review.run.id);
      setRun(review.run);
      setEvents([]);
      setSelection({ kind: "run", label: review.run.id, value: review.run });
      setActiveDashboardView("runs");
      await refreshDashboard().catch(() => undefined);
      setConnectionNotice("Plan approved. Execution queued.");
    } catch (error) {
      setErrorMessage(messageForError(error));
    } finally {
      setIsPlanDecisionPending(false);
    }
  }

  async function reviewGeneratedPlan(planId: string) {
    setActiveDashboardView("approvals");
    await refreshPlan(planId);
  }

  async function rejectGeneratedPlan(planId: string) {
    await closeGeneratedPlan(planId, "reject");
  }

  async function cancelGeneratedPlan(planId: string) {
    await closeGeneratedPlan(planId, "cancel");
  }

  async function closeGeneratedPlan(planId: string, action: "reject" | "cancel") {
    setIsPlanDecisionPending(true);
    setErrorMessage(null);
    setConnectionNotice(null);
    try {
      const review = await requestJson<PlanReviewResponse>(`/plans/${encodeURIComponent(planId)}/${action}`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      setActivePlanReview(review);
      setRunId(review.run.id);
      setRun(review.run);
      setSelection({ kind: "run", label: review.run.id, value: review.run });
      await refreshDashboard().catch(() => undefined);
      setConnectionNotice(action === "reject" ? "Plan rejected." : "Plan cancelled.");
    } catch (error) {
      setErrorMessage(messageForError(error));
    } finally {
      setIsPlanDecisionPending(false);
    }
  }

  async function inspectDashboardRun(targetRunId: string) {
    setRunId(targetRunId);
    setEvents([]);
    setSelection(null);
    await refreshRun(targetRunId);
  }

  async function loadConversation(conversationId: string) {
    setErrorMessage(null);
    try {
      const response = await requestJson<ChatConversationResponse>(
        `/chat/conversations/${encodeURIComponent(conversationId)}`
      );
      setChatConversationId(response.conversation.id);
      setChatTurns(response.messages.filter(isVisibleChatMessage).map(chatTurnFromMessage));
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function inspectArtifact(artifact: UserArtifactView) {
    setSelection({
      kind: "artifact",
      label: `${artifact.platform} ${artifact.artifactType}`,
      value: artifact,
    });
    setRunId(artifact.runId);
    await refreshRun(artifact.runId).catch(() => undefined);
  }

  async function refreshKnowledge() {
    setIsKnowledgeRefreshing(true);
    setErrorMessage(null);
    try {
      const response = await requestJson<KnowledgeRefreshResponse>("/knowledge/refresh", {
        method: "POST",
        body: JSON.stringify({})
      });
      await refreshDashboard().catch(() => undefined);
      await loadKnowledgeGraph().catch(() => undefined);
      return response;
    } catch (error) {
      setErrorMessage(messageForError(error));
      throw error;
    } finally {
      setIsKnowledgeRefreshing(false);
    }
  }

  async function searchKnowledge(query: string) {
    setErrorMessage(null);
    try {
      const response = await requestJson<KnowledgeSearchResponse>(
        `/knowledge/search?query=${encodeURIComponent(query)}&limit=20`
      );
      setKnowledgeSearchResults(response.results);
      await loadKnowledgeGraph({ query, limit: 150 });
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function loadKnowledgeGraph(options: { query?: string; limit?: number } = {}) {
    setErrorMessage(null);
    const params = new URLSearchParams();
    params.set("limit", String(options.limit ?? 150));
    params.set("status", "active");
    if (options.query?.trim()) {
      params.set("query", options.query.trim());
    }

    try {
      const response = await requestJson<KnowledgeGraphResponse>(`/knowledge/graph?${params.toString()}`);
      setKnowledgeGraph(response);
      setSelectedKnowledgeNode((current) =>
        current && response.nodes.some((node) => node.id === current.id) ? current : response.nodes[0] ?? null
      );
      setSelectedKnowledgeEdge((current) =>
        current && response.edges.some((edge) => edge.id === current.id) ? current : null
      );
      return response;
    } catch (error) {
      setErrorMessage(messageForError(error));
      throw error;
    }
  }

  function selectKnowledgeNode(node: KnowledgeGraphNodeView | null) {
    setSelectedKnowledgeNode(node);
    if (node) {
      setSelectedKnowledgeEdge(null);
    }
  }

  function selectKnowledgeEdge(edge: KnowledgeGraphEdgeView | null) {
    setSelectedKnowledgeEdge(edge);
    if (edge) {
      setSelectedKnowledgeNode(null);
    }
  }

  async function updateMemory(
    memoryId: string,
    patch: Partial<Pick<UserMemoryView, "content" | "summary" | "category" | "status">>
  ) {
    setErrorMessage(null);
    try {
      await requestJson(`/me/memories/${encodeURIComponent(memoryId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refreshDashboard().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function deleteMemory(memoryId: string) {
    setErrorMessage(null);
    try {
      await requestJson(`/me/memories/${encodeURIComponent(memoryId)}`, { method: "DELETE" });
      await refreshDashboard().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function reindexMemory(memoryId: string) {
    setErrorMessage(null);
    try {
      await requestJson(`/me/memories/${encodeURIComponent(memoryId)}/reindex`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refreshDashboard().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function mergeMemories(memoryIds: string[], content?: string) {
    setErrorMessage(null);
    try {
      await requestJson("/me/memories/merge", {
        method: "POST",
        body: JSON.stringify({ memoryIds, content }),
      });
      await refreshDashboard().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function updateKnowledgeEntity(
    entityId: string,
    patch: Partial<Pick<KnowledgeEntityView, "summary" | "status">>
  ) {
    setErrorMessage(null);
    try {
      await requestJson(`/knowledge/entities/${encodeURIComponent(entityId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refreshDashboard().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function deleteKnowledgeEntity(entityId: string) {
    setErrorMessage(null);
    try {
      await requestJson(`/knowledge/entities/${encodeURIComponent(entityId)}`, { method: "DELETE" });
      await refreshDashboard().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  async function reindexKnowledgeEntity(entityId: string) {
    setErrorMessage(null);
    try {
      await requestJson(`/knowledge/entities/${encodeURIComponent(entityId)}/reindex`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refreshDashboard().catch(() => undefined);
    } catch (error) {
      setErrorMessage(messageForError(error));
    }
  }

  function dragCanvasNode(stepId: string, event: PointerEvent<HTMLButtonElement>) {
    if (event.buttons !== 1) return;
    const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!bounds) return;
    setCanvasNodePositions((current) => {
      const position = current[stepId] ?? { x: 32, y: 32 };
      return {
        ...current,
        [stepId]: {
          x: Math.min(Math.max(position.x + event.movementX, 18), Math.max(18, bounds.width - canvasNodeWidth - 18)),
          y: Math.min(Math.max(position.y + event.movementY, 18), Math.max(18, bounds.height - canvasNodeHeight - 18)),
        },
      };
    });
  }

  function setResourceSelection(key: keyof typeof INITIAL_RESOURCE_SELECTIONS, value: string) {
    setResourceSelections((current) => ({ ...current, [key]: value }));
  }

  const contextValue: WorkspaceContextValue = {
    session, sessionStatus, sessionUserId,
    authMode, setAuthMode, authEmail, setAuthEmail, authPassword, setAuthPassword,
    authName, setAuthName, authError, setAuthError, submitPasswordAuth,
    chatInput, setChatInput, chatTurns, isChatSubmitting, submitChatMessage,
    activePlanReview, isPlanDecisionPending, approveGeneratedPlan, reviewGeneratedPlan,
    rejectGeneratedPlan, cancelGeneratedPlan,
    resourceSelections, setResourceSelections, setResourceSelection,
    resourceContext, isResourceRefreshing, resourceRefreshError, refreshResources,
    dashboard, isDashboardRefreshing, refreshDashboard, activeDashboardView, setActiveDashboardView,
    runId, run, events, selection, setSelection, eventStreamStatus,
    connections, connectingPlatform, errorMessage, setErrorMessage,
    connectionNotice, configuredProviders,
    connectPlatform, revokeConnection,
    retryStep, approveStep, inspectDashboardRun, loadConversation, inspectArtifact,
    dragCanvasNode, canvasNodePositions,
    runStatusTone, eventRows, retryTimeline, selectedPayload,
    githubConnection, googleConnection, linkedInConnection, configuredOAuthProviders,
    githubResourceSync, dashboardSummary, dashboardRuns, approvalQueue, artifactHistory, conversations,
    memories, knowledgeEntities, knowledgeSearchResults,
    knowledgeGraph, selectedKnowledgeNode, selectedKnowledgeEdge,
    isKnowledgeRefreshing,
    refreshKnowledge, searchKnowledge, loadKnowledgeGraph, selectKnowledgeNode, selectKnowledgeEdge,
    updateMemory, deleteMemory, reindexMemory, mergeMemories,
    updateKnowledgeEntity, deleteKnowledgeEntity, reindexKnowledgeEntity,
    connectedPlatformCount, activeRunCount, canvasSteps, canvasWidth, canvasHeight, canvasEdges,
  };

  return (
    <WorkspaceContext.Provider value={contextValue}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error("useWorkspace must be used within WorkspaceProvider");
  return context;
}
