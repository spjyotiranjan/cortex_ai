# Decisions

This file records architecture decisions that should stay visible across future development sessions.

## 2026-07-02: Use Saga-Based Forward Recovery

Decision:

CORTEX AI will use the Saga Pattern with retryable forward execution. It will not attempt broad rollback for the flagship workflow.

Reason:

GitHub reads cannot be rolled back, Google Sheets rows should be made idempotent instead of deleted, and LinkedIn failures should be retried or routed to user action.

Consequences:

- Every side-effecting platform step needs an idempotency key.
- The UI must represent partial completion honestly.
- Worker retries and reconciliation are core product behavior, not implementation details.

## 2026-07-02: Keep LLM Planning Separate from Execution

Decision:

The LangGraph planner produces structured JSON execution plans. It does not call platform APIs directly.

Reason:

Reliability, security, auditing, retries, and idempotency must live in deterministic services.

Consequences:

- Planner output requires strict schema validation.
- Workers own all external side effects.
- The orchestrator can reject unsafe or invalid plans before execution.

## 2026-07-02: Use Postgres as Source of Truth

Decision:

Postgres stores Saga runs, steps, platform artifacts, idempotency keys, audit logs, and outbox events.

Reason:

Redis/BullMQ are excellent for job execution but should not be the durable record of a distributed workflow.

Consequences:

- Workers must persist every meaningful state transition.
- Queue recovery should be possible from database state.
- Debugging starts from Postgres records, not queue internals.

## 2026-07-02: Start with Mock Integrations

Decision:

The first working version will use mock MCP servers for GitHub, LinkedIn, and Google.

Reason:

The central product risk is resilient orchestration. Real OAuth and platform permissions should not block proving that.

Consequences:

- Mock failure modes must be realistic.
- Mock mode must still exercise the real Saga, queue, and idempotency code.
- Real integrations can replace adapters without changing orchestration semantics.

## 2026-07-02: Use NestJS and Next.js for Application Apps

Decision:

CORTEX AI will use NestJS for the orchestration API and Next.js for the simulator/dashboard.

Reason:

NestJS provides a structured TypeScript backend framework for API modules, dependency injection, validation, and future worker-adjacent service boundaries. Next.js provides a full-stack frontend framework for the simulator UI while leaving room for server-rendered pages, API-adjacent tooling, and deployment flexibility.

Consequences:

- `apps/api` should be scaffolded as a NestJS service.
- `apps/web` should be scaffolded as a Next.js app.
- The Saga, BullMQ, Postgres, planner, and MCP boundaries remain unchanged.

## 2026-07-02: Use npm Workspaces for the Monorepo

Decision:

CORTEX AI will use npm workspaces for the initial monorepo scaffold.

Reason:

The local development docs already use npm commands, npm is available in the development environment, and npm workspaces keep Phase 1 simple without requiring another package manager.

Consequences:

- Root scripts should coordinate workspace builds, type checks, tests, and local development.
- Node-based apps and packages should be listed in the root `workspaces` array.
- Python planner dependencies remain managed separately through `apps/planner/requirements.txt`.

## 2026-07-02: Use Fastify for Node Health Services

Decision:

The NestJS API will use the Fastify adapter, and the Phase 1 worker and MCP service skeletons will use Fastify for their health endpoints.

Reason:

Fastify keeps the Node service scaffolds lightweight and avoids reintroducing Express after the stack update moved away from Express.

Consequences:

- `apps/api` should use `@nestjs/platform-fastify`.
- Phase 1 worker and MCP services should expose only minimal Fastify health endpoints.
- Future API modules can still use NestJS patterns while keeping the HTTP adapter choice explicit.

## 2026-07-04: Use Raw SQL Migrations and `pg` for Initial Saga Persistence

Decision:

CORTEX AI will start Phase 3 persistence with ordered SQL migration files and the Node `pg` client in the NestJS API.

Reason:

The Saga schema is still small and central to the architecture. Raw SQL keeps table shape, constraints, indexes, and idempotency records explicit before adding any ORM abstraction.

