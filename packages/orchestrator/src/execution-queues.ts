import { createHash } from "node:crypto";
import { Queue, Worker, type JobsOptions } from "bullmq";
import type { SagaStepStatus } from "@cortex/shared";
import type { ConnectionRepository } from "./connection-repository";
import { McpWorkflowExecutor, type KnowledgeIndexer } from "./mcp-workflow-executor";
import { SagaRepository, type SagaRunRecord, type SagaStepRecord } from "./saga-repository";

export const EXECUTION_QUEUE_NAMES = {
  sagaControl: "saga.control",
  githubRead: "github.read",
  linkedinPublish: "linkedin.publish",
  googleSheet: "google.sheet"
} as const;

export type SagaControlJobData =
  | {
      kind: "run";
      runId: string;
    }
  | {
      kind: "step";
      runId: string;
      stepId: string;
    };

export interface SagaStepJobData {
  kind: "step";
  runId: string;
  stepId: string;
}

export interface RedisConnectionConfig {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db?: number;
  maxRetriesPerRequest: null;
}

export interface ExecutionQueues {
  sagaControl: Queue<SagaControlJobData>;
  githubRead: Queue<SagaStepJobData>;
  linkedinPublish: Queue<SagaStepJobData>;
  googleSheet: Queue<SagaStepJobData>;
}

export interface ExecutionWorkerPool {
  workers: Worker[];
  close(): Promise<void>;
}

export interface CreateExecutionWorkerPoolOptions {
  repository: SagaRepository;
  connectionRepository?: ConnectionRepository;
  knowledgeIndexer?: KnowledgeIndexer;
  queues: ExecutionQueues;
  connection?: RedisConnectionConfig;
  executor?: McpWorkflowExecutor;
  concurrency?: number;
}

export function redisConnectionFromEnv(env: NodeJS.ProcessEnv = process.env): RedisConnectionConfig {
  const redisUrl = env.REDIS_URL;
  if (redisUrl) {
    const parsed = new URL(redisUrl);
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 6379),
      username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
      password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
      db: parsed.pathname.length > 1 ? Number(parsed.pathname.slice(1)) : undefined,
      maxRetriesPerRequest: null
    };
  }

  return {
    host: env.REDIS_HOST ?? "localhost",
    port: Number(env.REDIS_PORT ?? 6379),
    password: env.REDIS_PASSWORD,
    db: env.REDIS_DB ? Number(env.REDIS_DB) : undefined,
    maxRetriesPerRequest: null
  };
}

export function createExecutionQueues(connection: RedisConnectionConfig = redisConnectionFromEnv()): ExecutionQueues {
  return {
    sagaControl: new Queue<SagaControlJobData>(EXECUTION_QUEUE_NAMES.sagaControl, { connection }),
    githubRead: new Queue<SagaStepJobData>(EXECUTION_QUEUE_NAMES.githubRead, { connection }),
    linkedinPublish: new Queue<SagaStepJobData>(EXECUTION_QUEUE_NAMES.linkedinPublish, { connection }),
    googleSheet: new Queue<SagaStepJobData>(EXECUTION_QUEUE_NAMES.googleSheet, { connection })
  };
}

export async function closeExecutionQueues(queues: ExecutionQueues) {
  await Promise.all([
    queues.sagaControl.close(),
    queues.githubRead.close(),
    queues.linkedinPublish.close(),
    queues.googleSheet.close()
  ]);
}

export async function enqueueSagaRun(queues: ExecutionQueues, runId: string) {
  const job = await queues.sagaControl.add(
    "start-run",
    {
      kind: "run",
      runId
    },
    defaultJobOptions(runJobId(runId))
  );

  return {
    queue: EXECUTION_QUEUE_NAMES.sagaControl,
    jobId: job.id ?? runJobId(runId),
    runId
  };
}

export async function enqueueReadySteps(
  queues: ExecutionQueues,
  repository: SagaRepository,
  runId: string
) {
  const run = await getRequiredRun(repository, runId);
  const enqueued: Array<{ queue: string; jobId: string; stepId: string; delayMs: number }> = [];

  for (const step of run.steps) {
    if (!isStepReadyForQueue(run, step)) {
      continue;
    }

    const delayMs = delayForStep(step);
    const queuedStep = await markQueuedWhenVisible(repository, runId, step, delayMs);
    const job = await addStepJob(queues, queuedStep, delayMs);
    enqueued.push({
      queue: queueNameForStep(queuedStep),
      jobId: job.id ?? stepJobId(queuedStep),
      stepId: queuedStep.id,
      delayMs
    });
  }

  return {
    runId,
    enqueued
  };
}

