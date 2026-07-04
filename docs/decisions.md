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
