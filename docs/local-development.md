# Local Development

## Prerequisites

Expected tools:

- Node.js LTS.
- Python 3.11 or newer.
- Docker Desktop.
- Postgres client tools, optional but useful.
- Redis CLI, optional but useful.

Phase 1 expects:

- Node.js 22 or newer.
- npm 11 or newer.
- Python 3.11 or newer.

## Environment Files

Use local environment files for development only. Do not commit secrets.

Supported files:

```text
.env.example
.env
.env.local
apps/api/.env.local
apps/worker/.env.local
apps/planner/.env.local
mcp/github/.env.local
mcp/linkedin/.env.local
mcp/google/.env.local
```

The npm dev/start scripts load root `.env`, root `.env.local`, and the current service's `.env.local`. Shell environment variables take precedence over file values.

Use `.env.example` as the template for shared local defaults. Use per-service `.env.local` files for overrides such as custom ports.

## First Local Milestone

The first milestone should run without real platform credentials.

Target command:

```text
Start the mock CORTEX AI flagship workflow and simulate a LinkedIn rate-limit failure.
```

Expected outcome:

- API creates a run.
- Planner returns a static valid graph.
- GitHub mock returns commit data.
- Summary step produces a professional milestone summary.
- Google mock upserts one milestone row.
- LinkedIn mock fails once or more with a retryable error.
- Worker schedules retry.
- UI shows partial completion and retry state.

## Dev Commands

```bash
npm install
python -m pip install -r apps/planner/requirements.txt
docker compose -f infra/docker-compose.yml up -d postgres redis
npm run db:migrate
npm run build
npm run typecheck
npm run lint
npm run test
npm run test:db
npm run test:planner
```

Start all services in one terminal:

```bash
npm run dev
```

Then verify health checks from another terminal:

```bash
npm run health
```

## Local Ports

Proposed defaults:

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

## Phase 1 Health Endpoints

```text
http://localhost:3000/api/health  apps/web
http://localhost:4000/health      apps/api
http://localhost:4100/health      apps/worker
http://localhost:5000/health      apps/planner
http://localhost:5101/health      mcp/github
http://localhost:5102/health      mcp/linkedin
http://localhost:5103/health      mcp/google
```

## Phase 3 Saga State Smoke Test

After Postgres is running and migrations are applied, create and inspect a persisted Saga run:

```bash
curl -X POST http://localhost:4000/commands \
  -H "Content-Type: application/json" \
  -d "{\"userId\":\"user_demo\",\"command\":\"I just finished the core authentication module for CORTEX AI on GitHub. Summarize my progress, post a professional update to LinkedIn, and log the milestone in my tracking sheet.\",\"context\":{\"repoOwner\":\"example\",\"repoName\":\"cortex-ai\",\"branch\":\"main\",\"spreadsheetId\":\"sheet_demo\"}}"
```

The Phase 3 API stores the deterministic flagship plan synchronously, so the response status is expected to be `READY`.

Use the returned `runId` to read or complete the state-only mock execution:

```bash
curl http://localhost:4000/runs/<runId>
curl -X POST http://localhost:4000/runs/<runId>/mock-execution
```

`mock-execution` only proves durable Saga transitions. It does not call MCP services, queues, or real platform APIs; those arrive in later phases.

To verify the Phase 3 database path with assertions, run this after Postgres is up and migrations are applied:

```bash
npm run test:db
```

This opt-in test creates isolated Saga runs, verifies persisted steps, idempotency records, outbox/audit events, and platform artifact upsert behavior, then deletes the test runs.

## Phase 4 Mock MCP Smoke Test

After `npm run dev` is running, verify the mock platform boundaries directly.

GitHub recent commits:

```bash
curl -X POST http://localhost:5101/tools/get-recent-commits \
  -H "Content-Type: application/json" \
  -d "{\"repoOwner\":\"example\",\"repoName\":\"cortex-ai\",\"branch\":\"main\",\"runId\":\"run_demo\"}"
```

