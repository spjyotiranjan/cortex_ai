import { randomUUID } from "node:crypto";
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import type { QueryResultRow } from "pg";
import type { UserCommand } from "@cortex/shared";
import { createDatabase, type Database } from "../src/database";
import { loadFlagshipFallbackPlan } from "../src/fallback-plan";
import { SagaRepository } from "../src/saga-repository";

interface SchemaCheckRow extends QueryResultRow {
  saga_runs: string | null;
  saga_steps: string | null;
  idempotency_keys: string | null;
  platform_artifacts: string | null;
  outbox_events: string | null;
  audit_logs: string | null;
}

interface CountRow extends QueryResultRow {
  count: number | string;
}

interface EventCountRow extends QueryResultRow {
  event_type: string;
  count: number | string;
}

interface IdempotencyRow extends QueryResultRow {
  key: string;
  status: string;
  request_hash: string | null;
  response: Record<string, unknown> | null;
}

const describeDb = process.env.CORTEX_DB_TESTS === "1" ? describe : describe.skip;

const command: UserCommand = {
  userId: "user_phase3_test",
  command:
    "I just finished the core authentication module for CORTEX AI on GitHub. Summarize my progress, post a professional update to LinkedIn, and log the milestone in my tracking sheet.",
  context: {
    repoOwner: "example",
    repoName: "cortex-ai",
    branch: "main",
    spreadsheetId: "sheet_phase3_test"
  }
};

