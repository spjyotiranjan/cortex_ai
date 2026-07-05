import { createHash, randomUUID } from "node:crypto";
import {
  ExecutionPlanSchema,
  type ExecutionPlan,
  type JsonValue,
  type Platform,
  type RetryPolicy,
  type SagaRun,
  type SagaRunStatus,
  type SagaStep,
  type SagaStepStatus,
  type UserCommand
} from "@cortex/shared";
import type { QueryResultRow } from "pg";
import type { Database, DatabaseClient } from "./database";
import {
  assertRunTransition,
  assertStepTransition,
  preparePlanForRun,
  statusEventName
} from "./saga-state";

type JsonRecord = Record<string, JsonValue>;

interface SagaRunRow extends QueryResultRow {
  id: string;
  user_id: string;
  command: string;
  context: JsonRecord;
  status: SagaRunStatus;
  plan: ExecutionPlan | null;
  last_error: JsonRecord | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

interface SagaStepRow extends QueryResultRow {
  id: string;
  run_id: string;
  step_order: number;
  platform: Platform;
  action: string;
  status: SagaStepStatus;
  attempts: number;
  depends_on: string[];
  idempotency_key: string;
  input: JsonRecord;
  output: JsonRecord | null;
  error: JsonRecord | null;
  retry_policy: RetryPolicy;
  next_retry_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface PlatformArtifactRow extends QueryResultRow {
  id: string;
  run_id: string;
  step_id: string | null;
  platform: Platform;
  artifact_type: string;
  external_id: string;
  url: string | null;
  idempotency_key: string | null;
  payload: JsonRecord;
  created_at: Date;
  updated_at: Date;
}

interface OutboxEventRow extends QueryResultRow {
  id: string;
  event_type: string;
  run_id: string;
  step_id: string | null;
  payload: JsonRecord;
  occurred_at: Date;
}

export interface SagaStepRecord extends SagaStep {
  dependsOn: string[];
  retryPolicy: RetryPolicy;
  createdAt: string;
  updatedAt: string;
}

export interface SagaRunRecord extends SagaRun {
  context: JsonRecord;
  lastError: JsonRecord | null;
  updatedAt: string;
  steps: SagaStepRecord[];
}

export interface PlatformArtifactRecord {
  id: string;
  runId: string;
  stepId: string | null;
  platform: Platform;
  artifactType: string;
  externalId: string;
  url: string | null;
  idempotencyKey: string | null;
  payload: JsonRecord;
  createdAt: string;
  updatedAt: string;
}

export interface SagaEventRecord {
  id: string;
  type: string;
  runId: string;
  stepId: string | null;
  timestamp: string;
  payload: JsonRecord;
}

export interface TransitionStepOptions {
  output?: JsonRecord;
  error?: JsonRecord;
  nextRetryAt?: Date;
}

export interface RecordPlatformArtifactInput {
  runId: string;
  stepId?: string;
  platform: Platform;
  artifactType: string;
  externalId: string;
  url?: string | null;
  idempotencyKey?: string;
  payload?: JsonRecord;
}

export class SagaRepository {
  constructor(private readonly db: Database) {}

  async createRun(command: UserCommand, options: { id?: string; status?: SagaRunStatus } = {}) {
    const runId = options.id ?? `run_${randomUUID()}`;
    const status = options.status ?? "PLANNING";

    return this.db.transaction(async (client) => {
      const result = await client.query<SagaRunRow>(
        `
          INSERT INTO saga_runs (id, user_id, command, context, status)
          VALUES ($1, $2, $3, $4::jsonb, $5)
          RETURNING *
        `,
        [runId, command.userId, command.command, command.context, status]
      );

      await appendEvent(client, "run.created", runId, null, { status });
      return mapRun(result.rows[0], []);
    });
  }

