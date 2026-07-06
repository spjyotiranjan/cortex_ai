import "reflect-metadata";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Inject,
  MessageEvent,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  Sse,
  UnauthorizedException
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  DEFAULT_PORTS,
  FailureSimulationRequestSchema,
  SERVICE_NAMES,
  UserCommandSchema,
  createHealthResponse
} from "@cortex/shared";
import {
  AuthRepository,
  ConnectionRepository,
  GoogleOAuthClient,
  GoogleOAuthError,
  LinkedInOAuthClient,
  LinkedInOAuthError,
  McpExecutionStateError,
  McpWorkflowExecutor,
  SagaRepository,
  createDatabase,
  createExecutionQueues,
  enqueueSagaRun,
  enqueueStepRetry,
  loadFlagshipFallbackPlan,
  type Database,
  type ExecutionQueues
} from "@cortex/orchestrator";
import { Observable } from "rxjs";
import { GitHubOAuthClient, GitHubOAuthError } from "./github-oauth";

const DATABASE = "DATABASE";
const EXECUTION_QUEUES = "EXECUTION_QUEUES";
const GITHUB_OAUTH_CLIENT = "GITHUB_OAUTH_CLIENT";
const GOOGLE_OAUTH_CLIENT = "GOOGLE_OAUTH_CLIENT";
const LINKEDIN_OAUTH_CLIENT = "LINKEDIN_OAUTH_CLIENT";

@Controller()
class HealthController {
  @Get("health")
  getHealth() {
    return createHealthResponse(SERVICE_NAMES.api);
  }
}

@Controller("me")
class MeController {
  constructor(
    @Inject(AuthRepository) private readonly authRepository: AuthRepository,
    @Inject(ConnectionRepository) private readonly connectionRepository: ConnectionRepository
  ) {}

  @Get()
  async getMe(@Req() request: FastifyRequest) {
    const user = requireAuthenticatedUser(request);
    const stored = await this.authRepository.getUserById(user.id);
    if (!stored) {
      throw new NotFoundException(`User not found: ${user.id}`);
    }

    return stored;
  }

  @Get("connections")
  async listMyConnections(@Req() request: FastifyRequest) {
    const user = requireAuthenticatedUser(request);
    return {
      userId: user.id,
      connections: await this.connectionRepository.listUserConnections(user.id)
    };
  }
}

@Controller()
class SagaController {
  constructor(
    @Inject(SagaRepository) private readonly sagaRepository: SagaRepository,
    @Inject(McpWorkflowExecutor) private readonly mcpWorkflowExecutor: McpWorkflowExecutor,
    @Inject(EXECUTION_QUEUES) private readonly executionQueues: ExecutionQueues
  ) {}

  @Post("commands")
  async createCommand(@Req() request: FastifyRequest, @Body() body: unknown) {
    const authUser = authenticatedUserFromRequest(request);
    const command = UserCommandSchema.safeParse(authUser ? bodyWithUserId(body, authUser.id) : body);
    if (!command.success) {
      throw new BadRequestException(command.error.flatten());
    }

    const run = await this.sagaRepository.createRun(command.data);
    const plannedRun = await this.sagaRepository.storePlan(run.id, loadFlagshipFallbackPlan(command.data.context));
    const queued = await enqueueSagaRun(this.executionQueues, plannedRun.id);

    return {
      runId: plannedRun.id,
      status: plannedRun.status,
      queued
    };
  }

  @Get("runs/:runId")
  async getRun(@Req() request: FastifyRequest, @Param("runId") runId: string) {
    const run = await this.sagaRepository.getRun(runId);
    if (!run) {
      throw new NotFoundException(`Saga run not found: ${runId}`);
    }
    assertRunOwner(request, run.userId);

    return run;
  }