LinkedIn draft and publish:

```bash
curl -X POST http://localhost:5102/tools/draft-post \
  -H "Content-Type: application/json" \
  -d "{\"runId\":\"run_demo\",\"summary\":\"Completed the core authentication module for CORTEX AI.\",\"repoUrl\":\"https://github.com/example/cortex-ai\"}"

curl -X POST http://localhost:5102/tools/publish-post \
  -H "Content-Type: application/json" \
  -d "{\"runId\":\"run_demo\",\"idempotencyKey\":\"run:run_demo:step:publish_linkedin_post:action:publish_post\",\"postText\":\"Completed the core authentication module for CORTEX AI.\"}"
```

LinkedIn failure simulation:

```bash
curl -X POST http://localhost:5102/mock/failures \
  -H "Content-Type: application/json" \
  -d "{\"mode\":\"rate_limit\",\"enabled\":true,\"failNextOnly\":true}"
```

Then call `POST /tools/publish-post` again and expect a retryable `LINKEDIN_RATE_LIMIT` response.

Google Sheets upsert:

```bash
curl -X POST http://localhost:5103/tools/upsert-milestone \
  -H "Content-Type: application/json" \
  -d "{\"workflowId\":\"run_demo\",\"projectName\":\"CORTEX AI\",\"milestone\":\"Core authentication module complete\",\"repoUrl\":\"https://github.com/example/cortex-ai\",\"githubSummary\":\"Authentication work completed.\",\"linkedinStatus\":\"published\"}"
```

Call the same request twice and expect the second response to return `action: "updated"` with the same row number.

## Phase 4 End-to-End Mock MCP Execution

After Postgres is running, migrations are applied, and `npm run dev` has started the API and MCP services, create a run with `POST /commands` as shown in the Phase 3 smoke test.

Then execute the real mock MCP path:

```bash
curl -X POST http://localhost:4000/runs/<runId>/mock-mcp-execution
```

Expected successful outcome:

- GitHub MCP returns recent commits and the API stores a `recent_commits` platform artifact.
- The API generates and stores a deterministic `milestone_summary` artifact.
- LinkedIn MCP creates a draft and mock-publishes a post; the API stores `linkedin_draft` and `linkedin_post` artifacts.
- Google MCP upserts one milestone row; the API stores a `sheet_row` artifact.
- The Saga run becomes `COMPLETED`.

To test LinkedIn retry behavior, configure the LinkedIn mock before running `mock-mcp-execution`:

```bash
curl -X POST http://localhost:5102/mock/failures \
  -H "Content-Type: application/json" \
  -d "{\"mode\":\"rate_limit\",\"enabled\":true,\"failNextOnly\":true}"
```

Then call:

```bash
curl -X POST http://localhost:4000/runs/<runId>/mock-mcp-execution
curl -X POST http://localhost:4000/runs/<runId>/mock-mcp-execution
```

Expected retry outcome:

- First call leaves the LinkedIn step in `RETRY_SCHEDULED` and the run in `PARTIALLY_COMPLETE_RETRYING`.
- GitHub, summary, and Google remain completed.
- Second call retries only incomplete work and completes the run.
- Google still has one durable `sheet_row` artifact for the workflow.

To test LinkedIn auth behavior:

```bash
curl -X POST http://localhost:5102/mock/failures \
  -H "Content-Type: application/json" \
  -d "{\"mode\":\"auth_required\",\"enabled\":true,\"failNextOnly\":false}"
```

Then call:

```bash
curl -X POST http://localhost:4000/runs/<runId>/mock-mcp-execution
```

Expected auth outcome:

- The LinkedIn step becomes `WAITING_FOR_AUTH`.
- Google still completes.
- The Saga run becomes `WAITING_FOR_USER`.

## Phase 5 Worker Queue Execution