  async storePlan(runId: string, plan: ExecutionPlan) {
    const validatedPlan = preparePlanForRun(ExecutionPlanSchema.parse(plan), runId);

    return this.db.transaction(async (client) => {
      const current = await selectRunForUpdate(client, runId);
      assertRunTransition(current.status, "READY");

      await client.query(
        `
          UPDATE saga_runs
          SET status = 'READY', plan = $2::jsonb, last_error = NULL
          WHERE id = $1
        `,
        [runId, validatedPlan]
      );

      for (const [index, step] of validatedPlan.steps.entries()) {
        await client.query(
          `
            INSERT INTO saga_steps (
              run_id,
              id,
              step_order,
              platform,
              action,
              status,
              depends_on,
              idempotency_key,
              input,
              retry_policy
            )
            VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, $7, $8::jsonb, $9::jsonb)
          `,
          [
            runId,
            step.id,
            index,
            step.platform,
            step.action,
            step.dependsOn,
            step.idempotencyKey,
            step.input,
            step.retryPolicy
          ]
        );

        await client.query(
          `
            INSERT INTO idempotency_keys (key, run_id, step_id, scope, status, request_hash)
            VALUES ($1, $2, $3, $4, 'reserved', $5)
          `,
          [
            step.idempotencyKey,
            runId,
            step.id,
            `${step.platform}.${step.action}`,
            hashJson(step.input)
          ]
        );
      }

      await appendEvent(client, "run.plan_stored", runId, null, {
        fromStatus: current.status,
        toStatus: "READY",
        stepCount: validatedPlan.steps.length
      });

      const stored = await fetchRun(client, runId);
      if (!stored) {
        throw new Error(`Saga run not found after storing plan: ${runId}`);
      }

      return stored;
    });
  }

  async getRun(runId: string) {
    return fetchRun(this.db, runId);
  }

  async listRunEvents(runId: string, options: { afterId?: string; limit?: number } = {}) {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
    const result = await this.db.query<OutboxEventRow>(
      `
        SELECT
          id::text AS id,
          event_type,
          run_id,
          step_id,
          payload,
          occurred_at
        FROM outbox_events
        WHERE run_id = $1
          AND ($2::bigint IS NULL OR id > $2::bigint)
        ORDER BY id ASC
        LIMIT $3
      `,
      [runId, options.afterId ?? null, limit]
    );

    return result.rows.map(mapEvent);
  }

  async transitionRun(runId: string, toStatus: SagaRunStatus, payload: JsonRecord = {}) {
    return this.db.transaction(async (client) => {
      const current = await selectRunForUpdate(client, runId);
      assertRunTransition(current.status, toStatus);
      const updated = await updateRunStatus(client, runId, current.status, toStatus, payload);

      return mapRun(updated, []);
    });
  }

  async transitionStep(runId: string, stepId: string, toStatus: SagaStepStatus, options: TransitionStepOptions = {}) {
    return this.db.transaction(async (client) => {
      const current = await selectStepForUpdate(client, runId, stepId);
      assertStepTransition(current.status, toStatus);
      const updated = await updateStepStatus(client, runId, stepId, current.status, toStatus, options);

      return mapStep(updated);
    });
  }

  async patchStepInput(runId: string, stepId: string, patch: JsonRecord) {
    return this.db.transaction(async (client) => {
      const current = await selectStepForUpdate(client, runId, stepId);
      const nextInput = {
        ...current.input,
        ...patch
      };
      const result = await client.query<SagaStepRow>(
        `
          UPDATE saga_steps
          SET input = $3::jsonb
          WHERE run_id = $1 AND id = $2
          RETURNING *
        `,
        [runId, stepId, nextInput]
      );

      await appendEvent(client, "step.input_updated", runId, stepId, {
        patch,
        updatedKeys: Object.keys(patch)
      });

      return mapStep(result.rows[0]);
    });
  }

