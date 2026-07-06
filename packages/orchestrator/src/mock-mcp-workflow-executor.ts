import {
  DEFAULT_PORTS,
  ErrorContractSchema,
  GitHubRecentCommitsResponseSchema,
  GoogleUpsertMilestoneResponseSchema,
  LinkedInDraftPostResponseSchema,
  LinkedInPublishPostResponseSchema,
  type ErrorContract,
  type GitHubRecentCommitsResponse,
  type GoogleUpsertMilestoneResponse,
  type JsonValue,
  type LinkedInDraftPostResponse,
  type LinkedInPublishPostResponse,
  type SagaRunStatus,
  type SagaStepStatus
} from "@cortex/shared";
import { ConnectionRepository } from "./connection-repository";
import { GoogleOAuthClient, GoogleOAuthError } from "./google-oauth-client";
import { LinkedInOAuthClient, LinkedInOAuthError } from "./linkedin-oauth-client";
import { SagaRepository, type SagaRunRecord, type SagaStepRecord } from "./saga-repository";

type JsonRecord = Record<string, JsonValue>;

export interface McpServiceUrls {
  github: string;
  linkedin: string;
  google: string;
}

interface SummaryOutput extends JsonRecord {
  summary: string;
  repoUrl: string;
  commitCount: number;
}

interface StepFailure {
  status: "retryable" | "auth_required" | "terminal";
  error: ErrorContract;
}

export class McpExecutionStateError extends Error {}

export class McpWorkflowExecutor {
  constructor(
    private readonly sagaRepository: SagaRepository,
    private readonly urls: McpServiceUrls = mcpUrlsFromEnv(),
    private readonly connectionRepository?: ConnectionRepository,
    private readonly googleOAuthClient: GoogleOAuthClient = new GoogleOAuthClient(),
    private readonly linkedInOAuthClient: LinkedInOAuthClient = new LinkedInOAuthClient()
  ) {}

  async execute(runId: string) {
    const initialRun = await this.getRequiredRun(runId);
    if (initialRun.status === "COMPLETED") {
      return initialRun;
    }

    await this.ensureRunIsRunning(initialRun);

    const github = await this.executeGitHubStep(runId);
    if (!github) {
      return this.finalizeRun(runId);
    }

    const summary = await this.executeSummaryStep(runId, github);
    if (!summary) {
      return this.finalizeRun(runId);
    }

    const linkedinStatus = await this.executeLinkedInStep(runId, summary, github);
    await this.executeGoogleStep(runId, summary, github, linkedinStatus);

    return this.finalizeRun(runId);
  }

  async executeStep(runId: string, stepId: string) {
    const initialRun = await this.getRequiredRun(runId);
    if (initialRun.status === "COMPLETED") {
      return initialRun;
    }

    await this.ensureRunIsRunning(initialRun);

    if (stepId === "fetch_github_context") {
      await this.executeGitHubStep(runId);
      return this.getRequiredRun(runId);
    }

    const githubStep = findStep(await this.getRequiredRun(runId), "fetch_github_context");
    const github = parseCompletedGitHub(githubStep);
    if (!github) {
      throw new McpExecutionStateError(`Step ${stepId} cannot run before fetch_github_context completes.`);
    }

    if (stepId === "generate_summary") {
      await this.executeSummaryStep(runId, github);
      return this.getRequiredRun(runId);
    }

    const summaryStep = findStep(await this.getRequiredRun(runId), "generate_summary");
    const summary = parseCompletedSummary(summaryStep);
    if (!summary) {
      throw new McpExecutionStateError(`Step ${stepId} cannot run before generate_summary completes.`);
    }

    if (stepId === "publish_linkedin_post") {
      await this.executeLinkedInStep(runId, summary, github);
      return this.getRequiredRun(runId);
    }

    if (stepId === "upsert_google_sheet_row") {
      const run = await this.getRequiredRun(runId);
      const linkedinStep = findStep(run, "publish_linkedin_post");
      await this.executeGoogleStep(runId, summary, github, linkedinStatusForGoogle(linkedinStep));
      return this.getRequiredRun(runId);
    }

    throw new McpExecutionStateError(`Unsupported MCP workflow step: ${stepId}.`);
  }

