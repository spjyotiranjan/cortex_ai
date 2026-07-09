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
  Logger,
  MessageEvent,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  Sse,
  UnauthorizedException
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  ChatMessageRequestSchema,
  ChatMessageResponseSchema,
  DEFAULT_PORTS,
  FailureSimulationRequestSchema,
  PlannerChatResponseSchema,
  SERVICE_NAMES,
  UserCommandSchema,
  createHealthResponse,
  type ChatMessageResponse,
  type JsonValue,
  type PlannerChatRequest,
  type PlannerChatResponse,
  type ToolCatalogItem
} from "@cortex/shared";
import {
  AuthRepository,
  ChatRepository,
  ConnectionRepository,
  GitHubResourceSyncService,
  GoogleOAuthClient,
  GoogleOAuthError,
  LinkedInOAuthClient,
  LinkedInOAuthError,
  McpExecutionStateError,
  McpWorkflowExecutor,
  ResourceContextRepository,
  SagaRepository,
  createDatabase,
  createExecutionQueues,
  enqueueSagaRun,
  enqueueStepRetry,
  loadFlagshipFallbackPlan,
  resourceContextToKnowledge,
  type Database,
  type ExecutionQueues,
  type GeneratedPlanRecord,
  type SagaRunRecord,
  type SagaRunSummaryRecord,
  type UserArtifactRecord,
  type UserConnectionRecord,
  type UserResourceContext
} from "@cortex/orchestrator";
import { Observable } from "rxjs";
import { GitHubOAuthClient, GitHubOAuthError } from "./github-oauth";

const DATABASE = "DATABASE";
const EXECUTION_QUEUES = "EXECUTION_QUEUES";
const GITHUB_OAUTH_CLIENT = "GITHUB_OAUTH_CLIENT";
const GOOGLE_OAUTH_CLIENT = "GOOGLE_OAUTH_CLIENT";
const LINKEDIN_OAUTH_CLIENT = "LINKEDIN_OAUTH_CLIENT";
type ChatJsonRecord = Record<string, JsonValue>;
const plannerClientLogger = new Logger("PlannerClient");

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
    @Inject(ConnectionRepository) private readonly connectionRepository: ConnectionRepository,
    @Inject(ResourceContextRepository) private readonly resourceContextRepository: ResourceContextRepository,
    @Inject(GitHubResourceSyncService) private readonly githubResourceSyncService: GitHubResourceSyncService,
    @Inject(SagaRepository) private readonly sagaRepository: SagaRepository,
    @Inject(ChatRepository) private readonly chatRepository: ChatRepository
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

  @Get("dashboard")
  async getDashboard(
    @Req() request: FastifyRequest,
    @Query("refresh") refresh?: string,
    @Query("limit") limit?: string
  ) {
    const user = requireAuthenticatedUser(request);
    const listLimit = parseLimit(limit, 20, 100);
    await this.githubResourceSyncService.refreshUserRepositories(user.id, {
      force: refresh === "true" || refresh === "1"
    });

    const [connections, resources, runs, artifacts, approvalQueue, conversations] = await Promise.all([
      this.connectionRepository.listUserConnections(user.id),
      this.resourceContextRepository.buildUserResourceContext(user.id),
      this.sagaRepository.listUserRuns(user.id, { limit: listLimit }),
      this.sagaRepository.listUserArtifacts(user.id, { limit: listLimit }),
      this.chatRepository.listGeneratedPlansForUser(user.id, { status: "generated", limit: 20 }),
      this.chatRepository.listConversationsForUser(user.id, { limit: 20 })
    ]);

    return {
      userId: user.id,
      generatedAt: new Date().toISOString(),
      summary: buildDashboardSummary(connections, runs, artifacts, approvalQueue),
      connections,
      resources,
      runs,
      artifacts,
      approvalQueue,
      conversations
    };
  }

  @Get("runs")
  async listMyRuns(@Req() request: FastifyRequest, @Query("limit") limit?: string) {
    const user = requireAuthenticatedUser(request);
    return {
      userId: user.id,
      runs: await this.sagaRepository.listUserRuns(user.id, { limit: parseLimit(limit, 20, 100) })
    };
  }

  @Get("artifacts")
  async listMyArtifacts(@Req() request: FastifyRequest, @Query("limit") limit?: string) {
    const user = requireAuthenticatedUser(request);
    return {
      userId: user.id,
      artifacts: await this.sagaRepository.listUserArtifacts(user.id, { limit: parseLimit(limit, 20, 100) })
    };
  }

  @Get("resources")
  async listMyResources(@Req() request: FastifyRequest, @Query("refresh") refresh?: string) {
    const user = requireAuthenticatedUser(request);
    await this.githubResourceSyncService.refreshUserRepositories(user.id, {
      force: refresh === "true" || refresh === "1"
    });
    return this.resourceContextRepository.buildUserResourceContext(user.id);
  }

  @Get("resources/:platform")
  async listMyPlatformResources(
    @Req() request: FastifyRequest,
    @Param("platform") platform: string,
    @Query("refresh") refresh?: string
  ) {
    const user = requireAuthenticatedUser(request);
    const parsedPlatform = parseConnectionPlatform(platform);
    if (!parsedPlatform) {
      throw new BadRequestException(`Unsupported resource platform: ${platform}`);
    }
    if (parsedPlatform === "github") {
      await this.githubResourceSyncService.refreshUserRepositories(user.id, {
        force: refresh === "true" || refresh === "1"
      });
    }
    const context = await this.resourceContextRepository.buildUserResourceContext(user.id);

    return {
      userId: context.userId,
      generatedAt: context.generatedAt,
      platform: parsedPlatform,
      resources: context.resources[parsedPlatform],
      default: context.defaults[parsedPlatform] ?? null
    };
  }
}

