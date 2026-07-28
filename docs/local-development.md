# Local Development

## Prerequisites

Expected tools:

- Node.js LTS.
- Python 3.11 or newer.
- Docker Desktop.
- Postgres client tools, optional but useful.
- Redis CLI, optional but useful.
- A pgvector-capable local Postgres container. The project Docker Compose file uses `pgvector/pgvector:pg16`.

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
apps/web/.env.local
apps/worker/.env.local
apps/planner/.env.local
mcp/github/.env.local
mcp/linkedin/.env.local
mcp/google/.env.local
```

The npm dev/start scripts load root `.env`, root `.env.local`, and the current service's `.env.local`. Shell environment variables take precedence over file values.

Use `.env.example` as the template for shared local defaults. Use per-service `.env.local` files for overrides such as custom ports.

## First Local Milestone

Historical Phase 1-9 milestone:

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

Phase 10+ local target:

- Local development should behave like production with different environment values.
- From Phase 12.7 onward, local development must use production-parity runtime code. Only env/config/secrets, sandbox accounts, service URLs, model names, and local infrastructure endpoints should differ.
- Users sign in through Auth.js sessions instead of typing `userId`.
- Platform workflows use real connected accounts for GitHub, Google, and LinkedIn.
- The planner uses OpenAI-backed structured planning.
- The web workspace sends chat requests and resource selections through `/api/cortex/chat/messages`; it does not require raw repo owner/name or Google Sheet ID fields in the normal product path.
- The API builds planner resource context through `GET /me/resources` from connected-account metadata, active GitHub repository sync, prior runs, and artifacts.
- Users approve the full generated plan before execution.
- Phase 13 approval uses `GET /plans/:planId`, `POST /plans/:planId/approve`, `POST /plans/:planId/reject`, and `POST /plans/:planId/cancel`.
- Postgres stores conversations, plans, Saga state, artifacts, the user knowledge graph, platform snapshots, and pgvector-backed memory.
- Runtime mocks and simulator failure toggles are not part of the product path.
- Fake model or platform responses belong in automated tests, contract tests, or explicitly isolated test harnesses, not normal manual local runs.

## Dev Commands

```bash
npm install
node scripts/python-run.mjs -- -m pip install -r apps/planner/requirements.txt
docker compose -f infra/docker-compose.yml up -d postgres redis
npm run db:migrate
npm run build
npm run typecheck
npm run lint
npm run test
npm run test:db
node scripts/python-run.mjs -- -m pytest apps/planner/tests
```

Start all services in one terminal:

```bash
npm run dev
```

If an older local Postgres container was created from the plain `postgres:16-alpine` image, recreate the container with the current Compose image before applying Phase 15 migrations. Keep or back up the Docker volume according to whether you need the old local data.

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

Use the returned `runId` to read the run. To use the legacy state-only mock execution endpoint, start the API with `ENABLE_LEGACY_MOCK_ENDPOINTS=true`:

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

Phase 11 defaults MCP services to real adapter mode. To run these historical Phase 4 mock contract checks, set the relevant service env before starting `npm run dev`:

```text
GITHUB_INTEGRATION_MODE=mock
GOOGLE_INTEGRATION_MODE=mock
LINKEDIN_INTEGRATION_MODE=mock
ENABLE_MCP_MOCK_ENDPOINTS=true
```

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

LinkedIn failure simulation for explicit mock tests only:

```bash
set ENABLE_MCP_MOCK_ENDPOINTS=true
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