export async function enqueueStepRetry(
  queues: ExecutionQueues,
  repository: SagaRepository,
  runId: string,
  stepId: string
) {
  const run = await getRequiredRun(repository, runId);
  const step = findStep(run, stepId);
  if (!canManuallyRetryStep(step.status)) {
    throw new Error(`Step ${step.id} cannot be manually retried from status ${step.status}.`);
  }

  const queuedStep = step.status === "QUEUED"
    ? step
    : await repository.transitionStep(runId, step.id, "QUEUED");

  const job = await addStepJob(queues, queuedStep, 0, "manual");
  return {
    runId,
    stepId,
    status: queuedStep.status,
    queue: queueNameForStep(queuedStep),
    jobId: job.id ?? stepJobId(queuedStep, "manual")
  };
}

export function createExecutionWorkerPool(options: CreateExecutionWorkerPoolOptions): ExecutionWorkerPool {
  const connection = options.connection ?? redisConnectionFromEnv();
  const executor =
    options.executor ??
    new McpWorkflowExecutor(
      options.repository,
      undefined,
      options.connectionRepository,
      undefined,
      undefined,
      options.knowledgeIndexer
    );
  const concurrency = options.concurrency ?? Number(process.env.WORKER_CONCURRENCY ?? 4);
  const workers: Worker[] = [
    new Worker<SagaControlJobData>(
      EXECUTION_QUEUE_NAMES.sagaControl,
      async (job) => {
        if (job.data.kind === "step") {
          return processStepJob(options.queues, options.repository, executor, job.data);
        }

        return processRunJob(options.queues, options.repository, executor, job.data.runId);
      },
      { connection, concurrency }
    ),
    new Worker<SagaStepJobData>(
      EXECUTION_QUEUE_NAMES.githubRead,
      async (job) => processStepJob(options.queues, options.repository, executor, job.data),
      { connection, concurrency }
    ),
    new Worker<SagaStepJobData>(
      EXECUTION_QUEUE_NAMES.linkedinPublish,
      async (job) => processStepJob(options.queues, options.repository, executor, job.data),
      { connection, concurrency }
    ),
    new Worker<SagaStepJobData>(
      EXECUTION_QUEUE_NAMES.googleSheet,
      async (job) => processStepJob(options.queues, options.repository, executor, job.data),
      { connection, concurrency }
    )
  ];

  return {
    workers,
    close: async () => {
      await Promise.all(workers.map((worker) => worker.close()));
    }
  };
}

export function queueNameForStep(step: SagaStepRecord) {
  if (step.id === "generate_summary" && step.platform === "system" && step.action === "generate_milestone_summary") {
    return EXECUTION_QUEUE_NAMES.sagaControl;
  }

  if (step.id === "fetch_github_context" && step.platform === "github" && step.action === "get_recent_commits") {
    return EXECUTION_QUEUE_NAMES.githubRead;
  }

  if (step.id === "publish_linkedin_post" && step.platform === "linkedin" && step.action === "publish_post") {
    return EXECUTION_QUEUE_NAMES.linkedinPublish;
  }

  if (step.id === "upsert_google_sheet_row" && step.platform === "google" && step.action === "upsert_milestone") {
    return EXECUTION_QUEUE_NAMES.googleSheet;
  }

  throw new Error(`No execution queue for supported current-platform step ${step.id}:${step.platform}.${step.action}.`);
}

async function processRunJob(
  queues: ExecutionQueues,
  repository: SagaRepository,
  executor: McpWorkflowExecutor,
  runId: string
) {
  const run = await getRequiredRun(repository, runId);
  if (run.status === "COMPLETED") {
    return { runId, status: run.status, enqueued: [] };
  }

  await executor.ensureRunIsRunning(run);
  const enqueued = await enqueueReadySteps(queues, repository, runId);
  const finalized = await executor.finalizeRun(runId);

  return {
    runId,
    status: finalized.status,
    enqueued: enqueued.enqueued
  };
}

