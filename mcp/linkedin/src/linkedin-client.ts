import { createHash } from "node:crypto";
import {
  type ErrorContract,
  type JsonValue,
  type LinkedInDraftPostRequest,
  type LinkedInDraftPostResponse,
  type LinkedInFailureMode,
  type LinkedInPublishPostRequest,
  type LinkedInPublishPostResponse,
  type MockFailureConfig
} from "@cortex/shared";

type LinkedInIntegrationMode = "mock" | "real";

interface LinkedInPostServiceConfig {
  mode: LinkedInIntegrationMode;
  accessToken?: string;
  authorUrn?: string;
  apiBaseUrl: string;
  apiVersion: string;
}

interface LinkedInRequestCredential {
  accessToken?: string;
  authorUrn?: string;
  credentialCacheKey?: string;
}

interface LinkedInCreatePostResponse {
  id?: string;
}

const DEFAULT_LINKEDIN_API_BASE_URL = "https://api.linkedin.com";
const DEFAULT_LINKEDIN_API_VERSION = "202606";

export class LinkedInToolError extends Error {
  constructor(
    readonly errorContract: ErrorContract,
    readonly statusCode: number
  ) {
    super(errorContract.message);
  }
}

export class LinkedInPostService {
  private readonly drafts = new Map<string, LinkedInDraftPostResponse>();
  private readonly publishedPosts = new Map<string, LinkedInPublishPostResponse>();
  private failureConfig: MockFailureConfig = {
    mode: "none",
    enabled: false,
    failNextOnly: false
  };

  constructor(private readonly config: LinkedInPostServiceConfig = linkedInPostServiceConfigFromEnv()) {}

  draftPost(input: LinkedInDraftPostRequest): LinkedInDraftPostResponse {
    const draftId = `draft_${createHash("sha1").update(`${input.runId}:${input.summary}`).digest("hex").slice(0, 12)}`;
    const response: LinkedInDraftPostResponse = {
      draftId,
      runId: input.runId,
      postText: formatPostText(input.summary, input.repoUrl),
      visibility: input.visibility,
      status: "draft",
      createdAt: new Date().toISOString()
    };

    this.drafts.set(draftId, response);
    return response;
  }

  async publishPost(
    input: LinkedInPublishPostRequest,
    credential: LinkedInRequestCredential = {}
  ): Promise<LinkedInPublishPostResponse> {
    const simulatedFailure = this.consumeFailure();
    if (simulatedFailure) {
      throw new LinkedInToolError(simulatedFailure, statusCodeForFailure(simulatedFailure.failureMode));
    }

    const existing = this.publishedPosts.get(input.idempotencyKey);
    if (existing) {
      return {
        ...existing,
        replayed: true
      };
    }

    const postText = this.resolvePostText(input);
    if (this.config.mode === "real") {
      return this.publishRealPost(input, postText, credential);
    }

    return this.publishMockPost(input, postText);
  }

  getFailureConfig() {
    return this.failureConfig;
  }

  setFailureConfig(config: MockFailureConfig) {
    this.failureConfig = config;
    return this.failureConfig;
  }

  resetMockState() {
    this.drafts.clear();
    this.publishedPosts.clear();
    this.failureConfig = {
      mode: "none",
      enabled: false,
      failNextOnly: false
    };
  }

  private publishMockPost(input: LinkedInPublishPostRequest, postText: string): LinkedInPublishPostResponse {
    const postId = `mock_post_${createHash("sha1").update(input.idempotencyKey).digest("hex").slice(0, 12)}`;
    const response: LinkedInPublishPostResponse = {
      postId,
      runId: input.runId,
      idempotencyKey: input.idempotencyKey,
      postText,
      visibility: input.visibility,
      status: "published",
      url: `https://www.linkedin.com/feed/update/${postId}`,
      createdAt: new Date().toISOString(),
      replayed: false,
      source: "mock"
    };

    this.publishedPosts.set(input.idempotencyKey, response);
    return response;
  }