Then execute the legacy mock MCP path. This requires `ENABLE_LEGACY_MOCK_ENDPOINTS=true` on `apps/api`:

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
set ENABLE_LEGACY_MOCK_ENDPOINTS=true
curl -X POST http://localhost:4000/runs/<runId>/mock-mcp-execution
```

Use the worker queue path when validating product execution, retries, and idempotency. Legacy mock execution endpoints are disabled unless `ENABLE_LEGACY_MOCK_ENDPOINTS=true`.

## Phase 6 Simulator UI

After Postgres, Redis, migrations, and `npm run dev` are running, open:

```text
http://localhost:3000
```

The workflow workspace uses real service calls:

- `POST http://localhost:4000/commands` to create and queue a Saga run.
- `GET http://localhost:4000/runs/<runId>` to poll durable run state.
- `GET http://localhost:4000/runs/<runId>/events` to stream Postgres outbox events with SSE.
- `POST http://localhost:4000/runs/<runId>/steps/<stepId>/retry` to manually retry eligible waiting or retryable steps.
- `POST http://localhost:4000/runs/<runId>/steps/<stepId>/approve` to approve a blocked LinkedIn publish step.

After Phase 11, the product UI no longer exposes LinkedIn failure toggles. Failure simulation is available only for isolated legacy/local mock tests by setting both flags below before starting services:

```text
ENABLE_LEGACY_MOCK_ENDPOINTS=true
ENABLE_MCP_MOCK_ENDPOINTS=true
```

Expected outcome:

- The GitHub and summary steps complete.
- The LinkedIn step enters `RETRY_SCHEDULED` after the first publish attempt.
- Google logs one idempotent row with the retryable LinkedIn status.
- The event log receives outbox events from the API stream.
- The retry timeline shows the LinkedIn retry state and allows manual retry.

## Phase 7 Real GitHub Integration

GitHub remains behind the MCP boundary. Phase 11 made real adapter mode the default; explicit mock mode is only for isolated contract tests.

The `GITHUB_TOKEN` path below is for isolated local adapter smoke tests only. Normal product-path local runs should use the signed-in user's connected GitHub account.

Put local GitHub settings in:

```text
mcp/github/.env.local
```

For a public repository, real mode can work without a token but is heavily rate-limited. For private repositories or normal development, use a fine-grained personal access token:

```text
GITHUB_INTEGRATION_MODE=real
GITHUB_TOKEN=github_pat_your_token_here
GITHUB_COMMIT_LIMIT=5
```

Optional settings:

```text
GITHUB_API_BASE_URL=https://api.github.com
GITHUB_API_VERSION=2022-11-28
GITHUB_USER_AGENT=cortex-ai-local
GITHUB_REPOSITORY_LIST_LIMIT=100
GITHUB_RESOURCE_SYNC_TTL_MS=300000
GITHUB_MCP_PROVIDER=rest
GITHUB_MCP_UPSTREAM_URL=https://api.githubcopilot.com/mcp/
GITHUB_MCP_LIST_COMMITS_TOOL=list_commits
```

Phase 16 optional ready-made MCP bridge:

- Keep `GITHUB_MCP_PROVIDER=rest` for the current direct GitHub REST adapter path.
- Set `GITHUB_MCP_PROVIDER=official` to have `mcp/github` call GitHub's ready-made upstream MCP server for recent-commit reads while still returning the CORTEX `get-recent-commits` contract to the worker/API.
- The upstream bridge uses the connected user's token from the normal CORTEX connection flow. Do not replace user-owned connections with process-level tokens for product-path runs.
- Repository catalog sync still uses the current CORTEX GitHub adapter because it needs account-catalog semantics for planner resource selection.

Restart `mcp/github` after changing the env file. If you use root `npm run dev`, stop it and start it again so `scripts/run-with-env.mjs` reloads `mcp/github/.env.local`.

Smoke-test the real GitHub MCP endpoint:

```bash
curl -X POST http://localhost:5101/tools/get-recent-commits \
  -H "Content-Type: application/json" \
  -d "{\"repoOwner\":\"<owner>\",\"repoName\":\"<repo>\",\"branch\":\"main\",\"runId\":\"run_github_real_smoke\"}"
```

Expected real-mode response:

- `source` is `github`.
- `repository.fullName` matches `<owner>/<repo>`.
- `commits` contains real recent commits with GitHub commit URLs.
- `rateLimit` contains GitHub REST API rate-limit metadata when GitHub returns those headers.

Smoke-test the connected-account repository catalog endpoint with a user token:

```bash
curl http://localhost:5101/tools/list-repositories \
  -H "Authorization: Bearer <connected_user_github_access_token>"
```

Expected repository-catalog response:

- `source` is `github`.
- `repositories` contains repositories visible to the connected account.
- Each repository includes `fullName`, `owner`, `name`, `defaultBranch`, and `url`.

In the product UI, the authenticated workspace calls `GET /api/cortex/me/resources?refresh=true` on load and again after GitHub connects. The API asks `mcp/github` for the real repository catalog, stores it in `user_connections.metadata`, and returns the synced repositories to the planner/resource selector. The GitHub MCP paginates `/user/repos` up to `GITHUB_REPOSITORY_LIST_LIMIT`, which defaults to 100 and is capped at 500. The `Planning resources -> Refresh` button forces the same sync manually. If the GitHub MCP service is in mock mode, the API records a sync error instead of treating an empty mock catalog as usable product data.

For direct API smoke tests only, set `POST /commands` context to the same `repoOwner`, `repoName`, and `branch`. The product chat path should resolve the target repository from the signed-in user's connected GitHub resources or ask the user to select one. The `fetch_github_context` step stores the real GitHub response as the durable `recent_commits` artifact, and downstream retries reuse that completed step output.

## Phase 7.5 GitHub User Connections

Phase 7.5 introduced user-owned GitHub connections. The current product path uses Auth.js in `apps/web` for GitHub sign-in and connection refresh; the older API-owned OAuth start/callback endpoint remains available only for direct API smoke tests.

Create a GitHub OAuth App:

1. Open GitHub settings.
2. Go to Developer settings.
3. Go to OAuth Apps.
4. Create a new OAuth App.
5. Set Homepage URL to `http://localhost:3000`.
6. Set Authorization callback URL to `http://localhost:3000/api/auth/callback/github`.

Generate a token encryption key:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Put these product sign-in values in `apps/web/.env.local`:

```text
AUTH_SECRET=<local_auth_secret>
AUTH_PROXY_SECRET=<shared_web_api_proxy_secret>
NEXTAUTH_URL=http://localhost:3000
CONNECTION_TOKEN_ENCRYPTION_KEY=<generated_base64_key>
GITHUB_OAUTH_CLIENT_ID=<github_oauth_app_client_id>
GITHUB_OAUTH_CLIENT_SECRET=<github_oauth_app_client_secret>
GITHUB_OAUTH_SCOPES=repo read:user user:email
```

Put the same `AUTH_PROXY_SECRET` and `CONNECTION_TOKEN_ENCRYPTION_KEY` in `apps/api/.env.local`, or put them in root `.env.local`, so the web proxy and API agree on signed session-user headers and the API can refresh read-only GitHub repository catalogs. Do not put product-path GitHub OAuth client values in `apps/api/.env.local`.

Put the same encryption key in `apps/worker/.env.local`:

```text
CONNECTION_TOKEN_ENCRYPTION_KEY=<generated_base64_key>
GITHUB_REQUIRE_USER_CONNECTION=true
```

Set GitHub MCP real mode in `mcp/github/.env.local`:

```text
GITHUB_INTEGRATION_MODE=real
```

Run migrations:

```bash
npm run db:migrate
```

Restart `npm run dev`, open `http://localhost:3000`, and sign in with GitHub or sign in with email-password and click `Connect GitHub`.

After GitHub redirects back:

- The workflow workspace shows the connected GitHub username.
- Product `POST /commands` calls use the Auth.js session user and let the worker resolve that user's GitHub token.
- `mcp/github` receives the user's token on the current request.
- If `GITHUB_REQUIRE_USER_CONNECTION=true` and no GitHub connection exists, the GitHub step enters `WAITING_FOR_AUTH` and the run becomes `WAITING_FOR_USER`.