  @Sse("runs/:runId/events")
  streamRunEvents(@Req() request: FastifyRequest, @Param("runId") runId: string) {
    return new Observable<MessageEvent>((subscriber) => {
      let lastEventId: string | undefined;
      let closed = false;
      let polling = false;

      const poll = async () => {
        if (closed || polling) {
          return;
        }

        polling = true;
        try {
          const run = await this.sagaRepository.getRun(runId);
          if (!run) {
            subscriber.error(new NotFoundException(`Saga run not found: ${runId}`));
            return;
          }
          assertRunOwner(request, run.userId);

          const events = await this.sagaRepository.listRunEvents(runId, {
            afterId: lastEventId,
            limit: 100
          });

          for (const event of events) {
            lastEventId = event.id;
            subscriber.next({
              id: event.id,
              data: event
            });
          }
        } catch (error) {
          subscriber.error(error);
        } finally {
          polling = false;
        }
      };

      void poll();
      const interval = setInterval(() => {
        void poll();
      }, 1000);

      return () => {
        closed = true;
        clearInterval(interval);
      };
    });
  }

  @Post("runs/:runId/mock-execution")
  async completeWithMockExecution(@Req() request: FastifyRequest, @Param("runId") runId: string) {
    assertLegacyMockEndpointsEnabled();
    await this.assertExistingRunOwner(request, runId);
    return this.sagaRepository.completeWithMockExecution(runId);
  }

  @Post("runs/:runId/mock-mcp-execution")
  async completeWithMockMcpExecution(@Req() request: FastifyRequest, @Param("runId") runId: string) {
    assertLegacyMockEndpointsEnabled();
    await this.assertExistingRunOwner(request, runId);
    try {
      return await this.mcpWorkflowExecutor.execute(runId);
    } catch (error) {
      if (error instanceof McpExecutionStateError) {
        throw new BadRequestException(error.message);
      }

      throw error;
    }
  }

  @Post("runs/:runId/queue")
  async queueRun(@Req() request: FastifyRequest, @Param("runId") runId: string) {
    const run = await this.sagaRepository.getRun(runId);
    if (!run) {
      throw new NotFoundException(`Saga run not found: ${runId}`);
    }
    assertRunOwner(request, run.userId);

    return enqueueSagaRun(this.executionQueues, runId);
  }

  @Post("runs/:runId/steps/:stepId/retry")
  async retryStep(@Req() request: FastifyRequest, @Param("runId") runId: string, @Param("stepId") stepId: string) {
    await this.assertExistingRunOwner(request, runId);
    try {
      return await enqueueStepRetry(this.executionQueues, this.sagaRepository, runId, stepId);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : String(error));
    }
  }

  @Post("runs/:runId/steps/:stepId/approve")
  async approveStep(@Req() request: FastifyRequest, @Param("runId") runId: string, @Param("stepId") stepId: string) {
    if (stepId !== "publish_linkedin_post") {
      throw new BadRequestException(`Step ${stepId} does not support approval.`);
    }

    const run = await this.sagaRepository.getRun(runId);
    if (!run) {
      throw new NotFoundException(`Saga run not found: ${runId}`);
    }
    assertRunOwner(request, run.userId);

    const step = run.steps.find((candidate) => candidate.id === stepId);
    if (!step) {
      throw new NotFoundException(`Saga step not found: ${runId}/${stepId}`);
    }

    if (step.platform !== "linkedin") {
      throw new BadRequestException(`Step ${stepId} is not a LinkedIn step.`);
    }

    try {
      await this.sagaRepository.patchStepInput(runId, stepId, {
        approved: true,
        approvedAt: new Date().toISOString(),
        approvalSource: "simulator"
      });
      return await enqueueStepRetry(this.executionQueues, this.sagaRepository, runId, stepId);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : String(error));
    }
  }

  @Get("simulate/failure")
  async getFailureSimulation() {
    assertLegacyMockEndpointsEnabled();
    const config = await requestLinkedInFailureConfig("GET");
    return {
      platform: "linkedin",
      ...config
    };
  }

  @Post("simulate/failure")
  async setFailureSimulation(@Body() body: unknown) {
    assertLegacyMockEndpointsEnabled();
    const parsed = FailureSimulationRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }

    const { platform: _platform, ...configInput } = parsed.data;
    const config = await requestLinkedInFailureConfig("POST", configInput);
    return {
      platform: "linkedin",
      ...config
    };
  }

  private async assertExistingRunOwner(request: FastifyRequest, runId: string) {
    const run = await this.sagaRepository.getRun(runId);
    if (!run) {
      throw new NotFoundException(`Saga run not found: ${runId}`);
    }
    assertRunOwner(request, run.userId);
  }
}