@Controller()
class SagaController {
  constructor(
    @Inject(SagaRepository) private readonly sagaRepository: SagaRepository,
    @Inject(ChatRepository) private readonly chatRepository: ChatRepository,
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
    await assertRunApprovedForQueue(this.chatRepository, run.id, run.userId);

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
        approvalSource: "workflow_workspace"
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

@Controller("chat")
class ChatController {
  constructor(
    @Inject(ChatRepository) private readonly chatRepository: ChatRepository,
    @Inject(SagaRepository) private readonly sagaRepository: SagaRepository,
    @Inject(ResourceContextRepository) private readonly resourceContextRepository: ResourceContextRepository,
    @Inject(GitHubResourceSyncService) private readonly githubResourceSyncService: GitHubResourceSyncService
  ) {}

  @Get("conversations")
  async listConversations(@Req() request: FastifyRequest, @Query("limit") limit?: string) {
    const user = requireAuthenticatedUser(request);
    return {
      userId: user.id,
      conversations: await this.chatRepository.listConversationsForUser(user.id, {
        limit: parseLimit(limit, 20, 100)
      })
    };
  }

  @Get("conversations/:conversationId")
  async getConversation(
    @Req() request: FastifyRequest,
    @Param("conversationId") conversationId: string,
    @Query("limit") limit?: string
  ) {
    const user = requireAuthenticatedUser(request);
    const conversation = await this.chatRepository.getConversationForUser(user.id, conversationId);
    if (!conversation) {
      throw new NotFoundException(`Chat conversation not found: ${conversationId}`);
    }

    return {
      userId: user.id,
      conversation,
      messages: await this.chatRepository.listMessagesForConversation(user.id, conversationId, {
        limit: parseLimit(limit, 80, 200)
      })
    };
  }

  @Post("messages")
  async createMessage(@Req() request: FastifyRequest, @Body() body: unknown): Promise<ChatMessageResponse> {
    const user = requireAuthenticatedUser(request);
    const parsed = ChatMessageRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }

    const conversation = await this.createOrGetConversation(user.id, parsed.data.conversationId, parsed.data.message);
    const userMessage = await this.chatRepository.addMessage({
      conversationId: conversation.id,
      userId: user.id,
      role: "user",
      content: parsed.data.message,
      payload: toJsonRecord({ context: parsed.data.context })
    });

    await this.githubResourceSyncService.refreshUserRepositories(user.id);
    const resourceContext = await this.resourceContextRepository.buildUserResourceContext(user.id);
    const plannerContext = mergePlannerContext(resourceContext, parsed.data.context);
    const knowledge = [
      ...(await this.chatRepository.buildKnowledgeContext(user.id)),
      ...resourceContextToKnowledge(resourceContext)
    ];
    const plannerResponse = await requestPlannerChat({
      userId: user.id,
      conversationId: conversation.id,
      message: parsed.data.message,
      context: plannerContext,
      knowledge,
      toolCatalog: defaultPlannerToolCatalog()
    });

    await this.chatRepository.recordPlannerAudit({
      conversationId: conversation.id,
      messageId: userMessage.id,
      userId: user.id,
      intent: plannerResponse.intent,
      audit: plannerResponse.audit
    });

    let assistantContent = "";
    let assistantPayload: ChatJsonRecord = {};
    let status = "answered";
    let planId: string | null = null;
    let runId: string | null = null;

    if (plannerResponse.intent === "answer") {
      assistantContent = plannerResponse.answer?.text ?? "";
      assistantPayload = toJsonRecord({ answer: plannerResponse.answer });
    }

    if (plannerResponse.intent === "clarification") {
      assistantContent = plannerResponse.clarificationQuestion ?? "";
      assistantPayload = toJsonRecord({ clarificationQuestion: plannerResponse.clarificationQuestion });
      status = "clarification_required";
    }

    if (plannerResponse.intent === "unsupported") {
      assistantContent = plannerResponse.unsupportedReason ?? "";
      assistantPayload = toJsonRecord({ unsupportedReason: plannerResponse.unsupportedReason });
      status = "unsupported";
    }

    if (plannerResponse.intent === "execution_plan") {
      if (!plannerResponse.plan) {
        throw new BadRequestException("Planner did not return an execution plan.");
      }

      const generatedAt = new Date().toISOString();
      const run = await this.sagaRepository.createRun({
        userId: user.id,
        command: parsed.data.message,
        context: deepMergeJson(plannerContext, {
          planReview: {
            required: true,
            status: "generated",
            generatedAt
          }
        })
      });
      const plannedRun = await this.sagaRepository.storePlan(run.id, plannerResponse.plan);
      const generatedPlan = await this.chatRepository.createGeneratedPlan({
        conversationId: conversation.id,
        messageId: userMessage.id,
        runId: plannedRun.id,
        userId: user.id,
        plan: plannerResponse.plan,
        model: plannerResponse.audit.model
      });

      planId = generatedPlan.id;
      runId = plannedRun.id;
      await this.sagaRepository.patchRunContext(
        plannedRun.id,
        {
          planReview: {
            required: true,
            planId,
            planVersion: generatedPlan.version,
            status: "generated",
            generatedAt
          }
        },
        "run.plan_review_generated"
      );
      status = "plan_generated";
      assistantContent = `Generated workflow plan: ${generatedPlan.summary}`;
      assistantPayload = toJsonRecord({
        planId,
        runId,
        planVersion: generatedPlan.version,
        plan: plannerResponse.plan
      });
    }

    const assistantMessage = await this.chatRepository.addMessage({
      conversationId: conversation.id,
      userId: user.id,
      role: "assistant",
      content: assistantContent,
      intent: plannerResponse.intent,
      payload: assistantPayload
    });

    return ChatMessageResponseSchema.parse({
      conversationId: conversation.id,
      messageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
      intent: plannerResponse.intent,
      answer: plannerResponse.answer,
      planId,
      runId,
      status,
      clarificationQuestion: plannerResponse.clarificationQuestion,
      unsupportedReason: plannerResponse.unsupportedReason
    });
  }

  private async createOrGetConversation(userId: string, conversationId: string | undefined, message: string) {
    try {
      return await this.chatRepository.createOrGetConversation(userId, conversationId, message);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Chat conversation not found")) {
        throw new NotFoundException(error.message);
      }

      throw error;
    }
  }
}

