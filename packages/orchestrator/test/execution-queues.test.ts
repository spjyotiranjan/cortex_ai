import { describe, expect, it } from "vitest";
import type { SagaRunStatus, SagaStepStatus } from "@cortex/shared";
import {
  EXECUTION_QUEUE_NAMES,
  enqueueReadySteps,
  enqueueStepRetry,
  type ExecutionQueues,
  type SagaStepJobData
} from "../src/execution-queues";
import type { SagaRepository, SagaRunRecord, SagaStepRecord } from "../src/saga-repository";

interface RecordedJob {
  queue: string;
  name: string;
  data: unknown;
  options: {
    jobId?: string;
    delay?: number;
  };
}

describe("execution queue helpers", () => {
  it("queues only dependency-ready steps on their platform queue", async () => {
    const run = buildRun([
      buildStep({ id: "fetch_github_context", platform: "github", action: "get_recent_commits" }),
      buildStep({
        id: "generate_summary",
        platform: "system",
        action: "generate_milestone_summary",
        dependsOn: ["fetch_github_context"]
      })
    ]);
    const recordedJobs: RecordedJob[] = [];
    const repository = fakeRepository(run);

    const result = await enqueueReadySteps(fakeQueues(recordedJobs), repository, run.id);

    expect(result.enqueued).toHaveLength(1);
    expect(recordedJobs[0]).toMatchObject({
      queue: EXECUTION_QUEUE_NAMES.githubRead,
      name: "execute-step",
      data: {
        kind: "step",
        runId: run.id,
        stepId: "fetch_github_context"
      } satisfies SagaStepJobData
    });
    expect(recordedJobs[0].options.jobId).toMatch(/^step-[a-f0-9]{32}-attempt-1$/);
    expect(recordedJobs[0].options.jobId).not.toContain(":");
    expect(run.steps[0].status).toBe("QUEUED");
    expect(run.steps[1].status).toBe("PENDING");
  });

  it("adds delayed retry jobs without clearing retry state early", async () => {
    const nextRetryAt = new Date(Date.now() + 60_000).toISOString();
    const run = buildRun([
      buildStep({ id: "fetch_github_context", platform: "github", action: "get_recent_commits", status: "COMPLETED" }),
      buildStep({
        id: "generate_summary",
        platform: "system",
        action: "generate_milestone_summary",
        status: "COMPLETED",
        dependsOn: ["fetch_github_context"]
      }),
      buildStep({
        id: "publish_linkedin_post",
        platform: "linkedin",
        action: "publish_post",
        status: "RETRY_SCHEDULED",
        attempts: 1,
        dependsOn: ["generate_summary"],
        nextRetryAt
      })
    ]);
    const recordedJobs: RecordedJob[] = [];
    const repository = fakeRepository(run);

    const result = await enqueueReadySteps(fakeQueues(recordedJobs), repository, run.id);

    expect(result.enqueued).toHaveLength(1);
    expect(recordedJobs[0].queue).toBe(EXECUTION_QUEUE_NAMES.linkedinPublish);
    expect(recordedJobs[0].options.delay).toBeGreaterThan(0);
    expect(recordedJobs[0].options.jobId).toMatch(/^step-[a-f0-9]{32}-attempt-2$/);
    expect(run.steps[2].status).toBe("RETRY_SCHEDULED");
  });

  it("holds Google logging until LinkedIn reaches a stable status", async () => {
    const run = buildRun([
      buildStep({ id: "fetch_github_context", platform: "github", action: "get_recent_commits", status: "COMPLETED" }),
      buildStep({
        id: "generate_summary",
        platform: "system",
        action: "generate_milestone_summary",
        status: "COMPLETED",
        dependsOn: ["fetch_github_context"]
      }),
      buildStep({
        id: "publish_linkedin_post",
        platform: "linkedin",
        action: "publish_post",
        status: "PENDING",
        dependsOn: ["generate_summary"]
      }),
      buildStep({
        id: "upsert_google_sheet_row",
        platform: "google",
        action: "upsert_milestone",
        status: "PENDING",
        dependsOn: ["generate_summary"]
      })
    ]);
    const recordedJobs: RecordedJob[] = [];
    const repository = fakeRepository(run);

    await enqueueReadySteps(fakeQueues(recordedJobs), repository, run.id);

    expect(recordedJobs.map((job) => job.queue)).toEqual([EXECUTION_QUEUE_NAMES.linkedinPublish]);
    expect(run.steps[2].status).toBe("QUEUED");
    expect(run.steps[3].status).toBe("PENDING");
  });

  it("uses a distinct derived job id for manual retries", async () => {
    const run = buildRun([
      buildStep({
        id: "publish_linkedin_post",
        platform: "linkedin",
        action: "publish_post",
        status: "RETRY_SCHEDULED",
        attempts: 1,
        nextRetryAt: new Date(Date.now() + 120_000).toISOString()
      })
    ]);
    const recordedJobs: RecordedJob[] = [];
    const repository = fakeRepository(run);

    const result = await enqueueStepRetry(fakeQueues(recordedJobs), repository, run.id, "publish_linkedin_post");

    expect(result.jobId).toMatch(/^step-[a-f0-9]{32}-manual-attempt-2$/);
    expect(recordedJobs[0].options.jobId).toBe(result.jobId);
    expect(recordedJobs[0].options.delay).toBe(0);
    expect(run.steps[0].status).toBe("QUEUED");
  });

  it("refuses to queue unknown current-platform actions", async () => {
    const run = buildRun([
      buildStep({ id: "fetch_github_context", platform: "github", action: "delete_repository" })
    ]);
    const repository = fakeRepository(run);

    await expect(enqueueReadySteps(fakeQueues([]), repository, run.id)).rejects.toThrow(
      "No execution queue for supported current-platform step"
    );
  });
});