For the legacy direct API flow only, configure `apps/api/.env.local` with `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, `GITHUB_OAUTH_CALLBACK_URL=http://localhost:4000/connections/github/oauth/callback`, `WEB_URL`, and `CONNECTION_ALLOWED_REDIRECT_ORIGINS`, then call `POST /connections/github/oauth/start` directly.

## Phase 8 Google Sheets User Connections

Phase 8 lets a user connect Google and upsert milestone rows into a real spreadsheet.

Create a Google OAuth client in Google Cloud Console:

1. Create or select a Google Cloud project.
2. Enable the Google Sheets API.
3. Configure the OAuth consent screen for local testing.
4. Create an OAuth client ID for a web application.
5. Add authorized JavaScript origin `http://localhost:3000`.
6. Add authorized redirect URI `http://localhost:3000/api/auth/callback/google`.

Make sure the target spreadsheet is shared with the connected Google account. Product flows should discover or remember available spreadsheets through the connected account and ask the user to choose when needed. For direct smoke tests, the spreadsheet ID can still be copied from the URL:

```text
https://docs.google.com/spreadsheets/d/<spreadsheetId>/edit
```

Put these product sign-in values in `apps/web/.env.local`:

```text
AUTH_SECRET=<local_auth_secret>
AUTH_PROXY_SECRET=<shared_web_api_proxy_secret>
NEXTAUTH_URL=http://localhost:3000
CONNECTION_TOKEN_ENCRYPTION_KEY=<same_generated_base64_key_used_by_worker>
GOOGLE_OAUTH_CLIENT_ID=<google_oauth_client_id>
GOOGLE_OAUTH_CLIENT_SECRET=<google_oauth_client_secret>
GOOGLE_OAUTH_SCOPES=openid email profile https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.metadata.readonly
GOOGLE_OAUTH_ACCESS_TYPE=offline
GOOGLE_OAUTH_PROMPT=consent
```

The runtime treats `GOOGLE_OAUTH_SCOPES` as additive and always requests the required Google sign-in, Sheets, and Drive metadata scopes. If an existing local Google connection was created before Drive metadata was required, reconnect Google once so the account grants the new permission.

Put the same `AUTH_PROXY_SECRET` in `apps/api/.env.local`, or put it in root `.env.local`, so the web proxy and API agree on signed session-user headers. Do not put product-path Google OAuth client values in `apps/api/.env.local`.

Put these values in `apps/worker/.env.local`:

```text
CONNECTION_TOKEN_ENCRYPTION_KEY=<same_generated_base64_key_used_by_api>
GOOGLE_OAUTH_CLIENT_ID=<google_oauth_client_id>
GOOGLE_OAUTH_CLIENT_SECRET=<google_oauth_client_secret>
GOOGLE_REQUIRE_USER_CONNECTION=true
```

Set Google MCP real mode in `mcp/google/.env.local`:

```text
GOOGLE_INTEGRATION_MODE=real
GOOGLE_SHEETS_WORKSHEET_NAME=Milestones
GOOGLE_DRIVE_API_BASE_URL=https://www.googleapis.com/drive/v3
# GOOGLE_SHEETS_SPREADSHEET_TITLE=CORTEX Milestones
```

Restart `npm run dev`, open `http://localhost:3000`, and sign in with Google or sign in with email-password and click `Connect Google`.

Then run the workflow with:

- The signed-in Auth.js user.
- A discovered or selected Google spreadsheet from the connected account resource context, or a typed spreadsheet file name when the run should create a new spreadsheet.
- `worksheetName` selected from resource context, typed in the workspace, or omitted when the default tab is correct.

Expected real Google outcome:

- The Google step output has `source: "google"`.
- The response includes `spreadsheetId`, `range`, `rowNumber`, and a Sheets URL.
- Re-running or retrying the same `workflowId` updates the existing row instead of appending a duplicate.
- If `GOOGLE_REQUIRE_USER_CONNECTION=true` and no Google connection exists, the Google step enters `WAITING_FOR_AUTH` and the run becomes `WAITING_FOR_USER`.

For the legacy direct API flow only, configure `apps/api/.env.local` with `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_CALLBACK_URL=http://localhost:4000/connections/google/oauth/callback`, `WEB_URL`, and `CONNECTION_ALLOWED_REDIRECT_ORIGINS`, then call `POST /connections/google/oauth/start` directly.

## Phase 9 LinkedIn User Connections

Phase 9 lets a user connect LinkedIn, generate a safe draft, and publish only after explicit approval.

Create a LinkedIn developer app:

1. Open the LinkedIn Developer portal.
2. Create or select an app for local testing.
3. Configure OAuth redirect URL `http://localhost:3000/api/auth/callback/linkedin`.
4. Request or enable the products/permissions needed for `openid`, `profile`, `email`, and `w_member_social`.

Put these product sign-in values in `apps/web/.env.local`:

```text
AUTH_SECRET=<local_auth_secret>
AUTH_PROXY_SECRET=<shared_web_api_proxy_secret>
NEXTAUTH_URL=http://localhost:3000
CONNECTION_TOKEN_ENCRYPTION_KEY=<same_generated_base64_key_used_by_worker>
LINKEDIN_OAUTH_CLIENT_ID=<linkedin_client_id>
LINKEDIN_OAUTH_CLIENT_SECRET=<linkedin_client_secret>
LINKEDIN_SIGN_IN_OAUTH_SCOPES=openid profile email
LINKEDIN_OAUTH_SCOPES=openid profile email w_member_social
```

Put the same `AUTH_PROXY_SECRET` in `apps/api/.env.local`, or put it in root `.env.local`, so the web proxy and API agree on signed session-user headers. Do not put product-path LinkedIn OAuth client values in `apps/api/.env.local`.

Put these values in `apps/worker/.env.local`:

```text
CONNECTION_TOKEN_ENCRYPTION_KEY=<same_generated_base64_key_used_by_api>
LINKEDIN_OAUTH_CLIENT_ID=<linkedin_client_id>
LINKEDIN_OAUTH_CLIENT_SECRET=<linkedin_client_secret>
LINKEDIN_REQUIRE_USER_CONNECTION=true
```

Set LinkedIn MCP real mode in `mcp/linkedin/.env.local`:

```text
LINKEDIN_INTEGRATION_MODE=real
LINKEDIN_API_BASE_URL=https://api.linkedin.com
LINKEDIN_API_VERSION=202606
```

Restart `npm run dev`, open `http://localhost:3000`, and sign in with LinkedIn or sign in with email-password and click `Connect LinkedIn`.

Expected real LinkedIn outcome:

- The LinkedIn draft step always remains safe and local.
- The first real publish attempt without approval returns `LINKEDIN_APPROVAL_REQUIRED`, the step enters `WAITING_FOR_AUTH`, and the run becomes `WAITING_FOR_USER`.
- The workflow workspace retry timeline shows `Approve publish` for that step.
- Clicking `Approve publish` calls `POST /runs/:runId/steps/publish_linkedin_post/approve`, persists `approved: true`, and queues the retry.
- The approved retry sends the user's LinkedIn token and author URN to `mcp/linkedin`, which calls `POST /rest/posts`.
- If `LINKEDIN_REQUIRE_USER_CONNECTION=true` and no LinkedIn connection exists, the LinkedIn step enters `WAITING_FOR_AUTH` and the run becomes `WAITING_FOR_USER`.