@Controller("plans")
class PlansController {
  constructor(
    @Inject(ChatRepository) private readonly chatRepository: ChatRepository,
    @Inject(SagaRepository) private readonly sagaRepository: SagaRepository,
    @Inject(EXECUTION_QUEUES) private readonly executionQueues: ExecutionQueues
  ) {}

  @Get(":planId")
  async previewPlan(@Req() request: FastifyRequest, @Param("planId") planId: string) {
    const user = requireAuthenticatedUser(request);
    const plan = await this.getOwnedPlan(user.id, planId);
    const run = await this.getLinkedRun(plan);

    return planReviewResponse(plan, run);
  }

  @Post(":planId/approve")
  async approvePlan(@Req() request: FastifyRequest, @Param("planId") planId: string, @Body() body: unknown) {
    const user = requireAuthenticatedUser(request);
    const plan = await this.getOwnedPlan(user.id, planId);
    const run = await this.getLinkedRun(plan);
    assertPlanCanReceiveDecision(plan);
    assertRunCanReceivePlanDecision(run, "approve");

    const approvedAt = new Date().toISOString();
    const approvedPlan = await this.chatRepository.approveGeneratedPlan({
      planId: plan.id,
      userId: user.id,
      approvedBy: user.id,
      metadata: {
        approvedAt,
        approvalSource: "full_plan_review",
        planVersion: plan.version
      }
    });
    if (!approvedPlan) {
      throw new NotFoundException(`Generated plan not found: ${planId}`);
    }

    await this.sagaRepository.patchRunContext(
      run.id,
      {
        planReview: {
          required: true,
          planId: approvedPlan.id,
          planVersion: approvedPlan.version,
          status: "approved",
          approvedAt,
          approvedBy: user.id
        }
      },
      "run.plan_approved"
    );
    await this.approvePlanSideEffectSteps(run.id, approvedPlan, approvedAt, user.id);

    const queued = await enqueueSagaRun(this.executionQueues, run.id);
    const updatedRun = await this.sagaRepository.getRun(run.id);

    return planReviewResponse(approvedPlan, updatedRun ?? run, queued);
  }