  async ensureRunIsRunning(run: SagaRunRecord) {
    if (run.status === "RUNNING") {
      return;
    }

    if (run.status === "READY" || run.status === "PARTIALLY_COMPLETE_RETRYING" || run.status === "WAITING_FOR_USER") {
      await this.sagaRepository.transitionRun(run.id, "RUNNING", {
        mode: "mcp_workflow_execution"
      });
      return;
    }

    throw new McpExecutionStateError(`MCP workflow execution cannot start from run status ${run.status}.`);
  }

  private async executeGitHubStep(runId: string): Promise<GitHubRecentCommitsResponse | null> {
    const run = await this.getRequiredRun(runId);
    const step = findStep(run, "fetch_github_context");
    const completed = parseCompletedGitHub(step);
    if (completed) {
      return completed;
    }

    const runningStep = await this.startStep(runId, step);
    if (!runningStep) {
      return parseCompletedGitHub(step);
    }

    try {
      const request: JsonRecord = {
        repoOwner: getString(runningStep.input.repoOwner, "repoOwner"),
        repoName: getString(runningStep.input.repoName, "repoName"),
        branch: getString(runningStep.input.branch, "branch", "main"),
        runId
      };
      const since = optionalString(runningStep.input.since);
      if (since) {
        request.since = since;
      }

      const credential = await this.resolveGitHubCredential(run.userId);
      const response = await postJson<GitHubRecentCommitsResponse>(
        `${this.urls.github}/tools/get-recent-commits`,
        request,
        (body) => GitHubRecentCommitsResponseSchema.parse(body),
        credential
          ? {
              Authorization: `Bearer ${credential.accessToken}`,
              "X-Cortex-Connection-Id": credential.connection.id
            }
          : undefined
      );

      const output = toJsonRecord(response);
      await this.sagaRepository.recordPlatformArtifact({
        runId,
        stepId: runningStep.id,
        platform: "github",
        artifactType: "recent_commits",
        externalId: response.cacheKey,
        url: response.repoUrl,
        idempotencyKey: runningStep.idempotencyKey,
        payload: output
      });
      await this.sagaRepository.transitionStep(runId, runningStep.id, "COMPLETED", { output });

      return response;
    } catch (error) {
      await this.completeFailedStep(runId, runningStep, toMcpError(error));
      return null;
    }
  }

  private async resolveGitHubCredential(userId: string) {
    const credential = await this.connectionRepository?.getAccessTokenForUser(userId, "github");
    if (credential) {
      return credential;
    }

    if (requiresUserConnection("GITHUB_REQUIRE_USER_CONNECTION")) {
      throw new McpToolError({
        code: "GITHUB_CONNECTION_REQUIRED",
        failureMode: "auth_required",
        message: "Connect a GitHub account before fetching repository data.",
        raw: { platform: "github", userId }
      });
    }

    return null;
  }

  private async executeSummaryStep(
    runId: string,
    github: GitHubRecentCommitsResponse
  ): Promise<SummaryOutput | null> {
    const run = await this.getRequiredRun(runId);
    const step = findStep(run, "generate_summary");
    const completed = parseCompletedSummary(step);
    if (completed) {
      return completed;
    }

    const runningStep = await this.startStep(runId, step);
    if (!runningStep) {
      return parseCompletedSummary(step);
    }

    const summary = buildMilestoneSummary(github);
    const output: SummaryOutput = {
      summary,
      repoUrl: github.repoUrl,
      commitCount: github.commits.length,
      commitMessages: github.commits.map((commit) => commit.message),
      summaryHints: github.summaryHints
    };

    await this.sagaRepository.recordPlatformArtifact({
      runId,
      stepId: runningStep.id,
      platform: "system",
      artifactType: "milestone_summary",
      externalId: `summary:${runId}`,
      idempotencyKey: runningStep.idempotencyKey,
      payload: output
    });
    await this.sagaRepository.transitionStep(runId, runningStep.id, "COMPLETED", { output });

    return output;
  }

