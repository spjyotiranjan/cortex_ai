# Implementation Plan

## Phase 0: Documentation and Scope

Deliverables:

- Root README.
- Codex guidance in `AGENTS.md`.
- Architecture and implementation docs.
- Initial decisions log.

Exit criteria:

- The MVP workflow, service boundaries, and reliability model are clear.

## Production-Parity Rule for Phase 12.7+

From Phase 12.7 onward, every implementation must be production-parity runtime code.

Rules:

- Local development, staging, and production must use the same runtime implementation path.
- Environment-specific differences are allowed only through env/config values such as service URLs, credentials, OAuth app IDs, model names, feature flags, sandbox accounts, and local Postgres/Redis endpoints.
- Do not add local-only product logic, deterministic stand-ins, fake adapters, simulator-only flows, or temporary endpoints that are expected to be replaced later for production.
- Test doubles, fake model responses, and fake platform responses are allowed only inside automated tests, contract tests, or clearly isolated test harnesses.
- If a capability cannot be implemented as production-parity yet, keep it documented as future work instead of shipping a local runtime substitute.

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
- The current `GITHUB_TOKEN` path is for isolated local adapter smoke tests only. It is not the product multi-user auth model.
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
- Environment tokens remain allowed only for isolated adapter smoke tests or test harnesses, not normal product-path local runs.

Implemented status:

- `user_connections` and `oauth_connection_states` tables are added for connection metadata and OAuth CSRF state.
- `apps/api` exposes `GET /connections`, legacy direct platform OAuth start/callback endpoints, `GET /connections/:connectionId/health`, and `DELETE /connections/:connectionId`.
- GitHub OAuth access tokens are encrypted with `CONNECTION_TOKEN_ENCRYPTION_KEY` before storage.
- `apps/worker` resolves GitHub credentials by Saga `userId` and forwards the user token to `mcp/github`.
- `mcp/github` accepts a per-request GitHub token via `Authorization: Bearer <token>` and still supports env-token fallback only for isolated adapter smoke tests.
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
- Structured plan validation and repair for model output, with explicit fail-closed behavior for missing, unsupported, or malformed planner output in product runtime.
- Planner and answer audit records that store prompts, model metadata, validated plan summaries, answer sources, and rejection reasons without leaking secrets.

Exit criteria:

- Chat messages route to either answer synthesis or plan generation instead of always using the deterministic flagship fallback.
- The planner can produce valid plans for the flagship workflow and related GitHub/LinkedIn/Google Sheets variants.
- The assistant can answer supported questions about prior runs, artifacts, user memories, and available connected-platform data with source references.
- Invalid or unsupported plans are rejected before any worker job is enqueued.

Current status as of 2026-07-07:

- The API, web, database, shared TypeScript contracts, and chat persistence surfaces for Phase 12 remain in place.
- `apps/planner` has been rebuilt for Phase 12.6 as a small FastAPI, LangGraph, LangChain, and Pydantic module. Planner HTTP endpoints are available when planner dependencies are installed and the service is running.
- The rebuilt planner must require OpenAI-backed LangChain `ChatOpenAI` calls in product runtime. Missing `OPENAI_API_KEY`, provider failures, malformed JSON, unsupported actions, or missing required tool inputs must fail closed with explicit planner errors.
- Product runtime must not include deterministic fallback behavior. Tests may use fake LangChain model responses only.
- Shared TypeScript and Python contracts cover chat intents, sourced answers, tool catalog entries, planner audits, planner requests/responses, and API chat message responses.
- `apps/api` exposes `POST /chat/messages`, persists conversations/messages/audits/generated plans, builds user-scoped resource context for the planner, and creates a Saga run in `READY` state for execution-plan intents without enqueueing worker jobs.
- `apps/web` has a chat-first workspace entry point that shows sourced answers, clarification/unsupported responses, generated plans, resource selections, and the current Saga graph workspace.
- Phase 12 answer retrieval is currently based on persisted prior Saga runs, platform artifacts, and connected-account resource context. pgvector memories, knowledge entities, platform snapshots, and full approval endpoints remain Phase 13-15 work.

