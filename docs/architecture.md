# Architecture

## Objective

CORTEX AI coordinates multi-platform professional workflows with reliable execution, retries, and eventual consistency.

The design separates reasoning from execution:

- The planner decides what should happen.
- The orchestrator persists the workflow state.
- Workers execute platform actions.
- MCP servers isolate external platform details.
- The simulator shows the real execution state.

## High-Level Flow

```text
User command
  -> NestJS API
  -> Saga run created in Postgres
  -> Python LangGraph planner
  -> Validated execution graph stored
  -> BullMQ jobs enqueued
  -> Workers call MCP platform services
  -> Step results persisted
  -> UI receives live events
```

Phase 6 status:

- `POST /commands` currently stores the deterministic flagship fallback plan and enqueues `saga.control`.
- The worker processes `saga.control`, `github.read`, `linkedin.publish`, and `google.sheet`.
- The Phase 4 `mock-mcp-execution` API endpoint remains only as a direct smoke-test path.
- `GET /runs/:runId/events` streams Postgres outbox events to the simulator through Server-Sent Events.
- `apps/web` submits real commands, displays real Saga state, configures LinkedIn mock failures through the API, and exposes manual step retry controls.

## Main Components

### NestJS Orchestration API

Responsibilities:

- Accept user commands.
- Create Saga runs.
- Call the planner service.
- Validate execution plans.
- Store run and step state.
- Enqueue platform jobs.
- Expose status and event streams to the simulator.

The primary API path should not directly call GitHub, LinkedIn, or Google. During the Phase 4 to Phase 5 transition, the direct `mock-mcp-execution` endpoint remains available for comparison, but queued worker execution is the intended path.

### Python LangGraph Planner

Responsibilities:

- Convert natural-language commands into structured execution plans.
- Identify required platforms and dependencies.
- Produce JSON that matches shared schemas.
- Return a deterministic fallback plan for the flagship MVP workflow.

The planner must not perform side effects.

### BullMQ Worker Pool

Responsibilities:

- Execute Saga steps from queues.
- Apply retry policies.
- Persist attempt history.
- Respect idempotency keys.
- Emit progress events.
- Move terminal failures to a dead-letter state.

Workers should be safe to restart at any point.

### MCP Platform Servers

Each platform gets its own boundary:

- `mcp-github`: repository metadata, recent commits, links.
- `mcp-linkedin`: post drafting and publishing.
- `mcp-google`: Sheets milestone upsert and Drive/Docs extensions later.

MCP tools should expose narrow, stable operations rather than leaking raw platform SDK details into the orchestrator.

### Simulator Web App

Responsibilities:

- Submit the flagship workflow command.
- Display the execution graph.
- Show platform status cards.
- Show retry timelines and event logs.
- Toggle simulated failures such as LinkedIn rate limits or auth errors.
- Inspect run, step, and event payloads.

The simulator should use real API events, not fake UI-only state.

## Durable State

Postgres is the source of truth for:

- Saga runs.
- Saga steps.
- Platform artifacts.
- Idempotency keys.
- Audit logs.
- Outbox events.

Redis is only for job coordination and retry scheduling.

## First Runtime Topology

```text
apps/api       -> Postgres, Redis, apps/planner
apps/worker    -> Postgres, Redis/BullMQ, MCP servers
apps/planner   -> LLM provider or deterministic fallback
apps/web       -> apps/api
mcp/github     -> GitHub API or mock adapter
mcp/linkedin   -> LinkedIn API or mock adapter
mcp/google     -> Google Sheets API or mock adapter
```

## Failure Model

Failures are classified as:

- `retryable`: rate limits, timeouts, temporary service errors.
- `auth_required`: expired token, revoked permission, missing scope.
- `validation_failed`: invalid input or unsupported task.
- `terminal`: repeated failure after max attempts or unrecoverable platform response.

A failed LinkedIn step must not blindly roll back GitHub reads or duplicate Google Sheet rows. The run should become partially complete and continue retrying the failed step when appropriate.

## Phase 5 Queues

BullMQ queues:

```text
saga.control
github.read
linkedin.publish
google.sheet
```

Queue responsibilities:

- `saga.control`: start runs, enqueue ready steps, and execute deterministic system steps such as summary generation.
- `github.read`: execute GitHub read steps and cache artifacts in Postgres.
- `linkedin.publish`: draft/publish LinkedIn mock posts and map retry/auth failures.
- `google.sheet`: upsert milestone rows idempotently by workflow ID.

BullMQ job IDs are deterministic hashes derived from run IDs or step idempotency keys. The original idempotency keys remain stored in Postgres; Redis is not the system of record.