For the legacy direct API flow only, configure `apps/api/.env.local` with `LINKEDIN_OAUTH_CLIENT_ID`, `LINKEDIN_OAUTH_CLIENT_SECRET`, `LINKEDIN_OAUTH_CALLBACK_URL=http://localhost:4000/connections/linkedin/oauth/callback`, `WEB_URL`, and `CONNECTION_ALLOWED_REDIRECT_ORIGINS`, then call `POST /connections/linkedin/oauth/start` directly.

For local adapter smoke tests only, `mcp/linkedin/.env.local` can use `LINKEDIN_ACCESS_TOKEN` and `LINKEDIN_AUTHOR_URN` instead of a per-user connection. Production-like runs should use user-owned connections.

## Phase 11 Runtime Defaults

Phase 11 product-path development assumes:

- `GITHUB_INTEGRATION_MODE=real`, `GOOGLE_INTEGRATION_MODE=real`, and `LINKEDIN_INTEGRATION_MODE=real`.
- `GITHUB_REQUIRE_USER_CONNECTION=true`, `GOOGLE_REQUIRE_USER_CONNECTION=true`, and `LINKEDIN_REQUIRE_USER_CONNECTION=true`.
- The signed-in user has connected GitHub, Google, and LinkedIn before starting a workflow.
- Legacy mock endpoints remain disabled unless a test explicitly sets `ENABLE_LEGACY_MOCK_ENDPOINTS=true`.
- MCP `/mock/*` routes remain disabled unless a contract test explicitly sets `ENABLE_MCP_MOCK_ENDPOINTS=true`.

For normal manual testing, use `http://localhost:3000`, sign in, connect all required providers, let the app retrieve or reuse available GitHub, Google, and LinkedIn resources, choose or confirm the target resource when the UI/planner asks, run the workflow, approve the LinkedIn publish step when it waits for approval, and verify the final artifacts in the Saga state.

## Development Safety

- Use real connected accounts for product-path testing after Phase 11.
- Keep local and production runtime behavior aligned after Phase 12.7. Do not introduce a local-only implementation that will be replaced later; either implement the production path, move the behavior into tests, remove it, or document it as future work.
- Keep all external side effects gated behind full-plan approval.
- Allow answer-only chat to use audited read-only retrieval or refresh without creating side-effecting Saga execution.
- Keep LinkedIn publish gated by explicit approval even after full-plan approval unless the approved plan includes publishing.
- Do not let UI-only simulation replace server-side Saga, approval, retry, or memory behavior.
- Use automated test doubles for failure cases instead of product runtime mocks.

## Phase 12 Planner and Chat

Put OpenAI planner settings in `apps/planner/.env.local` or root `.env.local`:

```text
OPENAI_API_KEY=<openai_api_key>
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_PLANNER_MODEL=gpt-4.1-mini
OPENAI_PLANNER_TIMEOUT_SECONDS=20
OPENAI_PLANNER_TEMPERATURE=0
OPENAI_PLANNER_MAX_RETRIES=2
PLANNER_LOG_LEVEL=INFO
```

`OPENAI_API_KEY` is required for product-path chat planning. Without it, the rebuilt `apps/planner` must fail closed on `/chat/route`, `/plan`, and `/answer` instead of creating a fake plan.

Planner and API terminals log chat routing internals during development. Planner logs include route start, selected intent, model actions, plan steps, clarification questions, and provider errors. API logs include planner request summaries, response status, and Zod validation issues if the planner response does not match the TypeScript contract.

Do not use deterministic planner fallback in product runtime or planner tests. Planner tests should fake LangChain model responses when a real OpenAI call is not desired.

The planner source is implemented for the Phase 12.6 simplified rebuild. Install planner requirements with:

```bash
node scripts/python-run.mjs -- -m pip install -r apps/planner/requirements.txt
```

After Postgres is running and migrations are applied:

```bash
docker compose -f infra/docker-compose.yml up -d postgres redis
npm run db:migrate
npm run dev
```

Use the web app at `http://localhost:3000`, sign in, and send a chat message. The web app calls `POST /api/cortex/chat/messages`, which proxies to `apps/api` `POST /chat/messages`.