  async completeWithMockExecution(runId: string) {
    return this.db.transaction(async (client) => {
      const run = await selectRunForUpdate(client, runId);
      assertRunTransition(run.status, "RUNNING");
      await updateRunStatus(client, runId, run.status, "RUNNING", { mode: "phase3_mock_execution" });

      const stepResult = await client.query<SagaStepRow>(
        "SELECT * FROM saga_steps WHERE run_id = $1 ORDER BY step_order ASC FOR UPDATE",
        [runId]
      );

      for (const step of stepResult.rows) {
        assertStepTransition(step.status, "QUEUED");
        await updateStepStatus(client, runId, step.id, step.status, "QUEUED");
        assertStepTransition("QUEUED", "RUNNING");
        await updateStepStatus(client, runId, step.id, "QUEUED", "RUNNING");
        assertStepTransition("RUNNING", "COMPLETED");
        await updateStepStatus(client, runId, step.id, "RUNNING", "COMPLETED", {
          output: {
            mock: true,
            platform: step.platform,
            action: step.action
          }
        });
      }

      await updateRunStatus(client, runId, "RUNNING", "COMPLETED", { mode: "phase3_mock_execution" });

      const stored = await fetchRun(client, runId);
      if (!stored) {
        throw new Error(`Saga run not found after mock execution: ${runId}`);
      }

      return stored;
    });
  }