@Controller("connections")
class ConnectionsController {
  constructor(
    @Inject(AuthRepository) private readonly authRepository: AuthRepository,
    @Inject(ConnectionRepository) private readonly connectionRepository: ConnectionRepository,
    @Inject(GITHUB_OAUTH_CLIENT) private readonly githubOAuthClient: GitHubOAuthClient,
    @Inject(GOOGLE_OAUTH_CLIENT) private readonly googleOAuthClient: GoogleOAuthClient,
    @Inject(LINKEDIN_OAUTH_CLIENT) private readonly linkedInOAuthClient: LinkedInOAuthClient
  ) {}

  @Get()
  async listConnections(@Req() request: FastifyRequest, @Query("userId") userId: string, @Query("platform") platform?: string) {
    const parsedUserId = resolveRequestUserId(request, userId);
    const parsedPlatform = parseConnectionPlatform(platform, true);
    return {
      userId: parsedUserId,
      connections: await this.connectionRepository.listUserConnections(parsedUserId, parsedPlatform)
    };
  }

  @Post("github/oauth/start")
  async startGitHubOAuth(@Req() request: FastifyRequest, @Body() body: unknown) {
    const input = parseOAuthStartBody(body);
    const userId = resolveRequestUserId(request, input.userId);
    const redirectAfter = safeRedirectAfter(input.redirectAfter);
    const state = await this.connectionRepository.createOAuthState({
      userId,
      platform: "github",
      redirectAfter
    });

    try {
      return {
        platform: "github",
        userId,
        authorizationUrl: this.githubOAuthClient.authorizationUrl(state.state),
        state: state.state,
        expiresAt: state.expiresAt
      };
    } catch (caught) {
      if (caught instanceof GitHubOAuthError) {
        throw new BadRequestException(caught.message);
      }

      throw caught;
    }
  }

  @Post("google/oauth/start")
  async startGoogleOAuth(@Req() request: FastifyRequest, @Body() body: unknown) {
    const input = parseOAuthStartBody(body);
    const userId = resolveRequestUserId(request, input.userId);
    const redirectAfter = safeRedirectAfter(input.redirectAfter);
    const state = await this.connectionRepository.createOAuthState({
      userId,
      platform: "google",
      redirectAfter
    });

    try {
      return {
        platform: "google",
        userId,
        authorizationUrl: this.googleOAuthClient.authorizationUrl(state.state),
        state: state.state,
        expiresAt: state.expiresAt
      };
    } catch (caught) {
      if (caught instanceof GoogleOAuthError) {
        throw new BadRequestException(caught.message);
      }

      throw caught;
    }
  }

  @Post("linkedin/oauth/start")
  async startLinkedInOAuth(@Req() request: FastifyRequest, @Body() body: unknown) {
    const input = parseOAuthStartBody(body);
    const userId = resolveRequestUserId(request, input.userId);
    const redirectAfter = safeRedirectAfter(input.redirectAfter);
    const state = await this.connectionRepository.createOAuthState({
      userId,
      platform: "linkedin",
      redirectAfter
    });

    try {
      return {
        platform: "linkedin",
        userId,
        authorizationUrl: this.linkedInOAuthClient.authorizationUrl(state.state),
        state: state.state,
        expiresAt: state.expiresAt
      };
    } catch (caught) {
      if (caught instanceof LinkedInOAuthError) {
        throw new BadRequestException(caught.message);
      }

      throw caught;
    }
  }