## Phase 12.5: LangGraph Planner Runtime Refactor

Deliverables:

- Replace the planner's manual route handler internals with a LangGraph state graph.
- Keep FastAPI as the planner HTTP shell and preserve current endpoints for API compatibility.
- Add conversation-scoped planner thread state keyed by `conversationId`.
- Preserve pending action requests across clarification turns so a user can select or confirm missing platform resources, defaults, or intent details in the next message.
- Keep OpenAI as the required product provider path, with deterministic routing available only as an explicit local contract-test escape hatch.
- Define the approval-interrupt and execution-supervision graph route before Phase 13 implementation.
- Document that LangGraph owns planning, approval control, answer synthesis, and execution supervision, but not external platform side effects.

Exit criteria:

- `POST /chat/messages` can route through planner `POST /chat/route` backed by LangGraph.
- A missing-context workflow request can ask a clarification question, then produce a plan when the user answers in the same conversation.
- LangGraph output still validates against `PlannerChatResponse`.
- The graph cannot call MCP write/publish endpoints or enqueue BullMQ jobs directly.
- Docs make clear that Postgres Saga state remains the source of truth and LangGraph checkpoints are planner/control state.

Current status:

- The previous Phase 12.5 implementation was removed because the planner module became too complex for the current product stage.
- Phase 12.6 now replaces the Phase 12.5 implementation path with a smaller LangGraph/LangChain planner rebuild.

## Phase 12.6: Simplified LangGraph/LangChain Planner Rebuild

Deliverables:

- Recreate `apps/planner` as a small FastAPI service backed by LangGraph and LangChain.
- Keep the existing HTTP compatibility surface: `GET /health`, `GET /tools/catalog`, `POST /chat/route`, `POST /plan`, and `POST /answer`.
- Keep the planner module intentionally small:
  - `main.py`: FastAPI app and endpoint wiring.
  - `models.py`: Pydantic models matching the shared TypeScript planner/chat contracts.
  - `graph.py`: LangGraph graph and node functions.
  - `llm.py`: LangChain `ChatOpenAI` setup and structured-output calls.
  - `tools.py`: supported tool catalog, canonical plan helpers, and validation.
  - `tests/test_planner.py`: planner contract and graph behavior tests.
  - `requirements.txt`: planner Python dependencies.
- Remove deterministic fallback from product and test design. Tests should mock LangChain model responses, not use a product fallback parser.
- Support both source-backed user knowledge answers and safe source-less general answers, such as simple arithmetic.
- Generate execution plans only for supported current-platform workflows.
- Build supported current-platform workflow variants as canonical ordered subsets instead of forcing every request into the full flagship plan.
- Resolve required platform resources from API-provided connected-account context, prior run context, stored defaults, and resource catalogs instead of requiring users to manually type raw identifiers.
- Preserve minimal conversation-scoped clarification state through LangGraph checkpointer state keyed by `userId + conversationId`.

Canonical execution-plan output:

```text
fetch_github_context      github    get_recent_commits
generate_summary          system    generate_milestone_summary
publish_linkedin_post     linkedin  publish_post
upsert_google_sheet_row   google    upsert_milestone
```

Planner rules:

- The planner must never call MCP services, enqueue BullMQ jobs, mutate Postgres Saga state, or perform platform side effects.
- Execution-plan output must match `PlannerChatResponse` and `ExecutionPlan` contracts before returning to `apps/api`.
- Execution plans may be one of the supported canonical subsets:
  - `fetch_github_context`
  - `fetch_github_context -> generate_summary`
  - `fetch_github_context -> generate_summary -> publish_linkedin_post`
  - `fetch_github_context -> generate_summary -> upsert_google_sheet_row`
  - `fetch_github_context -> generate_summary -> publish_linkedin_post -> upsert_google_sheet_row`
