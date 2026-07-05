import "reflect-metadata";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  MessageEvent,
  Module,
  NotFoundException,
  Param,
  Post,
  Sse
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  DEFAULT_PORTS,
  FailureSimulationRequestSchema,
  SERVICE_NAMES,
  UserCommandSchema,
  createHealthResponse
} from "@cortex/shared";
import {
  MockMcpExecutionStateError,
  MockMcpWorkflowExecutor,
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

const DATABASE = "DATABASE";
const EXECUTION_QUEUES = "EXECUTION_QUEUES";

@Controller()
class HealthController {
  @Get("health")
  getHealth() {
    return createHealthResponse(SERVICE_NAMES.api);
  }
}

@Controller()
class SagaController {
  constructor(
    @Inject(SagaRepository) private readonly sagaRepository: SagaRepository,
    @Inject(MockMcpWorkflowExecutor) private readonly mockMcpWorkflowExecutor: MockMcpWorkflowExecutor,
    @Inject(EXECUTION_QUEUES) private readonly executionQueues: ExecutionQueues
  ) {}

  @Post("commands")
  async createCommand(@Body() body: unknown) {
    const command = UserCommandSchema.safeParse(body);
    if (!command.success) {
      throw new BadRequestException(command.error.flatten());
    }

    const run = await this.sagaRepository.createRun(command.data);
    const plannedRun = await this.sagaRepository.storePlan(run.id, loadFlagshipFallbackPlan());
    const queued = await enqueueSagaRun(this.executionQueues, plannedRun.id);

    return {
      runId: plannedRun.id,
      status: plannedRun.status,
      queued
    };
  }

  @Get("runs/:runId")
  async getRun(@Param("runId") runId: string) {
    const run = await this.sagaRepository.getRun(runId);
    if (!run) {
      throw new NotFoundException(`Saga run not found: ${runId}`);
    }

    return run;
  }

  @Sse("runs/:runId/events")
  streamRunEvents(@Param("runId") runId: string) {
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
  async completeWithMockExecution(@Param("runId") runId: string) {
    return this.sagaRepository.completeWithMockExecution(runId);
  }

  @Post("runs/:runId/mock-mcp-execution")
  async completeWithMockMcpExecution(@Param("runId") runId: string) {
    try {
      return await this.mockMcpWorkflowExecutor.execute(runId);
    } catch (error) {
      if (error instanceof MockMcpExecutionStateError) {
        throw new BadRequestException(error.message);
      }

      throw error;
    }
  }

  @Post("runs/:runId/queue")
  async queueRun(@Param("runId") runId: string) {
    const run = await this.sagaRepository.getRun(runId);
    if (!run) {
      throw new NotFoundException(`Saga run not found: ${runId}`);
    }

    return enqueueSagaRun(this.executionQueues, runId);
  }

  @Post("runs/:runId/steps/:stepId/retry")
  async retryStep(@Param("runId") runId: string, @Param("stepId") stepId: string) {
    try {
      return await enqueueStepRetry(this.executionQueues, this.sagaRepository, runId, stepId);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : String(error));
    }
  }

  @Get("simulate/failure")
  async getFailureSimulation() {
    const config = await requestLinkedInFailureConfig("GET");
    return {
      platform: "linkedin",
      ...config
    };
  }

  @Post("simulate/failure")
  async setFailureSimulation(@Body() body: unknown) {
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

function linkedInMcpBaseUrl() {
  return process.env.MCP_LINKEDIN_URL ?? `http://localhost:${DEFAULT_PORTS.linkedinMcp}`;
}

@Module({
  controllers: [HealthController, SagaController],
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
      provide: MockMcpWorkflowExecutor,
      useFactory: (sagaRepository: SagaRepository) => new MockMcpWorkflowExecutor(sagaRepository),
      inject: [SagaRepository]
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