  private async executeLinkedInStep(
    runId: string,
    summary: SummaryOutput,
    github: GitHubRecentCommitsResponse
  ): Promise<string> {
    const run = await this.getRequiredRun(runId);
    const step = findStep(run, "publish_linkedin_post");
    if (step.status === "COMPLETED") {
      return "published";
    }

    const runningStep = await this.startStep(runId, step);
    if (!runningStep) {
      return "published";
    }

    try {
      const draft = await postJson(`${this.urls.linkedin}/tools/draft-post`, {
        runId,
        summary: summary.summary,
        repoUrl: github.repoUrl,
        visibility: getVisibility(runningStep.input.visibility)
      }, (body) => LinkedInDraftPostResponseSchema.parse(body));

      await this.recordLinkedInDraft(runId, runningStep, draft);

      const credential = await this.resolveLinkedInCredential(run.userId);
      const authorUrn = credential ? linkedInAuthorUrn(credential.connection.externalAccountId) : undefined;
      const publishPayload: JsonRecord = {
        runId,
        idempotencyKey: runningStep.idempotencyKey,
        draftId: draft.draftId,
        visibility: draft.visibility,
        approved: getBoolean(runningStep.input.approved, false)
      };
      if (authorUrn) {
        publishPayload.authorUrn = authorUrn;
      }

      const published = await postJson<LinkedInPublishPostResponse>(
        `${this.urls.linkedin}/tools/publish-post`,
        publishPayload,
        (body) => LinkedInPublishPostResponseSchema.parse(body),
        credential
          ? {
              Authorization: `Bearer ${credential.accessToken}`,
              "X-Cortex-Connection-Id": credential.connection.id,
              "X-Cortex-LinkedIn-Author-Urn": linkedInAuthorUrn(credential.connection.externalAccountId)
            }
          : undefined
      );

      const output = {
        ...toJsonRecord(published),
        draftId: draft.draftId
      };

      await this.sagaRepository.recordPlatformArtifact({
        runId,
        stepId: runningStep.id,
        platform: "linkedin",
        artifactType: "linkedin_post",
        externalId: published.postId,
        url: published.url,
        idempotencyKey: runningStep.idempotencyKey,
        payload: output
      });
      await this.sagaRepository.transitionStep(runId, runningStep.id, "COMPLETED", { output });

      return "published";
    } catch (error) {
      const failure = await this.completeFailedStep(runId, runningStep, toMcpError(error));
      return failure.status;
    }
  }

  private async executeGoogleStep(
    runId: string,
    summary: SummaryOutput,
    github: GitHubRecentCommitsResponse,
    linkedinStatus: string
  ): Promise<GoogleUpsertMilestoneResponse | null> {
    const run = await this.getRequiredRun(runId);
    const step = findStep(run, "upsert_google_sheet_row");
    const completed = parseCompletedGoogle(step);
    if (completed) {
      return completed;
    }

    const runningStep = await this.startStep(runId, step);
    if (!runningStep) {
      return parseCompletedGoogle(step);
    }

    try {
      const credential = await this.resolveGoogleCredential(run.userId);
      const request: JsonRecord = {
        workflowId: optionalString(runningStep.input.workflowId) ?? runId,
        projectName: optionalString(runningStep.input.projectName) ?? "CORTEX AI",
        milestone: optionalString(runningStep.input.milestone) ?? "Core authentication module complete",
        repoUrl: github.repoUrl,
        githubSummary: summary.summary,
        linkedinStatus,
        createdBy: run.userId
      };
      const spreadsheetId =
        optionalString(runningStep.input.spreadsheetId) ?? optionalString(run.context.spreadsheetId);
      const worksheetName =
        optionalString(runningStep.input.worksheetName) ?? optionalString(run.context.worksheetName);
      if (spreadsheetId) {
        request.spreadsheetId = spreadsheetId;
      }
      if (worksheetName) {
        request.worksheetName = worksheetName;
      }

      const response = await postJson(
        `${this.urls.google}/tools/upsert-milestone`,
        request,
        (body) => GoogleUpsertMilestoneResponseSchema.parse(body),
        credential
          ? {
              Authorization: `Bearer ${credential.accessToken}`,
              "X-Cortex-Connection-Id": credential.connection.id
            }
          : undefined
      );

      const output = toJsonRecord(response);
      await this.sagaRepository.recordPlatformArtifact({
        runId,
        stepId: runningStep.id,
        platform: "google",
        artifactType: "sheet_row",
        externalId: `workflow:${response.workflowId}`,
        idempotencyKey: runningStep.idempotencyKey,
        payload: output
      });
      await this.sagaRepository.transitionStep(runId, runningStep.id, "COMPLETED", { output });

      return response;
    } catch (error) {
      await this.completeFailedStep(runId, runningStep, toMcpError(error));
      return null;
    }
  }

