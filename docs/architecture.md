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

The API should not directly call GitHub, LinkedIn, or Google.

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
apps/worker    -> Postgres, Redis, MCP servers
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