describeDb("SagaRepository Postgres integration", () => {
  let database: Database;
  let repository: SagaRepository;
  const runIds: string[] = [];

  beforeAll(async () => {
    database = createDatabase();
    repository = new SagaRepository(database);
    await requirePhase3Schema(database);
  });

  afterAll(async () => {
    if (!database) {
      return;
    }

    for (const runId of runIds) {
      await database.query("DELETE FROM saga_runs WHERE id = $1", [runId]);
    }

    await database.close();
  });

  it("creates, stores, and completes a Phase 3 Saga run with durable idempotency and events", async () => {
    const runId = phase3RunId();
    runIds.push(runId);

    const created = await repository.createRun(command, { id: runId });
    expect(created.status).toBe("PLANNING");

    const ready = await repository.storePlan(runId, loadFlagshipFallbackPlan());
    expect(ready.status).toBe("READY");
    expect(ready.steps).toHaveLength(4);
    expect(ready.steps.every((step) => step.status === "PENDING")).toBe(true);
    expect(ready.steps.every((step) => step.idempotencyKey.includes(runId))).toBe(true);

    const reservedKeys = await database.query<IdempotencyRow>(
      `
        SELECT key, status, request_hash, response
        FROM idempotency_keys
        WHERE run_id = $1
        ORDER BY key
      `,
      [runId]
    );

    expect(reservedKeys.rows).toHaveLength(4);
    expect(reservedKeys.rows.every((row) => row.status === "reserved")).toBe(true);
    expect(reservedKeys.rows.every((row) => row.request_hash?.length === 64)).toBe(true);
    expect(reservedKeys.rows.every((row) => row.response === null)).toBe(true);

    const completed = await repository.completeWithMockExecution(runId);
    expect(completed.status).toBe("COMPLETED");
    expect(completed.completedAt).not.toBeNull();
    expect(completed.steps.every((step) => step.status === "COMPLETED")).toBe(true);
    expect(completed.steps.every((step) => step.attempts === 1)).toBe(true);
    expect(completed.steps.every((step) => step.output?.mock === true)).toBe(true);

    const completedKeys = await database.query<IdempotencyRow>(
      `
        SELECT key, status, request_hash, response
        FROM idempotency_keys
        WHERE run_id = $1
        ORDER BY key
      `,
      [runId]
    );

    expect(completedKeys.rows).toHaveLength(4);
    expect(completedKeys.rows.every((row) => row.status === "completed")).toBe(true);
    expect(completedKeys.rows.every((row) => row.response?.mock === true)).toBe(true);

    const eventCounts = await database.query<EventCountRow>(
      `
        SELECT event_type, count(*)::int AS count
        FROM outbox_events
        WHERE run_id = $1
        GROUP BY event_type
      `,
      [runId]
    );

    expect(toEventCountMap(eventCounts.rows)).toEqual({
      "run.created": 1,
      "run.plan_stored": 1,
      "run.running": 1,
      "step.queued": 4,
      "step.running": 4,
      "step.completed": 4,
      "run.completed": 1
    });

    const events = await repository.listRunEvents(runId);
    expect(events[0]).toMatchObject({
      type: "run.created",
      runId,
      stepId: null
    });
    expect(events.map((event) => Number(event.id))).toEqual(
      events.map((event) => Number(event.id)).sort((left, right) => left - right)
    );

    const eventsAfterFirst = await repository.listRunEvents(runId, {
      afterId: events[0].id,
      limit: 2
    });
    expect(eventsAfterFirst).toHaveLength(2);
    expect(eventsAfterFirst[0].id).toBe(events[1].id);

    const auditCount = await database.query<CountRow>("SELECT count(*)::int AS count FROM audit_logs WHERE run_id = $1", [
      runId
    ]);
    const outboxCount = await database.query<CountRow>(
      "SELECT count(*)::int AS count FROM outbox_events WHERE run_id = $1",
      [runId]
    );

    expect(Number(auditCount.rows[0].count)).toBe(Number(outboxCount.rows[0].count));
  });

  it("upserts platform artifacts by run, platform, type, and external id", async () => {
    const runId = phase3RunId();
    runIds.push(runId);

    await repository.createRun(command, { id: runId });
    const ready = await repository.storePlan(runId, loadFlagshipFallbackPlan());
    const githubStep = ready.steps.find((step) => step.id === "fetch_github_context");

    expect(githubStep).toBeDefined();

    const first = await repository.recordPlatformArtifact({
      runId,
      stepId: githubStep?.id,
      platform: "github",
      artifactType: "recent_commits",
      externalId: "github:example/cortex-ai:main",
      url: "https://github.com/example/cortex-ai",
      idempotencyKey: githubStep?.idempotencyKey,
      payload: {
        revision: "first"
      }
    });

    const second = await repository.recordPlatformArtifact({
      runId,
      stepId: githubStep?.id,
      platform: "github",
      artifactType: "recent_commits",
      externalId: "github:example/cortex-ai:main",
      url: "https://github.com/example/cortex-ai",
      idempotencyKey: githubStep?.idempotencyKey,
      payload: {
        revision: "second"
      }
    });

    expect(second.id).toBe(first.id);
    expect(second.payload.revision).toBe("second");

    const artifactCount = await database.query<CountRow>(
      `
        SELECT count(*)::int AS count
        FROM platform_artifacts
        WHERE run_id = $1
          AND platform = 'github'
          AND artifact_type = 'recent_commits'
          AND external_id = 'github:example/cortex-ai:main'
      `,
      [runId]
    );

    expect(Number(artifactCount.rows[0].count)).toBe(1);
  });
});

async function requirePhase3Schema(database: Database) {
  const result = await database.query<SchemaCheckRow>(`
    SELECT
      to_regclass('saga_runs') AS saga_runs,
      to_regclass('saga_steps') AS saga_steps,
      to_regclass('idempotency_keys') AS idempotency_keys,
      to_regclass('platform_artifacts') AS platform_artifacts,
      to_regclass('outbox_events') AS outbox_events,
      to_regclass('audit_logs') AS audit_logs
  `);

  const missingTables = Object.entries(result.rows[0])
    .filter(([, tableName]) => tableName === null)
    .map(([tableName]) => tableName);

  if (missingTables.length > 0) {
    throw new Error(`Phase 3 database schema is missing: ${missingTables.join(", ")}. Run npm run db:migrate first.`);
  }
}

function phase3RunId() {
  return `run_phase3_${randomUUID()}`;
}

function toEventCountMap(rows: EventCountRow[]) {
  return Object.fromEntries(rows.map((row) => [row.event_type, Number(row.count)]));
}