  private async recordLinkedInDraft(runId: string, step: SagaStepRecord, draft: LinkedInDraftPostResponse) {
    await this.sagaRepository.recordPlatformArtifact({
      runId,
      stepId: step.id,
      platform: "linkedin",
      artifactType: "linkedin_draft",
      externalId: draft.draftId,
      idempotencyKey: step.idempotencyKey,
      payload: toJsonRecord(draft)
    });
  }

  private async resolveLinkedInCredential(userId: string) {
    const credential = await this.connectionRepository?.getOAuthTokensForUser(userId, "linkedin");
    if (credential) {
      if (shouldRefreshToken(credential.connection.tokenExpiresAt) && !credential.refreshToken) {
        await this.connectionRepository?.markConnectionStatus(credential.connection.id, "expired", userId);
        throw new McpToolError({
          code: "LINKEDIN_CONNECTION_EXPIRED",
          failureMode: "auth_required",
          message: "Reconnect LinkedIn before publishing.",
          raw: { platform: "linkedin", userId }
        });
      }

      if (shouldRefreshToken(credential.connection.tokenExpiresAt) && credential.refreshToken) {
        try {
          const refreshed = await this.linkedInOAuthClient.refreshAccessToken(credential.refreshToken);
          const updatedConnection = await this.connectionRepository?.updateConnectionTokens(credential.connection.id, {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken,
            scopes: refreshed.scopes.length > 0 ? refreshed.scopes : credential.connection.scopes,
            tokenExpiresAt: refreshed.tokenExpiresAt,
            metadata: {
              ...credential.connection.metadata,
              tokenType: refreshed.tokenType,
              refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt?.toISOString() ?? null
            }
          });

          const connection = updatedConnection ?? credential.connection;
          ensureLinkedInPublishScope(connection.scopes, userId);
          return {
            connection,
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken
          };
        } catch (error) {
          if (error instanceof LinkedInOAuthError) {
            await this.connectionRepository?.markConnectionStatus(credential.connection.id, "expired", userId);
            throw new McpToolError({
              code: "LINKEDIN_CONNECTION_REFRESH_FAILED",
              failureMode: "auth_required",
              message: "Reconnect LinkedIn before publishing.",
              raw: { platform: "linkedin", userId, error: error.message }
            });
          }

          throw error;
        }
      }

      ensureLinkedInPublishScope(credential.connection.scopes, userId);

      return credential;
    }

    if (requiresUserConnection("LINKEDIN_REQUIRE_USER_CONNECTION")) {
      throw new McpToolError({
        code: "LINKEDIN_CONNECTION_REQUIRED",
        failureMode: "auth_required",
        message: "Connect a LinkedIn account before publishing.",
        raw: { platform: "linkedin", userId }
      });
    }

    return null;
  }

