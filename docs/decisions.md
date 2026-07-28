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
- Historical Phase 6 failure simulation went through the API boundary via `/simulate/failure`, keeping MCP mock internals hidden from the web app. Phase 11 disables that endpoint unless legacy mock endpoints are explicitly enabled.

## 2026-07-05: Use Token-Based GitHub REST Integration for Phase 7

Decision:

Phase 7 used the GitHub REST API from `mcp/github` when `GITHUB_INTEGRATION_MODE=real` was set. The service accepted a local `GITHUB_TOKEN` for private repositories and higher REST limits. Phase 11 later made real mode the default and mock mode explicit.

Reason:

The Phase 7 requirement is read-only repository metadata and recent commit fetches. A token-based REST adapter is enough to prove the real GitHub path through the existing Saga and worker flow without introducing OAuth session management before Google and LinkedIn real integrations exist.

Consequences:

- The worker and API continue calling the same GitHub MCP endpoint.
- Real GitHub errors are normalized into the shared error contract.
- GitHub rate-limit headers are surfaced in the MCP response or retryable error payload.
- Full GitHub OAuth can be introduced later without changing Saga step semantics.

## 2026-07-05: Production Integrations Require User-Owned Connections

Decision:

CORTEX AI will use per-user connected accounts for production GitHub, Google, and LinkedIn workflows. Process-level environment tokens such as `GITHUB_TOKEN` are allowed only for local development and adapter smoke tests.

Reason:

The product is multi-user. A single server token cannot represent each user's repositories, Sheets, LinkedIn profile, permissions, consent, revocation, or audit trail. Worker execution must act with the current user's authorized connection.

Consequences:

- A User Connections/OAuth foundation is required before production real-platform workflows.
- Connection metadata should live in Postgres and token material should be encrypted or stored in a managed secrets vault.
- Workers should resolve credentials by `userId` and platform before calling MCP services.
- MCP services should receive scoped credentials for the current request rather than owning global user selection.
- Missing or expired connections should move affected steps to `WAITING_FOR_AUTH` or the run to `WAITING_FOR_USER`.

## 2026-07-05: Resolve GitHub Credentials by User Before Worker Execution

Decision:

Phase 7.5 implements GitHub user connections with API-owned OAuth, encrypted token storage, and worker-side credential resolution by Saga `userId`. The worker forwards the resolved user token to `mcp/github` on the current request.

Reason:

The orchestrator owns user identity and Saga state. MCP services should remain narrow platform boundaries and should not choose which user's credentials to use. Passing scoped credentials per request keeps platform adapters replaceable and keeps authorization decisions in the application layer.

Consequences:

- `apps/api` owns GitHub OAuth start/callback and connection management.
- `user_connections` stores connection metadata and encrypted token material.
- `apps/worker` must have `CONNECTION_TOKEN_ENCRYPTION_KEY` to decrypt user tokens.
- `mcp/github` accepts request-scoped GitHub credentials through `Authorization`.
- `GITHUB_REQUIRE_USER_CONNECTION=true` should be used in production-like runs to prevent process-token or anonymous fallback.

## 2026-07-05: Upsert Google Sheets Rows with User-Owned Credentials

Decision:

Phase 8 implements real Google Sheets writes through `mcp/google`, with API-owned Google OAuth, encrypted access/refresh token storage, worker-side credential resolution, and request-scoped credential forwarding to the Google MCP service.

Reason:

Google Sheets writes are external side effects and must represent the current user's authorized account. Retry safety also requires lookup by stable `workflow_id` before writing, so the real adapter must preserve the same idempotency behavior proven by the mock service.

Consequences:

- `apps/api` owns Google OAuth start/callback and stores Google connection metadata in `user_connections`.
- `apps/worker` must have `CONNECTION_TOKEN_ENCRYPTION_KEY` and Google OAuth client credentials to refresh expiring access tokens.
- `mcp/google` accepts request-scoped Google credentials through `Authorization`.
- Real Google Sheets mode reads the configured worksheet, updates an existing `workflow_id` row, and appends only when no row exists.
- `GOOGLE_REQUIRE_USER_CONNECTION=true` should be used in production-like runs to prevent process-token fallback.

## 2026-07-05: Gate Real LinkedIn Publishing with User Approval

Decision:

Phase 9 implements LinkedIn OAuth and real LinkedIn publishing through `mcp/linkedin`, but real publish calls require both a user-owned LinkedIn connection and an explicit Saga step approval flag.

Reason:

LinkedIn posting is a public professional side effect. A connected account proves authorization, but it is not the same as approving a specific post. The system should safely generate drafts and only publish after the user approves the exact workflow step.

Consequences:

- `apps/api` owns LinkedIn OAuth start/callback and stores LinkedIn connection metadata in `user_connections`.
- `apps/worker` resolves LinkedIn credentials by Saga `userId`, checks for `w_member_social`, and forwards the token plus author URN to `mcp/linkedin`.
- Phase 9 introduced real `POST /rest/posts` behind `LINKEDIN_INTEGRATION_MODE=real`; Phase 11 later made real mode the default and mock mode explicit.
- Missing approval maps to `LINKEDIN_APPROVAL_REQUIRED` with `failureMode: "auth_required"` so the run enters `WAITING_FOR_USER`.
- `POST /runs/:runId/steps/:stepId/approve` persists approval and queues the approved retry.
- `LINKEDIN_REQUIRE_USER_CONNECTION=true` should be used in production-like runs to prevent process-token fallback.

## 2026-07-05: Use Auth.js Sessions for Product Identity

Decision:

CORTEX AI will use Auth.js sessions in the Next.js web app for product user identity. Users can sign in with Google, GitHub, LinkedIn, or email-password. The typed `userId` field used by the simulator is transitional and should be replaced by the authenticated session user.

Normalized verified primary email is the unique product identity key. The first successful sign-in method sets the CORTEX user's primary email. Later connected provider emails are connection metadata and must not replace the primary email.

Google, GitHub, LinkedIn, and email-password accounts that prove the same primary email should resolve to the same CORTEX user instead of creating duplicate users. Provider accounts that are already linked should resolve to their owning CORTEX user even when the provider account email differs from the user's primary email.

Reason:

The product needs user-owned platform connections, private memory, run history, approvals, and artifacts. These cannot be safely isolated by a manually typed user ID or by treating each OAuth provider account as a separate person. The primary email gives the product a stable account identity, while provider account IDs protect external connections from being shared across different CORTEX users.

Consequences:

- `apps/web` owns Auth.js session handling.
- Auth.js must support Google, GitHub, LinkedIn, and email-password sign-in.
- The database must enforce unique normalized primary user email.
- The first successful sign-in method sets `users.primary_email_normalized`.
- If a signed-in user connects a provider account with a different email, that provider email is stored on the connection and does not change the user's primary email.
- Provider sign-in should resolve by already-linked provider account first, then by verified primary email match, then create a new user if no match exists.
- If a provider does not return a verified email and the provider account is not already linked, the user must complete an explicit email verification or account-linking flow before the provider account can attach to a CORTEX user.
- The same provider account must not be connected to more than one CORTEX user at a time. Enforce uniqueness by `(platform, external_account_id)` and use provider email as a fallback uniqueness key only when a stable external account ID is unavailable.
- Provider sign-in should request consent only for the selected provider and create or refresh that provider's platform connection when platform scopes are granted.
- Email-password sign-in creates a user session but no platform connection until the user connects Google, GitHub, or LinkedIn separately.
- User-scoped API calls should derive ownership from the authenticated session, not request body `userId`.
- The API must reject access to runs, connections, memories, and artifacts outside the authenticated user.
- Local development should be production-like, with environment differences handled by config rather than a different identity model.

## 2026-07-06: Keep Auth.js Provider OAuth Configuration in the Web App

Decision:

Product OAuth provider client IDs, client secrets, scopes, and callback URLs for Google, GitHub, and LinkedIn live with `apps/web`, because Auth.js registers and executes those providers inside the Next.js process.

The legacy `apps/api` `/connections/{platform}/oauth/start` and callback endpoints remain available for direct API smoke tests, but they are not the primary product login or connection path after Phase 10.

Reason:

When provider secrets are placed only in `apps/api/.env.local`, Auth.js cannot register those providers, so the web UI cannot start social sign-in or provider connection through `/api/auth/*`. Keeping product OAuth configuration in `apps/web/.env.local` matches the runtime that owns sessions and provider consent.

Consequences:

- `apps/web/.env.local` owns `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `LINKEDIN_OAUTH_CLIENT_ID`, `LINKEDIN_OAUTH_CLIENT_SECRET`, and provider scope settings for product sign-in.
- Provider callback URLs in platform developer consoles should use `http://localhost:3000/api/auth/callback/<provider>` for product-path local development.
- `apps/api/.env.local` only needs provider OAuth client settings when testing the legacy direct API OAuth start/callback endpoints.
- `apps/worker/.env.local` still needs the shared token encryption key and provider client credentials required for token refresh during execution.
- `AUTH_PROXY_SECRET`, or a shared `AUTH_SECRET`, must be visible to both `apps/web` and `apps/api` so the web proxy can sign session-user headers and the API can verify them.