- The planner must not require unrelated platform resources for smaller variants. A GitHub summary request should not ask for Google Sheet context, and a GitHub plus LinkedIn request should not ask for Google Sheet context.
- GitHub execution steps still require concrete `repoOwner`, `repoName`, and `branch` before workers run, but those values should be resolved from connected GitHub repositories, user defaults, prior runs, or a user selection. `branch` defaults to the repository default branch when known, otherwise `main`.
- LinkedIn plans must include `visibility: "PUBLIC"` and `approved: false`; author identity and publish capability come from the connected LinkedIn account metadata, not manual user input.
- Google execution steps should resolve the target spreadsheet and worksheet from connected Google resource catalogs, user defaults, prior runs, or a user selection. Raw `spreadsheetId` entry is a fallback only when no catalog/default exists.
- If platform resources are missing or ambiguous, the planner returns `clarification` with a selection-oriented question or a connect/sync instruction. It should not ask the user to type `repoOwner`, `repoName`, `authorUrn`, or `spreadsheetId` when the system can fetch or already has those resources.
- Unsupported platforms or destructive actions must return `unsupported`, not a best-effort plan.
- Missing required execution context must return `clarification`, but the expected resolution path is connected-resource discovery, stored defaults, or user selection rather than manual raw identifier entry.

Exit criteria:

- `POST /chat/route` answers `what is 4 + 5` with `intent: "answer"` and no generated plan.
- A source-backed knowledge question returns answer sources when `knowledge` is provided.
- The flagship workflow with resolved connected-resource context returns the canonical worker-compatible plan.
- Related GitHub summary and GitHub plus LinkedIn variants return canonical worker-compatible subsets without asking for unrelated platform resources.
- If multiple GitHub repositories, Google spreadsheets, or LinkedIn-capable identities are possible, the planner asks the user to choose or confirm the target and can produce a plan after a follow-up in the same conversation.
- Unsupported or destructive requests return `unsupported`.
- Malformed model output and missing OpenAI configuration fail closed.
- `npm run test:planner`, `npm run test`, `npm run typecheck`, and `npm run build` pass.
- Phase 13 remains blocked until Phase 12.6 and Phase 12.7 pass these checks.

## Phase 12.7: Production-Parity Runtime Cleanup

Purpose:

- Remove or isolate local-level development/testing runtime paths before the product moves into full-plan approval and broader chat-first execution.
- Ensure future phases do not rely on code that works locally but would need to be replaced for production.

Deliverables:

- Audit product runtime code, docs, env examples, and UI flows for local-only or replace-later paths, including legacy mock endpoints, simulator-only command panels, direct API OAuth smoke endpoints, process-level platform tokens, explicit mock modes, failure toggles, deterministic planner fallback, and any typed `userId` product inputs.
- Add or verify the production resource-catalog path for connected platforms: GitHub repositories/default branches, Google spreadsheets/worksheets, LinkedIn publish-capable identities/capabilities, and user-selected defaults. These resources should be fetched through authenticated read-only platform boundaries, stored durably or refreshed on demand, and passed to the planner as resource context.
- Replace normal product raw-input fields for repo owner/name, LinkedIn author identity, and Google spreadsheet IDs with resource selection/confirmation flows where those resources are available.
- For each local-only path, choose exactly one outcome:
  - Replace it with the production-parity implementation and keep local behavior controlled by env/config.
  - Move it into automated tests, contract tests, fixtures, or a clearly isolated test harness.
  - Remove it if it is no longer required.
  - Leave it documented as future work if the production implementation belongs to a later phase.
- Update `docs/repo-map.md`, `docs/local-development.md`, `docs/integration-notes.md`, `docs/testing-strategy.md`, and `.env.example` so product runtime env and test-only env are clearly separated.
- Verify the normal local stack runs through the same product code paths expected in staging/production, with only env-level differences.
- Add guardrails where useful so mock/test-only surfaces cannot be reached accidentally from the product UI or default runtime.

Exit criteria:

