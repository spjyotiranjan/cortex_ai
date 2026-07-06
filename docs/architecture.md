# Architecture

## Objective

CORTEX AI coordinates multi-platform professional workflows with reliable execution, retries, eventual consistency, and a user-scoped knowledge layer for asking questions about connected platforms and previous work.

The design separates reasoning from execution:

- The planner decides what should happen.
- The orchestrator persists the workflow state.
- Workers execute platform actions.
- MCP servers isolate external platform details.
- The chat workspace answers knowledge questions and shows real execution state and user control points.

## High-Level Flow

Answer-only chat flow:

```text
Authenticated user question
  -> Next.js chat workspace with Auth.js session
  -> NestJS API
  -> Intent classified as answer-only
  -> User knowledge graph, memories, prior runs, artifacts, and platform snapshots retrieved from Postgres/pgvector
  -> Optional audited read-only refresh through connected-platform boundaries
  -> OpenAI-backed answer synthesis with source references
  -> UI shows answer, sources, freshness, and related artifacts
```

Execution chat flow:

```text
Authenticated user message
  -> Next.js chat workspace with Auth.js session
  -> NestJS API
  -> Intent classified as execution-plan
  -> Saga run created in Postgres
  -> Python LangGraph planner
  -> OpenAI-backed structured execution plan
  -> Validated plan stored for full-plan approval
  -> User approves plan
  -> BullMQ jobs enqueued
  -> Workers call MCP platform services
  -> Step results persisted
  -> Memory and knowledge graph extraction through pgvector-backed storage
  -> UI receives live events and final artifacts
```

Phase 11 status:

- `POST /commands` currently stores the deterministic flagship fallback plan and enqueues `saga.control`.
- The worker processes `saga.control`, `github.read`, `linkedin.publish`, and `google.sheet`.
- The Phase 4 `mock-mcp-execution` API endpoint remains only as a legacy smoke-test path and is disabled unless `ENABLE_LEGACY_MOCK_ENDPOINTS=true`.
- `GET /runs/:runId/events` streams Postgres outbox events to the simulator through Server-Sent Events.
- `apps/web` submits real commands, displays real Saga state, manages connected accounts, and exposes manual retry plus LinkedIn approval controls. It no longer exposes mock failure toggles.
- `mcp/github` defaults to real GitHub repository metadata and recent commit fetches unless `GITHUB_INTEGRATION_MODE=mock` is explicitly configured.
- The current GitHub environment token is a local development path only. Production multi-user workflows require user-owned connected accounts.
- Phase 7.5 adds GitHub OAuth connection endpoints, encrypted token storage, and worker credential resolution by `userId`.
- `mcp/google` defaults to real Google Sheets milestone upserts unless `GOOGLE_INTEGRATION_MODE=mock` is explicitly configured.
- Phase 8 adds Google OAuth connection endpoints, encrypted access/refresh token storage, worker token refresh, and idempotent row updates by `workflow_id`.
- Phase 9 adds LinkedIn OAuth connection endpoints, worker credential forwarding, side-effect-free draft generation, and approval-gated real publishing.

Roadmap direction after Phase 11:

- Phase 10 added Auth.js sessions and stopped treating typed `userId` as a product identity boundary.
- Phase 11 retired runtime mocks from the product path and requires real connected accounts for current-platform execution by default.
- Phase 12 connects the planner to OpenAI for general current-platform planning.
- Phase 13 requires full-plan approval before side-effecting external work while allowing audited read-only knowledge refreshes for answer intents.
- Phase 14 replaces the simulator-first UI with a chat-first product workspace plus control dashboards.
- Phase 15 adds a user knowledge graph and automatic memory with Postgres pgvector.

## Main Components

### NestJS Orchestration API

Responsibilities:

- Accept authenticated user commands from the web app.
- Classify chat messages into answer-only, execution-plan, clarification, or unsupported flows.
- Create Saga runs.
- Call the planner service.
- Validate execution plans.
- Persist plan review and approval state.
- Retrieve user knowledge graph context, memory, prior runs, artifacts, and platform snapshots for answer-only chat.
- Store run and step state.
- Enqueue platform jobs.
- Expose status and event streams to the chat workspace.

The primary side-effecting execution path should not directly call GitHub, LinkedIn, or Google. Worker execution through queues is the product path. Read-only knowledge refreshes may use controlled MCP boundaries when authenticated, audited, and source-labeled. Runtime mock execution endpoints are legacy smoke-test paths and should be retired before the chat-first product phases are considered complete.

### Next.js Web App and Auth.js Sessions

Responsibilities:

- Own Auth.js session handling for Google, GitHub, LinkedIn, and email-password sign-in.
- Enforce one CORTEX user per normalized verified primary email.
- Set the primary email from the first successful sign-in method.
- Resolve sign-in by already-linked provider account first, then by verified primary email match when the provider account is not linked.
- Keep later connected provider emails as connection metadata when they differ from the user's primary email.
- Create or refresh the selected provider's platform connection during provider sign-in when platform scopes are granted.
- Present chat, sourced answers, plan approval, run dashboards, connection management, memory controls, knowledge views, and artifact views.
- Derive the current user from the Auth.js session instead of manual `userId` input.
- Forward authenticated product requests to the API with a verified user identity boundary.
- Keep advanced operational panels available without exposing simulator/mock concepts as the primary UX.

### Python LangGraph Planner

Responsibilities:

- Convert natural-language action requests into structured execution plans.
- Support answer synthesis for answer-only requests using context provided by the API/orchestrator boundary.
- Identify required platforms and dependencies.
- Produce JSON that matches shared schemas.
- Use an OpenAI-backed provider adapter first.
- Use relevant user memory, knowledge graph context, and prior run context before planning or answering.
- Return rejection reasons when a request cannot be represented by supported current-platform tools.

The planner must not perform side effects or call platform APIs. For execution requests, it returns structured plans only, and those plans must be approved before execution. For answer requests, it returns sourced answers from retrieved context.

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
- Treat Google, GitHub, and LinkedIn sign-in as valid connection creation paths for that same provider when the user grants platform scopes.
- Keep provider account identity linked to the durable CORTEX user by stable platform account ID.
- Prevent the same platform account from being connected to multiple CORTEX users until disconnected.
- Keep access tokens encrypted or in a managed secrets vault.
- Resolve credentials by `userId` and platform before worker execution.
- Pass scoped credentials to MCP calls for the current request.
- Surface missing, expired, or revoked credentials as recoverable `auth_required` states.

Phase 7.5 starts this foundation with GitHub. Phase 8 reuses it for Google Sheets. Phase 9 reuses it for LinkedIn.

Environment-level tokens are acceptable for local adapter smoke tests only. They are not the production authorization model for GitHub, Google, or LinkedIn.

### Chat Workspace and Control Dashboards

Responsibilities:

- Answer questions about connected platforms, prior runs, artifacts, memories, and platform metrics.
- Submit natural-language workflow requests.
- Show assistant responses, answer sources, freshness labels, and generated plans.
- Require full-plan approval before execution.
- Display the execution graph.
- Show platform status cards.
- Show retry timelines and event logs.
- Show connection requirements and approval queues.
- Show memory controls, knowledge graph context, and prior run context.
- Inspect run, step, and event payloads.

The chat workspace should use real API events, not fake UI-only state.

### User Knowledge Graph and Memory

Responsibilities:

- Store conversation messages, extracted memories, knowledge entities, knowledge relations, platform snapshots, source records, embeddings, and memory audit events in Postgres.
- Use pgvector for semantic retrieval.
- Automatically extract memory and graph candidates from conversations, completed runs, user corrections, artifacts, and read-only platform refreshes.
- Model user-scoped entities such as connected accounts, repositories, commits, LinkedIn posts, Google Sheets rows, Saga runs, artifacts, preferences, and milestones.
- Let users view, edit, delete, disable, merge, and re-index memories and graph-derived knowledge.
- Provide retrieved knowledge to answer synthesis and to the planner without bypassing approval for side-effecting actions.

## Durable State

Postgres is the source of truth for:

- Saga runs.
- Saga steps.
- Platform artifacts.
- Idempotency keys.
- Audit logs.
- Outbox events.
- Auth/session-linked user records.
- Conversations and messages.
- User memories, knowledge graph entities and relations, platform snapshots, source records, and vector embeddings.

Redis is only for job coordination and retry scheduling.

## First Runtime Topology

```text
apps/api       -> Postgres, pgvector, Redis, apps/planner
apps/worker    -> Postgres, Redis/BullMQ, MCP servers
apps/planner   -> OpenAI provider, retrieved memory/knowledge context through API/orchestrator boundary
apps/web       -> Auth.js session, apps/api
mcp/github     -> GitHub API
mcp/linkedin   -> LinkedIn API
mcp/google     -> Google Sheets API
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
- `linkedin.publish`: draft/publish LinkedIn posts and map retry/auth failures.
- `google.sheet`: upsert milestone rows idempotently by workflow ID.

BullMQ job IDs are deterministic hashes derived from run IDs or step idempotency keys. The original idempotency keys remain stored in Postgres; Redis is not the system of record.