  @Post(":planId/reject")
  async rejectPlan(@Req() request: FastifyRequest, @Param("planId") planId: string, @Body() body: unknown) {
    const user = requireAuthenticatedUser(request);
    const plan = await this.getOwnedPlan(user.id, planId);
    const run = await this.getLinkedRun(plan);
    assertPlanCanReceiveDecision(plan);
    assertRunCanReceivePlanDecision(run, "reject");

    const reason = decisionReason(body, "Rejected by user.");
    const rejectedPlan = await this.chatRepository.rejectGeneratedPlan({
      planId: plan.id,
      userId: user.id,
      rejectedBy: user.id,
      reason
    });
    if (!rejectedPlan) {
      throw new NotFoundException(`Generated plan not found: ${planId}`);
    }

    await this.closeRunForPlan(run, rejectedPlan, "rejected", reason, user.id);
    const updatedRun = await this.sagaRepository.getRun(run.id);

    return planReviewResponse(rejectedPlan, updatedRun ?? run);
  }

  @Post(":planId/cancel")
  async cancelPlan(@Req() request: FastifyRequest, @Param("planId") planId: string, @Body() body: unknown) {
    const user = requireAuthenticatedUser(request);
    const plan = await this.getOwnedPlan(user.id, planId);
    const run = await this.getLinkedRun(plan);
    assertPlanCanReceiveDecision(plan);
    assertRunCanReceivePlanDecision(run, "cancel");

    const reason = decisionReason(body, "Cancelled by user.");
    const cancelledPlan = await this.chatRepository.cancelGeneratedPlan({
      planId: plan.id,
      userId: user.id,
      cancelledBy: user.id,
      reason
    });
    if (!cancelledPlan) {
      throw new NotFoundException(`Generated plan not found: ${planId}`);
    }

    await this.closeRunForPlan(run, cancelledPlan, "cancelled", reason, user.id);
    const updatedRun = await this.sagaRepository.getRun(run.id);

    return planReviewResponse(cancelledPlan, updatedRun ?? run);
  }