async function processStepJob(
  queues: ExecutionQueues,
  repository: SagaRepository,
  executor: McpWorkflowExecutor,
  data: SagaStepJobData
) {
  await executor.executeStep(data.runId, data.stepId);
  const enqueued = await enqueueReadySteps(queues, repository, data.runId);
  const finalized = await executor.finalizeRun(data.runId);

  return {
    runId: data.runId,
    stepId: data.stepId,
    status: finalized.status,
    enqueued: enqueued.enqueued
  };
}

async function addStepJob(
  queues: ExecutionQueues,
  step: SagaStepRecord,
  delayMs: number,
  variant: "scheduled" | "manual" = "scheduled"
) {
  const data: SagaStepJobData = {
    kind: "step",
    runId: step.runId,
    stepId: step.id
  };
  const options = defaultJobOptions(stepJobId(step, variant), delayMs);
  const queueName = queueNameForStep(step);

  if (queueName === EXECUTION_QUEUE_NAMES.sagaControl) {
    return queues.sagaControl.add("execute-step", data, options);
  }

  if (queueName === EXECUTION_QUEUE_NAMES.githubRead) {
    return queues.githubRead.add("execute-step", data, options);
  }

  if (queueName === EXECUTION_QUEUE_NAMES.linkedinPublish) {
    return queues.linkedinPublish.add("execute-step", data, options);
  }

  return queues.googleSheet.add("execute-step", data, options);
}

async function markQueuedWhenVisible(
  repository: SagaRepository,
  runId: string,
  step: SagaStepRecord,
  delayMs: number
) {
  if (step.status === "PENDING" || (step.status === "RETRY_SCHEDULED" && delayMs === 0)) {
    return repository.transitionStep(runId, step.id, "QUEUED");
  }

  return step;
}

function isStepReadyForQueue(run: SagaRunRecord, step: SagaStepRecord) {
  if (!["PENDING", "QUEUED", "RETRY_SCHEDULED"].includes(step.status)) {
    return false;
  }

  if (!step.dependsOn.every((dependencyId) => {
    const dependency = findStep(run, dependencyId);
    return dependency.status === "COMPLETED" || dependency.status === "SKIPPED";
  })) {
    return false;
  }

  if (step.id !== "upsert_google_sheet_row") {
    return true;
  }

  const linkedInStep = run.steps.find((candidate) => candidate.id === "publish_linkedin_post");
  if (!linkedInStep) {
    return true;
  }

  return ["COMPLETED", "RETRY_SCHEDULED", "WAITING_FOR_AUTH", "WAITING_FOR_USER", "FAILED", "SKIPPED"].includes(
    linkedInStep.status
  );
}

function delayForStep(step: SagaStepRecord) {
  if (step.status !== "RETRY_SCHEDULED" || !step.nextRetryAt) {
    return 0;
  }

  return Math.max(0, new Date(step.nextRetryAt).getTime() - Date.now());
}

function defaultJobOptions(jobId: string, delay = 0): JobsOptions {
  return {
    jobId,
    delay,
    attempts: 1,
    removeOnComplete: true,
    removeOnFail: false
  };
}

function runJobId(runId: string) {
  return `saga-${hashId(runId)}`;
}

function stepJobId(step: SagaStepRecord, variant: "scheduled" | "manual" = "scheduled") {
  const prefix = variant === "manual" ? "manual-attempt" : "attempt";
  return `step-${hashId(step.idempotencyKey)}-${prefix}-${step.attempts + 1}`;
}

function hashId(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

async function getRequiredRun(repository: SagaRepository, runId: string) {
  const run = await repository.getRun(runId);
  if (!run) {
    throw new Error(`Saga run not found: ${runId}`);
  }

  return run;
}

function findStep(run: SagaRunRecord, stepId: string) {
  const step = run.steps.find((candidate) => candidate.id === stepId);
  if (!step) {
    throw new Error(`Saga step not found: ${run.id}/${stepId}`);
  }

  return step;
}

function canManuallyRetryStep(status: SagaStepStatus) {
  return status === "RETRY_SCHEDULED" || status === "WAITING_FOR_AUTH" || status === "WAITING_FOR_USER" || status === "QUEUED";
}