  private async publishRealPost(
    input: LinkedInPublishPostRequest,
    postText: string,
    credential: LinkedInRequestCredential
  ): Promise<LinkedInPublishPostResponse> {
    if (!input.approved) {
      throw new LinkedInToolError(
        {
          code: "LINKEDIN_APPROVAL_REQUIRED",
          failureMode: "auth_required",
          message: "Approve LinkedIn publishing before posting.",
          raw: { runId: input.runId }
        },
        403
      );
    }

    const accessToken = credential.accessToken ?? this.config.accessToken;
    if (!accessToken) {
      throw new LinkedInToolError(
        {
          code: "LINKEDIN_AUTH_REQUIRED",
          failureMode: "auth_required",
          message: "LinkedIn access token is required.",
          raw: { runId: input.runId }
        },
        401
      );
    }

    const authorUrn = input.authorUrn ?? credential.authorUrn ?? this.config.authorUrn;
    if (!authorUrn) {
      throw new LinkedInToolError(
        {
          code: "LINKEDIN_AUTHOR_REQUIRED",
          failureMode: "auth_required",
          message: "LinkedIn author URN is required.",
          raw: { runId: input.runId }
        },
        401
      );
    }

    const payload = {
      author: authorUrn,
      commentary: postText,
      visibility: input.visibility,
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: []
      },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false
    };
    const response = await this.fetchLinkedInJson<LinkedInCreatePostResponse>("/rest/posts", accessToken, payload);
    const postId = response.id ?? `linkedin_post_${createHash("sha1").update(input.idempotencyKey).digest("hex").slice(0, 12)}`;
    const published: LinkedInPublishPostResponse = {
      postId,
      runId: input.runId,
      idempotencyKey: input.idempotencyKey,
      postText,
      visibility: input.visibility,
      status: "published",
      url: `https://www.linkedin.com/feed/update/${postId}`,
      createdAt: new Date().toISOString(),
      replayed: false,
      source: "linkedin"
    };

    this.publishedPosts.set(input.idempotencyKey, published);
    return published;
  }

  private resolvePostText(input: LinkedInPublishPostRequest) {
    const draft = input.draftId ? this.drafts.get(input.draftId) : undefined;
    if (input.draftId && !draft && !input.postText) {
      throw new LinkedInToolError(
        {
          code: "LINKEDIN_DRAFT_NOT_FOUND",
          failureMode: "validation_failed",
          message: `LinkedIn draft not found: ${input.draftId}`,
          raw: {}
        },
        404
      );
    }

    return input.postText ?? draft?.postText ?? "";
  }

  private async fetchLinkedInJson<T>(path: string, accessToken: string, body: unknown) {
    const url = `${this.config.apiBaseUrl.replace(/\/$/, "")}${path}`;
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "LinkedIn-Version": this.config.apiVersion,
          "X-Restli-Protocol-Version": "2.0.0"
        },
        body: JSON.stringify(body)
      });
    } catch (error) {
      throw new LinkedInToolError(
        {
          code: "LINKEDIN_REQUEST_FAILED",
          failureMode: "retryable",
          message: error instanceof Error ? error.message : "LinkedIn request failed.",
          raw: { url }
        },
        503
      );
    }

    const payload = await readJsonResponse(response);
    if (!response.ok) {
      throw linkedInErrorFromResponse(response, payload, url);
    }

    const responseBody = payload && typeof payload === "object" ? payload as T : {} as T;
    const postId = response.headers.get("x-restli-id") ?? response.headers.get("id");
    return postId
      ? {
          ...responseBody,
          id: postId
        }
      : responseBody;
  }

  private consumeFailure(): ErrorContract | null {
    if (!this.failureConfig.enabled || this.failureConfig.mode === "none") {
      return null;
    }

    const mode = this.failureConfig.mode;
    if (this.failureConfig.failNextOnly) {
      this.failureConfig = {
        ...this.failureConfig,
        enabled: false,
        mode: "none"
      };
    }

    return errorForMode(mode);
  }
}