  async recordPlatformArtifact(input: RecordPlatformArtifactInput) {
    return this.db.transaction(async (client) => {
      const payload = input.payload ?? {};
      const result = await client.query<PlatformArtifactRow>(
        `
          INSERT INTO platform_artifacts (
            run_id,
            step_id,
            platform,
            artifact_type,
            external_id,
            url,
            idempotency_key,
            payload
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
          ON CONFLICT (run_id, platform, artifact_type, external_id)
          DO UPDATE SET
            url = EXCLUDED.url,
            idempotency_key = EXCLUDED.idempotency_key,
            payload = EXCLUDED.payload
          RETURNING *
        `,
        [
          input.runId,
          input.stepId ?? null,
          input.platform,
          input.artifactType,
          input.externalId,
          input.url ?? null,
          input.idempotencyKey ?? null,
          payload
        ]
      );

      await appendEvent(client, "artifact.recorded", input.runId, input.stepId ?? null, {
        platform: input.platform,
        artifactType: input.artifactType,
        externalId: input.externalId
      });

      return mapArtifact(result.rows[0]);
    });
  }
}

async function fetchRun(client: DatabaseClient, runId: string): Promise<SagaRunRecord | null> {
  const runResult = await client.query<SagaRunRow>("SELECT * FROM saga_runs WHERE id = $1", [runId]);
  const run = runResult.rows[0];
  if (!run) {
    return null;
  }

  const stepResult = await client.query<SagaStepRow>(
    "SELECT * FROM saga_steps WHERE run_id = $1 ORDER BY step_order ASC",
    [runId]
  );

  return mapRun(run, stepResult.rows.map(mapStep));
}

async function selectRunForUpdate(client: DatabaseClient, runId: string) {
  const result = await client.query<SagaRunRow>("SELECT * FROM saga_runs WHERE id = $1 FOR UPDATE", [runId]);
  const run = result.rows[0];
  if (!run) {
    throw new Error(`Saga run not found: ${runId}`);
  }

  return run;
}

async function selectStepForUpdate(client: DatabaseClient, runId: string, stepId: string) {
  const result = await client.query<SagaStepRow>(
    "SELECT * FROM saga_steps WHERE run_id = $1 AND id = $2 FOR UPDATE",
    [runId, stepId]
  );
  const step = result.rows[0];
  if (!step) {
    throw new Error(`Saga step not found: ${runId}/${stepId}`);
  }

  return step;
}

async function appendEvent(
  client: DatabaseClient,
  eventType: string,
  runId: string,
  stepId: string | null,
  payload: JsonRecord
) {
  await client.query(
    `
      INSERT INTO outbox_events (event_type, run_id, step_id, payload)
      VALUES ($1, $2, $3, $4::jsonb)
    `,
    [eventType, runId, stepId, payload]
  );

  await client.query(
    `
      INSERT INTO audit_logs (event_type, run_id, step_id, payload)
      VALUES ($1, $2, $3, $4::jsonb)
    `,
    [eventType, runId, stepId, payload]
  );
}

async function updateRunStatus(
  client: DatabaseClient,
  runId: string,
  fromStatus: SagaRunStatus,
  toStatus: SagaRunStatus,
  payload: JsonRecord
) {
  const result = await client.query<SagaRunRow>(
    `
      UPDATE saga_runs
      SET status = $2,
          last_error = $3::jsonb,
          completed_at = CASE WHEN $2 = 'COMPLETED' THEN now() ELSE completed_at END
      WHERE id = $1
      RETURNING *
    `,
    [runId, toStatus, payload.error ?? null]
  );

  await appendEvent(client, statusEventName("run", toStatus), runId, null, {
    ...payload,
    fromStatus,
    toStatus
  });

  return result.rows[0];
}

async function updateStepStatus(
  client: DatabaseClient,
  runId: string,
  stepId: string,
  fromStatus: SagaStepStatus,
  toStatus: SagaStepStatus,
  options: TransitionStepOptions = {}
) {
  const output = options.output ?? null;
  const error = options.error ?? null;
  const nextRetryAt = options.nextRetryAt ?? null;
  const result = await client.query<SagaStepRow>(
    `
      UPDATE saga_steps
      SET status = $3,
          attempts = attempts + CASE WHEN $3 = 'RUNNING' THEN 1 ELSE 0 END,
          output = $4::jsonb,
          error = $5::jsonb,
          next_retry_at = $6
      WHERE run_id = $1 AND id = $2
      RETURNING *
    `,
    [runId, stepId, toStatus, output, error, nextRetryAt]
  );

  if (toStatus === "COMPLETED" || toStatus === "FAILED") {
    await client.query(
      `
        UPDATE idempotency_keys
        SET status = $3,
            response = $4::jsonb
        WHERE run_id = $1 AND step_id = $2
      `,
      [runId, stepId, toStatus === "COMPLETED" ? "completed" : "failed", output ?? error ?? {}]
    );
  }

  await appendEvent(client, statusEventName("step", toStatus), runId, stepId, {
    fromStatus,
    toStatus,
    output,
    error,
    nextRetryAt: nextRetryAt ? nextRetryAt.toISOString() : null
  });

  return result.rows[0];
}

function mapRun(row: SagaRunRow, steps: SagaStepRecord[]): SagaRunRecord {
  return {
    id: row.id,
    userId: row.user_id,
    command: row.command,
    context: row.context,
    status: row.status,
    plan: row.plan,
    lastError: row.last_error,
    steps,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    completedAt: row.completed_at ? toIso(row.completed_at) : null
  };
}

function mapStep(row: SagaStepRow): SagaStepRecord {
  return {
    id: row.id,
    runId: row.run_id,
    platform: row.platform,
    action: row.action,
    status: row.status,
    attempts: row.attempts,
    dependsOn: row.depends_on,
    idempotencyKey: row.idempotency_key,
    input: row.input,
    output: row.output,
    error: row.error,
    retryPolicy: row.retry_policy,
    nextRetryAt: row.next_retry_at ? toIso(row.next_retry_at) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapArtifact(row: PlatformArtifactRow): PlatformArtifactRecord {
  return {
    id: row.id,
    runId: row.run_id,
    stepId: row.step_id,
    platform: row.platform,
    artifactType: row.artifact_type,
    externalId: row.external_id,
    url: row.url,
    idempotencyKey: row.idempotency_key,
    payload: row.payload,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function mapEvent(row: OutboxEventRow): SagaEventRecord {
  return {
    id: row.id,
    type: row.event_type,
    runId: row.run_id,
    stepId: row.step_id,
    timestamp: toIso(row.occurred_at),
    payload: row.payload
  };
}

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function hashJson(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