## 2026-07-06: Separate Provider Connection From Provider Sign-In

Decision:

The product UI uses a signed, short-lived `/api/auth/connect/:provider` intent before starting OAuth from an already signed-in session. Auth.js provider sign-in remains the login/account-resolution flow. Provider connection consumes the connect intent and links the selected provider account to the current CORTEX user, even when that provider returns a different email from the user's primary email.

Reason:

Calling Auth.js `signIn(provider)` directly from a connection button lets the provider callback resolve or create a user from the provider account/email, which can switch the active session away from the user's existing CORTEX account. Connection management needs different semantics: the authenticated CORTEX user is already known, and the provider account is being attached to that user.

Consequences:

- The first login email remains the durable primary email.
- Later connected provider emails are stored as metadata and do not replace the session user.
- An active provider account linked or connected to another CORTEX user returns a product UI connection error telling the user to disconnect it from the other account first.
- Disconnecting a service revokes the `user_connections` row and marks the matching `auth_provider_accounts` row disconnected so the provider account can be connected elsewhere.

## 2026-07-05: Require Full-Plan Approval Before Execution

Decision:

General LLM-generated plans must be reviewed and approved by the user before any external side effects run.

Reason:

A general planner can produce varied workflows. Even with schema validation, the user needs control over what will be written, published, updated, or logged before the system acts.

Consequences:

- `POST /commands` should create or request a plan, but execution should wait for plan approval.
- Plan versions must be persisted, and approval must reference the exact approved version.
- Workers must not enqueue side-effecting platform jobs for unapproved plans.
- Answer-only chat may perform authenticated read-only retrieval or refresh when audited and source-labeled.
- Approval state should be auditable and visible in the chat workspace.

## 2026-07-05: Use OpenAI First for the General Planner

Decision:

The first real LLM integration will use an OpenAI-backed provider adapter in the Python planner, while keeping the planner/provider boundary replaceable.

Reason:

OpenAI provides a practical first implementation path for structured planning and embeddings, while the product architecture should not couple Saga execution directly to any model provider.

Consequences:

- The planner service owns model calls. For execution requests, it returns structured execution plans only. For answer requests, it returns sourced answers from retrieved context.
- Model output must be validated against shared contracts before storage or approval.
- Unsupported or unsafe planner output should produce a rejection or repair path, not a best-effort execution.
- Model metadata should be recorded for debugging without storing secrets.

## 2026-07-05: Use Postgres pgvector for Automatic User Memory

Decision:

CORTEX AI will use Postgres with pgvector for automatic user memory, conversation history, and semantic retrieval.

Reason:

Postgres is already the durable source of truth. pgvector keeps local development and production deployment simpler than adding a separate vector database while still supporting memory retrieval.

Consequences:

- Memory tables should be user-scoped and auditable.
- Memories should be extracted automatically from conversations, completed runs, corrections, and artifacts.
- Users must be able to view, edit, delete, disable, and re-index memories.
- Retrieved memory can inform planning, but it must not bypass plan approval.

## 2026-07-05: Build a User Knowledge Graph for Chat Q&A

Decision:

CORTEX AI chat will support both workflow execution and knowledge Q&A over a user-scoped knowledge graph backed by Postgres and pgvector.

Reason:

The product is not only a command runner. Users need to ask questions about connected platforms, prior workflows, artifacts, metrics, and remembered context. A graph model plus semantic retrieval gives the assistant structured relationships and fuzzy recall without adding a separate vector database in the current roadmap.

Consequences:

- Store user-scoped knowledge entities, relations, source records, platform snapshots, and embeddings in Postgres.
- Extract graph records from conversations, completed runs, artifacts, user corrections, and read-only platform refreshes.
- Answer-only chat should return source references and freshness metadata.
- Read-only platform refreshes are allowed for answer intents when authenticated and audited.
- Side-effecting actions still require plan approval and Saga execution.
- Users must be able to inspect, correct, delete, disable, merge, and re-index graph-derived knowledge.

## 2026-07-05: Current Platforms First Before Wider Coverage

Decision:

The general agent roadmap will first support GitHub, LinkedIn, and Google Sheets. Broader platform coverage is intentionally deferred.

