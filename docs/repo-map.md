# Repository Map

This document is the fast orientation layer for CORTEX AI. Keep it current when endpoints, ports, scripts, or top-level directories change.

Use this file before deep traversal. It does not replace the architecture docs; it points to the right place quickly.

## Current Phase Snapshot

- Phase 1 scaffold is implemented.
- Phase 2 shared contracts are implemented.
- Phase 3 Saga persistence is implemented.
- Phase 4 mock MCP behavior is implemented.
- Phase 5 BullMQ worker execution is implemented for the mock MCP workflow path.
- Phase 6 simulator UI and API event streams are implemented for the mock workflow path.
- Real platform integrations are later phases.

## Directory Tree

```text
.
+-- AGENTS.md
+-- README.md
+-- package.json
+-- package-lock.json
+-- tsconfig.base.json
+-- .env.example
+-- apps/
|   +-- api/
|   |   +-- package.json
|   |   +-- tsconfig.json
|   |   +-- src/
|   |   |   +-- database.ts
|   |   |   +-- fallback-plan.ts
|   |   |   +-- main.ts
|   |   |   +-- mock-mcp-workflow-executor.ts
|   |   |   +-- saga-repository.ts
|   |   |   +-- saga-state.ts
|   |   +-- test/
|   |       +-- mock-mcp-workflow-executor.db.test.ts
|   |       +-- saga-repository.db.test.ts
|   |       +-- saga-state.test.ts
|   +-- planner/
|   |   +-- contracts.py
|   |   +-- main.py
|   |   +-- requirements.txt
|   |   +-- tests/
|   |       +-- test_contracts.py
|   +-- web/
|   |   +-- app/
|   |   |   +-- api/health/route.ts
|   |   |   +-- globals.css
|   |   |   +-- layout.tsx
|   |   |   +-- page.tsx
|   |   +-- next.config.mjs
|   |   +-- package.json
|   |   +-- tsconfig.json
|   +-- worker/
|       +-- package.json
|       +-- tsconfig.json
|       +-- src/main.ts
+-- docs/
|   +-- api-contracts.md
|   +-- architecture.md
|   +-- decisions.md
|   +-- implementation-plan.md
|   +-- integration-notes.md
|   +-- local-development.md
|   +-- repo-map.md
|   +-- saga-and-idempotency.md
|   +-- testing-strategy.md
+-- infra/
|   +-- docker-compose.yml
|   +-- postgres/
|   |   +-- migrations/
|   |       +-- 001_saga_state.sql
|   +-- redis/
+-- mcp/
|   +-- github/
|   |   +-- package.json
|   |   +-- tsconfig.json
|   |   +-- src/main.ts
|   +-- google/
|   |   +-- package.json
|   |   +-- tsconfig.json
|   |   +-- src/main.ts
|   +-- linkedin/
|       +-- package.json
|       +-- tsconfig.json
|       +-- src/main.ts
+-- packages/
|   +-- orchestrator/
|   |   +-- package.json
|   |   +-- tsconfig.json
|   |   +-- src/
|   |   |   +-- database.ts
|   |   |   +-- execution-queues.ts
|   |   |   +-- fallback-plan.ts
|   |   |   +-- mock-mcp-workflow-executor.ts
|   |   |   +-- saga-repository.ts
|   |   |   +-- saga-state.ts
|   |   |   +-- index.ts
|   |   +-- test/
|   |       +-- execution-queues.test.ts
|   +-- shared/
|       +-- fixtures/
|       +-- package.json
|       +-- src/
|       |   +-- contracts.ts
|       |   +-- index.ts
|       +-- test/
|       |   +-- contracts.test.ts
|       |   +-- health.test.ts
|       +-- tsconfig.json
+-- scripts/
    +-- check-health.mjs
    +-- env-loader.mjs
    +-- migrate.mjs
    +-- run-api-db-tests.mjs
    +-- run-with-env.mjs
```

## Service Ports

```text
3000  apps/web
4000  apps/api
4100  apps/worker
5000  apps/planner
5101  mcp/github
5102  mcp/linkedin
5103  mcp/google
5432  postgres
6379  redis
```

## Implemented Endpoints

### `apps/api` on port `4000`

```http
GET /health
POST /commands
GET /runs/:runId
GET /runs/:runId/events
POST /runs/:runId/mock-execution
POST /runs/:runId/mock-mcp-execution
POST /runs/:runId/queue
POST /runs/:runId/steps/:stepId/retry
GET /simulate/failure
POST /simulate/failure
```

Notes:

- `POST /commands` validates `UserCommand`, creates a Saga run, stores the deterministic flagship fallback plan, and enqueues `saga.control` for worker execution.
- `GET /runs/:runId` returns durable Postgres-backed run state and step state.
- `POST /runs/:runId/mock-execution` is a Phase 3 state-only smoke endpoint. It does not call Redis, BullMQ, MCP services, or real platform APIs.
- `POST /runs/:runId/mock-mcp-execution` is the Phase 4 mock end-to-end endpoint. It calls the GitHub, LinkedIn, and Google MCP mock services directly from the API and remains as a temporary smoke path. The Phase 5 worker queue path is the primary execution path.
- `POST /runs/:runId/queue` enqueues an existing persisted run into `saga.control`.
- `POST /runs/:runId/steps/:stepId/retry` manually queues a retryable or waiting step.
- `GET /runs/:runId/events` streams Postgres outbox events as Server-Sent Events.
- `GET /simulate/failure` reads the current LinkedIn mock failure setting through the API boundary.
- `POST /simulate/failure` updates the LinkedIn mock failure setting through the API boundary.

