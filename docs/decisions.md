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