  @Get("github/oauth/callback")
  async completeGitHubOAuth(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") error: string | undefined,
    @Query("error_description") errorDescription: string | undefined,
    @Res() reply: FastifyReply
  ) {
    const redirect = (url: string) => reply.redirect(url);
    if (error) {
      const consumedState = state ? await this.connectionRepository.consumeOAuthState(state) : null;
      return redirect(
        callbackRedirectUrl(
          "github",
          consumedState?.redirectAfter ?? null,
          "error",
          errorDescription ?? error,
          consumedState?.userId
        )
      );
    }

    if (!code || !state) {
      return redirect(callbackRedirectUrl("github", null, "error", "Missing GitHub OAuth code or state."));
    }

    const consumedState = await this.connectionRepository.consumeOAuthState(state);
    if (!consumedState || consumedState.platform !== "github") {
      return redirect(callbackRedirectUrl("github", null, "error", "GitHub OAuth state is invalid or expired."));
    }

    try {
      const token = await this.githubOAuthClient.exchangeCodeForToken(code);
      const githubUser = await this.githubOAuthClient.getUser(token.accessToken);
      const connection = await this.connectionRepository.upsertUserConnection({
        userId: consumedState.userId,
        platform: "github",
        externalAccountId: githubUser.id,
        externalAccountLogin: githubUser.login,
        scopes: token.scopes,
        accessToken: token.accessToken,
        metadata: {
          name: githubUser.name,
          avatarUrl: githubUser.avatarUrl,
          profileUrl: githubUser.profileUrl,
          tokenType: token.tokenType
        }
      });

      return redirect(callbackRedirectUrl("github", consumedState.redirectAfter, "connected", connection.id, consumedState.userId));
    } catch (caught) {
      const message = caught instanceof GitHubOAuthError ? caught.message : "GitHub OAuth callback failed.";
      return redirect(callbackRedirectUrl("github", consumedState.redirectAfter, "error", message, consumedState.userId));
    }
  }

  @Get("google/oauth/callback")
  async completeGoogleOAuth(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") error: string | undefined,
    @Query("error_description") errorDescription: string | undefined,
    @Res() reply: FastifyReply
  ) {
    const redirect = (url: string) => reply.redirect(url);
    if (error) {
      const consumedState = state ? await this.connectionRepository.consumeOAuthState(state) : null;
      return redirect(
        callbackRedirectUrl(
          "google",
          consumedState?.redirectAfter ?? null,
          "error",
          errorDescription ?? error,
          consumedState?.userId
        )
      );
    }

    if (!code || !state) {
      return redirect(callbackRedirectUrl("google", null, "error", "Missing Google OAuth code or state."));
    }

    const consumedState = await this.connectionRepository.consumeOAuthState(state);
    if (!consumedState || consumedState.platform !== "google") {
      return redirect(callbackRedirectUrl("google", null, "error", "Google OAuth state is invalid or expired."));
    }

    try {
      const token = await this.googleOAuthClient.exchangeCodeForToken(code);
      const googleUser = await this.googleOAuthClient.getUser(token.accessToken);
      const connection = await this.connectionRepository.upsertUserConnection({
        userId: consumedState.userId,
        platform: "google",
        externalAccountId: googleUser.id,
        externalAccountLogin: googleUser.email,
        scopes: token.scopes,
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        tokenExpiresAt: token.tokenExpiresAt,
        metadata: {
          name: googleUser.name,
          picture: googleUser.picture,
          tokenType: token.tokenType
        }
      });

      return redirect(callbackRedirectUrl("google", consumedState.redirectAfter, "connected", connection.id, consumedState.userId));
    } catch (caught) {
      const message = caught instanceof GoogleOAuthError ? caught.message : "Google OAuth callback failed.";
      return redirect(callbackRedirectUrl("google", consumedState.redirectAfter, "error", message, consumedState.userId));
    }
  }