Reason:

The current platform set already exercises reads, writes, publishing, OAuth, approvals, retries, idempotency, and memory. Generalizing these safely is more important than adding many integrations too early.

Consequences:

- The tool catalog should only expose supported current-platform actions.
- Requests for unsupported platforms or actions should produce clear unsupported-plan responses.
- Future platform expansion should build on the same auth, approval, memory, Saga, and MCP boundaries.

## 2026-07-05: Retire Runtime Mocks from Product Phases

Decision:

After Phase 9, new product phases should not add runtime mocks. Existing mock runtime paths should be removed from the product path and retained only as isolated automated test doubles where needed.

Reason:

The project has already proven the Saga and retry model with mocks. The next roadmap is product implementation: auth, real LLM planning, user memory, real connected accounts, and user-facing control.

Consequences:

- Runtime mock endpoints and simulator failure toggles should not be part of the product UX.
- Local development should use real adapters, sandbox/test accounts, or isolated test doubles.
- Automated tests may fake external services, but production code paths should be real implementation paths.

## 2026-07-06: Default Product Runtime to Real User-Owned Adapters

Decision:

Phase 11 makes real GitHub, Google, and LinkedIn adapter mode the default runtime behavior, and requires user-owned connected accounts by default during worker execution. Mock execution endpoints, MCP `/mock/*` routes, and LinkedIn failure simulation are retained only as explicit opt-in legacy/local contract test surfaces.

Reason:

CORTEX AI is now past mock-first validation. The product path must prove the actual multi-user authorization and side-effect model: Auth.js session identity, encrypted user connections, worker credential resolution, MCP adapter calls, Saga retries, idempotency, and user approval for LinkedIn publishing.

Consequences:

- `*_INTEGRATION_MODE` defaults to `real`; set `mock` only for isolated tests or local contract checks.
- `*_REQUIRE_USER_CONNECTION` defaults to requiring the signed-in user's platform connection; set `false` only for tests that intentionally bypass user credentials.
- `ENABLE_LEGACY_MOCK_ENDPOINTS=true` is required for API mock execution and failure simulation endpoints.
- `ENABLE_MCP_MOCK_ENDPOINTS=true` is required for MCP `/mock/*` inspection, reset, and failure routes.
- The product UI must not expose manual failure toggles or depend on mock MCP responses.
- Retry, auth, rate-limit, and idempotency tests should use controlled fake servers or explicit mock mode rather than normal product runtime settings.

## 2026-07-06: Route Product Chat Through the Planner Before Execution

Decision:

Phase 12 introduces `POST /chat/messages` as the product entry point for natural-language chat. The API calls the Python planner, validates the structured response with shared contracts, persists chat messages, planner audit records, and generated plans, and creates a Saga run only for execution-plan intents. It does not enqueue worker jobs from chat yet.

Reason:

CORTEX AI needs a chat-first planning surface before full-plan approval. Separating plan generation from execution keeps side effects blocked until the next approval phase while still letting users ask answer-only questions about prior runs and artifacts.

Consequences:

- Planner output must be validated before storage.
- Unsupported or malformed planner output is rejected before any worker job exists.
- Generated plan records and Saga runs can be inspected, but Phase 13 must add approval/rejection/versioning endpoints before chat-generated plans execute.
- OpenAI provider metadata, prompt hashes, answer sources, and rejection reasons are audited without storing secrets.

## 2026-07-07: Use LangGraph as the Planner, Approval, and Supervision Runtime

Decision:

CORTEX AI will use LangGraph inside `apps/planner` as the runtime for chat routing, structured planning, clarification state, full-plan approval interrupts, answer synthesis, and execution supervision.

LangGraph will not directly execute external platform side effects. Workers remain the only product path for GitHub, LinkedIn, Google Sheets, and future platform writes through MCP boundaries.

Reason:

The previous Phase 12 planner implementation used manual FastAPI handler logic around OpenAI and deterministic fallback. That shape did not model multi-turn planning state, approval resume, execution supervision, or graph-level recovery. LangGraph gives us explicit state, thread checkpoints, conditional routing, interruptions, streaming, and fault-tolerance primitives while preserving the existing Saga reliability model.

Consequences:

- `apps/planner` keeps FastAPI endpoints but backs `/chat/route` with a LangGraph graph.
- Planner graph state is keyed by conversation/thread identity and can preserve pending clarification context.
- Full-plan approval should use a LangGraph interrupt or equivalent graph pause, but the approval decision must be persisted in Postgres before workers enqueue side-effecting jobs.
- LangGraph checkpoints are planner/control state. They do not replace Postgres Saga state, idempotency records, approval records, artifacts, outbox events, or audit logs.
- Execution supervision can read Saga state and recommend next assistant actions, but it cannot call MCP write/publish endpoints directly.
- Production hardening should move planner checkpoints from in-memory storage to a persistent Postgres checkpointer.

## 2026-07-07: Use LangChain ChatOpenAI for Planner Model Calls

Decision:

The Python planner will call OpenAI through LangChain's `ChatOpenAI` message interface instead of maintaining custom HTTP request code in `apps/planner`.

Reason:

LangGraph is the planner runtime, and LangChain chat model objects are the simplest compatible model boundary for LangGraph nodes. Keeping model invocation on `ChatOpenAI` reduces custom transport code while preserving the planner's existing structured-output validation, safe repair layer, and fail-closed behavior.

Consequences:

- In the Phase 12.6 rebuild, `apps/planner/llm.py` builds the production LangChain runnable directly as `ChatPromptTemplate | ChatOpenAI.with_structured_output(ModelDecision, method="function_calling")`.
- The planner uses LangChain function-calling structured output instead of OpenAI `response_format=json_schema` because the strict response-format schema rejects this Pydantic model shape.
- Planner dependencies include `langchain-openai` in `apps/planner/requirements.txt`.
- Tests should fake the runnable `.invoke()` boundary, not raw OpenAI HTTP response payloads and not a custom production model wrapper.
- The planner still must not call platform APIs or create side effects from LangGraph or model-provider code.

## 2026-07-07: Fail Closed on Planner Provider Failures in Product Runtime

Decision:

The product planner requires OpenAI-backed structured output. If `OPENAI_API_KEY` is missing, OpenAI is unavailable, the model returns malformed JSON, the model proposes unsupported tool actions, or the model omits required tool inputs, `apps/planner` returns an explicit planner error instead of producing a deterministic fallback plan.

Deterministic fallback is not part of the Phase 12.6 planner design.

Reason:

CORTEX AI is a chat-driven execution product. A deterministic fallback can hide provider failures and make users believe an LLM understood the request when it did not. Production should fail visibly so the API, UI, logs, and operators can handle the provider issue correctly before any plan is approved or executed.

Consequences:

- Real chat planning and answer synthesis require a working OpenAI key and valid provider response.
- Tests should fake LangChain model responses instead of exercising a deterministic parser.
- Unsupported or unsafe model output is treated as provider-invalid output and is not silently converted into a fallback plan.
- Planner errors should surface to the API/UI as recoverable service/configuration errors, not as successful assistant responses.

## 2026-07-07: Rebuild the Planner as a Small LangGraph/LangChain Module

Decision:

The previous `apps/planner` implementation will be replaced by a smaller Phase 12.6 planner module built directly on FastAPI, LangGraph, LangChain `ChatOpenAI`, and Pydantic contracts.

The rebuilt module should contain only:

- `main.py`
- `models.py`
- `graph.py`
- `llm.py`
- `tools.py`
- `requirements.txt`
- `tests/test_planner.py`

Reason:

The prior planner module became too complex for the current product stage, with too many small files and repair paths. The immediate product need is a reliable, understandable planner that classifies chat, answers safe questions, produces canonical current-platform plans, and preserves minimal clarification state without executing side effects.

Consequences:

- The planner service must preserve existing HTTP endpoints and response contracts expected by `apps/api`.
- Product runtime must not include deterministic fallback behavior. Tests use fake LangChain model responses instead.
- General safe answer-only prompts, such as arithmetic, are valid chat answers and may have empty sources.
- User/platform/history answers should include sources when the API provides knowledge context.
- Execution plans must use the existing worker-compatible step IDs and action names: `fetch_github_context/get_recent_commits`, `generate_summary/generate_milestone_summary`, `publish_linkedin_post/publish_post`, and `upsert_google_sheet_row/upsert_milestone`.
- Phase 13 approval work remains blocked until the Phase 12.6 planner rebuild passes contract and graph tests and Phase 12.7 production-parity cleanup passes.

## 2026-07-07: Require Production-Parity Runtime After Planner Rebuild

Decision:

After Phase 12.6, CORTEX AI will add a Phase 12.7 production-parity cleanup gate. From that point forward, local development, staging, and production must use the same runtime implementation paths. Differences between environments must be handled through env/config values such as service URLs, OAuth client IDs, credentials, model names, feature flags, sandbox accounts, and local infrastructure endpoints.

