# Implementation Plan

## Phase 0: Documentation and Scope

Deliverables:

- Root README.
- Codex guidance in `AGENTS.md`.
- Architecture and implementation docs.
- Initial decisions log.

Exit criteria:

- The MVP workflow, service boundaries, and reliability model are clear.

## Phase 1: Monorepo Scaffold

Deliverables:

- `apps/api`
- `apps/worker`
- `apps/planner`
- `apps/web`
- `mcp/github`
- `mcp/linkedin`
- `mcp/google`
- `packages/shared`
- `infra/docker-compose.yml`

Initial stack:

- Node.js and TypeScript for the NestJS API, workers, shared schemas, and MCP services.
- Python for planner.
- Next.js for the simulator UI.
- Postgres and Redis for local infrastructure.

Exit criteria:

- All apps start locally.
- Shared package builds.
- Health checks pass.

## Phase 2: Shared Contracts

Deliverables:

- Zod schemas for TypeScript services.
- Matching Pydantic models for planner responses.
- Event names and status enums.
- Shared JSON fixtures for cross-language contract tests.

Core models:

- `UserCommand`
- `ExecutionPlan`
- `ExecutionStep`
- `SagaRun`
- `SagaStep`
- `RetryPolicy`
- `StepResult`
- `FailureMode`
- `PlatformArtifact`

Exit criteria:

- Invalid planner JSON is rejected before jobs are enqueued.
- TypeScript and Python contract fixtures match.

## Phase 3: Database and Saga State

Deliverables:

- Postgres migrations.
- Saga repository/data-access layer.
- Run and step state transitions.
- Idempotency key persistence.
- Outbox event table.
- Phase 3 state-only mock execution path for validating persisted transitions before BullMQ workers exist.

Exit criteria:

- A run can be created, planned, stepped through, and completed using mocked execution.

## Phase 4: Mock MCP Servers

Deliverables:

- Mock GitHub commit reader.
- Mock LinkedIn draft/publish service.
- Mock Google Sheets upsert service.
- Failure simulation flags.
- Local mock inspection/reset endpoints for repeatable manual testing.

Exit criteria:

- The flagship workflow runs end to end without real external credentials.
- LinkedIn rate-limit and auth failure modes can be simulated.

## Phase 5: Worker Execution and Retries

Deliverables:

- BullMQ queues.
- Worker processes.
- Retry policies with exponential backoff.
- Dead-letter handling.
- Job IDs derived from idempotency keys.

Queue names:

- `github.read`
- `linkedin.publish`
- `google.sheet`
- `saga.control`

Exit criteria:

- If LinkedIn fails retryably, GitHub and Google steps remain complete.
- Google Sheet writes do not duplicate on retry.
- Saga status reflects partial completion and retry state.

## Phase 6: Simulator UI

Deliverables:

- Command input.
- Saga graph visualization.
- Platform cards.
- Event log.
- Retry timeline.
- Retry and approval controls.
- Payload inspector.

Exit criteria:

- UI reflects real server-side run status.
- User can run the flagship workflow and inspect retry or waiting states.

Implemented status:

- `apps/web` provides the Phase 6 simulator dashboard.
- The simulator submits `POST /commands`, streams `GET /runs/:runId/events`, polls `GET /runs/:runId`, can manually retry eligible steps, and can approve a blocked LinkedIn publish step.
- `apps/api` streams run events from the Postgres outbox table. LinkedIn failure simulation is no longer part of the product UI after Phase 11.

## Phase 7: Real GitHub Integration

Deliverables:

- GitHub OAuth or token configuration.
- Repository metadata fetch.
- Recent commit fetch.
- Rate-limit handling.
- Artifact links.

Exit criteria:

- A real repo can be summarized from recent commit data.
- GitHub fetch results are cached per run.

Implemented status:

- `mcp/github` supports `GITHUB_INTEGRATION_MODE=real` using the GitHub REST API.
- Real mode fetches repository metadata and recent commits, maps rate-limit/auth/validation errors into the shared error contract, and returns artifact links.
- After Phase 11, real mode is the default runtime mode; mock mode is explicit test/local-contract configuration only.
- The current `GITHUB_TOKEN` path is for local developer smoke tests only. It is not the production multi-user auth model.
- The existing worker path stores the GitHub response as the durable `recent_commits` artifact and reuses completed GitHub output during downstream retries.

## Phase 7.5: User Connections and OAuth Foundation

Deliverables:

- User connection model for external platforms.
- OAuth initiation and callback endpoints for GitHub first, then Google and LinkedIn as the initial direct API foundation.
- Durable connection metadata in Postgres.
- Encrypted token storage or integration with a managed secrets vault.
- Token refresh/revocation handling where the platform supports it.
- Connection health/status endpoint for the simulator.
- Worker credential resolution by `userId` and platform before calling MCP services.

Exit criteria:

- A user can connect their own GitHub account.
- The GitHub MCP real adapter can be called with that user's token instead of a process-level `GITHUB_TOKEN`.
- Saga runs use user-scoped credentials and move to `WAITING_FOR_USER` when a required connection is missing or expired.
- Environment tokens remain allowed only for local development and non-production smoke tests.

Implemented status:

- `user_connections` and `oauth_connection_states` tables are added for connection metadata and OAuth CSRF state.
- `apps/api` exposes `GET /connections`, legacy direct platform OAuth start/callback endpoints, `GET /connections/:connectionId/health`, and `DELETE /connections/:connectionId`.
- GitHub OAuth access tokens are encrypted with `CONNECTION_TOKEN_ENCRYPTION_KEY` before storage.
- `apps/worker` resolves GitHub credentials by Saga `userId` and forwards the user token to `mcp/github`.
- `mcp/github` accepts a per-request GitHub token via `Authorization: Bearer <token>` and still supports local env-token fallback.
- `apps/web` includes a GitHub connection panel for connection status, refresh, and revoke. After Phase 10, product connection starts use Auth.js provider sign-in in the web app.
- `GITHUB_REQUIRE_USER_CONNECTION=true` enforces user-owned GitHub connections and moves missing credentials into recoverable auth-required Saga state.

## Phase 8: Real Google Sheets Integration

Deliverables:

- Google OAuth configuration.
- Spreadsheet and worksheet configuration.
- Milestone row upsert.
- Duplicate detection by workflow or milestone ID.

Exit criteria:

- Re-running or retrying the workflow updates or reuses the same row instead of appending duplicates.

Implemented status:

- `apps/api` exposes the legacy direct Google OAuth start/callback through `POST /connections/google/oauth/start` and `GET /connections/google/oauth/callback`.
- Google access and refresh tokens are encrypted in `user_connections` with the existing connection repository.
- `apps/worker` resolves the user's Google connection by Saga `userId`, refreshes expiring access tokens when a refresh token is available, and forwards the current token to `mcp/google`.
- `mcp/google` supports `GOOGLE_INTEGRATION_MODE=real` and upserts rows through the Google Sheets API.
- Real Google Sheets upsert reads the worksheet by `workflow_id`, updates the existing row when present, and appends only when no matching workflow row exists.
- The simulator includes a Google connection action and sends the configured Sheet ID into the Saga plan. After Phase 10, product connection starts use Auth.js provider sign-in in the web app.
- `GOOGLE_REQUIRE_USER_CONNECTION=true` enforces user-owned Google credentials and moves missing credentials into recoverable auth-required Saga state.

## Phase 9: LinkedIn Integration

Deliverables:

- LinkedIn OAuth configuration.
- Draft mode.
- Publish mode behind explicit approval.
- Scope and permission checks.
- Rate-limit and auth error mapping.

Exit criteria:

- LinkedIn post can be generated safely in draft mode.
- Publishing is gated by user approval until production readiness is proven.

Implemented status:

- `apps/api` exposes the legacy direct LinkedIn OAuth start/callback through `POST /connections/linkedin/oauth/start` and `GET /connections/linkedin/oauth/callback`.
- LinkedIn access and refresh tokens, when returned by LinkedIn, are encrypted in `user_connections` with the existing connection repository.
- `apps/worker` resolves the user's LinkedIn connection by Saga `userId`, checks for `w_member_social`, refreshes expiring tokens when a refresh token is available, and forwards the current token and author URN to `mcp/linkedin`.
- After Phase 11, `mcp/linkedin` defaults to real publish mode; mock publish mode is explicit test/local-contract configuration only.
- Real LinkedIn publish calls `POST /rest/posts`, maps auth/rate-limit/validation errors into the shared error contract, and stores successful publish artifacts.
- Real LinkedIn publish requires a Saga step input approval flag. The API exposes `POST /runs/:runId/steps/publish_linkedin_post/approve` to persist approval and enqueue the retry.
- The simulator includes a LinkedIn connection action and an approval action when a publish step returns `LINKEDIN_APPROVAL_REQUIRED`. After Phase 10, product connection starts use Auth.js provider sign-in in the web app.
- `LINKEDIN_REQUIRE_USER_CONNECTION=true` enforces user-owned LinkedIn credentials and moves missing credentials into recoverable auth-required Saga state.

## Phase 10: Auth.js Sessions and Product User Model

Deliverables:

- Auth.js session support in the Next.js web app with Google, GitHub, LinkedIn, and email-password sign-in.
- Durable app user model with globally unique normalized primary email as the account identity proof.
- Account creation rules where the first successful sign-in method sets the user's primary email.
- Provider account linking rules that first resolve an already-linked provider account, then fall back to matching verified provider email to an existing primary email only when the provider account is not already linked.
- Provider sign-in flows that request consent only for the selected provider and create or refresh that provider's connection when the granted scopes include platform access.
- Email-password sign-in that creates the same durable user type without creating any platform connection until the user connects one.
- Connection rules that allow a signed-in user to connect a provider account whose email differs from their primary email, while storing that provider email only as connection metadata.
- Uniqueness rules that prevent the same Google, GitHub, or LinkedIn provider account from being connected to another CORTEX user until it is disconnected from the current user.
- Migration from existing `userId` ownership to durable app users, with legacy runs and connections mapped to the new user record.
- Authenticated API access through the web app session boundary.
- Migration path from manually typed simulator `userId` to session-derived user identity.
- Connection ownership enforced from the authenticated user, not request body input.

Exit criteria:

- A local user can sign in with Google, GitHub, LinkedIn, or email-password without manually typing `userId`.
- Signing in with Google/GitHub/LinkedIn asks only for that provider's OAuth consent and records the provider account under the same user when the provider email is verified.
- The first sign-in email becomes the user's primary email. Later connected provider emails do not replace or become the primary email.
- Signing in with a provider account that is already linked resolves to the owning CORTEX user even if that provider email differs from the user's primary email.
- Signing in with an unlinked provider that has the user's verified primary email links to the existing CORTEX user instead of creating a duplicate user.
- The database rejects duplicate users with the same normalized primary email.
- The database rejects connecting the same provider account, such as the same Google account/email, to multiple CORTEX users until it is disconnected from the current user.
- A user who signs in with email-password can later connect Google, GitHub, and LinkedIn from account settings, and those connections attach to the same primary-email user.
- A signed-in user can create Saga runs using the session-derived user identity.
- The API rejects user-scoped reads/writes that do not belong to the authenticated user.
- Existing platform connections and Saga runs are associated with durable user records.

Implemented status:

- `app_users`, `auth_provider_accounts`, and `user_password_credentials` tables are added for durable product identity.
- The web app uses Auth.js with Google, GitHub, LinkedIn, and email-password credentials.
- Product OAuth provider client IDs, client secrets, scopes, and Auth.js callback URLs are configured for `apps/web`, not `apps/api`.
- The older `apps/api` OAuth start/callback endpoints remain only for transitional direct API smoke tests.
- Auth.js sessions carry the durable CORTEX user ID and primary email.
- The web app proxies product API calls through `/api/cortex/*`, verifies the Auth.js session, and signs session headers for `apps/api`.
- `apps/api` exposes `GET /me` and `GET /me/connections`, trusts signed session proxy headers, and rejects cross-user run/connection access when a session user is present.
- Product UI run creation and connection management no longer require manually typing `userId`.
- Legacy direct API calls with explicit `userId` remain available for transitional tests and older smoke scripts.