  @Get("linkedin/oauth/callback")
  async completeLinkedInOAuth(
    @Query("code") code: string | undefined,
    @Query("state") state: string | undefined,
    @Query("error") error: string | undefined,
    @Query("error_description") errorDescription: string | undefined,
    @Res() reply: FastifyReply
  ) {
    const redirect = (url: string) => reply.redirect(url);
    if (error) {
      const consumedState = state ? await this.connectionRepository.consumeOAuthState(state) : null;
      return redirect(
        callbackRedirectUrl(
          "linkedin",
          consumedState?.redirectAfter ?? null,
          "error",
          errorDescription ?? error,
          consumedState?.userId
        )
      );
    }

    if (!code || !state) {
      return redirect(callbackRedirectUrl("linkedin", null, "error", "Missing LinkedIn OAuth code or state."));
    }

    const consumedState = await this.connectionRepository.consumeOAuthState(state);
    if (!consumedState || consumedState.platform !== "linkedin") {
      return redirect(callbackRedirectUrl("linkedin", null, "error", "LinkedIn OAuth state is invalid or expired."));
    }

    try {
      const token = await this.linkedInOAuthClient.exchangeCodeForToken(code);
      const linkedInUser = await this.linkedInOAuthClient.getUser(token.accessToken);
      const connection = await this.connectionRepository.upsertUserConnection({
        userId: consumedState.userId,
        platform: "linkedin",
        externalAccountId: linkedInUser.id,
        externalAccountLogin: linkedInUser.login,
        scopes: token.scopes,
        accessToken: token.accessToken,
        refreshToken: token.refreshToken,
        tokenExpiresAt: token.tokenExpiresAt,
        metadata: {
          authorUrn: linkedInUser.authorUrn,
          name: linkedInUser.name,
          givenName: linkedInUser.givenName,
          familyName: linkedInUser.familyName,
          picture: linkedInUser.picture,
          email: linkedInUser.email,
          emailVerified: linkedInUser.emailVerified,
          locale: linkedInUser.locale,
          tokenType: token.tokenType,
          refreshTokenExpiresAt: token.refreshTokenExpiresAt?.toISOString() ?? null
        }
      });

      return redirect(
        callbackRedirectUrl("linkedin", consumedState.redirectAfter, "connected", connection.id, consumedState.userId)
      );
    } catch (caught) {
      const message = caught instanceof LinkedInOAuthError ? caught.message : "LinkedIn OAuth callback failed.";
      return redirect(callbackRedirectUrl("linkedin", consumedState.redirectAfter, "error", message, consumedState.userId));
    }
  }

  @Get(":connectionId/health")
  async getConnectionHealth(@Req() request: FastifyRequest, @Param("connectionId") connectionId: string, @Query("userId") userId: string) {
    const parsedUserId = resolveRequestUserId(request, userId);
    const connection = await this.connectionRepository.getConnection(connectionId, parsedUserId);
    if (!connection) {
      throw new NotFoundException(`Connection not found: ${connectionId}`);
    }

    const credential = await this.connectionRepository.getOAuthTokensForConnection(connectionId, parsedUserId);
    if (!credential) {
      return {
        connection,
        status: "auth_required"
      };
    }

    try {
      const user = await this.lookupConnectionUser(connection.platform, credential.accessToken);
      return {
        connection,
        status: "ok",
        externalAccountLogin: user.externalAccountLogin
      };
    } catch (caught) {
      return {
        connection,
        status: "auth_required",
        error: caught instanceof Error ? caught.message : String(caught)
      };
    }
  }

  private async lookupConnectionUser(platform: "github" | "google" | "linkedin", accessToken: string) {
    if (platform === "google") {
      const user = await this.googleOAuthClient.getUser(accessToken);
      return {
        externalAccountLogin: user.email
      };
    }

    if (platform === "linkedin") {
      const user = await this.linkedInOAuthClient.getUser(accessToken);
      return {
        externalAccountLogin: user.login
      };
    }

    const user = await this.githubOAuthClient.getUser(accessToken);
    return {
      externalAccountLogin: user.login
    };
  }

