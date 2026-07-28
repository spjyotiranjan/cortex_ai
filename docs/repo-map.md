# Repository Map

This document is the fast orientation layer for CORTEX AI. Keep it current when endpoints, ports, scripts, or top-level directories change.

Use this file before deep traversal. It does not replace the architecture docs; it points to the right place quickly.

## Current Phase Snapshot

- Phase 1 scaffold is implemented.
- Phase 2 shared contracts are implemented.
- Phase 3 Saga persistence is implemented.
- Phase 4 mock MCP behavior is implemented.
- Phase 5 BullMQ worker execution is implemented for the mock MCP workflow path.
- Phase 6 simulator UI and API event streams are implemented; Phase 11 removed user-facing mock failure controls from the product path.
- Phase 7 real GitHub read integration is implemented behind the GitHub MCP boundary.
- Phase 7.5 GitHub user-owned connection/OAuth foundation is implemented.
- Phase 8 real Google Sheets integration is implemented behind the Google MCP boundary.
- Phase 9 LinkedIn OAuth, real adapter mode, and approval-gated publishing are implemented.
- Phase 10 Auth.js sessions and durable product user identity are implemented.
- Phase 11 real runtime cutover and mock retirement is implemented for product runtime defaults.
- Phase 12 API/web chat surfaces, chat persistence, generated-plan persistence, and shared contracts are implemented.
- Phase 12.6 planner source is implemented: `apps/planner` is a small LangGraph/LangChain/FastAPI service compatible with existing API contracts. It supports answer-only chat, full flagship plans, related current-platform plan subsets, and clarification state.
- Phase 12.7 production-parity cleanup is implemented for the current chat path: the API builds planner resource context from connected-account metadata, actively synced GitHub repositories, prior runs, and artifacts; `/me/resources` exposes that context; and the web workspace uses chat plus resource selections instead of raw repo/sheet command inputs.
- Phase 13 full-plan review and approval is implemented: chat-generated plans are previewed, approved, rejected, or cancelled through persisted API state; approved plans enqueue execution; and workers refuse unapproved chat-generated runs.
- Phase 14 chat-first UI and control dashboards are implemented with server-backed dashboard read models and a modern chat/workspace layout.
- Phase 15 user knowledge graph plus pgvector memory is implemented: Postgres stores source records, memories, embeddings, graph entities/relations, platform metric snapshots, and audit events; chat and completed runs feed the knowledge layer; the planner receives vector memory plus deterministic graph context; and the dashboard exposes a physics-based knowledge graph canvas with memory controls.
- Phase 16 general current-platform execution and Q&A is implemented: supported current-platform actions are validated centrally, plan approval includes connection/scope preflight, read-only GitHub snapshots feed durable knowledge, and `mcp/github` can optionally bridge to GitHub's ready-made upstream MCP server.
- Later roadmap: Phase 17 hardening/deployment.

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
|   |   |   +-- github-oauth.ts
|   |   |   +-- main.ts
|   |   |   +-- mock-mcp-workflow-executor.ts
|   |   |   +-- saga-repository.ts
|   |   |   +-- saga-state.ts
|   |   +-- test/
|   |       +-- mock-mcp-workflow-executor.db.test.ts
|   |       +-- saga-repository.db.test.ts
|   |       +-- saga-state.test.ts
|   +-- planner/
|   |   +-- .env.local
|   |   +-- main.py
|   |   +-- models.py
|   |   +-- graph.py
|   |   +-- llm.py
|   |   +-- tools.py
|   |   +-- requirements.txt
|   |   +-- tests/
|   |       +-- test_planner.py
|   +-- web/
|   |   +-- app/
|   |   |   +-- api/health/route.ts
|   |   |   +-- globals.css
|   |   |   +-- layout.tsx
|   |   |   +-- page.tsx              (thin entry: WorkspaceProvider + HomeContent)
|   |   |   +-- providers.tsx
|   |   +-- components/
|   |   |   +-- WorkspaceProvider.tsx  (context, all state, all actions)
|   |   |   +-- AuthPanel.tsx          (sign-in / sign-up UI)
|   |   |   +-- TopBar.tsx             (global header with status)
|   |   |   +-- dashboard/
|   |   |   |   +-- DashboardColumn.tsx     (shell + view switcher + metrics)
|   |   |   |   +-- SourcesPanel.tsx        (connected platform cards)
|   |   |   |   +-- RunsPanel.tsx           (run list + draggable canvas)
|   |   |   |   +-- ApprovalsPanel.tsx      (plan approval queue)
|   |   |   |   +-- KnowledgePanel.tsx      (knowledge graph canvas + memory controls)
|   |   |   |   +-- KnowledgeGraphCanvas.tsx (react-force-graph-2d renderer)
|   |   |   |   +-- ArtifactsPanel.tsx      (platform artifact history)
|   |   |   |   +-- ConversationsPanel.tsx  (saved conversation list)
|   |   |   |   +-- OperationsPanel.tsx     (event log, retry timeline, payload inspector)
|   |   |   +-- chat/
|   |   |       +-- ChatColumn.tsx       (shell wrapper)
|   |   |       +-- ChatPanel.tsx        (input + message list)
|   |   |       +-- ResourcePanel.tsx    (resource selectors + sync)
|   |   |       +-- PlanReviewPanel.tsx  (plan steps, side effects, approve/reject)
|   |   +-- lib/
|   |   |   +-- types.ts    (all shared UI types, view constants)
|   |   |   +-- utils.ts    (API helpers, formatters, status utils)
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
|   +-- langgraph-planner.md
|   +-- local-development.md
|   +-- repo-map.md
|   +-- saga-and-idempotency.md
|   +-- testing-strategy.md
+-- infra/
|   +-- docker-compose.yml
|   +-- postgres/
|   |   +-- migrations/
|   |       +-- 001_saga_state.sql
|   |       +-- 002_user_connections.sql
|   |       +-- 003_auth_identity.sql
|   |       +-- 004_chat_planner.sql
|   |       +-- 005_plan_review.sql
|   |       +-- 006_knowledge_memory.sql
|   |       +-- 007_knowledge_graph_canvas.sql
|   +-- redis/
+-- mcp/
|   +-- github/
|   |   +-- package.json
|   |   +-- tsconfig.json
|   |   +-- src/
|   |   |   +-- github-client.ts
|   |   |   +-- mcp-client.ts
|   |   |   +-- main.ts
|   |   +-- test/
|   |       +-- github-client.test.ts
|   +-- google/
|   |   +-- package.json
|   |   +-- tsconfig.json
|   |   +-- src/
|   |   |   +-- google-client.ts
|   |   |   +-- main.ts
|   |   +-- test/
|   |       +-- google-client.test.ts
|   +-- linkedin/
|       +-- package.json
|       +-- tsconfig.json
|       +-- src/
|       |   +-- linkedin-client.ts
|       |   +-- main.ts
|       +-- test/
|           +-- linkedin-client.test.ts
+-- packages/
|   +-- orchestrator/
|   |   +-- package.json
|   |   +-- tsconfig.json
|   |   +-- src/
|   |   |   +-- auth-repository.ts
|   |   |   +-- chat-repository.ts
|   |   |   +-- connection-repository.ts
|   |   |   +-- database.ts
|   |   |   +-- execution-queues.ts
|   |   |   +-- embedding-provider.ts
|   |   |   +-- fallback-plan.ts
|   |   |   +-- google-oauth-client.ts
|   |   |   +-- linkedin-oauth-client.ts
|   |   |   +-- knowledge-repository.ts
|   |   |   +-- mcp-workflow-executor.ts
|   |   |   +-- mock-mcp-workflow-executor.ts
|   |   |   +-- plan-preflight.ts
|   |   |   +-- resource-context.ts
|   |   |   +-- saga-repository.ts
|   |   |   +-- saga-state.ts
|   |   |   +-- index.ts
|   |   +-- test/
|   |       +-- connection-repository.test.ts
|   |       +-- execution-queues.test.ts
|   |       +-- knowledge-repository.test.ts
|   |       +-- plan-approval.test.ts
|   +-- shared/
|       +-- fixtures/
|       +-- package.json
|       +-- src/
|       |   +-- current-platform.ts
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
    +-- python-run.mjs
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
GET /me
GET /me/connections
GET /me/dashboard
GET /me/runs
GET /me/artifacts
GET /me/memories
PATCH /me/memories/:memoryId
DELETE /me/memories/:memoryId
POST /me/memories/:memoryId/reindex
POST /me/memories/merge
GET /me/resources
GET /me/resources/:platform
GET /knowledge/search
POST /knowledge/refresh
GET /knowledge/graph
GET /knowledge/entities
GET /knowledge/entities/:entityId
PATCH /knowledge/entities/:entityId
DELETE /knowledge/entities/:entityId
POST /knowledge/entities/:entityId/reindex
GET /chat/conversations
GET /chat/conversations/:conversationId
POST /chat/messages
GET /plans/:planId
POST /plans/:planId/approve
POST /plans/:planId/reject
POST /plans/:planId/cancel
POST /commands
GET /runs/:runId
GET /runs/:runId/events
POST /runs/:runId/queue
POST /runs/:runId/steps/:stepId/retry
POST /runs/:runId/steps/:stepId/approve
GET /connections
POST /connections/github/oauth/start
GET /connections/github/oauth/callback
POST /connections/google/oauth/start
GET /connections/google/oauth/callback
POST /connections/linkedin/oauth/start
GET /connections/linkedin/oauth/callback
GET /connections/:connectionId/health
DELETE /connections/:connectionId
```

Legacy mock-only endpoints, disabled unless `ENABLE_LEGACY_MOCK_ENDPOINTS=true`:

```http
POST /runs/:runId/mock-execution
POST /runs/:runId/mock-mcp-execution
GET /simulate/failure
POST /simulate/failure
```

Notes:

- `GET /me/resources` returns user-scoped planner resource context for connected GitHub repositories, Google Sheets, and LinkedIn publish identities when available from durable connection metadata, active GitHub repository sync, prior Saga contexts, or platform artifacts. `?refresh=true` forces a GitHub repository refresh through `mcp/github`.
- `GET /me/resources/:platform` returns the platform slice for `github`, `google`, or `linkedin`; `GET /me/resources/github?refresh=true` forces GitHub repository sync.
- `GET /me/dashboard` returns the Phase 14/15 workspace aggregate for the authenticated user: connection status, planner resources, recent Saga runs, platform artifacts, generated plans awaiting approval, conversations, recent memories, graph entities, and summary counts. `?refresh=true` forces GitHub repository refresh before building the aggregate.
- `GET /me/runs` and `GET /me/artifacts` return user-scoped dashboard lists backed by Postgres Saga state and artifacts.
- `GET /me/memories`, `PATCH /me/memories/:memoryId`, `DELETE /me/memories/:memoryId`, `POST /me/memories/:memoryId/reindex`, and `POST /me/memories/merge` expose user-owned memory controls.
- `GET /knowledge/search`, `POST /knowledge/refresh`, `GET /knowledge/graph`, `GET /knowledge/entities`, `GET /knowledge/entities/:entityId`, `PATCH /knowledge/entities/:entityId`, `DELETE /knowledge/entities/:entityId`, and `POST /knowledge/entities/:entityId/reindex` expose user-owned knowledge retrieval and graph controls.
- `GET /chat/conversations` and `GET /chat/conversations/:conversationId` return user-owned conversation history for the chat timeline.
- `POST /chat/messages` requires an authenticated session header from the web proxy, refreshes stale GitHub repository context, persists and indexes the conversation message, builds planner context from `/me/resources`, refreshes the user knowledge graph, retrieves vector memory plus compact deterministic graph facts, calls `apps/planner`, stores planner audit data, and returns sourced answers or generated plans. Execution-plan intents create a Saga run with `context.planReview.required=true` and do not enqueue worker jobs.
- `GET /plans/:planId` returns a user-owned generated plan, its linked Saga run, required connections, side-effecting steps, and estimated outputs for review.
- `POST /plans/:planId/approve` persists approval for the exact generated plan version, marks the linked run as approved, patches LinkedIn publish step approval metadata when present, and enqueues `saga.control`.
- `POST /plans/:planId/reject` and `POST /plans/:planId/cancel` persist the user decision and cancel the linked non-executing Saga run.
- `POST /commands` validates `UserCommand`, creates a Saga run, stores the deterministic flagship fallback plan, and enqueues `saga.control` for worker execution. This is retained as a legacy/direct smoke path and is no longer the primary web product path.
- `GET /runs/:runId` returns durable Postgres-backed run state and step state.
- `POST /runs/:runId/mock-execution` and `POST /runs/:runId/mock-mcp-execution` are legacy smoke endpoints and are disabled by default in Phase 11 product runtime.
- `POST /runs/:runId/queue` enqueues an existing persisted run into `saga.control`.
- `POST /runs/:runId/steps/:stepId/retry` manually queues a retryable or waiting step.
- `POST /runs/:runId/steps/:stepId/approve` persists explicit approval for `publish_linkedin_post` and queues the retry.
- `GET /runs/:runId/events` streams Postgres outbox events as Server-Sent Events.
- `GET /simulate/failure` and `POST /simulate/failure` are legacy failure simulation endpoints and are disabled by default in Phase 11 product runtime.
- `GET /connections` lists a user's platform connections.
- `POST /connections/github/oauth/start` starts the legacy direct API GitHub OAuth flow.
- `GET /connections/github/oauth/callback` completes the legacy direct API GitHub OAuth flow and stores an encrypted user token.
- `POST /connections/google/oauth/start` starts the legacy direct API Google OAuth flow.
- `GET /connections/google/oauth/callback` completes the legacy direct API Google OAuth flow and stores encrypted user tokens.
- `POST /connections/linkedin/oauth/start` starts the legacy direct API LinkedIn OAuth flow.
- `GET /connections/linkedin/oauth/callback` completes the legacy direct API LinkedIn OAuth flow and stores encrypted user tokens.
- `GET /connections/:connectionId/health` checks a stored GitHub, Google, or LinkedIn connection.
- `DELETE /connections/:connectionId` revokes a user connection.

### `apps/web` on port `3000`

```http
GET /
GET /api/health
GET/POST /api/auth/[...nextauth]
POST /api/auth/connect/:provider
GET/POST/DELETE /api/cortex/*
```

The Phase 14/15 web app uses Auth.js sessions, signs in through Google/GitHub/LinkedIn/email-password, connects providers through a signed `/api/auth/connect/:provider` intent before Auth.js OAuth, and proxies authenticated product API calls through `/api/cortex/*`. Product OAuth provider env vars are loaded by `apps/web`; the direct API OAuth endpoints above are transitional smoke-test surfaces. The workspace is chat-first and also renders server-backed dashboards from `GET /me/dashboard` for connected platform insights, approval queue, recent runs, artifact history, conversation history, memories, and graph entities. It sends chat messages to `POST /chat/messages`, force-refreshes GitHub resources when the authenticated workspace loads or GitHub connects, lets the user choose known GitHub/Google resources when available, accepts a Google spreadsheet file name and worksheet tab for new write targets, reviews generated plans through `GET /plans/:planId`, approves/rejects/cancels plans through the Phase 13 plan endpoints, opens `GET /runs/:runId/events`, polls `GET /runs/:runId`, manually retries eligible steps, approves a blocked LinkedIn publish step when needed, and exposes a `react-force-graph-2d` Knowledge canvas backed by `GET /knowledge/graph` with node/edge details and memory edit/disable/delete/merge/re-index controls. The raw repo owner/name and Google Sheet ID command panel has been removed from the primary product UI.

### `apps/worker` on port `4100`

```http
GET /health
GET /queues
```

The worker runs BullMQ processors for `saga.control`, `github.read`, `linkedin.publish`, and `google.sheet`.

### `apps/planner` on port `5000`

```http
GET /health
GET /tools/catalog
POST /chat/route
POST /plan
POST /answer
```

These are required compatibility endpoints for the Phase 12.6 planner rebuild. The service uses FastAPI, LangGraph, and LangChain `ChatOpenAI`; it returns `PlannerChatResponse` JSON compatible with `packages/shared/src/contracts.ts`, supports answer-only questions such as arithmetic, produces canonical worker-compatible execution plans and supported ordered subsets for current-platform workflows, and fails closed on provider/configuration/validation errors. Product runtime does not include deterministic fallback behavior. Required platform resources are resolved from API-provided connected-account resource context, defaults, prior runs, or user selection; users should not normally type raw repo owners, repo names, LinkedIn author URNs, or Google spreadsheet IDs.

### MCP Services

```http
GET http://localhost:5101/health  mcp/github
GET http://localhost:5102/health  mcp/linkedin
GET http://localhost:5103/health  mcp/google
```

Implemented operations:

```http
POST http://localhost:5101/tools/get-recent-commits
GET  http://localhost:5101/tools/list-repositories

POST http://localhost:5102/tools/draft-post
POST http://localhost:5102/tools/publish-post

POST http://localhost:5103/tools/upsert-milestone
```

Legacy mock inspection/reset endpoints, disabled unless `ENABLE_MCP_MOCK_ENDPOINTS=true`:

```http
GET  http://localhost:5101/mock/cache
GET  http://localhost:5102/mock/failures
POST http://localhost:5102/mock/failures
POST http://localhost:5102/mock/reset
GET  http://localhost:5103/mock/rows
POST http://localhost:5103/mock/reset
```

The GitHub, Google, and LinkedIn MCP services default to real adapter mode after Phase 11. Set `GITHUB_INTEGRATION_MODE=mock`, `GOOGLE_INTEGRATION_MODE=mock`, or `LINKEDIN_INTEGRATION_MODE=mock` only for isolated tests or local contract checks. Worker product execution requires user-owned connected accounts by default; process-level tokens are local adapter smoke-test paths only.

Phase 16 keeps the CORTEX MCP compatibility endpoints stable while allowing `mcp/github` to call GitHub's ready-made upstream MCP server for recent-commit reads when `GITHUB_MCP_PROVIDER=official` is configured. Google Sheets and LinkedIn stay on the current narrow production adapters until a production-grade platform-owned MCP replacement exists for the required operations.

## Planned Product Direction

The Phase 12 API/web chat surface, Phase 12.6 planner service, Phase 12.7 resource-context cleanup, and Phase 13 full-plan approval gate are implemented. Future API work begins with the broader chat-first UI and memory/knowledge graph phases.

Production-parity rule for Phase 12.7+:

- Local development and production use the same runtime implementation path.
- Differences belong in env/config/secrets, sandbox accounts, service URLs, model names, and infrastructure endpoints.
- Local-only product implementations, simulator-only substitutes, runtime mocks, and fake adapters must be replaced, moved into tests, removed, or documented as future work before later phases depend on them.

Upcoming product endpoints are tracked in `docs/api-contracts.md` under planned product API direction.

## Database Tables

Created by `infra/postgres/migrations/001_saga_state.sql`, `infra/postgres/migrations/002_user_connections.sql`, `infra/postgres/migrations/003_auth_identity.sql`, `infra/postgres/migrations/004_chat_planner.sql`, `infra/postgres/migrations/005_plan_review.sql`, `infra/postgres/migrations/006_knowledge_memory.sql`, and `infra/postgres/migrations/007_knowledge_graph_canvas.sql`:

```text
schema_migrations
saga_runs
saga_steps
idempotency_keys
platform_artifacts
outbox_events
audit_logs
app_users
auth_provider_accounts
user_password_credentials
user_connections
oauth_connection_states
chat_conversations
chat_messages
generated_plans
planner_audit_records
knowledge_source_records
user_memories
memory_embeddings
memory_audit_events
knowledge_entities
knowledge_relations
platform_metric_snapshots
```

Meaning:

- `saga_runs`: one workflow run per user command.
- `saga_steps`: planned steps for a run.
- `idempotency_keys`: stable side-effect keys and request hashes.
- `platform_artifacts`: durable platform outputs such as commit data, post IDs, or sheet rows.
- `outbox_events`: events to publish later to UI or workers.
- `audit_logs`: durable transition history for debugging and traceability.
- `app_users`: durable product users keyed by unique normalized primary email.
- `auth_provider_accounts`: Google/GitHub/LinkedIn Auth.js provider accounts linked to app users.
- `user_password_credentials`: email-password credential hashes for app users.
- `user_connections`: per-user platform connection metadata and encrypted token material.
- `oauth_connection_states`: short-lived OAuth CSRF state records.
- `chat_conversations`: user-scoped chat threads.
- `chat_messages`: persisted user, assistant, and system chat messages.
- `generated_plans`: planner-generated execution plans with review status, exact version, approval/rejection/cancellation metadata, and linked Saga run.
- `planner_audit_records`: prompt hash, provider/model metadata, status, and rejection/source metadata for planner calls.
- `knowledge_source_records`: normalized user-owned source text from conversation messages, chat conversations, runs, steps, artifacts, snapshots, corrections, and resource context.
- `user_memories`: extracted user memories with inspect/edit/disable/delete/merge lifecycle state.
- `memory_embeddings`: pgvector embeddings for source records, memories, graph entities, and platform snapshots.
- `memory_audit_events`: audit trail for source indexing, extraction, edits, re-indexing, retrieval, and embedding failures.
- `knowledge_entities`: user-scoped graph nodes for chat conversations, repositories, connected resources, tools, commits, LinkedIn posts, Google rows, Saga runs, artifacts, memories, preferences, snapshots, and milestones.
- `knowledge_relations`: user-scoped graph edges between extracted entities, including human-readable operational context in `payload`.
- `platform_metric_snapshots`: source-labeled read-only metric snapshots from connected-platform artifacts and future refreshes.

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

MCP workflow execution:

- `packages/orchestrator/src/mcp-workflow-executor.ts`
- `packages/orchestrator/src/plan-preflight.ts`
- `packages/orchestrator/src/execution-queues.ts`
- `packages/orchestrator/test/execution-queues.test.ts`
- `packages/orchestrator/test/plan-subset-execution.test.ts`
- `apps/api/test/mock-mcp-workflow-executor.db.test.ts`
- `mcp/github/src/main.ts`
- `mcp/github/src/github-client.ts`
- `mcp/github/src/mcp-client.ts`
- `mcp/linkedin/src/main.ts`
- `mcp/linkedin/src/linkedin-client.ts`
- `mcp/google/src/main.ts`

Simulator UI and event stream:

- `apps/web/app/page.tsx`
- `apps/web/app/globals.css`
- `apps/api/src/main.ts`
- `packages/orchestrator/src/saga-repository.ts`

Phase 12.6 planner rebuild:

- `apps/planner/main.py` planned
- `apps/planner/models.py` planned
- `apps/planner/graph.py` planned
- `apps/planner/llm.py` planned
- `apps/planner/tools.py` planned
- `apps/planner/requirements.txt` planned
- `apps/planner/tests/test_planner.py` planned
- `docs/langgraph-planner.md`
- `apps/api/src/main.ts`
- `apps/web/app/page.tsx`
- `packages/orchestrator/src/chat-repository.ts`
- `packages/orchestrator/src/resource-context.ts`
- `packages/shared/src/contracts.ts`
- `packages/shared/src/current-platform.ts`
- `infra/postgres/migrations/004_chat_planner.sql`
- `infra/postgres/migrations/005_plan_review.sql`

Plan review and approval:

- `packages/orchestrator/src/chat-repository.ts`
- `packages/orchestrator/src/saga-repository.ts`
- `packages/orchestrator/src/mcp-workflow-executor.ts`
- `packages/orchestrator/test/plan-approval.test.ts`
- `apps/api/src/main.ts`
- `apps/web/app/page.tsx`
- `apps/web/app/globals.css`

Knowledge graph and memory:

- `infra/postgres/migrations/006_knowledge_memory.sql`
- `infra/postgres/migrations/007_knowledge_graph_canvas.sql`
- `packages/orchestrator/src/knowledge-repository.ts`
- `packages/orchestrator/src/embedding-provider.ts`
- `packages/orchestrator/test/knowledge-repository.test.ts`
- `apps/api/src/main.ts`
- `apps/worker/src/main.ts`
- `apps/web/components/dashboard/KnowledgePanel.tsx`
- `apps/web/components/dashboard/KnowledgeGraphCanvas.tsx`
- `apps/web/components/WorkspaceProvider.tsx`
- `apps/web/lib/types.ts`

User connections and GitHub OAuth:

- `infra/postgres/migrations/002_user_connections.sql`
- `infra/postgres/migrations/003_auth_identity.sql`
- `packages/orchestrator/src/auth-repository.ts`
- `packages/orchestrator/src/github-resource-sync.ts`
- `apps/api/src/github-oauth.ts`
- `packages/orchestrator/src/connection-repository.ts`
- `apps/api/src/main.ts`
- `apps/worker/src/main.ts`
- `mcp/github/src/main.ts`
- `mcp/github/src/github-client.ts`

Auth.js product identity:

- `apps/web/auth.ts`
- `apps/web/app/api/auth/[...nextauth]/route.ts`
- `apps/web/app/api/auth/connect/[provider]/route.ts`
- `apps/web/app/api/cortex/[...path]/route.ts`
- `apps/web/app/providers.tsx`
- `apps/web/types/next-auth.d.ts`
- `packages/orchestrator/src/auth-repository.ts`

Google Sheets integration:

- `packages/orchestrator/src/google-oauth-client.ts`
- `mcp/google/src/google-client.ts`
- `mcp/google/src/main.ts`
- `mcp/google/test/google-client.test.ts`

LinkedIn integration:

- `packages/orchestrator/src/linkedin-oauth-client.ts`
- `mcp/linkedin/src/linkedin-client.ts`
- `mcp/linkedin/src/main.ts`
- `mcp/linkedin/test/linkedin-client.test.ts`
- `apps/web/app/page.tsx`

The API files under `apps/api/src/database.ts`, `apps/api/src/saga-repository.ts`, `apps/api/src/saga-state.ts`, `apps/api/src/fallback-plan.ts`, and `apps/api/src/mock-mcp-workflow-executor.ts` are compatibility re-exports from `@cortex/orchestrator`. The active runtime executor implementation lives in `packages/orchestrator/src/mcp-workflow-executor.ts`; `packages/orchestrator/src/mock-mcp-workflow-executor.ts` only preserves old `MockMcp...` aliases for legacy tests/imports.

Contracts:

- `packages/shared/src/contracts.ts`
- `apps/planner/models.py` planned
- `packages/shared/fixtures/`

Runtime scripts:

- `scripts/env-loader.mjs`
- `scripts/python-run.mjs`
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