  private async getOwnedPlan(userId: string, planId: string) {
    const plan = await this.chatRepository.getGeneratedPlanForUser(planId, userId);
    if (!plan) {
      throw new NotFoundException(`Generated plan not found: ${planId}`);
    }

    return plan;
  }

  private async getLinkedRun(plan: GeneratedPlanRecord) {
    if (!plan.runId) {
      throw new BadRequestException(`Generated plan ${plan.id} is not linked to a Saga run.`);
    }

    const run = await this.sagaRepository.getRun(plan.runId);
    if (!run) {
      throw new NotFoundException(`Saga run not found for generated plan: ${plan.runId}`);
    }

    if (run.userId !== plan.userId) {
      throw new ForbiddenException("Generated plan run does not belong to the plan owner.");
    }

    return run;
  }

  private async approvePlanSideEffectSteps(
    runId: string,
    plan: GeneratedPlanRecord,
    approvedAt: string,
    approvedBy: string
  ) {
    for (const step of plan.plan.steps) {
      if (step.platform === "linkedin" && step.action === "publish_post") {
        await this.sagaRepository.patchStepInput(runId, step.id, {
          approved: true,
          approvedAt,
          approvedBy,
          approvedPlanId: plan.id,
          approvedPlanVersion: plan.version,
          approvalSource: "full_plan_review"
        });
      }
    }
  }