  @Delete(":connectionId")
  async revokeConnection(@Req() request: FastifyRequest, @Param("connectionId") connectionId: string, @Query("userId") userId: string) {
    const parsedUserId = resolveRequestUserId(request, userId);
    const revoked = await this.connectionRepository.revokeConnection(connectionId, parsedUserId);
    if (!revoked) {
      throw new NotFoundException(`Connection not found: ${connectionId}`);
    }

    await this.authRepository.disconnectProviderAccount(parsedUserId, revoked.platform, revoked.externalAccountId);
    return revoked;
  }
}

async function requestLinkedInFailureConfig(method: "GET" | "POST", body?: unknown) {
  const response = await fetch(`${linkedInMcpBaseUrl()}/mock/failures`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new BadRequestException(payload);
  }

  return payload;
}

function assertLegacyMockEndpointsEnabled() {
  if (process.env.ENABLE_LEGACY_MOCK_ENDPOINTS !== "true") {
    throw new NotFoundException("Legacy mock endpoints are disabled for product runtime.");
  }
}

function linkedInMcpBaseUrl() {
  return process.env.MCP_LINKEDIN_URL ?? `http://localhost:${DEFAULT_PORTS.linkedinMcp}`;
}

function requiredQuery(value: string | undefined, name: string) {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  throw new BadRequestException(`${name} is required.`);
}

interface AuthenticatedRequestUser {
  id: string;
  email: string | null;
}

function authenticatedUserFromRequest(request: FastifyRequest): AuthenticatedRequestUser | null {
  const userId = headerValue(request, "x-cortex-user-id");
  if (!userId) {
    return null;
  }

  const email = headerValue(request, "x-cortex-user-email");
  verifyAuthProxySignature(request, userId, email);
  return {
    id: userId,
    email
  };
}

function requireAuthenticatedUser(request: FastifyRequest) {
  const user = authenticatedUserFromRequest(request);
  if (!user) {
    throw new UnauthorizedException("Authenticated session is required.");
  }

  return user;
}

function resolveRequestUserId(request: FastifyRequest, explicitUserId?: string) {
  const user = authenticatedUserFromRequest(request);
  if (user) {
    if (explicitUserId && explicitUserId !== user.id) {
      throw new ForbiddenException("Request user does not match authenticated session user.");
    }

    return user.id;
  }

  return requiredQuery(explicitUserId, "userId");
}

function assertRunOwner(request: FastifyRequest, runUserId: string) {
  const user = authenticatedUserFromRequest(request);
  if (user && runUserId !== user.id) {
    throw new ForbiddenException("Saga run does not belong to the authenticated user.");
  }
}

function bodyWithUserId(body: unknown, userId: string) {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    return {
      ...(body as Record<string, unknown>),
      userId
    };
  }

  return body;
}

function verifyAuthProxySignature(request: FastifyRequest, userId: string, email: string | null) {
  const secret = authProxySecret();
  if (!secret) {
    return;
  }

  const timestamp = headerValue(request, "x-cortex-auth-timestamp");
  const signature = headerValue(request, "x-cortex-auth-signature");
  if (!timestamp || !signature) {
    throw new UnauthorizedException("Authenticated session signature is required.");
  }

  const timestampMs = Number(timestamp);
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > 5 * 60 * 1000) {
    throw new UnauthorizedException("Authenticated session signature is expired.");
  }

  const expected = signAuthProxyRequest(secret, timestamp, userId, email);
  if (!constantTimeEqual(signature, expected)) {
    throw new UnauthorizedException("Authenticated session signature is invalid.");
  }
}

function signAuthProxyRequest(secret: string, timestamp: string, userId: string, email: string | null) {
  return createHmac("sha256", secret).update(`${timestamp}.${userId}.${email ?? ""}`).digest("hex");
}

function constantTimeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function authProxySecret() {
  return process.env.AUTH_PROXY_SECRET ?? process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET ?? "";
}

function headerValue(request: FastifyRequest, name: string) {
  const value = request.headers[name];
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseConnectionPlatform(value: string | undefined, optional = false) {
  if (!value && optional) {
    return undefined;
  }

  if (value === "github" || value === "google" || value === "linkedin") {
    return value;
  }

  throw new BadRequestException(`Unsupported connection platform: ${value}`);
}

function parseOAuthStartBody(body: unknown) {
  if (!body || typeof body !== "object") {
    throw new BadRequestException("Request body is required.");
  }

  const input = body as { userId?: unknown; redirectAfter?: unknown };
  return {
    userId: typeof input.userId === "string" && input.userId.length > 0 ? input.userId : undefined,
    redirectAfter: typeof input.redirectAfter === "string" ? input.redirectAfter : undefined
  };
}

function safeRedirectAfter(candidate?: string | null) {
  const fallback = webBaseUrl();
  if (!candidate) {
    return fallback;
  }

  try {
    const candidateUrl = new URL(candidate);
    const allowedOrigins = allowedRedirectOrigins();
    return allowedOrigins.includes(candidateUrl.origin) ? candidateUrl.toString() : fallback;
  } catch {
    return fallback;
  }
}

function callbackRedirectUrl(
  platform: "github" | "google" | "linkedin",
  redirectAfter: string | null,
  status: "connected" | "error",
  detail: string,
  userId?: string | null
) {
  const url = new URL(safeRedirectAfter(redirectAfter));
  url.searchParams.set("connectionPlatform", platform);
  url.searchParams.set("connectionStatus", status);
  url.searchParams.set(`${platform}Connection`, status);
  if (userId) {
    url.searchParams.set("userId", userId);
  }
  url.searchParams.set(status === "connected" ? "connectionId" : "message", detail);
  return url.toString();
}

function allowedRedirectOrigins() {
  const configured = process.env.CONNECTION_ALLOWED_REDIRECT_ORIGINS;
  if (configured) {
    return configured
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean);
  }

  return [new URL(webBaseUrl()).origin];
}

function webBaseUrl() {
  return process.env.WEB_URL ?? `http://localhost:${DEFAULT_PORTS.web}`;
}

@Module({
  controllers: [HealthController, MeController, SagaController, ConnectionsController],
  providers: [
    {
      provide: DATABASE,
      useFactory: () => createDatabase()
    },
    {
      provide: EXECUTION_QUEUES,
      useFactory: () => createExecutionQueues()
    },
    {
      provide: SagaRepository,
      useFactory: (database: Database) => new SagaRepository(database),
      inject: [DATABASE]
    },
    {
      provide: AuthRepository,
      useFactory: (database: Database, connectionRepository: ConnectionRepository) =>
        new AuthRepository(database, connectionRepository),
      inject: [DATABASE, ConnectionRepository]
    },
    {
      provide: ConnectionRepository,
      useFactory: (database: Database) => new ConnectionRepository(database),
      inject: [DATABASE]
    },
    {
      provide: GITHUB_OAUTH_CLIENT,
      useFactory: () => new GitHubOAuthClient()
    },
    {
      provide: GOOGLE_OAUTH_CLIENT,
      useFactory: () => new GoogleOAuthClient()
    },
    {
      provide: LINKEDIN_OAUTH_CLIENT,
      useFactory: () => new LinkedInOAuthClient()
    },
    {
      provide: McpWorkflowExecutor,
      useFactory: (sagaRepository: SagaRepository, connectionRepository: ConnectionRepository) =>
        new McpWorkflowExecutor(sagaRepository, undefined, connectionRepository),
      inject: [SagaRepository, ConnectionRepository]
    }
  ]
})
class AppModule {}

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter());
  app.enableCors();

  const port = Number(process.env.API_PORT ?? process.env.PORT ?? DEFAULT_PORTS.api);
  await app.listen(port);
}

void bootstrap();