### `apps/web` on port `3000`

```http
GET /
GET /api/health
```

The Phase 6 simulator submits commands to `apps/api`, opens `GET /runs/:runId/events`, polls `GET /runs/:runId`, configures LinkedIn mock failures through `POST /simulate/failure`, and can manually retry eligible steps.

### `apps/worker` on port `4100`

```http
GET /health
GET /queues
```

The worker runs BullMQ processors for `saga.control`, `github.read`, `linkedin.publish`, and `google.sheet`.

### `apps/planner` on port `5000`

```http
GET /health
```

The planner currently exposes health and shared Pydantic contracts. A planning endpoint is not implemented yet.

### MCP Services

```http
GET http://localhost:5101/health  mcp/github
GET http://localhost:5102/health  mcp/linkedin
GET http://localhost:5103/health  mcp/google
```

Implemented mock operations:

```http
POST http://localhost:5101/tools/get-recent-commits
GET  http://localhost:5101/mock/cache

POST http://localhost:5102/tools/draft-post
POST http://localhost:5102/tools/publish-post
GET  http://localhost:5102/mock/failures
POST http://localhost:5102/mock/failures
POST http://localhost:5102/mock/reset

POST http://localhost:5103/tools/upsert-milestone
GET  http://localhost:5103/mock/rows
POST http://localhost:5103/mock/reset
```

MCP services are mock-only. They do not call real GitHub, LinkedIn, Google, OAuth, or platform SDKs.

## Planned API Contract Endpoints

The planned Phase 6 endpoints are now implemented for the mock workflow path. Future planned API work begins with real platform integration and approval-gated LinkedIn publishing.

## Database Tables

Created by `infra/postgres/migrations/001_saga_state.sql`:

```text
schema_migrations
saga_runs
saga_steps
idempotency_keys
platform_artifacts
outbox_events
audit_logs
```

Meaning:

- `saga_runs`: one workflow run per user command.
- `saga_steps`: planned steps for a run.
- `idempotency_keys`: stable side-effect keys and request hashes.
- `platform_artifacts`: durable platform outputs such as commit data, post IDs, or sheet rows.
- `outbox_events`: events to publish later to UI or workers.
- `audit_logs`: durable transition history for debugging and traceability.

## Root Scripts

```bash
npm run dev
npm run build
npm run typecheck
npm run lint
npm run test
npm run test:db
npm run test:planner
npm run db:migrate
npm run health
```

Infra startup:

```bash
docker compose -f infra/docker-compose.yml up -d postgres redis
npm run db:migrate
```

## Important Files By Task

Saga persistence:

- `apps/api/src/saga-repository.ts`
- `apps/api/src/saga-state.ts`
- `apps/api/src/database.ts`
- `apps/api/test/saga-repository.db.test.ts`
- `infra/postgres/migrations/001_saga_state.sql`

Mock MCP workflow execution:

- `packages/orchestrator/src/mock-mcp-workflow-executor.ts`
- `packages/orchestrator/src/execution-queues.ts`
- `packages/orchestrator/test/execution-queues.test.ts`
- `apps/api/test/mock-mcp-workflow-executor.db.test.ts`
- `mcp/github/src/main.ts`
- `mcp/linkedin/src/main.ts`
- `mcp/google/src/main.ts`

Simulator UI and event stream:

- `apps/web/app/page.tsx`
- `apps/web/app/globals.css`
- `apps/api/src/main.ts`
- `packages/orchestrator/src/saga-repository.ts`

The API files under `apps/api/src/database.ts`, `apps/api/src/saga-repository.ts`, `apps/api/src/saga-state.ts`, `apps/api/src/fallback-plan.ts`, and `apps/api/src/mock-mcp-workflow-executor.ts` are compatibility re-exports from `@cortex/orchestrator`.

Contracts:

- `packages/shared/src/contracts.ts`
- `apps/planner/contracts.py`
- `packages/shared/fixtures/`

Runtime scripts:

- `scripts/env-loader.mjs`
- `scripts/run-with-env.mjs`
- `scripts/check-health.mjs`
- `scripts/migrate.mjs`
- `scripts/run-api-db-tests.mjs`

Local infra:

- `infra/docker-compose.yml`
- `.env.example`

## Traversal Guidance For AI Agents

Start with this file, then read only the relevant deeper docs:

- Implementation phase: `docs/implementation-plan.md`
- Architecture boundaries: `docs/architecture.md`
- API shape: `docs/api-contracts.md`
- Saga reliability: `docs/saga-and-idempotency.md`
- Local commands: `docs/local-development.md`
- Integration behavior: `docs/integration-notes.md`
- Test expectations: `docs/testing-strategy.md`
- Architecture decisions: `docs/decisions.md`

Do not infer implemented endpoints from planned contract docs alone. Confirm against the endpoint list above or the service source files.