  private async resolveGoogleCredential(userId: string) {
    const credential = await this.connectionRepository?.getOAuthTokensForUser(userId, "google");
    if (credential) {
      if (shouldRefreshToken(credential.connection.tokenExpiresAt) && !credential.refreshToken) {
        await this.connectionRepository?.markConnectionStatus(credential.connection.id, "expired", userId);
        throw new McpToolError({
          code: "GOOGLE_CONNECTION_EXPIRED",
          failureMode: "auth_required",
          message: "Reconnect Google Sheets before logging milestones.",
          raw: { platform: "google", userId }
        });
      }

      if (shouldRefreshToken(credential.connection.tokenExpiresAt) && credential.refreshToken) {
        try {
          const refreshed = await this.googleOAuthClient.refreshAccessToken(credential.refreshToken);
          const updatedConnection = await this.connectionRepository?.updateConnectionTokens(credential.connection.id, {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken,
            scopes: refreshed.scopes.length > 0 ? refreshed.scopes : credential.connection.scopes,
            tokenExpiresAt: refreshed.tokenExpiresAt,
            metadata: {
              ...credential.connection.metadata,
              tokenType: refreshed.tokenType
            }
          });

          return {
            connection: updatedConnection ?? credential.connection,
            accessToken: refreshed.accessToken
          };
        } catch (error) {
          if (error instanceof GoogleOAuthError) {
            await this.connectionRepository?.markConnectionStatus(credential.connection.id, "expired", userId);
            throw new McpToolError({
              code: "GOOGLE_CONNECTION_REFRESH_FAILED",
              failureMode: "auth_required",
              message: "Reconnect Google Sheets before logging milestones.",
              raw: { platform: "google", userId, error: error.message }
            });
          }

          throw error;
        }
      }

      return credential;
    }

    if (requiresUserConnection("GOOGLE_REQUIRE_USER_CONNECTION")) {
      throw new McpToolError({
        code: "GOOGLE_CONNECTION_REQUIRED",
        failureMode: "auth_required",
        message: "Connect a Google account before logging milestones.",
        raw: { platform: "google", userId }
      });
    }

    return null;
  }

  private async startStep(runId: string, step: SagaStepRecord) {
    if (step.status === "COMPLETED") {
      return null;
    }

    if (step.status === "FAILED" || step.status === "SKIPPED") {
      throw new McpExecutionStateError(`Step ${step.id} cannot be executed from status ${step.status}.`);
    }

    let current = step;
    if (current.status !== "QUEUED" && current.status !== "RUNNING") {
      current = await this.sagaRepository.transitionStep(runId, current.id, "QUEUED");
    }

    if (current.status !== "RUNNING") {
      current = await this.sagaRepository.transitionStep(runId, current.id, "RUNNING");
    }

    return current;
  }

  private async completeFailedStep(runId: string, step: SagaStepRecord, error: ErrorContract): Promise<StepFailure> {
    const serializedError = toJsonRecord(error);
    if (error.failureMode === "retryable") {
      if (step.attempts >= step.retryPolicy.maxAttempts) {
        const deadLetterError = toJsonRecord({
          ...error,
          code: `${error.code}_MAX_ATTEMPTS`,
          failureMode: "terminal",
          message: `${error.message} Max attempts reached; step moved to dead-letter state.`,
          raw: {
            ...error.raw,
            deadLetter: true,
            attempts: step.attempts,
            maxAttempts: step.retryPolicy.maxAttempts
          }
        } satisfies ErrorContract);
        await this.sagaRepository.transitionStep(runId, step.id, "FAILED", {
          error: deadLetterError
        });
        return { status: "terminal", error };
      }

      await this.sagaRepository.transitionStep(runId, step.id, "RETRY_SCHEDULED", {
        error: serializedError,
        nextRetryAt: nextRetryAt(step, error)
      });
      return { status: "retryable", error };
    }

    if (error.failureMode === "auth_required") {
      await this.sagaRepository.transitionStep(runId, step.id, "WAITING_FOR_AUTH", {
        error: serializedError
      });
      return { status: "auth_required", error };
    }

    await this.sagaRepository.transitionStep(runId, step.id, "FAILED", {
      error: serializedError
    });
    return { status: "terminal", error };
  }