- Normal local manual testing uses Auth.js sessions, real connected accounts, OpenAI-backed planner calls, API-owned generated plans, Postgres Saga state, BullMQ workers, and MCP service boundaries through the production path.
- No later phase depends on a local-only runtime implementation that is expected to be swapped out for production.
- Test doubles and fake platform/model responses exist only in tests or explicitly isolated contract harnesses.
- Remaining deferred capabilities are documented as planned product work, not hidden behind local substitutes.

Implemented status:

- `packages/orchestrator/src/resource-context.ts` builds user-scoped planner resource context from durable connection metadata, prior Saga run contexts, and platform artifacts without decrypting tokens or exposing secrets.
- `mcp/github` exposes `GET /tools/list-repositories` as a read-only repository catalog endpoint for the connected user's token.
- `apps/api` exposes `GET /me/resources` and `GET /me/resources/:platform`, refreshes stale GitHub repository metadata through the GitHub MCP boundary before building resource context, rejects non-real mock GitHub catalog responses for product sync, passes resource context into `POST /chat/messages`, and adds connected-resource knowledge sources for answer-only chat.
- `apps/web` removed the normal product raw command panel for repo owner/name and Google Sheet ID. The primary workflow path is chat plus resource selection from `GET /me/resources`; the workspace force-refreshes GitHub repositories on authenticated load and after GitHub connects so the repository dropdown is populated from the connected user's real GitHub account.
- Legacy mock endpoints and MCP mock inspection routes remain disabled by default and require explicit test/local-contract flags.
- Direct API OAuth endpoints and `POST /commands` remain documented as legacy/direct smoke-test surfaces, not the product web path.
- Active Google spreadsheet catalog sync remains future product work. The current Phase 12.7 path actively syncs GitHub repositories and otherwise uses already-durable connection metadata, prior run context, and artifacts.

## Phase 13: Full-Plan Review and Approval

Deliverables:

- Persisted plan review state before execution.
- API endpoints for plan preview, plan approval, plan rejection, and plan cancellation.
- LangGraph approval interrupt route that pauses after plan generation and resumes only from an API-persisted approval decision.
- UI view that shows planned steps, required connections, side-effect risk, estimated outputs, and approval controls.
- Worker queue gating so no external side-effecting step runs until the full plan is approved.
- Read-only knowledge refreshes for answer intents are authenticated, audited, and labeled with freshness and source metadata.
- Audit logs for who approved a plan and which plan version was approved.

Exit criteria:

- A user can submit a query, inspect the generated plan, approve it, and then watch execution begin.
- No write, publish, update, or other external side effect executes before full-plan approval.
- Answer-only chat can perform authenticated read-only retrieval or refresh without creating a Saga execution run.
- Re-planning creates a new plan version and cannot silently execute an older unapproved plan.

Implemented status:

- `infra/postgres/migrations/005_plan_review.sql` extends `generated_plans` with approval, rejection, cancellation, actor, reason, and metadata fields.
- `ChatRepository` owns generated-plan preview and decision state. New plans in the same conversation supersede older still-generated plans and increment the conversation plan version.
- `POST /chat/messages` creates a linked Saga run with `context.planReview.required=true`; it still does not enqueue worker jobs.
- `GET /plans/:planId` previews the exact user-owned generated plan version, linked Saga run, required connections, side-effecting steps, and expected outputs.
- `POST /plans/:planId/approve` persists approval for the exact generated plan version, records approval metadata on the run, patches LinkedIn publish steps with full-plan approval metadata, and enqueues `saga.control`.
- `POST /plans/:planId/reject` and `POST /plans/:planId/cancel` persist the user decision and cancel the linked non-executing Saga run.
- `POST /runs/:runId/queue` refuses to queue chat-generated plans until their generated-plan record is approved.
- `McpWorkflowExecutor.ensureRunIsRunning` refuses to execute any run whose `context.planReview.required` flag is true unless the run context is marked approved, protecting against stale or manually inserted queue jobs.
- `apps/web` shows a plan-review panel with step preview, required connections, side-effect risk, expected outputs, and approve/reject/cancel controls.
- Answer-only chat still returns sourced or safe source-less answers without creating Saga execution runs. Active read-only platform refresh remains future work for the knowledge/memory phases.