Consequences:

- Migrations live under `infra/postgres/migrations`.
- `npm run db:migrate` applies pending migrations through `scripts/migrate.mjs`.
- Repository code owns Saga transitions and emits audit/outbox records with each meaningful state change.
- A future ORM can be introduced only if it clearly reduces repository complexity without hiding the reliability model.

## 2026-07-04: Use an API-Hosted Mock MCP Workflow Executor Before BullMQ

Decision:

CORTEX AI will expose `POST /runs/:runId/mock-mcp-execution` in the NestJS API as a temporary Mock MCP Workflow Executor. It calls the mock MCP services, persists platform artifacts, and updates Saga state without introducing BullMQ yet.

Reason:

Phase 4 needs to prove the mock end-to-end platform path before Phase 5 adds queues, retry scheduling, and worker recovery. Keeping this executor explicit and behavior-named avoids hiding the difference between mock HTTP execution and future queued worker execution.

Consequences:

- The Phase 3 `mock-execution` endpoint remains state-only.
- The Phase 4 endpoint calls MCP mock services and persists GitHub, summary, LinkedIn, and Google artifacts.
- BullMQ workers remain the intended long-term execution owner starting in Phase 5.
- The temporary executor should be removed or reduced once worker-based execution owns the same path.

## 2026-07-04: Move Saga Runtime Code into `@cortex/orchestrator`

Decision:

CORTEX AI will keep shared runtime orchestration code in `packages/orchestrator`. The API and worker both use this package for database access, Saga transitions, mock MCP execution helpers, and BullMQ queue helpers.

Reason:

Phase 5 requires the worker to own execution without importing API internals or duplicating the Saga repository. A runtime package keeps API and worker behavior aligned while preserving `packages/shared` as the schema/contract package.

Consequences:

- `packages/shared` remains focused on contracts and constants.
- `packages/orchestrator` owns Postgres repository code, queue names, queue enqueue helpers, and mock MCP worker execution logic.
- API source files for the old runtime modules are compatibility re-exports during the transition.
- Future worker-specific hardening should happen in `packages/orchestrator`, not by adding platform execution logic back into `apps/api`.

## 2026-07-04: Use BullMQ for Phase 5 Mock Workflow Execution

Decision:

Phase 5 uses BullMQ queues named `saga.control`, `github.read`, `linkedin.publish`, and `google.sheet`. `POST /commands` stores the plan and enqueues `saga.control`; the worker processes ready steps and calls the mock MCP services.

Reason:

The reliability model needs retry-safe, restart-safe worker execution before real platform integrations. BullMQ provides local Redis-backed delayed jobs while Postgres remains the durable source of truth.

Consequences:

- BullMQ job IDs are deterministic hashes derived from run IDs or step idempotency keys.
- Retryable LinkedIn failures persist `RETRY_SCHEDULED` and schedule delayed retry jobs.
- Max-attempt exhaustion moves the step to `FAILED` with dead-letter metadata in the persisted error payload.
- Google Sheets mock logging runs after LinkedIn reaches a stable status so the milestone row records meaningful LinkedIn state.

## 2026-07-05: Use Postgres Outbox Events for the Phase 6 Simulator Stream

Decision:

The Phase 6 simulator consumes `GET /runs/:runId/events`, a Server-Sent Events endpoint backed by the Postgres `outbox_events` table. The web app also polls `GET /runs/:runId` for the latest durable Saga state.

Reason:

The simulator must reflect real server-side state and transitions. Streaming from the outbox keeps the UI aligned with the same events used for auditability and future notification delivery, while polling the run protects the UI from missed browser events or reconnect gaps.

Consequences:

- UI event logs come from persisted outbox rows, not client-only progress state.
- The API reads event cursors without marking outbox rows as published.
- Future live-event hardening can replace polling with database notifications or a dedicated publisher without changing the simulator contract.
- Failure simulation goes through the API boundary via `/simulate/failure`, keeping MCP mock internals hidden from the web app.
