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
- Failure toggles.
- Payload inspector.

Exit criteria:

- UI reflects real server-side run status.
- User can simulate a project launch and a LinkedIn failure.

Implemented status:

- `apps/web` provides the Phase 6 simulator dashboard.
- The simulator submits `POST /commands`, streams `GET /runs/:runId/events`, polls `GET /runs/:runId`, applies LinkedIn mock failures through `POST /simulate/failure`, and can manually retry eligible steps.
- `apps/api` streams run events from the Postgres outbox table and proxies LinkedIn failure simulation through the API boundary.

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
- Mock mode remains the default for credential-free local development.
- The current `GITHUB_TOKEN` path is for local developer smoke tests only. It is not the production multi-user auth model.
- The existing worker path stores the GitHub response as the durable `recent_commits` artifact and reuses completed GitHub output during downstream retries.

## Phase 7.5: User Connections and OAuth Foundation

Deliverables:

- User connection model for external platforms.
- OAuth initiation and callback endpoints for GitHub first, then Google and LinkedIn.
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
- `apps/api` exposes `GET /connections`, platform OAuth start/callback endpoints, `GET /connections/:connectionId/health`, and `DELETE /connections/:connectionId`.
- GitHub OAuth access tokens are encrypted with `CONNECTION_TOKEN_ENCRYPTION_KEY` before storage.
- `apps/worker` resolves GitHub credentials by Saga `userId` and forwards the user token to `mcp/github`.
- `mcp/github` accepts a per-request GitHub token via `Authorization: Bearer <token>` and still supports local env-token fallback.
- `apps/web` includes a GitHub connection panel for OAuth start, connection status, refresh, and revoke.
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

- `apps/api` exposes Google OAuth start/callback through `POST /connections/google/oauth/start` and `GET /connections/google/oauth/callback`.
- Google access and refresh tokens are encrypted in `user_connections` with the existing connection repository.
- `apps/worker` resolves the user's Google connection by Saga `userId`, refreshes expiring access tokens when a refresh token is available, and forwards the current token to `mcp/google`.
- `mcp/google` supports `GOOGLE_INTEGRATION_MODE=real` and upserts rows through the Google Sheets API.
- Real Google Sheets upsert reads the worksheet by `workflow_id`, updates the existing row when present, and appends only when no matching workflow row exists.
- The simulator includes a Google connection action and sends the configured Sheet ID into the Saga plan.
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

- `apps/api` exposes LinkedIn OAuth start/callback through `POST /connections/linkedin/oauth/start` and `GET /connections/linkedin/oauth/callback`.
- LinkedIn access and refresh tokens, when returned by LinkedIn, are encrypted in `user_connections` with the existing connection repository.
- `apps/worker` resolves the user's LinkedIn connection by Saga `userId`, checks for `w_member_social`, refreshes expiring tokens when a refresh token is available, and forwards the current token and author URN to `mcp/linkedin`.
- `mcp/linkedin` keeps mock draft/publish mode as the default and supports real publish mode when `LINKEDIN_INTEGRATION_MODE=real`.
- Real LinkedIn publish calls `POST /rest/posts`, maps auth/rate-limit/validation errors into the shared error contract, and stores successful publish artifacts.
- Real LinkedIn publish requires a Saga step input approval flag. The API exposes `POST /runs/:runId/steps/publish_linkedin_post/approve` to persist approval and enqueue the retry.
- The simulator includes a LinkedIn connection action and an approval action when a publish step returns `LINKEDIN_APPROVAL_REQUIRED`.
- `LINKEDIN_REQUIRE_USER_CONNECTION=true` enforces user-owned LinkedIn credentials and moves missing credentials into recoverable auth-required Saga state.

## Phase 10: Hardening and Deployment

Deliverables:

- Structured logs.
- Run ID trace correlation.
- Metrics for retries and terminal failures.
- Production environment config.
- Deployment docs.

Exit criteria:

- The mock and real-integrated MVP can be deployed with managed Postgres and Redis.