## Phase 11: Real Runtime Cutover and Mock Retirement

Deliverables:

- Remove mock execution endpoints from the primary product path.
- Require real connected accounts for GitHub, Google, and LinkedIn workflow execution.
- Replace runtime mock MCP defaults with real adapter defaults for product execution.
- Keep test doubles only inside automated tests and local contract tests.
- Remove simulator failure toggles from the user-facing product UI.

Exit criteria:

- A workflow run uses real GitHub, Google, and LinkedIn adapters for the current user's connected accounts.
- Product runtime does not depend on mock MCP responses or manually simulated failures.
- Tests still cover retry, auth, rate-limit, and idempotency behavior using isolated fakes or controlled test servers.

Implemented status:

- `McpWorkflowExecutor` is the worker/API runtime executor name; old `MockMcp...` exports remain only as compatibility aliases for tests and legacy imports.
- Worker execution requires user-owned GitHub, Google, and LinkedIn connections by default. Setting `*_REQUIRE_USER_CONNECTION=false` is an explicit test/local-contract override.
- `mcp/github`, `mcp/google`, and `mcp/linkedin` default to real adapter mode. Setting `*_INTEGRATION_MODE=mock` is an explicit test/local-contract override.
- Legacy API mock execution and failure simulation endpoints require `ENABLE_LEGACY_MOCK_ENDPOINTS=true`; otherwise they are disabled in product runtime.
- MCP `/mock/*` inspection, reset, and failure routes require `ENABLE_MCP_MOCK_ENDPOINTS=true`; otherwise they are disabled in product runtime.
- The web workflow workspace no longer exposes LinkedIn failure toggles, no longer calls `POST /simulate/failure`, and no longer shows simulator/mock labels in the primary product header.

## Phase 12: OpenAI-Backed Planner and Chat Intent Router

Deliverables:

- OpenAI-first LLM provider adapter in the Python planner.
- Chat intent router that classifies messages as answer-only, execution-plan, clarification, or unsupported.
- Planner endpoint that converts natural-language action requests into validated execution plans.
- Answer synthesis path for knowledge questions using retrieved user knowledge, prior runs, artifacts, and read-only connected-platform snapshots.
- Tool catalog for the current platforms: GitHub, LinkedIn, Google Sheets, and system summarization.
- Structured plan validation, repair/retry, and deterministic fallback for unsupported or malformed planner output.
- Planner and answer audit records that store prompts, model metadata, validated plan summaries, answer sources, and rejection reasons without leaking secrets.

Exit criteria:

- Chat messages route to either answer synthesis or plan generation instead of always using the deterministic flagship fallback.
- The planner can produce valid plans for the flagship workflow and related GitHub/LinkedIn/Google Sheets variants.
- The assistant can answer supported questions about prior runs, artifacts, user memories, and available connected-platform data with source references.
- Invalid or unsupported plans are rejected before any worker job is enqueued.

## Phase 13: Full-Plan Review and Approval

Deliverables:

- Persisted plan review state before execution.
- API endpoints for plan preview, plan approval, plan rejection, and plan cancellation.
- UI view that shows planned steps, required connections, side-effect risk, estimated outputs, and approval controls.
- Worker queue gating so no external side-effecting step runs until the full plan is approved.
- Read-only knowledge refreshes for answer intents are authenticated, audited, and labeled with freshness and source metadata.
- Audit logs for who approved a plan and which plan version was approved.

Exit criteria:

- A user can submit a query, inspect the generated plan, approve it, and then watch execution begin.
- No write, publish, update, or other external side effect executes before full-plan approval.
- Answer-only chat can perform authenticated read-only retrieval or refresh without creating a Saga execution run.
- Re-planning creates a new plan version and cannot silently execute an older unapproved plan.