  private async closeRunForPlan(
    run: SagaRunRecord,
    plan: GeneratedPlanRecord,
    status: "rejected" | "cancelled",
    reason: string,
    actorId: string
  ) {
    const decidedAt = new Date().toISOString();
    await this.sagaRepository.patchRunContext(
      run.id,
      {
        planReview: {
          required: true,
          planId: plan.id,
          planVersion: plan.version,
          status,
          reason,
          decidedAt,
          decidedBy: actorId
        }
      },
      status === "rejected" ? "run.plan_rejected" : "run.plan_cancelled"
    );

    if (run.status !== "CANCELLED") {
      await this.sagaRepository.transitionRun(run.id, "CANCELLED", {
        mode: "plan_review",
        planId: plan.id,
        status,
        reason
      });
    }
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

async function assertRunApprovedForQueue(chatRepository: ChatRepository, runId: string, userId: string) {
  const review = await chatRepository.getRunPlanReview(runId, userId);
  if (!review.requiresApproval || review.approved) {
    return;
  }

  throw new BadRequestException(
    `Generated plan ${review.plan?.id ?? "unknown"} must be approved before queueing run ${runId}.`
  );
}

function planReviewResponse(plan: GeneratedPlanRecord, run: SagaRunRecord, queued: unknown = null) {
  return {
    plan,
    run,
    review: buildPlanReviewSummary(plan),
    queued
  };
}

function buildDashboardSummary(
  connections: UserConnectionRecord[],
  runs: SagaRunSummaryRecord[],
  artifacts: UserArtifactRecord[],
  approvalQueue: GeneratedPlanRecord[]
) {
  const connectedPlatforms = new Set(
    connections
      .filter((connection) => connection.status === "connected")
      .map((connection) => connection.platform)
  );
  const activeRuns = runs.filter((run) => !["COMPLETED", "FAILED", "CANCELLED"].includes(run.status)).length;
  const needsAttention = runs.filter(
    (run) =>
      run.failedSteps > 0 ||
      run.waitingSteps > 0 ||
      run.retryingSteps > 0 ||
      run.status === "PARTIALLY_COMPLETE_RETRYING"
  ).length;

  return {
    connectedPlatforms: connectedPlatforms.size,
    activeRuns,
    totalRuns: runs.length,
    pendingApprovals: approvalQueue.length,
    artifacts: artifacts.length,
    needsAttention,
    latestRun: runs[0]
      ? {
          id: runs[0].id,
          status: runs[0].status,
          updatedAt: runs[0].updatedAt
        }
      : null,
    latestArtifact: artifacts[0]
      ? {
          id: artifacts[0].id,
          platform: artifacts[0].platform,
          artifactType: artifacts[0].artifactType,
          updatedAt: artifacts[0].updatedAt
        }
      : null
  };
}

function buildPlanReviewSummary(plan: GeneratedPlanRecord) {
  const requiredConnections = Array.from(
    new Set(
      plan.plan.steps
        .filter((step) => step.platform !== "system")
        .map((step) => step.platform)
    )
  );
  const sideEffectingSteps = plan.plan.steps.filter(isSideEffectingStep).map((step) => ({
    id: step.id,
    platform: step.platform,
    action: step.action,
    risk: sideEffectRisk(step.platform, step.action)
  }));

  return {
    summary: plan.summary,
    version: plan.version,
    status: plan.status,
    requiredConnections,
    sideEffectingSteps,
    estimatedOutputs: plan.plan.steps.map((step) => estimatedStepOutput(step.platform, step.action))
  };
}

function assertPlanCanReceiveDecision(plan: GeneratedPlanRecord) {
  if (plan.status !== "generated") {
    throw new BadRequestException(`Generated plan ${plan.id} cannot be decided from status ${plan.status}.`);
  }
}

function assertRunCanReceivePlanDecision(run: SagaRunRecord, action: "approve" | "reject" | "cancel") {
  if (run.status === "READY") {
    return;
  }

  throw new BadRequestException(`Cannot ${action} plan for run ${run.id} from status ${run.status}.`);
}

function decisionReason(body: unknown, fallback: string) {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const reason = (body as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.trim()) {
      return reason.trim();
    }
  }

  return fallback;
}

function isSideEffectingStep(step: GeneratedPlanRecord["plan"]["steps"][number]) {
  return step.platform === "linkedin" || step.platform === "google";
}

function sideEffectRisk(platform: string, action: string) {
  if (platform === "linkedin" && action === "publish_post") {
    return "Publishes a professional post to the connected LinkedIn account.";
  }

  if (platform === "google" && action === "upsert_milestone") {
    return "Writes or updates a milestone row in the selected Google Sheet.";
  }

  return "No external write is expected.";
}

function estimatedStepOutput(platform: string, action: string) {
  if (platform === "github") {
    return "GitHub repository context and recent commit artifact.";
  }

  if (platform === "system") {
    return "Generated milestone summary from approved read context.";
  }

  if (platform === "linkedin") {
    return "LinkedIn draft and, after approval, published post artifact.";
  }

  if (platform === "google") {
    return "Idempotent Google Sheets milestone row artifact.";
  }

  return `${platform}.${action} result artifact.`;
}

function assertLegacyMockEndpointsEnabled() {
  if (process.env.ENABLE_LEGACY_MOCK_ENDPOINTS !== "true") {
    throw new NotFoundException("Legacy mock endpoints are disabled for product runtime.");
  }
}

function linkedInMcpBaseUrl() {
  return process.env.MCP_LINKEDIN_URL ?? `http://localhost:${DEFAULT_PORTS.linkedinMcp}`;
}

async function requestPlannerChat(input: PlannerChatRequest): Promise<PlannerChatResponse> {
  let response: Response;
  plannerClientLogger.log(
    `planner.request userId=${input.userId} conversationId=${input.conversationId ?? "none"} message="${truncateForLog(
      input.message
    )}" knowledge=${input.knowledge.length} contextKeys=${Object.keys(input.context).join(",") || "none"}`
  );
  try {
    response = await fetch(`${plannerBaseUrl()}/chat/route`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(input)
    });
  } catch (error) {
    throw new ServiceUnavailableException(`Planner service is unavailable: ${messageFromUnknown(error)}`);
  }