  async finalizeRun(runId: string) {
    const run = await this.getRequiredRun(runId);
    const nextStatus = finalRunStatus(run);
    if (!nextStatus || run.status === nextStatus) {
      return run;
    }

    await this.sagaRepository.transitionRun(runId, nextStatus, {
      mode: "mcp_workflow_execution",
      error: firstStepError(run)
    });

    return this.getRequiredRun(runId);
  }

  private async getRequiredRun(runId: string) {
    const run = await this.sagaRepository.getRun(runId);
    if (!run) {
      throw new McpExecutionStateError(`Saga run not found: ${runId}`);
    }

    return run;
  }
}

export function mcpUrlsFromEnv(): McpServiceUrls {
  return {
    github: process.env.MCP_GITHUB_URL ?? `http://localhost:${DEFAULT_PORTS.githubMcp}`,
    linkedin: process.env.MCP_LINKEDIN_URL ?? `http://localhost:${DEFAULT_PORTS.linkedinMcp}`,
    google: process.env.MCP_GOOGLE_URL ?? `http://localhost:${DEFAULT_PORTS.googleMcp}`
  };
}

export type MockMcpServiceUrls = McpServiceUrls;
export {
  McpExecutionStateError as MockMcpExecutionStateError,
  McpWorkflowExecutor as MockMcpWorkflowExecutor,
  mcpUrlsFromEnv as mockMcpUrlsFromEnv
};

function findStep(run: SagaRunRecord, stepId: string) {
  const step = run.steps.find((candidate) => candidate.id === stepId);
  if (!step) {
    throw new McpExecutionStateError(`Saga step not found: ${run.id}/${stepId}`);
  }

  return step;
}

function parseCompletedGitHub(step: SagaStepRecord) {
  if (step.status !== "COMPLETED" || !step.output) {
    return null;
  }

  return GitHubRecentCommitsResponseSchema.parse(step.output);
}

function parseCompletedSummary(step: SagaStepRecord): SummaryOutput | null {
  if (step.status !== "COMPLETED" || !step.output) {
    return null;
  }

  const summary = optionalString(step.output.summary);
  const repoUrl = optionalString(step.output.repoUrl);
  const commitCount = typeof step.output.commitCount === "number" ? step.output.commitCount : undefined;
  if (!summary || !repoUrl || commitCount === undefined) {
    throw new McpExecutionStateError(`Completed summary step has invalid output: ${step.id}`);
  }

  return {
    ...step.output,
    summary,
    repoUrl,
    commitCount
  };
}

function parseCompletedGoogle(step: SagaStepRecord) {
  if (step.status !== "COMPLETED" || !step.output) {
    return null;
  }

  return GoogleUpsertMilestoneResponseSchema.parse(step.output);
}

function buildMilestoneSummary(github: GitHubRecentCommitsResponse) {
  const commitMessages = github.commits.map((commit) => commit.message).join("; ");
  const primaryHint = github.summaryHints[0] ?? "Core implementation work is complete.";

  return `${primaryHint} Recent GitHub activity includes: ${commitMessages}. This milestone is ready to share and log for CORTEX AI.`;
}

function finalRunStatus(run: SagaRunRecord): SagaRunStatus | null {
  if (run.steps.some((step) => step.status === "WAITING_FOR_AUTH" || step.status === "WAITING_FOR_USER")) {
    return "WAITING_FOR_USER";
  }

  if (run.steps.some((step) => step.status === "RETRY_SCHEDULED")) {
    return "PARTIALLY_COMPLETE_RETRYING";
  }

  if (run.steps.some((step) => step.status === "FAILED")) {
    return "FAILED";
  }

  if (run.steps.every((step) => step.status === "COMPLETED" || step.status === "SKIPPED")) {
    return "COMPLETED";
  }

  return null;
}

function firstStepError(run: SagaRunRecord) {
  return run.steps.find((step) => step.error)?.error ?? null;
}

function nextRetryAt(step: SagaStepRecord, error: ErrorContract) {
  const delayMs = error.retryAfterMs ?? backoffDelayMs(step);
  return new Date(Date.now() + delayMs);
}

