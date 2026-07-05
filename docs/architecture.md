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

Phase 8 status:

- `POST /commands` currently stores the deterministic flagship fallback plan and enqueues `saga.control`.
- The worker processes `saga.control`, `github.read`, `linkedin.publish`, and `google.sheet`.
- The Phase 4 `mock-mcp-execution` API endpoint remains only as a direct smoke-test path.
- `GET /runs/:runId/events` streams Postgres outbox events to the simulator through Server-Sent Events.
- `apps/web` submits real commands, displays real Saga state, configures LinkedIn mock failures through the API, and exposes manual step retry controls.
- `mcp/github` can fetch real GitHub repository metadata and recent commits when `GITHUB_INTEGRATION_MODE=real` is configured.
- The current GitHub environment token is a local development path only. Production multi-user workflows require user-owned connected accounts.
- Phase 7.5 adds GitHub OAuth connection endpoints, encrypted token storage, and worker credential resolution by `userId`.
- `mcp/google` can upsert real Google Sheets milestone rows when `GOOGLE_INTEGRATION_MODE=real` is configured.
- Phase 8 adds Google OAuth connection endpoints, encrypted access/refresh token storage, worker token refresh, and idempotent row updates by `workflow_id`.
- Phase 9 adds LinkedIn OAuth connection endpoints, worker credential forwarding, side-effect-free draft generation, and approval-gated real publishing.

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

### User Connections

Production platform access must be scoped to the user who owns the workflow.

Responsibilities:

- Store platform connection metadata per user.
- Keep access tokens encrypted or in a managed secrets vault.
- Resolve credentials by `userId` and platform before worker execution.
- Pass scoped credentials to MCP calls for the current request.
- Surface missing, expired, or revoked credentials as recoverable `auth_required` states.

Phase 7.5 starts this foundation with GitHub. Phase 8 reuses it for Google Sheets. Phase 9 reuses it for LinkedIn.

Environment-level tokens are acceptable for local adapter smoke tests only. They are not the production authorization model for GitHub, Google, or LinkedIn.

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