Phase 12.6 planner rebuild target behavior:

- Answer-only messages return sourced answers from persisted prior Saga runs and platform artifacts.
- Safe general answer-only messages, such as `what is 4 + 5`, may return source-less answers.
- Execution messages create a persisted generated plan and a Saga run in `READY` state.
- Execution messages require full-plan approval before the run is queued.
- Execution messages can create supported canonical subsets, such as GitHub summary only or GitHub plus LinkedIn, without asking for unrelated Google Sheet resources.
- Execution messages resolve GitHub repositories, Google spreadsheets/worksheets, and LinkedIn publish identity from API-built connected-account resource context, defaults, prior runs, artifacts, or user selection. Raw repo owner/name and spreadsheet IDs are not normal user-facing inputs.
- The web app fetches `GET /api/cortex/me/resources` and sends selected resource hints as `selectedResources` in the chat context.
- Chat-generated plans are not queued for worker execution until Phase 13 approval endpoints exist.
- Phase 13 approval endpoints now exist. Use the plan-review panel in the web workspace to approve, reject, or cancel a generated plan.
- Clarification and unsupported responses are stored as assistant messages and do not create Saga runs.
- `POST /chat/route` is backed by a LangGraph graph and uses `userId + conversationId` as planner thread state when present.
- OpenAI calls go through LangChain `ChatOpenAI`; custom direct HTTP calls are not part of the planner runtime.
- Planner calls without `conversationId` use ephemeral graph threads and do not preserve state.
- If the planner asks for a missing resource selection, answering in the same conversation can complete the pending plan instead of starting over.
- If platform resources are ambiguous, the planner should ask the user to choose from readable options. If resources are missing, it should ask the user to connect or sync the platform.
- OpenAI-generated plans are rejected before returning to the API when they use unsupported tool actions or omit required tool inputs.
- Missing OpenAI configuration, provider failures, malformed model JSON, or invalid model-generated tool calls return explicit planner errors by default.
- Planner audit records include LangGraph metadata for debugging graph routing.

## Phase 13 Plan Approval

After a chat message returns an execution plan:

1. The web workspace fetches `GET /api/cortex/plans/<planId>`.
2. Review the required connections, side-effecting steps, expected outputs, and generated Saga graph.
3. Click `Approve and run`.
4. The web app calls `POST /api/cortex/plans/<planId>/approve`.
5. The API persists the approval, patches LinkedIn publish approval metadata when present, queues `saga.control`, and the existing run event stream starts showing execution.

Manual API smoke path:

```bash
curl http://localhost:4000/plans/<planId>
curl -X POST http://localhost:4000/plans/<planId>/approve -H "Content-Type: application/json" -d "{}"
curl -X POST http://localhost:4000/plans/<planId>/reject -H "Content-Type: application/json" -d "{\"reason\":\"Not this version.\"}"
curl -X POST http://localhost:4000/plans/<planId>/cancel -H "Content-Type: application/json" -d "{\"reason\":\"User cancelled.\"}"
```

The product path should call those endpoints through `/api/cortex/*` so Auth.js session headers are signed by the web proxy.

Planner service smoke endpoints:

```http
GET  http://localhost:5000/tools/catalog
POST http://localhost:5000/chat/route
POST http://localhost:5000/plan
POST http://localhost:5000/answer
```

## Phase 15 Knowledge Memory

After Postgres is running on the pgvector image and migrations are applied, normal chat and completed runs feed the knowledge layer automatically.

Useful authenticated product endpoints through the web proxy:

```http
POST /api/cortex/knowledge/refresh
GET  /api/cortex/knowledge/search?query=what%20did%20I%20ship%20last%20time
GET  /api/cortex/knowledge/graph?limit=150&status=active
GET  /api/cortex/me/memories
GET  /api/cortex/knowledge/entities
```

Expected behavior:

- Chat user turns are stored as source records and conservative memory candidates.
- Chat conversations, completed and active runs, Saga steps/tools, connected resources, memories, platform artifacts, and milestones are indexed into source records, graph entities, relations, and platform metric snapshots.
- If `OPENAI_API_KEY` is available to `apps/api` and `apps/worker`, LangChain OpenAI embeddings are stored in `memory_embeddings` and search can use pgvector similarity.
- If embeddings are not configured, durable memory/graph indexing still works and retrieval falls back to recent records plus deterministic graph facts. No fake embeddings are generated.
- The Knowledge dashboard tab renders a `react-force-graph-2d` canvas and lets a user search, inspect, edit, disable, delete, merge, and re-index memories and graph entities.

## Planned Phase 10+ Environment Categories

Auth.js:

```text
AUTH_SECRET=<local_auth_secret>
AUTH_PROXY_SECRET=<optional_shared_web_api_proxy_secret>
NEXTAUTH_URL=http://localhost:3000
CONNECTION_TOKEN_ENCRYPTION_KEY=<same_generated_base64_key_used_by_web_api_legacy_and_worker>
GITHUB_OAUTH_CLIENT_ID=<github_oauth_app_client_id>
GITHUB_OAUTH_CLIENT_SECRET=<github_oauth_app_client_secret>
GITHUB_OAUTH_SCOPES=repo read:user user:email
GOOGLE_OAUTH_CLIENT_ID=<google_oauth_client_id>
GOOGLE_OAUTH_CLIENT_SECRET=<google_oauth_client_secret>
GOOGLE_OAUTH_SCOPES=openid email profile https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.metadata.readonly
GOOGLE_OAUTH_ACCESS_TYPE=offline
GOOGLE_OAUTH_PROMPT=consent
LINKEDIN_OAUTH_CLIENT_ID=<linkedin_client_id>
LINKEDIN_OAUTH_CLIENT_SECRET=<linkedin_client_secret>
LINKEDIN_SIGN_IN_OAUTH_SCOPES=openid profile email
LINKEDIN_OAUTH_SCOPES=openid profile email w_member_social
```

`GOOGLE_OAUTH_SCOPES` can include extra scopes, but the application always adds the required Google sign-in, Sheets, and Drive metadata scopes before starting OAuth.

Use Auth.js callback URLs on the web app:

```text
http://localhost:3000/api/auth/callback/github
http://localhost:3000/api/auth/callback/google
http://localhost:3000/api/auth/callback/linkedin
```

The existing connection-management OAuth callbacks remain on the API:

```text
http://localhost:4000/connections/github/oauth/callback
http://localhost:4000/connections/google/oauth/callback
http://localhost:4000/connections/linkedin/oauth/callback
```

OpenAI planner:

```text
OPENAI_API_KEY=<openai_api_key>
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_PLANNER_MODEL=gpt-4.1-mini
OPENAI_PLANNER_TIMEOUT_SECONDS=20
OPENAI_PLANNER_TEMPERATURE=0
OPENAI_PLANNER_MAX_RETRIES=2
PLANNER_LOG_LEVEL=INFO
```

Embeddings for Phase 15 memory:

```text
OPENAI_API_KEY=<openai_api_key_visible_to_api_and_worker>
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_EMBEDDING_MODEL=text-embedding-3-small
OPENAI_EMBEDDING_DIMENSIONS=1536
OPENAI_EMBEDDING_TIMEOUT_SECONDS=20
KNOWLEDGE_CONTEXT_LIMIT=16
KNOWLEDGE_GRAPH_CONTEXT_LIMIT=24
KNOWLEDGE_REFRESH_LIMIT=40
```

Keep concrete values in `.env.local` files and do not commit secrets.

## Useful Debug Views

Build or expose:

- Current Saga run.
- Saga step attempts.
- BullMQ queue state.
- Dead-lettered steps.
- Outbox events.
- Platform artifacts.
- Idempotency key records.