function fakeQueues(recordedJobs: RecordedJob[]) {
  const queue = (queueName: string) => ({
    add: async (name: string, data: unknown, options: RecordedJob["options"]) => {
      recordedJobs.push({ queue: queueName, name, data, options });
      return {
        id: options.jobId
      };
    }
  });

  return {
    sagaControl: queue(EXECUTION_QUEUE_NAMES.sagaControl),
    githubRead: queue(EXECUTION_QUEUE_NAMES.githubRead),
    linkedinPublish: queue(EXECUTION_QUEUE_NAMES.linkedinPublish),
    googleSheet: queue(EXECUTION_QUEUE_NAMES.googleSheet)
  } as unknown as ExecutionQueues;
}

function fakeRepository(run: SagaRunRecord) {
  return {
    getRun: async () => run,
    transitionStep: async (_runId: string, stepId: string, status: SagaStepStatus) => {
      const step = run.steps.find((candidate) => candidate.id === stepId);
      if (!step) {
        throw new Error(`Missing test step ${stepId}`);
      }

      step.status = status;
      return step;
    }
  } as unknown as SagaRepository;
}

function buildRun(steps: SagaStepRecord[], status: SagaRunStatus = "RUNNING"): SagaRunRecord {
  return {
    id: "run_queue_test",
    userId: "user_queue_test",
    command: "Queue the flagship workflow.",
    context: {},
    status,
    plan: null,
    lastError: null,
    steps,
    createdAt: "2026-07-02T00:00:00.000Z",
    updatedAt: "2026-07-02T00:00:00.000Z",
    completedAt: null
  };
}

function buildStep(options: {
  id: string;
  platform: SagaStepRecord["platform"];
  action: string;
  status?: SagaStepStatus;
  attempts?: number;
  dependsOn?: string[];
  nextRetryAt?: string | null;
}): SagaStepRecord {
  return {
    id: options.id,
    runId: "run_queue_test",
    platform: options.platform,
    action: options.action,
    status: options.status ?? "PENDING",
    attempts: options.attempts ?? 0,
    dependsOn: options.dependsOn ?? [],
    idempotencyKey: `run:run_queue_test:step:${options.id}:action:${options.action}`,
    input: {},
    output: null,
    error: null,
    retryPolicy: {
      maxAttempts: 5,
      backoff: "exponential",
      baseDelayMs: 30000
    },
    nextRetryAt: options.nextRetryAt ?? null,
    createdAt: "2026-07-02T00:00:00.000Z",
    updatedAt: "2026-07-02T00:00:00.000Z"
  };
}
