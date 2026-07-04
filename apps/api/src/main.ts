import "reflect-metadata";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Module,
  NotFoundException,
  Param,
  Post
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { DEFAULT_PORTS, SERVICE_NAMES, UserCommandSchema, createHealthResponse } from "@cortex/shared";
import { createDatabase, type Database } from "./database";
import { loadFlagshipFallbackPlan } from "./fallback-plan";
import { MockMcpExecutionStateError, MockMcpWorkflowExecutor } from "./mock-mcp-workflow-executor";
import { SagaRepository } from "./saga-repository";

const DATABASE = "DATABASE";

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
    @Inject(MockMcpWorkflowExecutor) private readonly mockMcpWorkflowExecutor: MockMcpWorkflowExecutor
  ) {}

  @Post("commands")
  async createCommand(@Body() body: unknown) {
    const command = UserCommandSchema.safeParse(body);
    if (!command.success) {
      throw new BadRequestException(command.error.flatten());
    }

    const run = await this.sagaRepository.createRun(command.data);
    const plannedRun = await this.sagaRepository.storePlan(run.id, loadFlagshipFallbackPlan());

    return {
      runId: plannedRun.id,
      status: plannedRun.status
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
}

@Module({
  controllers: [HealthController, SagaController],
  providers: [
    {
      provide: DATABASE,
      useFactory: () => createDatabase()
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