## Phase 14: Chat-First Product UI and Control Dashboards

Deliverables:

- Replace the simulator-first screen with a chat-first workspace.
- Conversation timeline with user messages, sourced assistant answers, generated plans, approvals, execution progress, and final artifacts.
- Dashboards for active runs, historical runs, connected accounts, approval queue, retry/waiting states, and platform artifacts.
- Connection management views for GitHub, Google, and LinkedIn.
- Knowledge Q&A views that show answer sources, linked artifacts, relevant previous runs, platform snapshots, and freshness labels.
- Operational clarity views that preserve the current Saga graph, event log, payload inspector, and retry timeline as advanced panels.

Exit criteria:

- A user can ask knowledge questions and run workflows from chat while still having clear control over plans, approvals, retries, connections, and artifacts.
- The UI is user-centric and does not require understanding internal mock/simulator concepts.
- All visible progress is backed by server-side Saga state and events.

## Phase 15: User Knowledge Graph and Vector Memory with Postgres pgvector

Deliverables:

- Enable pgvector in local Postgres.
- Tables for conversations, messages, extracted memories, memory embeddings, memory audit events, knowledge entities, knowledge relations, source records, and platform metric snapshots.
- Knowledge graph model for users, connected accounts, repositories, commits, LinkedIn posts, Google Sheets rows, Saga runs, steps, artifacts, user preferences, and important professional milestones.
- Automatic memory and graph extraction from conversations, completed runs, user corrections, platform artifacts, and read-only platform refreshes.
- Embedding generation through the OpenAI provider adapter.
- Semantic retrieval over memories, artifacts, conversation turns, and graph nodes using pgvector.
- Knowledge query service that supports chat answers about previous flows and connected-platform data, including questions like metrics, status, history, and "what happened last time" queries.
- Controls to view, edit, delete, disable, merge, and re-index memories and graph-derived knowledge.

Exit criteria:

- The planner can use relevant user memories and graph context when generating a plan.
- The assistant can answer user questions over previous runs, artifacts, connected-platform snapshots, and stored knowledge with source references.
- User memories, graph entities, embeddings, and platform snapshots are isolated by authenticated user.
- Users can inspect, correct, delete, and disable automatically stored memories and graph-derived knowledge.
- Memory and graph retrieval improve repeated workflow planning and knowledge answers without bypassing plan approval for side-effecting actions.

## Phase 16: General Current-Platform Agent Execution

Deliverables:

- Generalize execution beyond the single flagship plan while staying limited to GitHub, LinkedIn, and Google Sheets.
- Expand shared contracts for supported current-platform actions and required inputs.
- Add connection preflight checks for all plan steps before approval.
- Add artifact and result summaries suitable for chat responses.
- Feed successful execution artifacts and read-only platform snapshots back into the user knowledge graph.
- Add graceful unsupported-request handling when a user asks for platforms or actions outside current coverage.

Exit criteria:

- Users can ask varied professional workflow queries that combine the current platforms.
- Users can ask varied knowledge questions about the current platforms without triggering side-effecting execution.
- The planner produces only supported tool calls and the executor refuses unknown actions.
- Every external side effect still uses stable idempotency keys, durable Saga state, and full-plan approval.

## Phase 17: Hardening, Observability, and Deployment

Deliverables:

- Structured logs.
- Run ID and user ID trace correlation.
- Metrics for planner failures, answer quality, approvals, retries, terminal failures, memory extraction, knowledge refreshes, and platform errors.
- Production environment configuration.
- Deployment docs for managed Postgres, Redis, secrets, Auth.js, OpenAI, and platform OAuth apps.

Exit criteria:

- The real-integrated, chat-first, knowledge-enabled product can be deployed with managed infrastructure.
- Operators can trace a user request from chat message to answer sources or plan, approval, worker jobs, platform calls, memory writes, knowledge graph updates, and final artifacts.
