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
  -> Python LangGraph planner graph
  -> Intent routing, clarification state, or OpenAI-backed structured execution plan
  -> Validated plan stored for full-plan approval
  -> Saga run created in Postgres in non-executing READY/review state
  -> User approves plan
  -> BullMQ jobs enqueued
  -> Workers call MCP platform services
  -> Step results persisted
  -> Memory and knowledge graph extraction through pgvector-backed storage
  -> UI receives live events and final artifacts
```

Phase 12 status:

- `POST /commands` currently stores the deterministic flagship fallback plan and enqueues `saga.control`.
- The worker processes `saga.control`, `github.read`, `linkedin.publish`, and `google.sheet`.
- The Phase 4 `mock-mcp-execution` API endpoint remains only as a legacy smoke-test path and is disabled unless `ENABLE_LEGACY_MOCK_ENDPOINTS=true`.
- `GET /runs/:runId/events` streams Postgres outbox events to the simulator through Server-Sent Events.
- `apps/web` uses a chat-first workspace, displays real Saga state, manages connected accounts, exposes API-derived resource selections, and exposes manual retry plus LinkedIn approval controls. It no longer exposes mock failure toggles or raw repo/sheet command inputs in the normal product path.
- `mcp/github` defaults to real GitHub repository metadata and recent commit fetches unless `GITHUB_INTEGRATION_MODE=mock` is explicitly configured.
- The current GitHub environment token is an isolated adapter smoke-test path only. Product multi-user workflows require user-owned connected accounts, including normal product-path local runs.
- Phase 7.5 adds GitHub OAuth connection endpoints, encrypted token storage, and worker credential resolution by `userId`.
- `mcp/google` defaults to real Google Sheets milestone upserts unless `GOOGLE_INTEGRATION_MODE=mock` is explicitly configured.
- Phase 8 adds Google OAuth connection endpoints, encrypted access/refresh token storage, worker token refresh, and idempotent row updates by `workflow_id`.
- Phase 9 adds LinkedIn OAuth connection endpoints, worker credential forwarding, side-effect-free draft generation, and approval-gated real publishing.
- `apps/planner` is implemented as a small FastAPI service using LangGraph and LangChain `ChatOpenAI`, preserving existing planner HTTP endpoints and contracts.
- `POST /chat/messages` persists chat messages, planner audits, and generated plans. It builds API-owned resource context from durable user data, creates Saga plans for execution intents, marks those runs as requiring plan review, and does not enqueue worker jobs.
- Phase 13 plan endpoints now persist full-plan approval, rejection, and cancellation decisions. Approval of the exact generated plan version is required before chat-generated runs can be queued.

Roadmap direction after Phase 12:

- Phase 10 added Auth.js sessions and stopped treating typed `userId` as a product identity boundary.
- Phase 11 retired runtime mocks from the product path and requires real connected accounts for current-platform execution by default.
- Phase 12 connected the product chat surface to planner contracts. Phase 12.6 rebuilt the planner implementation as the supported OpenAI/LangGraph runtime before Phase 13 approval work.
- Phase 12.7 added production-parity resource context, active GitHub repository sync through the MCP boundary, removed the raw command panel from the product web path, and keeps local-only runtime paths out of normal manual testing.
- Phase 13 implemented full-plan approval before side-effecting external work while allowing answer-only chat to remain non-executing. Active read-only knowledge refreshes remain future work.
- Phase 14 replaces the simulator-first UI with a chat-first product workspace plus control dashboards.
- Phase 15 adds a user knowledge graph and automatic memory with Postgres pgvector. The first implementation stores source records, extracted memories, embeddings, graph entities/relations, metric snapshots, and audit events; chat and completed runs feed retrieval context back into planner calls.
- Phase 16 generalizes current-platform execution without expanding platform coverage. Supported GitHub, system summary, LinkedIn, and Google Sheets actions are validated in shared contracts before persistence, before approval, and before worker execution. Approval review includes connection and scope preflight, and read-only platform refresh snapshots feed the durable knowledge layer.

## Production-Parity Runtime Rule

From Phase 12.7 onward, local development, staging, and production share the same runtime implementation paths.

Allowed environment differences:

- Service URLs and ports.
- OAuth app/client IDs and secrets.
- API keys, token encryption keys, and session secrets.
- Model names and provider endpoints.
- Sandbox accounts and local infrastructure endpoints.
- Explicit test-only flags used by automated tests or isolated contract harnesses.

Not allowed in product runtime:

- Local-only implementations that will be replaced later.
- Runtime mock adapters as the default behavior.
- Simulator-only substitutes for server-side state, approval, retry, memory, or events.
- Deterministic planner fallback in place of the OpenAI/LangGraph planner.
- Process-level platform tokens for normal multi-user workflow execution.
- Typed `userId` product flows once an Auth.js session is available.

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
- Build planner resource context from connected accounts, stored platform catalogs, user defaults, prior runs, and artifacts.
- Expose user-scoped resource context through `/me/resources` and pass it to the planner for chat routing and plan generation.
- Refresh stale connected GitHub repository catalogs through `mcp/github` before planning, without exposing user tokens to the planner or UI.
- Store run and step state.
- Enqueue platform jobs.
- Expose status and event streams to the chat workspace.

The primary side-effecting execution path should not directly call GitHub, LinkedIn, or Google. Worker execution through queues is the product path. For chat-generated plans, the API refuses to queue work until the generated plan is approved, and workers also refuse runs whose `context.planReview.required` flag is not approved. Read-only knowledge refreshes may use controlled MCP boundaries when authenticated, audited, and source-labeled. Runtime mock execution endpoints are legacy smoke-test paths and should be retired before the chat-first product phases are considered complete.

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

- Run the planner as a LangGraph graph inside the FastAPI planner service.
- Convert natural-language action requests into structured execution plans.
- Preserve conversation-scoped graph state for clarification and resume by `conversationId`.
- Support answer-only requests, including safe source-less general questions and sourced answers from API-provided knowledge context.
- Identify required platforms and dependencies.
- Select GitHub repositories, Google spreadsheets, worksheets, and LinkedIn publish identities from API-provided resource context. It should ask for user selection only when the context is missing or ambiguous.
- Produce JSON that matches shared schemas.
- Use LangChain `ChatOpenAI` as the first OpenAI-backed model adapter.
- Use relevant user memory, knowledge graph context, and prior run context before planning or answering.
- Return rejection reasons when a request cannot be represented by supported current-platform tools.
- In Phase 13, interrupt for full-plan approval before the API enqueues side-effecting work.
- In later phases, supervise execution by reading durable Saga state and artifacts.

The planner must not perform side effects or call platform write APIs. It also does not fetch platform resource lists directly. For execution requests, it returns structured plans only, using resource context supplied by the API, and those plans must be approved before execution. For answer requests, it returns sourced answers from retrieved context. Execution supervision may read durable Saga state and recommend recovery actions, but workers remain the only component that executes platform side effects.

Current graph architecture is specified in `docs/langgraph-planner.md`.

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

MCP boundaries may also support authenticated read-only resource discovery, such as GitHub repository lists/default branches, Google spreadsheets/worksheets, and LinkedIn publish-capable identity metadata. The GitHub MCP currently exposes read-only repository listing. API or sync layers persist those results for planner resource context; the planner does not fetch them directly.

Phase 16 MCP provider policy:

- Prefer ready-made platform MCP servers when they are platform-owned or otherwise production-grade for the needed operation.
- Keep the CORTEX MCP compatibility endpoints stable so Saga workers do not depend on raw upstream MCP tool schemas.
- `mcp/github` can call GitHub's ready-made upstream MCP server for recent-commit reads when `GITHUB_MCP_PROVIDER=official` is configured, while still returning the CORTEX `get-recent-commits` contract.
- Google Sheets and LinkedIn remain on the current narrow adapters until a production-grade platform-owned MCP option can cover the required read/write operations with user-owned credentials, idempotency, and approval semantics.

### User Connections

Production platform access must be scoped to the user who owns the workflow.

Responsibilities:

- Store platform connection metadata per user.
- Store or refresh platform resource catalogs and selected defaults per user/connection, such as GitHub repositories, repository default branches, Google spreadsheets/worksheets, and LinkedIn publish-capable identities.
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
- Model user-scoped entities such as chat conversations, connected accounts, repositories, connected resources, per-run tools, commits, LinkedIn posts, Google Sheets rows, Saga runs, artifacts, memories, preferences, snapshots, and milestones.
- Let users view, edit, delete, disable, merge, and re-index memories and graph-derived knowledge.
- Provide retrieved knowledge to answer synthesis and to the planner without bypassing approval for side-effecting actions.

Implemented Phase 15 behavior:

- `knowledge_source_records` normalizes user-owned source text from conversation messages, chat conversations, Saga runs, Saga steps, artifacts, snapshots, corrections, and resource context.
- `user_memories`, `knowledge_entities`, `knowledge_relations`, and `platform_metric_snapshots` store extracted memory and graph state with user ownership and lifecycle status.
- `memory_embeddings` stores pgvector embeddings for source records, memories, graph entities, and snapshots.
- `memory_audit_events` records extraction, edits, deletes, merges, re-indexing, retrieval, and embedding failures.
- `KnowledgeRepository` retrieves semantic context when LangChain OpenAI embeddings are configured and falls back to recent durable records without generating fake embeddings. It also retrieves compact deterministic graph facts from active graph nodes and one-hop relations for every chat after the latest knowledge refresh.
- The API injects retrieved vector memory, deterministic graph facts, and resource context into planner requests, while approval gating for all side-effecting steps remains unchanged.
- The web dashboard exposes a `react-force-graph-2d` Knowledge canvas for node/edge inspection plus user controls for memory and graph correction, deletion, disabling, merging, and re-indexing.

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

LangGraph checkpoints are planner/control state, not Saga source of truth. They may store thread-scoped clarification state, approval interrupt state, and execution supervision state. They must not replace Saga run/step rows, idempotency records, approval records, platform artifacts, or audit logs.

## First Runtime Topology

```text
apps/api       -> Postgres, pgvector, Redis, apps/planner
apps/worker    -> Postgres, Redis/BullMQ, MCP servers
apps/planner   -> planned LangGraph graph, LangChain ChatOpenAI provider, API-provided memory/knowledge context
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