  const text = await response.text();
  const payload = parseJsonPayload(text);
  plannerClientLogger.log(`planner.response status=${response.status} bytes=${text.length}`);
  if (!response.ok) {
    const errorPayload = payload ?? { message: "Planner service rejected the chat request." };
    plannerClientLogger.warn(`planner.error status=${response.status} payload=${truncateForLog(JSON.stringify(errorPayload))}`);
    if (response.status >= 500) {
      throw new ServiceUnavailableException(errorPayload);
    }
    throw new BadRequestException(errorPayload);
  }

  const parsed = PlannerChatResponseSchema.safeParse(payload);
  if (!parsed.success) {
    plannerClientLogger.warn(
      `planner.invalid_response issues=${truncateForLog(JSON.stringify(parsed.error.flatten()))} payload=${truncateForLog(text, 2000)}`
    );
    throw new BadRequestException({
      message: "Planner returned an invalid chat response.",
      issues: parsed.error.flatten()
    });
  }

  return parsed.data;
}

function defaultPlannerToolCatalog(): ToolCatalogItem[] {
  return [
    {
      platform: "github",
      action: "get_recent_commits",
      description: "Read repository metadata, recent commits, pull requests, and issues for the connected GitHub account.",
      sideEffect: false,
      requiredInputs: ["repoOwner", "repoName"],
      optionalInputs: ["branch"]
    },
    {
      platform: "system",
      action: "generate_milestone_summary",
      description: "Summarize retrieved platform context into professional milestone text.",
      sideEffect: false,
      requiredInputs: ["sourceStepId"],
      optionalInputs: ["tone"]
    },
    {
      platform: "linkedin",
      action: "publish_post",
      description: "Create a LinkedIn post only after explicit user approval.",
      sideEffect: true,
      requiredInputs: ["sourceStepId", "approved"],
      optionalInputs: ["visibility"]
    },
    {
      platform: "google",
      action: "upsert_milestone",
      description: "Upsert a milestone row into a connected Google Sheet by stable workflow identity.",
      sideEffect: true,
      requiredInputs: ["projectName", "milestone"],
      optionalInputs: ["spreadsheetId", "spreadsheetTitle", "worksheetName"]
    }
  ];
}

function plannerBaseUrl() {
  return process.env.PLANNER_URL ?? `http://localhost:${DEFAULT_PORTS.planner}`;
}

function parseJsonPayload(text: string) {
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text };
  }
}

function truncateForLog(value: string, limit = 400) {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= limit) {
    return compact;
  }

  return `${compact.slice(0, limit)}...`;
}

function toJsonRecord(value: unknown): ChatJsonRecord {
  return JSON.parse(JSON.stringify(value ?? {})) as ChatJsonRecord;
}

function mergePlannerContext(resourceContext: UserResourceContext, requestContext: Record<string, JsonValue>) {
  return deepMergeJson(toJsonRecord(resourceContext), toJsonRecord(requestContext));
}

function deepMergeJson(left: ChatJsonRecord, right: ChatJsonRecord): ChatJsonRecord {
  const merged: ChatJsonRecord = { ...left };
  for (const [key, value] of Object.entries(right)) {
    const existing = merged[key];
    if (isJsonRecord(existing) && isJsonRecord(value)) {
      merged[key] = deepMergeJson(existing, value);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

function isJsonRecord(value: unknown): value is ChatJsonRecord {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function messageFromUnknown(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function requiredQuery(value: string | undefined, name: string) {
  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  throw new BadRequestException(`${name} is required.`);
}

function parseLimit(value: string | undefined, fallback: number, max: number) {
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new BadRequestException("limit must be a number.");
  }

  return Math.min(Math.max(Math.trunc(parsed), 1), max);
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
  controllers: [HealthController, MeController, SagaController, ChatController, PlansController, ConnectionsController],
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
      provide: ChatRepository,
      useFactory: (database: Database) => new ChatRepository(database),
      inject: [DATABASE]
    },
    {
      provide: ResourceContextRepository,
      useFactory: (database: Database) => new ResourceContextRepository(database),
      inject: [DATABASE]
    },
    {
      provide: GitHubResourceSyncService,
      useFactory: (connectionRepository: ConnectionRepository) => new GitHubResourceSyncService(connectionRepository),
      inject: [ConnectionRepository]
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