Local-only product implementations, simulator-only substitutes, runtime mocks, deterministic stand-ins, direct smoke-test endpoints, and process-level token paths must not be used as normal product behavior after Phase 12.7.

Reason:

The project has moved past proving reliability with mocks. Future phases depend on user identity, connected accounts, approval, real planner behavior, memory, and production-grade execution semantics. Keeping local-only runtime paths creates false confidence and forces later rewrites.

Consequences:

- Phase 12.7 audits existing local/test/runtime surfaces before Phase 13 approval work proceeds.
- Each replace-later path must be replaced with production-parity code, moved into automated tests or isolated contract harnesses, removed, or documented as deferred future work.
- Automated tests may still use fake model responses, fake HTTP servers, fixtures, and contract doubles.
- Product UI and default runtime must not depend on local-only mocks, typed user IDs, deterministic planner fallback, failure toggles, or process-level platform tokens.
- Documentation and `.env.example` must separate product runtime configuration from test-only configuration.

## 2026-07-07: Resolve Platform Resources from Connected Accounts

Decision:

Workflow planning should not require users to manually type raw platform identifiers such as GitHub `repoOwner`/`repoName`, LinkedIn `authorUrn`, or Google `spreadsheetId` in normal product flows.

The API should provide the planner with resource context built from connected-account metadata, stored resource catalogs, user defaults, prior Saga runs, artifacts, and user selections. Final execution plans still include concrete worker inputs when the worker/MCP contract requires them, but those inputs are system-resolved.

Reason:

CORTEX AI should behave like modern connected-platform products such as Vercel: once a user connects an account, the product can fetch available resources and let the user choose or confirm targets. Asking for raw identifiers as the primary UX is brittle, unfriendly, and incompatible with the planned chat-first product.

Consequences:

- The planner selects from API-provided resource context; it does not call MCP services or platform APIs to discover resources.
- MCP services or sync jobs may perform authenticated read-only resource discovery and persist catalogs for GitHub repositories, Google spreadsheets/worksheets, and LinkedIn publish-capable identities.
- If one default resource is clear, the planner uses it.
- If multiple resources are possible, the planner returns a clarification that asks the user to choose from human-readable options.
- If no resource exists, the planner asks the user to connect or sync the platform instead of asking for raw IDs.
- Phase 12.6 tests should validate resource-context planning and selection-oriented clarification, not only manual `repoOwner`/`repoName` context.

## 2026-07-07: Emit Canonical Workflow Subsets From the Planner

Decision:

The Phase 12.6 planner emits supported canonical ordered subsets instead of forcing every execution request into the full flagship workflow.

Supported subsets are:

- `fetch_github_context`
- `fetch_github_context -> generate_summary`
- `fetch_github_context -> generate_summary -> publish_linkedin_post`
- `fetch_github_context -> generate_summary -> upsert_google_sheet_row`
- `fetch_github_context -> generate_summary -> publish_linkedin_post -> upsert_google_sheet_row`

Reason:

Users will ask for smaller related actions such as "summarize my GitHub progress" or "summarize and post to LinkedIn." Requiring Google Sheets context for those requests is incorrect and makes the planner feel unreliable. The current worker still requires GitHub context before summary, LinkedIn, or Google Sheets steps, so the planner keeps those dependencies explicit while avoiding unrelated platform requirements.

Consequences:

- The model must return canonical tool actions for execution intents; the planner normalizes known step-id aliases but validates the final plan against the supported subsets.
- GitHub summary-only plans no longer require LinkedIn or Google resources.
- GitHub plus LinkedIn plans no longer require Google Sheet resources.
- Google logging variants still require a resolved Google Sheet target.
- Full flagship requests still return the four-step canonical plan.

## 2026-07-07: Build Planner Resource Context in the API

Decision:

The API will build user-scoped planner resource context before calling `apps/planner`. The resource context is exposed through `GET /me/resources`, passed into `POST /chat/messages`, and built from durable connection metadata, prior Saga run context, and platform artifacts without decrypting platform tokens.

Reason:

The planner must select from resources the authenticated product already knows about, but it must not fetch platform data or handle credentials directly. Keeping resource context in the API preserves the platform boundary and removes raw repo owner/name and spreadsheet ID fields from the normal product UI.

Consequences:

- `packages/orchestrator/src/resource-context.ts` owns the first resource-context builder.
- `apps/api` passes resource context and connected-resource knowledge into planner requests.
- `apps/web` uses chat plus resource selections from `/me/resources` instead of a raw command panel.
- Richer active resource sync through MCP read-only boundaries can be added later without changing the planner contract.

## 2026-07-07: Persist Full-Plan Approval Before Queueing

Decision:

Phase 13 keeps full-plan approval in `apps/api` and Postgres. Generated plans are stored in `generated_plans`, linked to a Saga run, reviewed by the user, and only approved plans are queued into BullMQ. The approval references the exact generated plan version.

Reason:

LangGraph can plan and pause for control flow, but it must not become the execution authority. The durable approval record needs to live beside Saga state, audit data, and generated plans so workers, UI, and future supervisors agree on what the user approved.

Consequences:

- `POST /chat/messages` creates non-executing Saga runs with `context.planReview.required=true`.
- `POST /plans/:planId/approve` records the approving user, timestamp, plan version, and metadata before queueing work.
- Rejection and cancellation persist the decision and cancel the linked non-executing run.
- `POST /runs/:runId/queue` refuses unapproved chat-generated plans.
- Workers refuse to move approval-required runs to `RUNNING` unless the run context is marked approved, protecting against stale or manually inserted queue jobs.
- LinkedIn publish steps receive `approved: true` only as part of persisted full-plan approval or the existing explicit step approval recovery path.

## 2026-07-07: Sync GitHub Repository Catalogs Through MCP

Decision:

The API refreshes connected GitHub repository catalogs through the GitHub MCP read-only endpoint `GET /tools/list-repositories` before building planner resource context. The synced repository list is stored in `user_connections.metadata` and reused until `GITHUB_RESOURCE_SYNC_TTL_MS` expires or the user forces refresh. The web workspace force-refreshes GitHub repositories when an authenticated workspace loads and after GitHub connects, so the product repository selector uses the connected user's real repository catalog immediately.

Reason:

Planner resource context must come from real connected accounts, not placeholder prior-run values such as `example/cortex-ai`. The planner should not call GitHub directly or handle tokens, and the UI should not ask users to type raw repo owners/names when the connected account can provide them.

Consequences:

- `/me/resources` and chat planning can show/select real GitHub repositories after the user connects GitHub.
- The API may decrypt the current user's GitHub token server-side to call the GitHub MCP read-only catalog endpoint, but tokens are not exposed to the planner or UI.
- Product resource sync rejects non-real catalog responses such as explicit mock-mode `source: "mock"` instead of accepting an empty mock catalog as usable data.
- Stale placeholder prior-run GitHub resources are filtered out of planner context.
- Google spreadsheet catalog sync remains future work and should follow the same authenticated read-only MCP/resource-cache pattern.

## 2026-07-09: Serve Phase 14 Dashboards From Authenticated Read Models

Decision:

Phase 14 dashboards are served by `apps/api` through user-scoped read endpoints instead of being assembled only from transient web state. `GET /me/dashboard` aggregates connections, planner resources, recent Saga runs, platform artifacts, generated plans waiting for approval, and conversation history. `GET /me/runs`, `GET /me/artifacts`, and chat conversation endpoints expose the same durable slices separately.

Reason:

The product UI must show real server-side Saga state, approval state, artifacts, and connected-platform context. A dashboard assembled only from the current browser session would hide historical runs, lose approvals after refresh, and reintroduce simulator-style behavior.

Consequences:

- `apps/web` can render a modern chat-first workspace while preserving live Saga graph, event log, retry timeline, and payload inspector panels.
- Dashboard state remains user-scoped through Auth.js session proxy headers and Postgres-backed repositories.
- New dashboard panels update after chat planning, approvals, retries, connection changes, and artifact-producing execution without requiring a browser-only cache to be authoritative.

## 2026-07-09: Store User Knowledge in Postgres With pgvector

Decision:

Phase 15 stores user knowledge in Postgres using pgvector for semantic retrieval. The durable model separates source records, extracted memories, embeddings, audit events, graph entities, graph relations, and platform metric snapshots. The API and worker use the same `KnowledgeRepository`; the API indexes chat turns and retrieves knowledge before planner calls, while the worker triggers a non-blocking knowledge refresh after completed runs.

Embeddings are generated through LangChain JS `OpenAIEmbeddings` when configured. Product runtime does not generate fake embeddings. If the embedding provider is unavailable, source records, memories, and graph records are still stored durably and retrieval falls back to recent records.

Reason:

Chat answers and future planning need user-scoped context from prior workflows, artifacts, conversations, platform snapshots, and user corrections. Keeping this in Postgres preserves the product source-of-truth rule, keeps Redis/BullMQ out of durable knowledge state, and lets users inspect or correct what the system remembers.

Consequences:

- Local Postgres must use a pgvector-capable image.
- Memory and graph records are isolated by `user_id`.
- Planner requests can include retrieved memory/graph context, but side-effecting plans still require full approval.

## 2026-07-09: Use the Deterministic Knowledge Graph for Chat Retrieval and Canvas Inspection

Decision:

The Phase 15 graph is an operational graph stored in `knowledge_entities` and `knowledge_relations`, not a separate UI-only projection. Chat conversations, Saga runs, per-run tools, connected resources, artifacts, memories, milestones, and platform entities are indexed as graph nodes. Relations carry human-readable `description` and `contextSummary` payload fields so both chat retrieval and the UI can use edge context directly.

Rationale:

The user needs to inspect what the system knows and have future chat turns reuse that same deterministic context after the latest index. Keeping the graph in the durable knowledge tables preserves user isolation, lifecycle controls, auditability, and Postgres as the source of truth.

Consequences:

- `GET /knowledge/graph` returns bounded active graph data for the UI.
- `POST /chat/messages` refreshes knowledge and retrieves compact graph facts in addition to vector memory and resource context.
- `KNOWLEDGE_GRAPH_CONTEXT_LIMIT` caps graph facts separately from vector memory context.
- The web Knowledge panel uses `react-force-graph-2d` for a physics-based 2D graph canvas. The first implementation intentionally avoids 3D/WebGL to keep rendering and interaction simpler.
- Side-effecting plan approval and worker execution rules remain unchanged.

## 2026-07-09: Keep Read-Only Connected-Platform Questions Out of Approval Runs

Decision:

Chat questions that only inspect or summarize connected-platform context are answer-only. The API may refresh read-only GitHub context through the user's connected account and pass it as sourced planner knowledge. If the planner still proposes a plan containing only read-only GitHub/system steps, the API converts it into a sourced answer instead of creating a Saga run.

Rationale:

Approval is for external side effects, not for reading connected data. Users should be able to ask about repositories, previous work, commits, runs, memories, and artifacts without approving a workflow run. Publishing to LinkedIn and writing/upserting/logging to Google Sheets still require approval.

Consequences:

- Read-only GitHub questions can call the GitHub MCP read endpoint with the user's connected token.
- Only requests with write/publish/log/update intent become approval-gated generated plans.
- Read-only fallback answers include sources and preserve planner audit metadata in the assistant message payload.
- User-disabled or deleted memories/entities must not be silently reactivated by later indexing.
- Embedding failures are audited/logged and must not roll back successful Saga completion.
- The TypeScript runtime depends on `@langchain/openai` for OpenAI embedding generation instead of maintaining a local HTTP client.

## 2026-07-09: Enforce Current-Platform Actions and Prefer Ready-Made MCP Providers

Decision:

Phase 16 treats the current platform set as a strict execution contract. Supported GitHub, system summary, LinkedIn, and Google Sheets actions are defined in shared TypeScript helpers and validated before plan persistence, approval, queueing, and worker execution.

Ready-made MCP providers should be preferred when they are platform-owned or otherwise production-grade for the required capability. The CORTEX worker/API contract should remain stable, with service adapters mapping upstream MCP tools into CORTEX shared contracts.

Reason:

Generalizing execution increases the risk that an LLM, stale row, or manual queue insertion could introduce an unknown action. Central validation keeps current-platform generalization safe while preserving full approval and idempotency. Ready-made MCP providers reduce custom platform code where a trustworthy provider exists, but they must not leak raw upstream schemas into Saga state or bypass user-owned connection, audit, or approval rules.

Consequences:

- `packages/shared/src/current-platform.ts` is the TypeScript source of truth for supported current-platform execution subsets, side-effect classification, connection requirements, and output summaries.
- `SagaRepository`, API plan review, queues, and `McpWorkflowExecutor` all reject unsupported step/action pairs.
- Plan approval includes connection and scope preflight before queueing.
- `mcp/github` can use GitHub's ready-made upstream MCP server for recent-commit reads when `GITHUB_MCP_PROVIDER=official`, while preserving the CORTEX `get-recent-commits` response shape.
- Google Sheets and LinkedIn remain on current narrow production adapters until a production-grade platform-owned MCP provider can satisfy required user-owned credential, idempotency, and approval semantics.