export function linkedInPostServiceConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LinkedInPostServiceConfig {
  return {
    mode: env.LINKEDIN_INTEGRATION_MODE === "mock" ? "mock" : "real",
    accessToken: env.LINKEDIN_ACCESS_TOKEN,
    authorUrn: env.LINKEDIN_AUTHOR_URN,
    apiBaseUrl: env.LINKEDIN_API_BASE_URL ?? DEFAULT_LINKEDIN_API_BASE_URL,
    apiVersion: env.LINKEDIN_API_VERSION ?? DEFAULT_LINKEDIN_API_VERSION
  };
}

function formatPostText(summary: string, repoUrl?: string) {
  const repoLine = repoUrl ? `\n\nRepository: ${repoUrl}` : "";
  return `${summary}\n\nBuilding CORTEX AI one reliable workflow at a time.${repoLine}`;
}

function errorForMode(mode: Exclude<LinkedInFailureMode, "none">): ErrorContract {
  if (mode === "rate_limit") {
    return {
      code: "LINKEDIN_RATE_LIMIT",
      failureMode: "retryable",
      message: "LinkedIn rate limit reached.",
      retryAfterMs: 120000,
      raw: { mock: true }
    };
  }

  if (mode === "timeout") {
    return {
      code: "LINKEDIN_TIMEOUT",
      failureMode: "retryable",
      message: "LinkedIn mock publish timed out.",
      retryAfterMs: 30000,
      raw: { mock: true }
    };
  }

  if (mode === "auth_required") {
    return {
      code: "LINKEDIN_AUTH_REQUIRED",
      failureMode: "auth_required",
      message: "LinkedIn authorization is required.",
      raw: { mock: true }
    };
  }

  return {
    code: "LINKEDIN_TERMINAL_FAILURE",
    failureMode: "terminal",
    message: "LinkedIn mock publish failed terminally.",
    raw: { mock: true }
  };
}

function statusCodeForFailure(failureMode: ErrorContract["failureMode"]) {
  if (failureMode === "retryable") {
    return 429;
  }

  if (failureMode === "auth_required") {
    return 401;
  }

  if (failureMode === "validation_failed") {
    return 400;
  }

  return 500;
}

function linkedInErrorFromResponse(response: Response, body: unknown, url: string) {
  const message = linkedInErrorMessage(body) ?? `LinkedIn request failed with HTTP ${response.status}.`;
  const retryAfterMs = retryAfterMsFromHeaders(response.headers);

  if (response.status === 401 || response.status === 403) {
    return new LinkedInToolError(
      {
        code: "LINKEDIN_AUTH_REQUIRED",
        failureMode: "auth_required",
        message,
        raw: { url, body: toJsonValue(body) }
      },
      response.status
    );
  }

  if (response.status === 429 || response.status >= 500) {
    return new LinkedInToolError(
      {
        code: response.status === 429 ? "LINKEDIN_RATE_LIMIT" : "LINKEDIN_HTTP_RETRYABLE",
        failureMode: "retryable",
        message,
        retryAfterMs,
        raw: { url, body: toJsonValue(body) }
      },
      response.status
    );
  }

  if (response.status === 400 || response.status === 404 || response.status === 422) {
    return new LinkedInToolError(
      {
        code: response.status === 404 ? "LINKEDIN_RESOURCE_NOT_FOUND" : "LINKEDIN_INVALID_REQUEST",
        failureMode: "validation_failed",
        message,
        raw: { url, body: toJsonValue(body) }
      },
      response.status
    );
  }

  return new LinkedInToolError(
    {
      code: "LINKEDIN_HTTP_ERROR",
      failureMode: "terminal",
      message,
      raw: { url, body: toJsonValue(body) }
    },
    response.status
  );
}

function linkedInErrorMessage(body: unknown) {
  if (body && typeof body === "object") {
    const candidate = body as { message?: unknown; error_description?: unknown; error?: unknown };
    if (typeof candidate.message === "string") {
      return candidate.message;
    }

    if (typeof candidate.error_description === "string") {
      return candidate.error_description;
    }

    if (typeof candidate.error === "string") {
      return candidate.error;
    }
  }

  return undefined;
}

function retryAfterMsFromHeaders(headers: Headers) {
  const retryAfter = headers.get("retry-after");
  if (!retryAfter) {
    return undefined;
  }

  const seconds = Number(retryAfter);
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : undefined;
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

function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}