Phase 5 makes the worker path the primary mock execution path.

Required services:

```bash
docker compose -f infra/docker-compose.yml up -d postgres redis
npm run db:migrate
npm run dev
```

`npm run dev` starts the API, worker, web app, MCP mock services, and planner. The worker listens to:

```text
saga.control
github.read
linkedin.publish
google.sheet
```

Create a run with `POST /commands` as shown in the Phase 3 smoke test. The API stores the fallback plan and enqueues the run into `saga.control`; do not call `mock-mcp-execution` for the Phase 5 path.

Poll the run until it completes:

```bash
curl http://localhost:4000/runs/<runId>
```

Expected successful worker outcome:

- `saga.control` moves the run to `RUNNING` and queues ready steps.
- `github.read` completes `fetch_github_context`.
- `saga.control` completes `generate_summary`.
- `linkedin.publish` completes `publish_linkedin_post`.
- `google.sheet` completes `upsert_google_sheet_row`.
- The run becomes `COMPLETED`.

To test LinkedIn retry behavior, configure the LinkedIn mock before creating or queueing a run:

```bash
curl -X POST http://localhost:5102/mock/failures \
  -H "Content-Type: application/json" \
  -d "{\"mode\":\"rate_limit\",\"enabled\":true,\"failNextOnly\":true}"
```

Expected retry outcome:

- LinkedIn moves to `RETRY_SCHEDULED`.
- The run becomes `PARTIALLY_COMPLETE_RETRYING`.
- The worker schedules a delayed retry job derived from the step idempotency key.
- GitHub and Google remain complete and are not duplicated.

To manually queue an existing run:

```bash
curl -X POST http://localhost:4000/runs/<runId>/queue
```

To manually retry a waiting or retryable step:

```bash
curl -X POST http://localhost:4000/runs/<runId>/steps/publish_linkedin_post/retry
```

The direct Phase 4 endpoint remains available for comparison:

```bash
curl -X POST http://localhost:4000/runs/<runId>/mock-mcp-execution
```

Use the Phase 5 queue path when validating worker retries and idempotency.

## Phase 6 Simulator UI

After Postgres, Redis, migrations, and `npm run dev` are running, open:

```text
http://localhost:3000
```

The simulator uses real service calls:

- `POST http://localhost:4000/commands` to create and queue a Saga run.
- `GET http://localhost:4000/runs/<runId>` to poll durable run state.
- `GET http://localhost:4000/runs/<runId>/events` to stream Postgres outbox events with SSE.
- `GET http://localhost:4000/simulate/failure` to read current LinkedIn mock failure state.
- `POST http://localhost:4000/simulate/failure` to configure LinkedIn mock failures through the API boundary.
- `POST http://localhost:4000/runs/<runId>/steps/<stepId>/retry` to manually retry eligible waiting or retryable steps.

To simulate a LinkedIn rate-limit from the UI:

1. Set failure mode to `rate_limit`.
2. Keep `Enabled` checked.
3. Keep `Fail next publish only` checked.
4. Apply the failure setting.
5. Run the flagship workflow.

Expected outcome:

- The GitHub and summary steps complete.
- The LinkedIn step enters `RETRY_SCHEDULED` after the first publish attempt.
- Google logs one idempotent row with the retryable LinkedIn status.
- The event log receives outbox events from the API stream.
- The retry timeline shows the LinkedIn retry state and allows manual retry.

## Development Safety

- Start in mock mode.
- Keep real publishing disabled by default.
- Gate LinkedIn publish behind explicit user approval.
- Keep all idempotency and Saga behavior active in mock mode.
- Do not let UI-only simulation replace server-side failure simulation.

## Useful Debug Views

Build or expose:

- Current Saga run.
- Saga step attempts.
- BullMQ queue state.
- Dead-lettered steps.
- Outbox events.
- Platform artifacts.
- Idempotency key records.
