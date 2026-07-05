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

## Phase 8: Real Google Sheets Integration

Deliverables:

- Google OAuth configuration.
- Spreadsheet and worksheet configuration.
- Milestone row upsert.
- Duplicate detection by workflow or milestone ID.

Exit criteria:

- Re-running or retrying the workflow updates or reuses the same row instead of appending duplicates.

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

## Phase 10: Hardening and Deployment

Deliverables:

- Structured logs.
- Run ID trace correlation.
- Metrics for retries and terminal failures.
- Production environment config.
- Deployment docs.

Exit criteria:

- The mock and real-integrated MVP can be deployed with managed Postgres and Redis.