## Phase 14: Chat-First Product UI and Control Dashboards

Deliverables:

- Replace the simulator-first screen with a chat-first workspace.
- Conversation timeline with user messages, sourced assistant answers, generated plans, approvals, execution progress, and final artifacts.
- Dashboards for active runs, historical runs, connected accounts, approval queue, retry/waiting states, and platform artifacts.
- Connection management views for GitHub, Google, and LinkedIn.
- Knowledge Q&A views that show answer sources, linked artifacts, relevant previous runs, platform snapshots, and freshness labels.
- Operational clarity views that preserve the current Saga graph, event log, payload inspector, and retry timeline as advanced panels.

Implemented:

- `apps/api` exposes `GET /me/dashboard`, `GET /me/runs`, `GET /me/artifacts`, `GET /chat/conversations`, and `GET /chat/conversations/:conversationId` as authenticated, user-scoped read models backed by Postgres Saga, artifact, generated-plan, connection, resource-context, and chat tables.
- `apps/web` renders a dark, glass-style command center with dashboard views on the left and chat on the right. The dashboard shows one active view at a time and switches between connected sources plus discovered data, approval queue, artifacts, conversation history, recent runs, and operations panels.
- Selecting a recent run opens a workspace canvas where Saga tool steps are rendered as connected draggable nodes backed by the selected run's persisted step state.
- Approving a generated plan automatically switches the dashboard to the run canvas and selects the approved run; executing run transitions also focus the run canvas once for that run. Canvas nodes use distinct visual states for active, completed, retrying, waiting, failed, and muted tool steps.
- Chat plan review actions switch the dashboard to the approval queue; both chat plan cards and approval queue entries provide direct approve actions that open the selected run in the run canvas after approval.
- Dashboard refreshes are triggered after chat plan generation, plan approval/rejection/cancellation, manual retries, step approval, connection callbacks, and connection revocation.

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
- Embedding generation through the LangChain OpenAI embeddings adapter.
- Semantic retrieval over memories, artifacts, conversation turns, and graph nodes using pgvector.
- Knowledge query service that supports chat answers about previous flows and connected-platform data, including questions like metrics, status, history, and "what happened last time" queries.
- Controls to view, edit, delete, disable, merge, and re-index memories and graph-derived knowledge.

Exit criteria:

- The planner can use relevant user memories and graph context when generating a plan.
- The assistant can answer user questions over previous runs, artifacts, connected-platform snapshots, and stored knowledge with source references.
- User memories, graph entities, embeddings, and platform snapshots are isolated by authenticated user.
- Users can inspect, correct, delete, and disable automatically stored memories and graph-derived knowledge.
- Memory and graph retrieval improve repeated workflow planning and knowledge answers without bypassing plan approval for side-effecting actions.

Implemented:

- `infra/postgres/migrations/006_knowledge_memory.sql` enables pgvector and adds user-scoped source records, memories, memory embeddings, memory audit events, knowledge entities, knowledge relations, and platform metric snapshots.
- Local Postgres now uses the `pgvector/pgvector:pg16` image so local and production-like runs can apply the same pgvector migration.
- `packages/orchestrator/src/knowledge-repository.ts` owns deterministic source indexing, conservative memory/entity extraction, graph relation/snapshot upserts, semantic search over pgvector embeddings, recent fallback retrieval, and user controls for edit, disable, delete, merge, and re-index.
- `packages/orchestrator/src/embedding-provider.ts` uses LangChain JS `OpenAIEmbeddings` from env configuration. Product runtime does not use fake embeddings; tests may pass their own provider.
- `POST /chat/messages` indexes conversation turns, refreshes user knowledge, retrieves memory/graph/snapshot context, and passes that context to the planner alongside connected-resource context.
- `POST /chat/messages` also enriches read-only GitHub/context questions with authenticated connected-account context and returns sourced answers without creating approval-gated Saga runs. Only requests that write, publish, log, or update external platforms become approval plans.
- Completed worker runs trigger non-blocking knowledge refresh after Saga finalization; failed indexing is logged/audited and does not roll back completed Saga state.
- `GET /me/dashboard` returns a knowledge slice with recent active memories and graph entities for the authenticated user.
- `GET /me/memories`, `PATCH /me/memories/:memoryId`, `DELETE /me/memories/:memoryId`, `POST /me/memories/:memoryId/reindex`, and `POST /me/memories/merge` expose memory controls.
- `GET /knowledge/search`, `POST /knowledge/refresh`, `GET /knowledge/entities`, `GET /knowledge/entities/:entityId`, `PATCH /knowledge/entities/:entityId`, `DELETE /knowledge/entities/:entityId`, and `POST /knowledge/entities/:entityId/reindex` expose authenticated knowledge graph and retrieval controls.
- `apps/web` adds a Knowledge dashboard tab for memory search, re-indexing, edit, disable, delete, merge, and graph entity controls.
- Phase 15.1 extends the graph projection instead of replacing it: `chat_conversation`, `tool`, `memory`, `platform_snapshot`, and `connected_resource` are valid graph entity types, and `chat_conversation` is a source record type.
- `KnowledgeRepository` now indexes session-level chat conversation nodes, Saga run nodes, per-step tool nodes, connected repositories/resources, memory nodes, artifacts, milestones, and human-readable relations such as `created_run`, `extracted_memory`, `executed_tool`, `used_repository`, `used_resource`, `produced_artifact`, `describes`, and `produced_milestone`.
- `GET /knowledge/graph?limit=150&query=&status=active` returns user-scoped graph nodes, edges, and stats for the interactive canvas. Edges include `description`, `contextSummary`, operation, reason, source, and relevant IDs in relation payloads.
- `POST /chat/messages` refreshes knowledge after current connected-resource sync, retrieves compact deterministic graph facts with `KNOWLEDGE_GRAPH_CONTEXT_LIMIT`, and passes those facts to the planner alongside vector memory and resource context. The graph is retrieval context only; side-effecting plans still require full approval.
- `apps/web` uses `react-force-graph-2d` for a physics-based Knowledge canvas with node/edge selection, type filters, fit-to-view, readable details, and actions that open related runs, conversations, and artifacts.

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

Implemented:

- Shared TypeScript contracts now expose the current-platform tool catalog, supported canonical plan subsets, side-effect classification, required connection extraction, output summaries, and plan validation helpers for GitHub, system summary, LinkedIn, and Google Sheets.
- `SagaRepository.storePlan` validates every persisted plan against the supported current-platform subsets before creating Saga steps or idempotency keys.
- `McpWorkflowExecutor.ensureRunIsRunning` and queue selection now refuse unknown step/action combinations even if a bad row or stale queue job is inserted manually.
- Plan review now includes connection preflight checks for required current-platform connections and scopes. Approval is blocked until missing GitHub, LinkedIn, or Google Sheets connections/scopes are fixed.
- Read-only GitHub chat refreshes that include repository metrics are persisted as platform snapshots in the knowledge layer, so answer-only connected-platform context can be retrieved later without creating a Saga run.
- The GitHub MCP compatibility service can optionally call GitHub's ready-made upstream MCP server for recent-commit reads by setting `GITHUB_MCP_PROVIDER=official`. The worker/API contract remains stable while the platform boundary shifts toward ready-made MCP where a production-grade platform-owned option exists.
- Google Sheets and LinkedIn continue using the existing narrow adapters because no production-grade, platform-owned MCP server with the required product capabilities is currently documented for those platforms. They remain behind MCP-style service boundaries until a ready-made option can replace the internal adapter without changing Saga semantics.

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