function backoffDelayMs(step: SagaStepRecord) {
  if (step.retryPolicy.backoff === "fixed") {
    return step.retryPolicy.baseDelayMs;
  }

  return step.retryPolicy.baseDelayMs * 2 ** Math.max(0, step.attempts - 1);
}

function linkedinStatusForGoogle(step: SagaStepRecord) {
  if (step.status === "COMPLETED") {
    return "published";
  }

  if (step.status === "RETRY_SCHEDULED") {
    return "retryable";
  }

  if (step.status === "WAITING_FOR_AUTH" || step.status === "WAITING_FOR_USER") {
    return "auth_required";
  }

  if (step.status === "FAILED") {
    return "failed";
  }

  return "pending";
}

function getString(value: JsonValue | undefined, name: string, fallback?: string) {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  if (fallback !== undefined) {
    return fallback;
  }

  throw new McpExecutionStateError(`Missing required string input: ${name}`);
}

function optionalString(value: JsonValue | undefined) {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function getBoolean(value: JsonValue | undefined, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function shouldRefreshToken(tokenExpiresAt: string | null) {
  if (!tokenExpiresAt) {
    return false;
  }

  return new Date(tokenExpiresAt).getTime() <= Date.now() + 60_000;
}

function requiresUserConnection(envName: string) {
  return process.env[envName] !== "false";
}

function getVisibility(value: JsonValue | undefined) {
  return value === "CONNECTIONS" ? "CONNECTIONS" : "PUBLIC";
}

function linkedInAuthorUrn(externalAccountId: string) {
  return externalAccountId.startsWith("urn:li:person:")
    ? externalAccountId
    : `urn:li:person:${externalAccountId}`;
}

function ensureLinkedInPublishScope(scopes: string[], userId: string) {
  if (scopes.includes("w_member_social")) {
    return;
  }

  throw new McpToolError({
    code: "LINKEDIN_SCOPE_REQUIRED",
    failureMode: "auth_required",
    message: "Reconnect LinkedIn with w_member_social permission before publishing.",
    raw: {
      platform: "linkedin",
      userId,
      scopes
    }
  });
}

async function postJson<T>(
  url: string,
  payload: JsonRecord,
  parse: (body: unknown) => T,
  extraHeaders: Record<string, string> = {}
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...extraHeaders
      },
      body: JSON.stringify(payload)
    });
  } catch (error) {
    throw new McpToolError({
      code: "MCP_REQUEST_FAILED",
      failureMode: "retryable",
      message: error instanceof Error ? error.message : "MCP request failed.",
      raw: { url }
    });
  }

  const body = await readJsonResponse(response);
  if (!response.ok) {
    const parsedError = ErrorContractSchema.safeParse(body);
    if (parsedError.success) {
      throw new McpToolError(parsedError.data, response.status);
    }

    throw new McpToolError({
      code: "MCP_HTTP_ERROR",
      failureMode: response.status >= 500 ? "retryable" : "terminal",
      message: `MCP request failed with HTTP ${response.status}.`,
      raw: toJsonRecord({ url, body })
    }, response.status);
  }

  try {
    return parse(body);
  } catch (error) {
    throw new McpToolError({
      code: "MCP_INVALID_RESPONSE",
      failureMode: "validation_failed",
      message: "MCP response did not match the expected contract.",
      raw: toJsonRecord({
        url,
        error: error instanceof Error ? error.message : String(error),
        body
      })
    });
  }
}

async function readJsonResponse(response: Response) {
  const text = await response.text();
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text };
  }
}

class McpToolError extends Error {
  constructor(
    readonly errorContract: ErrorContract,
    readonly statusCode?: number
  ) {
    super(errorContract.message);
  }
}

function toMcpError(error: unknown): ErrorContract {
  if (error instanceof McpToolError) {
    return error.errorContract;
  }

  return {
    code: "MCP_WORKFLOW_EXECUTION_FAILED",
    failureMode: "terminal",
    message: error instanceof Error ? error.message : "MCP workflow execution failed.",
    raw: {}
  };
}

function toJsonRecord(value: unknown): JsonRecord {
  return JSON.parse(JSON.stringify(value)) as JsonRecord;
}
